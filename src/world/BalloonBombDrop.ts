/**
 * S1067 Balloon Bomb Drop - drop the crate, keep the balloon.
 * Own merged balloon (BalloonRides lives at 246,369 and the Balloons
 * festival at 700+,-900..-200, so neither can be borrowed here) parked at
 * (68,-424) in the park, 10:00-16:00. No landing pad: the balloon
 * bobs on the grass all day as a skyline landmark; the basket is the start. Hold at the basket: climb to 35 m, then hold 0.4 s
 * to drop each of 4 crates in ring order. Steer with WASD (camera-relative,
 * 4.5 m/s, beating the 4 m/s wind); the white ring shows where a crate
 * dropped now would land, so bring it into the yellow ring. Crates inherit
 * the wind. <=4 m pays PAY.petty, <=2 m pays double, a miss
 * costs 10 s, wanted drops pay +25%, at least 3 of 4 in the rings pays PAY.big.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = 68, CZ = -424; // park grass, off street x 82
const OPEN_H = 10, CLOSE_H = 16;
const ALT = 35, DURATION = 240, CLIMB_S = 6, HOLD_S = 0.4, STEER = 4.5;
const FAR = 500, ARENA_R = 110, BOARD_R = 4.5;
const RINGS: readonly (readonly [number, number])[] = [
  [30, -330], [128, -405], [42, -412], [132, -330],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}

export class BalloonBombDrop implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group(); // static launch pad
  private air = new THREE.Group();    // moving balloon + falling crates
  private balloon!: THREE.Mesh;
  private crates: THREE.Mesh[] = [];
  private ringHandles: InstHandle[] = [];
  private beam!: InstHandle;
  private aimRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geos: THREE.BufferGeometry[] = [];
  private state: 'idle' | 'climb' | 'fly' = 'idle';
  private bx = CX;
  private by = 0;
  private bz = CZ;
  private launchY = 0;
  private ringY: number[] = [];
  private stateT = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private idx = 0;
  private hits = 0;
  private cooldown = 0;
  private runs = 0;
  private windAngle = 0.7;
  private fall: { mesh: THREE.Mesh; vx: number; vy: number; vz: number; ring: number } | null = null;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).balloonBombDrop = this;
    this.group.name = 'balloon-bomb-drop';
    this.air.name = 'balloon-bomb-drop-air';
    this.air.frustumCulled = false;
    this.launchY = this.ground(CX, CZ);
    this.ringY = RINGS.map(([x, z]) => this.ground(x, z));
    this.by = this.launchY;
    this.buildBalloon();
    this.buildCrates();
    for (let i = 0; i < RINGS.length; i++) {
      this.ringHandles.push(inst.add('ring', {
        x: RINGS[i][0], y: this.ringY[i] + 0.06, z: RINGS[i][1], scale: 4.5, color: 0xffd23f,
        owner: this.group, visible: false,
      }));
    }
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, sy: ALT, color: 0xffd23f, owner: this.group, visible: false });
    this.aimRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.6, color: 0xffffff, owner: this.group, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.air);
    game.bus.on('playerDied', () => { if (!this.disposed && this.state !== 'idle') this.finish(false, 'Run over'); });
  }

  busy(): boolean { return this.state !== 'idle'; }

  stop() { if (this.state !== 'idle') this.finish(false, 'Run stopped'); }

  debug() {
    return {
      active: this.state !== 'idle', visible: this.air.visible, state: this.state,
      crate: this.idx, hits: this.hits, timeLeft: this.state === 'idle' ? 0 : Math.ceil(this.timeLeft),
      wind: this.windSpeed(), open: this.hoursOpen(), runs: this.runs,
      x: +this.bx.toFixed(1), y: +this.by.toFixed(1), z: +this.bz.toFixed(1),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }
  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private wanted() { try { return (this.game.wanted?.level ?? 0) > 0; } catch { return false; } }
  private windSpeed() { return Math.min(4, 1.5 + 0.5 * Math.floor(this.elapsed / 60)); }

  private buildBalloon() {
    const parts: THREE.BufferGeometry[] = [];
    const env = new THREE.SphereGeometry(3.4, 20, 14).toNonIndexed();
    const ep = env.attributes.position as THREE.BufferAttribute;
    const col = new Float32Array(ep.count * 3);
    for (let i = 0; i < ep.count; i++) {
      let px = ep.getX(i), py = ep.getY(i), pz = ep.getZ(i);
      if (py > 1.2) { const f = 1 - 0.35 * Math.pow((py - 1.2) / 2.2, 2); px *= f; pz *= f; }
      else if (py < -2) { const f = 1 - 0.18 * ((-py - 2) / 1.4); px *= f; pz *= f; }
      ep.setXYZ(i, px * 0.92, py + 5.4, pz * 0.92);
      const sector = Math.floor((((Math.atan2(px, pz) + Math.PI) / (Math.PI * 2)) * 8) % 8);
      const v = sector % 2 === 0 ? 1 : 0.42;
      col[i * 3] = v; col[i * 3 + 1] = v; col[i * 3 + 2] = v;
    }
    env.setAttribute('color', new THREE.BufferAttribute(col, 3));
    env.deleteAttribute('uv'); env.computeVertexNormals();
    parts.push(env);
    const add = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) =>
      parts.push(tint(flat(g.translate(x, y, z)), hex));
    add(new THREE.BoxGeometry(1.3, 0.7, 1.3), 0x8a5a2e, 0, 0.35, 0);   // basket
    add(new THREE.BoxGeometry(1.5, 0.12, 1.5), 0x5a3a1e, 0, 0.72, 0);
    add(new THREE.CylinderGeometry(0.24, 0.3, 0.3, 8), 0x2b2f36, 0, 0.9, 0); // burner
    add(new THREE.BoxGeometry(0.7, 0.7, 0.7), 0xd8a020, 0.45, 0.35, 0.45);    // ready crate
    for (const sx of [-0.6, 0.6]) for (const sz of [-0.6, 0.6]) {
      const rope = new THREE.CylinderGeometry(0.04, 0.04, 1.7, 5);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(-sx * 0.2, 1, -sz * 0.2).normalize());
      rope.applyQuaternion(q); rope.translate(sx, 1.55, sz);
      parts.push(tint(flat(rope), 0x3a322a));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    this.balloon = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.05 }));
    this.balloon.name = 'balloon-bomb-drop-balloon';
    this.balloon.castShadow = false; this.balloon.frustumCulled = false;
    this.air.add(this.balloon);
  }

  private buildCrates() {
    const geo = new THREE.BoxGeometry(0.85, 0.85, 0.85);
    this.geos.push(geo);
    const mat = mats.std({ color: 0xd8a020, roughness: 0.55, metalness: 0.35, emissive: 0x664400, emissiveIntensity: 0.5 });
    for (let i = 0; i < 4; i++) {
      const m = new THREE.Mesh(geo, mat);
      m.name = 'balloon-bomb-drop-crate'; m.castShadow = false; m.visible = false;
      this.air.add(m);
      this.crates.push(m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private otherBalloonBusy(): boolean {
    try { return (this.game as any).balloonRides?.debug?.().active === true; } catch { return false; }
  }

  private start() {
    if (this.state !== 'idle' || this.cooldown > 0 || !this.hoursOpen()) return;
    if (this.otherBalloonBusy()) { this.game.hud.toast('BALLOON RIDES BUSY', 'Wait for the other balloon to land'); return; }
    this.state = 'climb'; this.stateT = 0; this.elapsed = 0; this.timeLeft = DURATION;
    this.idx = 0; this.hits = 0; this.windAngle = 0.7; this.fall = null;
    this.bx = CX; this.bz = CZ; this.by = this.launchY;
    this.crates.forEach((m) => { m.visible = false; });
    this.game.player.frozen = true; this.game.player.velocity.set(0, 0, 0);
    this.game.bus.emit('crime', { kind: 'balloon-bomb-drop', heat: 30, position: this.game.player.position.clone() });
    try { this.game.wanted?.addHeat?.(15); } catch { /* optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'balloon-bomb-drop', text: 'Drop 4 crates into the rings from 35 m' });
    this.game.hud.toast('BALLOON BOMB DROP', `Climbing to ${ALT} m - 4 rings, ${DURATION} s, wind ${this.windSpeed()} m/s`);
  }

  private dropCrate() {
    if (this.state !== 'fly' || this.fall || this.idx >= RINGS.length) return;
    const mesh = this.crates[this.idx];
    mesh.visible = true;
    mesh.position.set(this.bx, this.by + 0.4, this.bz);
    const ws = this.windSpeed();
    this.fall = { mesh, vx: Math.cos(this.windAngle) * ws, vy: 0, vz: Math.sin(this.windAngle) * ws, ring: this.idx };
    this.game.shake += 0.004;
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
  }

  private landCrate(dt: number) {
    const f = this.fall; if (!f) return;
    f.vy -= 9.8 * dt;
    f.mesh.position.x += f.vx * dt;
    f.mesh.position.y += f.vy * dt;
    f.mesh.position.z += f.vz * dt;
    f.mesh.rotation.x += dt * 0.4;
    const gy = this.ground(f.mesh.position.x, f.mesh.position.z);
    if (f.mesh.position.y > gy + 0.45) return;
    f.mesh.position.y = gy + 0.45;
    f.mesh.rotation.set(0, 0, 0);
    this.fall = null;
    const [rx, rz] = RINGS[f.ring];
    const d = Math.hypot(f.mesh.position.x - rx, f.mesh.position.z - rz);
    const wanted = this.wanted();
    const mult = wanted ? 1.25 : 1;
    let pay = 0;
    if (d <= 2) { pay = Math.round(PAY.petty * 2 * mult); this.hits++; }
    else if (d <= 4) { pay = Math.round(PAY.petty * mult); this.hits++; }
    if (pay > 0) {
      this.game.bus.emit('cash', { amount: pay, reason: 'balloon crate drop' });
      this.game.hud.toast(d <= 2 ? 'BULLSEYE!' : `CRATE ${f.ring + 1} LANDED`, `${d.toFixed(1)} m - +${pay} dollars${wanted ? ' (wanted +25%)' : ''}`);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('CRATE MISSED', `${d.toFixed(1)} m from the ring - -10 s`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
    this.idx++;
    if (this.idx >= RINGS.length) this.hits >= 3 ? this.finish(true, 'All 4 crates away') : this.finish(false, `${this.hits} of 4 in the rings`);
  }

  private finish(ok: boolean, why: string) {
    if (this.state === 'idle') return;
    this.state = 'idle'; this.fall = null;
    this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.bx = CX; this.bz = CZ; this.by = this.launchY;
    this.ringHandles.forEach((h) => h.setVisible(false));
    this.aimRing.setVisible(false);
    this.beam.setVisible(false);
    try { this.game.player.teleport(new THREE.Vector3(CX, this.launchY + 0.1, CZ + 2)); } catch { /* gone */ }
    if (ok) {
      this.runs++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'balloon bomb drop complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'balloon-bomb-drop' });
      this.game.hud.toast('BALLOON BOMB DROP COMPLETE', `All 4 crates dropped - bonus +${PAY.big} dollars, balloon kept`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'balloon-bomb-drop' });
      this.game.hud.toast('DROP RUN OVER', why || 'Out of time');
    }
    this.cooldown = 15;
    this.setHud('');
  }

  private updateClimb(dt: number) {
    this.stateT += dt;
    const t = Math.min(1, this.stateT / CLIMB_S);
    const e = t * t * (3 - 2 * t);
    this.by = this.launchY + e * ALT;
    this.gluePlayer();
    this.syncBalloon();
    if (t >= 1) { this.state = 'fly'; this.stateT = 0; this.game.hud.toast('AT 35 M', 'Hold to drop crate 1 - drift upwind of the ring'); }
  }

  private gluePlayer() {
    try {
      this.game.player.teleport(new THREE.Vector3(this.bx, this.by, this.bz));
      if (this.idx < RINGS.length) this.game.player.facing = Math.atan2(RINGS[this.idx][0] - this.bx, RINGS[this.idx][1] - this.bz);
    } catch { /* player gone */ }
  }

  private syncBalloon() {
    this.balloon.position.set(this.bx, this.by, this.bz);
    const t = this.game.time;
    this.balloon.rotation.set(Math.sin(t * 1.1) * 0.03, Math.atan2(this.bx - CX, this.bz - CZ), Math.cos(t * 0.9) * 0.03);
  }

  private updateFly(dt: number) {
    this.elapsed += dt; this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - balloon lands'); return; }
    this.windAngle += Math.sin(this.game.time * 0.05) * 0.0015 + 0.02 * dt;
    const ws = this.windSpeed();
    const wvx = Math.cos(this.windAngle) * ws, wvz = Math.sin(this.windAngle) * ws;
    let wx = wvx, wz = wvz;
    // steer camera-relative: D/A strafe, W/S forward/back, 4.5 m/s beats the wind
    const ax = this.game.input.axis('KeyA', 'KeyD'), az = this.game.input.axis('KeyW', 'KeyS');
    if (ax !== 0 || az !== 0) {
      const cy = this.game.camYaw;
      wx += (Math.cos(cy) * ax + Math.sin(cy) * az) * STEER;
      wz += (-Math.sin(cy) * ax + Math.cos(cy) * az) * STEER;
    }
    const dx = this.bx - CX, dz = this.bz - CZ, dist = Math.hypot(dx, dz);
    if (dist > ARENA_R - 12) { // soft leash: wind veers back toward the arena
      const back = Math.min(2, (dist - (ARENA_R - 12)) * 0.08);
      wx += (-dx / (dist || 1)) * back; wz += (-dz / (dist || 1)) * back;
    }
    this.bx += wx * dt; this.bz += wz * dt;
    if (this.fall) this.landCrate(dt);
    this.gluePlayer();
    this.syncBalloon();
    if (this.idx < RINGS.length) {
      const [rx, rz] = RINGS[this.idx];
      this.ringHandles.forEach((h, i) => h.setVisible(i === this.idx));
      const pulse = 4.5 + Math.sin(this.game.time * 4) * 0.4;
      this.ringHandles[this.idx].set(rx, this.ringY[this.idx] + 0.06, rz, pulse);
      this.ringHandles[this.idx].setColor(this.fall ? 0xff5a2a : 0xffd23f);
      this.beam.setVisible(true);
      this.beam.set(rx, this.ringY[this.idx], rz, 1, ALT);
      this.blip.x = rx; this.blip.z = rz;
      this.game.frameBlips.push(this.blip);
      if (this.fall) this.aimRing.setVisible(false);
      else {
        const t = Math.sqrt(2 * Math.max(0, this.by - this.ground(this.bx, this.bz)) / 9.8);
        this.aimRing.setVisible(true);
        this.aimRing.set(this.bx + wvx * t, this.ground(this.bx + wvx * t, this.bz + wvz * t) + 0.06, this.bz + wvz * t, 1.6);
      }
      this.setHud(`CRATE ${Math.min(4, this.idx + 1)}/4 - ${Math.ceil(this.timeLeft)}s - bring the white ring into the yellow one, then drop`);
      if (!this.fall) {
        (this.game as any).interact?.offer({
          id: 'balloon-bomb-drop-drop', x: this.bx, y: this.by, z: this.bz, r: 6, priority: 9, hold: HOLD_S,
          label: `Hold to drop crate ${this.idx + 1}/4 - upwind is safe`,
          act: () => this.dropCrate(),
        });
      }
    } else { this.aimRing.setVisible(false); this.setHud(''); }
  }

  private updateIdle() {
    const open = this.hoursOpen();
    const t = this.game.time;
    this.bx = CX + Math.sin(t * 0.3) * 0.6;
    this.bz = CZ + Math.cos(t * 0.24) * 0.6;
    this.by = this.launchY + Math.sin(t * 0.8) * 0.15;
    this.balloon.position.set(this.bx, this.by, this.bz);
    this.balloon.rotation.set(0, Math.sin(t * 0.2) * 0.1, 0);
    this.setHud(open
      ? (this.cooldown > 0 ? `BALLOON BOMB DROP - balloon refuelling (${Math.ceil(this.cooldown)}s)` : `BALLOON BOMB DROP - board the basket, 4 crates from ${ALT} m, ${PAY.big} dollars`)
      : `BALLOON BOMB DROP ${OPEN_H}:00-${CLOSE_H}:00`);
    if (open && this.cooldown <= 0 && this.game.frameBlips.length < 200) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!open || this.cooldown > 0 || this.game.player.vehicle || this.game.dead) return;
    if (Math.hypot(p.x - CX, p.z - CZ) < BOARD_R) {
      (this.game as any).interact?.offer({
        id: 'balloon-bomb-drop-start', x: CX, y: 1, z: CZ, r: BOARD_R, priority: 6,
        label: `Board the balloon - drop 4 crates, bank ${PAY.big} dollars`,
        act: () => this.start(),
      });
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.game.dead && this.state !== 'idle') { this.finish(false, 'Run over'); this.setHud(''); return; }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > FAR;
    if (this.state === 'climb') { this.group.visible = true; this.air.visible = true; this.updateClimb(dt); return; }
    if (this.state === 'fly') { this.group.visible = true; this.air.visible = true; this.updateFly(dt); return; }
    if (camFar) {
      this.group.visible = false; this.air.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true; this.air.visible = true;
    this.updateIdle();
  }

  dispose() {
    this.disposed = true;
    if (this.state !== 'idle') {
      this.state = 'idle'; this.game.player.frozen = false;
      try { this.game.player.teleport(new THREE.Vector3(CX, this.launchY + 0.1, CZ + 2)); } catch { /* gone */ }
    }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.air);
    for (const g of this.geos) g.dispose();
    this.ringHandles.forEach((h) => h.remove());
    this.aimRing.remove();
    this.beam.remove();
    this.hud?.remove();
    delete (this.game as any).balloonBombDrop;
  }
}
