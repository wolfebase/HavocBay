import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { Player } from './Player';
import { buildHeli, animateHeli, charHeli, type HeliModel } from './Aircraft';
import { clearance, RotorSound, rotorWash } from '../ai/Helicopter';

const G = 22; // world gravity (Game.ts)
const UP = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3();

/** One flyable helicopter: dynamic Rapier body + procedural model. */
export class Craft {
  model: HeliModel;
  body: RAPIER.RigidBody;
  colliders: RAPIER.Collider[] = [];
  health = 300;
  readonly maxHealth = 300;
  spool = 0;
  state: 'parked' | 'wreck' | 'gone' = 'parked';
  yawCmd = 0;
  wreckT = 0;
  respawnT = 0;
  prevV = new THREE.Vector3();
  sound = new RotorSound();
  wash = { t: 0 };
  fxT = 0;
  position = new THREE.Vector3();
  speed = 0;
  constructor(public game: Game, public home: THREE.Vector3, public homeYaw: number, public livery: 'civil' | 'news' = 'civil') {
    this.model = buildHeli(livery);
    this.model.gun.visible = false;
    this.body = null as unknown as RAPIER.RigidBody;
    this.spawn();
  }
  charred = false;
  spawn() {
    const g = this.game, w = g.world;
    if (this.charred) {
      g.gfx.scene.remove(this.model.group); this.model.dispose();
      this.model = buildHeli(this.livery); this.model.gun.visible = false; this.charred = false;
    }
    this.body = w.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(this.home.x, this.home.y, this.home.z).setRotation({ x: 0, y: Math.sin(this.homeYaw / 2), z: 0, w: Math.cos(this.homeYaw / 2) }).setLinearDamping(0.35).setAngularDamping(2.0).setCanSleep(true));
    const cd = (d: RAPIER.ColliderDesc) => { this.colliders.push(w.createCollider(d.setDensity(60).setFriction(0.8).setRestitution(0.05), this.body)); };
    cd(RAPIER.ColliderDesc.cuboid(1.05, 1.0, 2.0).setTranslation(0, 0.1, 0.2));
    cd(RAPIER.ColliderDesc.cuboid(1.12, 0.09, 2.0).setTranslation(0, -1.48, 0.2));
    cd(RAPIER.ColliderDesc.cuboid(0.3, 0.45, 2.4).setTranslation(0, 0.45, -4.4));
    this.health = this.maxHealth; this.spool = 0; this.state = 'parked'; this.prevV.set(0, 0, 0);
    this.model.group.visible = true;
    g.gfx.scene.add(this.model.group);
    this.sync();
  }
  sync() {
    const t = this.body.translation(), r = this.body.rotation();
    this.position.set(t.x, t.y, t.z);
    this.model.group.position.copy(this.position);
    this.model.group.quaternion.set(r.x, r.y, r.z, r.w);
  }
  damage(amount: number) { if (this.state === 'parked') this.health -= amount; }
  removeBody() {
    this.game.world.removeRigidBody(this.body);
    this.colliders.length = 0;
  }
  dispose() {
    this.sound.stop();
    this.game.gfx.scene.remove(this.model.group);
    this.model.dispose();
    if (this.state !== 'gone') this.removeBody();
  }
}

/**
 * Player-flyable helicopters (rooftop helipad + street-level near spawn). Own enter/exit handling (KeyF).
 * Scheme: WASD = move relative to camera, SPACE = climb, C / CTRL = descend, SHIFT = boost, arrows = look,
 * nose follows the camera. F = exit/bail. Rotors need ~2 s to spool before there is lift. Weapons are blocked while
 * flying (the muzzle would be inside the airframe collider).
 */
export class PlayerHeliSystem implements System {
  crafts: Craft[] = [];
  flying: Craft | null = null;
  private prompt: HTMLElement;
  private hud: HTMLElement;
  private prevCamDist = 6.5;
  private pad: THREE.Mesh | null = null;

  constructor(private game: Game) {
    (game as any).playerHeli = this;
    (game as any).flying = null;
    this.crafts.push(new Craft(game, new THREE.Vector3(-11.2, 1.75, 120), 0));
    const roof = this.findRoof();
    if (roof) {
      this.crafts.push(new Craft(game, new THREE.Vector3(roof.x, roof.h + 0.18 + 1.75, roof.z), Math.PI / 2, 'news'));
      this.buildPad(roof);
    }
    const ui = document.getElementById('ui')!;
    this.prompt = document.createElement('div');
    this.prompt.className = 'panel';
    this.prompt.id = 'heli-prompt';
    this.prompt.style.cssText = 'left:50%;bottom:160px;transform:translateX(-50%);font-size:24px;font-weight:700;background:rgba(0,0,0,.45);padding:6px 18px;border-radius:8px;opacity:0;transition:opacity .2s;pointer-events:none;';
    this.hud = document.createElement('div');
    this.hud.className = 'panel';
    this.hud.id = 'heli-hud';
    this.hud.style.cssText = 'left:34px;bottom:34px;font-size:20px;font-weight:700;letter-spacing:2px;line-height:1.35;display:none;pointer-events:none;';
    ui.append(this.prompt, this.hud);
  }

  private findRoof() {
    let best: { x: number; z: number; w: number; d: number; h: number } | null = null, bs = -1;
    for (const b of this.game.city.buildings) {
      if (Math.hypot(b.x, b.z) > 150 || b.h > 120 || Math.min(b.w, b.d) < 15) continue;
      const s = Math.min(b.w, b.d) * 0.1 + b.h * 0.02 + (b.h < 50 ? -2 : 0);
      if (s > bs) { bs = s; best = b; }
    }
    return best;
  }

  private buildPad(b: { x: number; z: number; w: number; d: number; h: number }) {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const x = c.getContext('2d')!;
    x.fillStyle = '#2d3138'; x.beginPath(); x.arc(128, 128, 126, 0, 7); x.fill();
    x.strokeStyle = '#ffd24a'; x.lineWidth = 10; x.beginPath(); x.arc(128, 128, 112, 0, 7); x.stroke();
    x.fillStyle = '#ffffff'; x.font = '900 150px "Bebas Neue", Impact, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('H', 128, 138);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const r = Math.min(7.5, Math.min(b.w, b.d) / 2 - 0.8);
    this.pad = new THREE.Mesh(new THREE.CircleGeometry(r, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: tex, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    this.pad.position.set(b.x, b.h + 0.22, b.z);
    this.game.gfx.scene.add(this.pad);
  }

  private flightInput(c: Craft, dt: number) {
    const g = this.game, inp = g.input;
    c.spool = Math.min(1, c.spool + dt / 2);
    const cy = g.camYaw;
    const ix = inp.axis('KeyA', 'KeyD'), iz = inp.axis('KeyS', 'KeyW');
    const climb = (inp.down('Space') ? 1 : 0) - (inp.down('KeyC') || inp.down('ControlLeft') ? 1 : 0);
    const boost = inp.down('ShiftLeft');
    _v.set(Math.cos(cy) * ix - Math.sin(cy) * iz, 0, -Math.sin(cy) * ix - Math.cos(cy) * iz);
    if (_v.lengthSq() > 1) _v.normalize();
    return { wish: _v, climb, boost, yawT: cy + Math.PI };
  }

  fixedUpdate(dt: number) {
    const g = this.game;
    for (const c of this.crafts) {
      if (c.state !== 'parked') continue;
      const b = c.body;
      b.resetForces(true); b.resetTorques(true);
      const flown = this.flying === c;
      const m = b.mass();
      const lv = b.linvel();
      c.speed = Math.hypot(lv.x, lv.y, lv.z);
      let wish = _v.set(0, 0, 0), climb = 0, boost = false, yawT = c.yawCmd;
      if (flown && !g.dead) { const f = this.flightInput(c, dt); wish = f.wish; climb = f.climb; boost = f.boost; yawT = f.yawT; }
      else c.spool = Math.max(0, c.spool - dt / 3);
      // collisions / hard landings: sudden velocity change hurts
      const dv = _v2.set(lv.x - c.prevV.x, lv.y - c.prevV.y, lv.z - c.prevV.z).length();
      if (dv > 6) { c.health -= (dv - 6) * 9; g.shake += Math.min(0.2, dv * 0.01); }
      c.prevV.set(lv.x, lv.y, lv.z);
      if (c.spool < 0.01) continue;
      const rr = b.rotation(); _q.set(rr.x, rr.y, rr.z, rr.w);
      const up = _v2.set(0, 1, 0).applyQuaternion(_q);
      // lift: collective around hover; only rotors at speed produce lift
      const T = m * G * (1 + 0.9 * climb) * c.spool * c.spool / Math.max(0.6, up.y);
      b.addForce({ x: up.x * T, y: up.y * T, z: up.z * T }, true);
      b.addForce({ x: 0, y: -lv.y * m * 1.2, z: 0 }, true);
      // attitude servo: heading follows camera, tilt toward the wish direction (auto-brake when idle)
      let cyaw = c.yawCmd;
      if (!flown) { _v2.set(0, 0, 1).applyQuaternion(_q); cyaw = Math.atan2(_v2.x, _v2.z); }
      else { let d = yawT - cyaw; d = Math.atan2(Math.sin(d), Math.cos(d)); cyaw += d * Math.min(1, 2.4 * dt); }
      c.yawCmd = cyaw;
      const tm = boost ? 0.55 : 0.36;
      let tx = wish.x * tm, tz = wish.z * tm;
      if (wish.lengthSq() < 0.01) { tx = THREE.MathUtils.clamp(-lv.x * 0.035, -0.25, 0.25); tz = THREE.MathUtils.clamp(-lv.z * 0.035, -0.25, 0.25); }
      _q2.setFromUnitVectors(UP, _v2.set(tx, 1, tz).normalize());
      const qT = _q2.multiply(_q.clone().identity().setFromAxisAngle(UP, cyaw));
      const qE = qT.multiply(_q.invert());
      if (qE.w < 0) { qE.x = -qE.x; qE.y = -qE.y; qE.z = -qE.z; qE.w = -qE.w; }
      const ang = 2 * Math.acos(Math.min(1, qE.w)), s = Math.sqrt(Math.max(0, 1 - qE.w * qE.w));
      const k = s > 1e-4 ? (ang * 6) / s : 0;
      const w = _v2.set(qE.x * k, qE.y * k, qE.z * k);
      if (w.length() > 5) w.setLength(5);
      const wv = Math.min(1, c.spool * 1.5);
      b.setAngvel({ x: w.x * wv, y: w.y * wv, z: w.z * wv }, true);
    }
  }

  private ground(c: Craft) { return clearance(this.game.city.buildings, c.position.x, c.position.z, 3); }

  update(dt: number) {
    const g = this.game, p = g.player, inp = g.input;
    const fx = (g as any).fx;
    let promptText = '';
    for (const c of this.crafts) {
      if (c.state === 'gone') { c.respawnT -= dt; if (c.respawnT <= 0) c.spawn(); continue; }
      c.sync();
      const flown = this.flying === c;
      if (c.state === 'parked') {
        animateHeli(c.model, c.spool, g.time, dt);
        c.sound.update(g, c.position, c.spool > 0.02 ? 0.25 + 0.75 * c.spool : 0, 0.55 + 0.45 * c.spool + c.speed * 0.004, dt);
        if (c.spool > 0.3) rotorWash(g, c.position, this.ground(c), dt, c.wash);
        const hp = c.health / c.maxHealth;
        c.fxT -= dt;
        if (c.fxT <= 0 && hp < 0.45) {
          c.fxT = hp < 0.2 ? 0.04 : 0.1;
          _v.copy(c.model.enginePos).applyMatrix4(c.model.group.matrixWorld);
          fx?.emit?.('engineSmoke', _v, { damage: 1 - hp });
          if (hp < 0.2) fx?.emit?.('fire', _v);
        }
        if (c.health <= 0) this.destroy(c);
        else if (!this.flying && !p.vehicle && !g.dead) {
          const dx = c.position.x - p.position.x, dz = c.position.z - p.position.z, dy = c.position.y - p.position.y;
          if (Math.hypot(dx, dz) < 4.6 && dy > -1 && dy < 3.8 && !g.nearestVehicle(4.2)) {
            promptText = 'F — fly helicopter';
            if (inp.pressed('KeyF')) { inp.consume('KeyF'); this.enter(c); }
          }
        }
      } else if (c.state === 'wreck') {
        c.wreckT -= dt; c.fxT -= dt;
        if (c.fxT <= 0 && c.wreckT > 4) {
          c.fxT = 0.1;
          _v.set(c.position.x + (Math.random() - 0.5) * 2, c.position.y + 0.6, c.position.z + (Math.random() - 0.5) * 2);
          fx?.emit?.('fire', _v, { intensity: 0.4 + Math.min(1, c.wreckT / 15) * 0.6 }); if (Math.random() < 0.5) fx?.emit?.('engineSmoke', _v, { damage: 1 });
        }
        if (c.wreckT <= 0) { c.model.group.visible = false; c.removeBody(); c.state = 'gone'; c.respawnT = 60; c.model.group.visible = false; }
      }
      if (c.state === 'parked' && !flown) g.frameBlips.push({ x: c.position.x, z: c.position.z, color: '#7fd1ff' });
    }
    if (this.flying) this.updateFlying(dt);
    this.prompt.textContent = promptText;
    this.prompt.style.opacity = promptText && g.started ? '1' : '0';
  }

  private enter(c: Craft) {
    const g = this.game, p = g.player;
    this.flying = c;
    (g as any).flying = c;
    p.body.setEnabled(false);
    p.mesh.visible = false;
    c.body.wakeUp();
    this.prevCamDist = g.camDist;
    g.camDist = 9; // + 6 while flying (Game.updateCamera): at 20 m the machine filled a tenth of the picture
    c.yawCmd = (() => { _v.set(0, 0, 1).applyQuaternion(c.model.group.quaternion); return Math.atan2(_v.x, _v.z); })();
    g.camYaw = c.yawCmd + Math.PI;
    g.hud.toast('HELICOPTER', 'WASD move · SPACE climb · C/CTRL descend · SHIFT boost · arrows look · F exit', 6);
    this.hud.style.display = 'block';
  }

  private updateFlying(dt: number) {
    const g = this.game, p = g.player, c = this.flying!, inp = g.input;
    // keep the (hidden, disabled) player glued to the airframe so the camera, police AI and audio follow
    p.position.copy(c.position);
    p.mesh.visible = false;
    p.body.setTranslation({ x: c.position.x, y: c.position.y + Player.HALF_H + Player.RADIUS, z: c.position.z }, false);
    p.velocity.set(0, 0, 0);
    // arrow keys steer the view (mouse works through Game's own camera code)
    g.camYaw += (inp.axis('ArrowRight', 'ArrowLeft')) * 1.9 * dt;
    g.camPitch = THREE.MathUtils.clamp(g.camPitch + inp.axis('ArrowUp', 'ArrowDown') * 1.0 * dt, -0.35, 1.25);
    // no weapons from inside the airframe (muzzle would raycast into our own collider)
    const w = (g as any).weapons; if (w) w.cd = Math.max(w.cd ?? 0, 0.2);
    const alt = c.position.y - this.ground(c) - 1.5;
    this.hud.innerHTML = `ALT <span style="color:#ffd45a">${Math.max(0, alt).toFixed(0)}</span> m &nbsp; SPD <span style="color:#ffd45a">${(c.speed * 3.6).toFixed(0)}</span> km/h<br>HULL <span style="color:${c.health < 90 ? '#ff5a4a' : '#9dff8a'}">${Math.max(0, Math.round((c.health / c.maxHealth) * 100))}%</span> &nbsp; ROTOR ${Math.round(c.spool * 100)}%`;
    if (g.dead) { this.exit(true); return; }
    if (inp.pressed('KeyF')) this.exit(false);
  }

  /** bail = leave at any height (player just drops); otherwise place beside the skids. */
  exit(bail: boolean) {
    const g = this.game, p = g.player, c = this.flying;
    if (!c) return;
    const rightSide = _v.set(-1, 0, 0).applyQuaternion(c.model.group.quaternion); rightSide.y = 0; rightSide.normalize();
    const gy = this.ground(c);
    const alt = c.position.y - gy - 1.5;
    const feetY = alt < 3 ? gy + 0.1 : c.position.y - 0.5;
    const px = c.position.x + rightSide.x * 3.3, pz = c.position.z + rightSide.z * 3.3;
    p.body.setEnabled(true);
    p.body.setTranslation({ x: px, y: feetY + Player.HALF_H + Player.RADIUS + 0.05, z: pz }, true);
    p.velocity.set(0, 0, 0);
    p.position.set(px, feetY, pz);
    p.facing = Math.atan2(-rightSide.x, -rightSide.z);
    p.mesh.visible = true;
    this.flying = null;
    (g as any).flying = null;
    g.camDist = this.prevCamDist;
    this.hud.style.display = 'none';
    if (bail && alt > 6) g.bus.emit('toast', { big: 'BAILED OUT', small: 'good luck' });
  }

  private destroy(c: Craft) {
    const g = this.game;
    if (this.flying === c) this.exit(true);
    c.state = 'wreck'; c.wreckT = 45; c.spool = 0;
    charHeli(c.model); c.charred = true;
    c.sound.stop();
    const at = c.position.clone();
    const dmg = (g as any).damage;
    if (dmg?.explode) dmg.explode(at, 12, 1.1); else g.bus.emit('explosion', { position: at, radius: 12 });
    c.body.applyImpulse({ x: (Math.random() - 0.5) * 4000, y: 7000, z: (Math.random() - 0.5) * 4000 }, true);
    c.body.setAngularDamping(0.8);
  }

  dispose() { for (const c of this.crafts) c.dispose(); this.prompt.remove(); this.hud.remove(); if (this.pad) this.game.gfx.scene.remove(this.pad); }
}
