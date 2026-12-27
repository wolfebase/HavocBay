import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook, LOOKS } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 82, CZ = -308;          // road centre (road runs along x = 82)
const PX = 95, PZ = -308;          // sidewalk 13 m off the road centre, 20 m off the z = -328 road
const NEAR = 300;
const NEED = 4;                    // echoes of loot to collect
const ECHO_DELAY = 2;              // seconds until the echo reaches a guard (1 Hz ticks)
const GUARD_SPEED = 5.2;
const LOOT_SPEED = 4.2;
const CATCH_R = 14;                // guard arrival within this of the echo point busts you
const OPEN_H = 18, CLOSE_H = 23;

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

interface LootPed { model: CharacterModel; x: number; z: number; yaw: number; moving: boolean; done: boolean; }
interface Guard { model: CharacterModel; x: number; z: number; yaw: number; tx: number; tz: number; phase: 'go' | 'look' | 'leave'; t: number; echoX: number; echoZ: number; checked: boolean; }
interface Echo { x: number; z: number; t: number; }

export class UnderpassEchoShout implements System {
  static anchor = { x: PX, z: PZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // slab, legs, tent, neons, crates, barrier: run only
  private ring: InstHandle;
  private pulse: InstHandle;
  private danger!: InstHandle; // the red circle round the last echo: be out of it when the guard comes
  private runT = 0;
  private orbs: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private forced = false;
  private got = 0;
  private shouts = 0;
  private shoutCd = 0;
  private penaltyT = 0;
  private pulseT = 99;
  private pulseX = PX; private pulseZ = PZ;
  private echoAcc = 0;
  private echoes: Echo[] = [];
  private loot: LootPed[] = [];
  private guards: Guard[] = [];
  private blip: Blip = { x: PX, z: PZ, color: '#7df9ff', size: 9 };


  constructor(private game: Game) {
    (game as any).underpassEchoShout = this;
    this.group.name = 'underpass-echo-shout';
    this.runGroup.name = 'underpass-echo-shout-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: PX, y: 0.06, z: PZ, scale: 3.2, color: 0x35e0ff, owner: this.group });
    this.pulse = inst.add('ring', { x: PX, y: 0.07, z: PZ, scale: 1, color: 0xffffff, owner: this.group, visible: false });
    this.danger = inst.add('ring', { x: PX, y: 0.08, z: PZ, scale: CATCH_R, color: 0xff3b30, owner: this.group, visible: false });
    this.orbs = inst.batch('orb', NEED, { owner: this.group, base: _m.makeScale(0.35, 0.35, 0.35) });
    this.orbs.count = 0;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    // Idle: one muted sign + lamp on the east pavement; everything else is run only.
    props.add(this.group, 'sign', { x: PX, z: PZ, rotY: -Math.PI / 2, text: 'ECHO', color: 0x2a7a8a });
    props.add(this.group, 'lamp', { x: PX + 2.5, z: PZ + 2.5, color: 0x2a7a8a });
    props.add(this.runGroup, 'tent', { x: PX, z: PZ, rotY: Math.PI, color: 0x2a9ab0 });
    props.add(this.runGroup, 'lamp', { x: PX + 4.5, z: PZ + 3.2, color: 0x2a9ab0 });
    props.add(this.runGroup, 'neon', { x: PX, y: 4.4, z: PZ - 2.6, text: 'ECHO', color: 0x2a9ab0 });
    props.add(this.runGroup, 'crates', { x: PX - 3.4, z: PZ + 3.4, rotY: 0.35, color: 0x2a9ab0 });
    props.add(this.runGroup, 'barrier', { x: PX + 5.5, z: PZ - 2.5, rotY: -0.2, color: 0x2a9ab0 });
    // underpass slab: a long beam over the road with support legs on the
    // pavements (12 m off the x = 82 centre line, z = -300), never in a lane
    const slab = new THREE.Mesh(new THREE.BoxGeometry(26, 1, 22), mats.std({ color: 0x5a616b, roughness: 0.9 }));
    slab.position.set(CX, 5.2, PZ); slab.castShadow = false; slab.receiveShadow = true;
    slab.matrixAutoUpdate = false; slab.updateMatrix();
    this.runGroup.add(slab);
    for (const lx of [CX - 12, CX + 12]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(1, 5.2, 1), mats.std({ color: 0x49505a, roughness: 0.9 }));
      leg.position.set(lx, 2.6, PZ + 8); leg.castShadow = false;
      leg.matrixAutoUpdate = false; leg.updateMatrix();
      this.runGroup.add(leg);
    }
    props.add(this.runGroup, 'neon', { x: PX, y: 2.2, z: PZ + 2.2, text: 'ECHO', color: 0x2a9ab0 });
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy() { return this.running || this.guards.length > 0 || this.echoes.length > 0; }

  start() {
    if (this.running || this.penaltyT > 0) return;
    this.running = true; this.forced = true;
    this.got = 0; this.shouts = 0; this.shoutCd = 0; this.runT = 150; this.echoes.length = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'underpass-echo', text: 'Shout, leave the red circle, grab the loot that follows you - 4 times' });
    this.game.hud.toast('ECHO', 'Shout, run out of the red circle, let the loot follow you');
  }

  stop() {
    if (!this.running && this.loot.length === 0 && this.guards.length === 0) return;
    const was = this.running;
    this.running = false; this.forced = false;
    this.echoes.length = 0; this.penaltyT = 0;
    this.clearLoot();
    if (was) this.game.bus.emit('mission', { kind: 'abandon', id: 'underpass-echo' });
    this.setHud('');
  }

  private shout() {
    if (!this.running) return;
    if (this.shoutCd > 0 || this.loot.length > 0 || this.echoes.length > 0 || this.guards.some((g) => !g.checked)) return;
    const p = this.game.player.position;
    this.shoutCd = 1.2; this.shouts++;
    this.pulseT = 0;
    this.pulseX = p.x; this.pulseZ = p.z;
    this.pulse.set(p.x, 0.07, p.z, 1);
    this.pulse.setVisible(true);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: _v.set(p.x, 1, p.z) }); } catch { /* optional */ }
    try { (this.game as any).pedestrians?.scare?.(_v.set(p.x, 0, p.z), 22); } catch { /* optional */ }
    this.echoes.push({ x: p.x, z: p.z, t: ECHO_DELAY });
    this.spawnLoot();
  }

  private spawnLoot() {
    if (this.loot.length >= NEED || this.loot.length + this.guards.length >= 6) return;
    const ang = Math.random() * Math.PI * 2;
    const d = 13 + Math.random() * 6;
    const x = THREE.MathUtils.clamp(PX + Math.sin(ang) * d, 90, 102);
    const z = THREE.MathUtils.clamp(PZ + Math.cos(ang) * d, CZ - 16, CZ + 16);
    const m = new CharacterModel(Math.random() < 0.5 ? MODELS.man : MODELS.woman);
    m.applyLook(randomLook('casual', Math.random() < 0.5, () => Math.random()));
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    m.object.position.set(x, 0, z);
    this.group.add(m.object);
    this.loot.push({ model: m, x, z, yaw: 0, moving: true, done: false });
  }

  private spawnGuard(ex: number, ez: number) {
    if (this.guards.length >= 3 || this.loot.length + this.guards.length >= 6) return;
    const gx = THREE.MathUtils.clamp(ex + 26 + Math.random() * 6, 90, 110);
    const gz = THREE.MathUtils.clamp(ez + (Math.random() < 0.5 ? -14 : 14), CZ - 20, CZ + 20);
    const m = new CharacterModel(MODELS.man);
    m.applyLook(LOOKS.officer);
    m.whenReady.then(() => { if (!this.disposed) m.play('run', 0); }).catch(() => {});
    m.object.position.set(gx, 0, gz);
    this.group.add(m.object);
    this.guards.push({ model: m, x: gx, z: gz, yaw: 0, tx: ex, tz: ez, phase: 'go', t: 0, echoX: ex, echoZ: ez, checked: false });
  }

  private clearLoot() {
    for (const l of this.loot) this.group.remove(l.model.object);
    this.loot.length = 0;
    this.orbs.count = 0;
  }

  private grab(l: LootPed) {
    l.done = true;
    this.group.remove(l.model.object);
    this.loot.splice(this.loot.indexOf(l), 1);
    this.got++;
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.55, position: _v.set(l.x, 1, l.z) }); } catch { /* optional */ }
    if (this.got >= NEED) {
      this.running = false; this.forced = false;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'underpass echo loot' });
      this.game.hud.toast('ECHO CLEAN', `+${PAY.gig} dollars - gone before the echo`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'underpass-echo' });
      this.setHud('');
      return;
    }
  }

  private bust() {
    this.running = false; this.forced = false;
    this.penaltyT = 10;
    try { this.game.wanted.addHeat(15); } catch { /* heat optional */ }
    this.game.hud.toast('RATTED OUT', 'The echo found you - 10s, +15 heat');
    this.game.bus.emit('mission', { kind: 'fail', id: 'underpass-echo' });
    this.setHud('');
    this.clearLoot();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dcx = cam.x - CX, dcz = cam.z - CZ;
    const near = dcx * dcx + dcz * dcz < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = this.running;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.shoutCd > 0) this.shoutCd -= d;
    if (this.penaltyT > 0) this.penaltyT -= d;
    if (this.pulseT < 1.4) {
      this.pulseT += d;
      this.pulse.set(this.pulseX, 0.07, this.pulseZ, 1 + this.pulseT * 14);
      if (this.pulseT >= 1.4) this.pulse.setVisible(false);
    }
    // 1 Hz: echo arrivals + hour gate
    this.echoAcc += d;
    if (this.echoAcc >= 1) {
      this.echoAcc = 0;
      for (let i = this.echoes.length - 1; i >= 0; i--) {
        if (--this.echoes[i].t <= 0) { const e = this.echoes.splice(i, 1)[0]; this.spawnGuard(e.x, e.z); }
      }
      if (this.running && !this.forced && !this.open()) { this.stop(); this.game.hud.toast('ECHO CLOSED', 'Open 18:00-23:00'); }
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const dpTent = (p.x - PX) * (p.x - PX) + (p.z - PZ) * (p.z - PZ);
    const dpAnchor = (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ);
    if (onFoot && dpAnchor < 30 * 30) this.game.frameBlips.push(this.blip);
    // offers
    if (onFoot && this.penaltyT <= 0) {
      if (!this.running && this.open() && dpTent < 36) {
        (this.game as any).interact?.offer({ id: 'underpass-echo-shout', x: PX, y: 1, z: PZ, r: 6, priority: 3,
          label: 'Shout an echo - pull loot, beat the guards', act: () => this.start() });
      } else if (this.running && dpAnchor < 18 * 18 && this.loot.length === 0 && this.echoes.length === 0 && !this.guards.some((g) => !g.checked)) {
        (this.game as any).interact?.offer({ id: 'underpass-echo-shout', x: p.x, y: 1, z: p.z, r: 3, priority: 4,
          label: `Shout echo ${this.got + 1}/${NEED}`, act: () => this.shout() });
      }
      if (this.running) {
        for (const l of this.loot) {
          if (!l.done && (l.x - p.x) * (l.x - p.x) + (l.z - p.z) * (l.z - p.z) < 6.25) {
            (this.game as any).interact?.offer({ id: 'underpass-echo-grab', x: l.x, y: 1, z: l.z, r: 3, priority: 5,
              label: `Grab echo loot ${this.got + 1}/${NEED}`, act: () => this.grab(l) });
            break;
          }
        }
      }
    }
    const last = this.echoes[this.echoes.length - 1], comes = this.guards.find((g) => !g.checked), hot = !!last || !!comes;
    const hx = last ? last.x : comes ? comes.echoX : 0, hz = last ? last.z : comes ? comes.echoZ : 0;
    this.danger.setVisible(this.running && hot);
    if (hot) this.danger.set(hx, 0.08, hz, CATCH_R);
    if (this.running) {
      this.runT -= d;
      const inIt = hot && Math.hypot(p.x - hx, p.z - hz) < CATCH_R;
      this.setHud(`ECHO ${this.got}/${NEED} - ${Math.ceil(this.runT)}s - ${inIt ? 'GET OUT OF THE RED CIRCLE, a guard is coming' : this.loot.length ? 'wait for the loot and grab it' : hot ? 'stay out of the red circle' : 'shout again'}`);
      if (this.runT <= 0) { this.game.hud.toast('TOO SLOW', `${this.got} of ${NEED} echoes`); this.game.bus.emit('mission', { kind: 'fail', id: 'underpass-echo' }); this.running = false; this.forced = false; this.clearLoot(); this.setHud(''); }
    }
    if (dpTent < 100 && !this.running && this.penaltyT <= 0) this.setHud(this.open() ? 'ECHO - shout to pull loot, beat the echo' : 'ECHO opens 18:00');
    else if (!this.running) this.setHud('');
    if (cam.x * cam.x + cam.z * cam.z > 0 && dcx * dcx + dcz * dcz > 120 * 120) return;
    this.stepPeds(d);
  }

  private stepPeds(d: number) {
    const p = this.game.player.position;
    for (let i = this.loot.length - 1; i >= 0; i--) {
      const l = this.loot[i];
      if (l.done) { this.loot.splice(i, 1); continue; }
      const dx = p.x - l.x, dz = p.z - l.z, dist = Math.hypot(dx, dz);
      if (dist > 2.2 && this.running) {
        l.yaw = Math.atan2(dx, dz);
        l.x += Math.sin(l.yaw) * LOOT_SPEED * d; l.z += Math.cos(l.yaw) * LOOT_SPEED * d;
        l.x = THREE.MathUtils.clamp(l.x, 90, 102); l.z = THREE.MathUtils.clamp(l.z, CZ - 17, CZ + 17);
        if (Math.abs(l.x - p.x) > 0.01 || Math.abs(l.z - p.z) > 0.01) l.model.locomote(LOOT_SPEED);
      } else {
        l.model.play('idle', 0.2);
      }
      l.model.object.position.set(l.x, 0, l.z);
      l.model.object.rotation.y = l.yaw;
      l.model.update(d);
    }
    this.orbs.count = this.loot.length;
    for (let i = 0; i < this.loot.length; i++) {
      const l = this.loot[i];
      _m.makeTranslation(l.x, 1.9, l.z);
      this.orbs.setMatrixAt(i, _m);
      this.orbs.setColorAt(i, _c.setHex(0x7df9ff));
    }
    for (let i = this.guards.length - 1; i >= 0; i--) {
      const g = this.guards[i];
      if (g.phase === 'go') {
        const dx = g.tx - g.x, dz = g.tz - g.z, dist = Math.hypot(dx, dz);
        if (dist < 1.2) {
          g.phase = 'look'; g.t = 3;
          if (!g.checked) {
            g.checked = true;
            const pd = Math.hypot(p.x - g.echoX, p.z - g.echoZ);
            if (this.running && pd < CATCH_R) this.bust();
          }
          g.model.play('idle', 0.2);
        } else {
          g.yaw = Math.atan2(dx, dz);
          g.x += Math.sin(g.yaw) * GUARD_SPEED * d; g.z += Math.cos(g.yaw) * GUARD_SPEED * d;
          g.model.locomote(GUARD_SPEED);
        }
      } else if (g.phase === 'look') {
        g.t -= d; g.yaw += d * 1.4;
        if (g.t <= 0) { g.phase = 'leave'; g.model.locomote(GUARD_SPEED); }
      } else {
        const dx = 105 - g.x, dz = CZ - g.z, dist = Math.hypot(dx, dz);
        if (dist < 2) { this.group.remove(g.model.object); this.guards.splice(i, 1); continue; }
        g.yaw = Math.atan2(dx, dz);
        g.x += Math.sin(g.yaw) * GUARD_SPEED * d; g.z += Math.cos(g.yaw) * GUARD_SPEED * d;
      }
      g.model.object.position.set(g.x, 0, g.z);
      g.model.object.rotation.y = g.yaw;
      g.model.update(d);
    }
  }

  debug() {
    return { active: this.running || this.busy(), visible: this.group.visible, got: this.got, shouts: this.shouts, loot: this.loot.length, guards: this.guards.length, echoes: this.echoes.length, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    for (const l of this.loot) this.group.remove(l.model.object);
    this.loot.length = 0;
    for (const g of this.guards) this.group.remove(g.model.object);
    this.guards.length = 0;
    this.echoes.length = 0;
    this.orbs.dispose();
    this.ring.remove(); this.pulse.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !((m.geometry as any).userData?.shared)) m.geometry.dispose(); });
    delete (this.game as any).underpassEchoShout;
  }
}
