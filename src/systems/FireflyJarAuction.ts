// clearing: 48
/**
 * Firefly Jar Auction - dark is where the money is.
 * Light as a trap: fireflies follow your lantern, but a jar only fills in
 * darkness, so lure a swarm to a jar with the light on, then kill it and
 * let the swarm drift into the jar before it scatters. A scattered swarm
 * costs PAY.petty. Flat forest lot at (1151, -1479), open 19:00-23:00, 4 minutes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1151, CZ = -1479, NEAR = 300;
const RUN_TIME = 240;
const JARS: readonly (readonly [number, number])[] = [[-14, -6], [-5, 7], [5, -7], [14, 6]];
const HOMES: readonly (readonly [number, number])[] = [[-20, 10], [20, 12], [-18, -12], [18, -14]];
const STALL = { x: 12, z: -18 };
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

interface Swarm { x: number; z: number; y: number; phase: number; darkT: number; lured: boolean; filling: boolean; }

export class FireflyJarAuction implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private lantern = new THREE.Group();
  private lanternCore: THREE.Mesh | null = null;
  private coreMat = mats.unique({ color: 0x2a2a12, emissive: 0xd8ff4d, emissiveIntensity: 0.4, roughness: 0.4 });
  private jars!: InstBatch;
  private fills!: InstBatch;
  private swarms!: InstBatch;
  private rings: InstHandle[] = [];
  private glow: InstHandle | null = null;
  private beam: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 42.9;
  private active = false;
  private timeLeft = RUN_TIME;
  private lanternOn = true;
  private fill = [0, 0, 0, 0];
  private done = [false, false, false, false];
  private scatters = 0;
  private swarm: Swarm[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#d8ff4d', size: 8 };

  constructor(private game: Game) {
    (game as any).fireflyJarAuction = this;
    this.group.name = 'firefly-jar-auction';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.group.position.set(CX, this.gy, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    this.lantern.position.set(STALL.x, 1.05, STALL.z);
    this.group.add(this.lantern);
    this.jars = inst.batch('sphere', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.38, 0.48, 0.38) });
    this.fills = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.3, 0.3, 0.3) });
    this.swarms = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.4, 0.55) });
    for (let i = 0; i < 4; i++) {
      this.swarm.push({ x: HOMES[i][0], z: HOMES[i][1], y: 1.3, phase: i * 1.7, darkT: 0, lured: false, filling: false });
      this.poseJar(i);
      this.rings.push(inst.add('ring', { x: CX + JARS[i][0], y: this.gy + 0.08, z: CZ + JARS[i][1], scale: 1.4, color: 0xd8ff4d, owner: this.group }));
      this.poseSwarm(i);
    }
    this.glow = inst.add('orb', { x: CX + STALL.x, y: this.gy + 1.6, z: CZ + STALL.z, scale: 1.1, color: 0xd8ff4d, owner: this.group });
    this.beam = inst.add('beam', { x: CX + STALL.x, y: this.gy + 0.3, z: CZ + STALL.z, sx: 3, sy: 4, sz: 3, color: 0xd8ff4d, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#e8ffb0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'fireflies', name: 'FIREFLY JARS', glyph: 'F', bg: '#3f6b1f',
      rows: () => [
        { t: 'Firefly Jar Auction', s: this.active ? `${this.doneCount()}/4 jars - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 19:00-23:00 - entry ${PAY.petty} dollars` : 'Closed - opens 19:00', c: '#d8ff4d' },
        { t: 'Lure and catch', s: `${PAY.petty} dollars entry`, act: () => this.tryStart(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 23; }
  busy(): boolean { return this.active; }
  private doneCount(): number { return this.done.filter(Boolean).length; }

  private build() {
    const pad = merged([
      part(new THREE.CylinderGeometry(26, 27, 0.22, 24), 0, 0.11, 0),
      part(new THREE.BoxGeometry(52, 0.14, 3), 0, 0.07, -11),
    ], mats.std({ color: 0x4a5a35, roughness: 1 }));
    if (pad) this.group.add(pad);
    const wood: THREE.BufferGeometry[] = [];
    for (const [jx, jz] of JARS) {
      wood.push(part(new THREE.BoxGeometry(1.6, 0.12, 1.6), jx, 0.22, jz));
      wood.push(part(new THREE.BoxGeometry(0.14, 0.9, 0.14), jx - 0.6, 0.68, jz - 0.6));
      wood.push(part(new THREE.BoxGeometry(0.14, 0.9, 0.14), jx + 0.6, 0.68, jz - 0.6));
      wood.push(part(new THREE.BoxGeometry(0.14, 0.9, 0.14), jx - 0.6, 0.68, jz + 0.6));
      wood.push(part(new THREE.BoxGeometry(0.14, 0.9, 0.14), jx + 0.6, 0.68, jz + 0.6));
      wood.push(part(new THREE.CylinderGeometry(0.42, 0.3, 0.06, 12), jx, 1.16, jz));
    }
    const stands = merged(wood, mats.look('wood')); if (stands) this.group.add(stands);
    const strip = merged([part(new THREE.BoxGeometry(50, 0.05, 0.14), 0, 0.16, -9.4)], mats.basic({ color: 0xd8ff4d }));
    if (strip) this.group.add(strip);
    props.add(this.group, 'stall', { x: STALL.x, z: STALL.z, rotY: Math.PI, text: 'FIREFLY JARS', color: 0x7ac74f });
    props.add(this.group, 'lamp', { x: 18, z: -16 });
    props.add(this.group, 'floodlight', { x: -14, z: -18, rotY: 0.5 });
    props.add(this.group, 'neon', { x: -14, y: 4.2, z: 16, text: 'FIREFLY JARS', color: 0xd8ff4d });
    props.add(this.group, 'crates', { x: 16, z: -12, rotY: 0.3, color: 0x7ac74f });
    props.add(this.group, 'barrels', { x: -16, z: -12, rotY: 0.4, color: 0x7ac74f });
    props.add(this.group, 'cones', { x: 9, z: 10, rotY: 0.2, color: 0xff8a2a });
    props.add(this.group, 'bench', { x: -10, z: -16, rotY: 0.1 });
    // Lantern rig: pole, cage and foot, built once, carried by the player in a run.
    const frame = merged([
      part(new THREE.CylinderGeometry(0.05, 0.06, 1.1, 8), 0, 0.55, 0),
      part(new THREE.CylinderGeometry(0.22, 0.22, 0.06, 8), 0, 0.12, 0),
      part(new THREE.CylinderGeometry(0.2, 0.26, 0.12, 8), 0, 1.18, 0),
      part(new THREE.CylinderGeometry(0.26, 0.2, 0.1, 8), 0, 1.38, 0),
      part(new THREE.BoxGeometry(0.06, 0.34, 0.06), 0, 1.26, 0.22),
      part(new THREE.BoxGeometry(0.06, 0.34, 0.06), 0, 1.26, -0.22),
      part(new THREE.BoxGeometry(0.06, 0.34, 0.06), 0.22, 1.26, 0),
      part(new THREE.BoxGeometry(0.06, 0.34, 0.06), -0.22, 1.26, 0),
    ], mats.std({ color: 0x3a3f35, roughness: 0.6, metalness: 0.6 }));
    if (frame) this.lantern.add(frame);
    this.lanternCore = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 10), this.coreMat);
    this.lanternCore.position.y = 1.28; this.lanternCore.castShadow = false;
    this.lantern.add(this.lanternCore);
  }

  start() { this.tryStart(false); }
  private tryStart(chargeIt: boolean) {
    if (this.active || this.disposed) return;
    if (chargeIt) {
      if (!this.open()) { this.game.hud.toast('FIREFLY JARS CLOSED', 'Opens 19:00 - come back after dark'); return; }
      if (!charge(this.game, PAY.petty, 'firefly jar auction')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    }
    this.active = true; this.timeLeft = RUN_TIME;
    this.lanternOn = true; this.scatters = 0;
    this.fill = [0, 0, 0, 0]; this.done = [false, false, false, false];
    for (let i = 0; i < 4; i++) {
      this.swarm[i].x = HOMES[i][0]; this.swarm[i].z = HOMES[i][1];
      this.swarm[i].darkT = 0; this.swarm[i].lured = false; this.swarm[i].filling = false;
      this.poseJar(i); this.rings[i].setColor(0xd8ff4d); this.rings[i].setVisible(true);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'firefly-jar-auction', text: 'Lure fireflies with the lantern, kill the light to fill jars' });
    this.game.hud.toast('LIGHT ON!', 'Lure a swarm to a jar, then kill the lantern to fill it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _p.set(CX, this.gy + 2, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.lanternOn = false;
    this.setHud('');
  }

  private toggleLantern() {
    if (!this.active) return;
    this.lanternOn = !this.lanternOn;
    if (this.lanternOn) {
      for (const s of this.swarm) { s.darkT = 0; s.filling = false; }
    } else {
      const p = this.game.player.position;
      for (const s of this.swarm) s.lured = (s.x + CX - p.x) ** 2 + (s.z + CZ - p.z) ** 2 < 36;
    }
    (this.game as any).audio?.play(this.lanternOn ? '/assets/audio/kenney-interface-sounds/bong_001.ogg' : '/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.4, position: _p.set(CX, this.gy + 2, CZ) });
  }

  private poseJar(i: number) {
    _m.compose(_p.set(JARS[i][0], 1.42, JARS[i][1]), _q.identity(), _s.set(1, 1, 1));
    this.jars.setMatrixAt(i, _m);
    this.jars.setColorAt(i, _col.setHex(this.done[i] ? 0x3cdc5a : this.fill[i] > 0 ? 0xe0a32e : 0x9fb8a8));
    const f = this.fill[i];
    _m.compose(_p.set(JARS[i][0], 1.3 + f * 0.24, JARS[i][1]), _q.identity(), _s.set(0.6 + f * 0.5, Math.max(0.05, f), 0.6 + f * 0.5));
    this.fills.setMatrixAt(i, _m);
    this.fills.setColorAt(i, _col.setHex(0xd8ff4d));
    this.fills.handles[i].setVisible(f > 0.02);
  }

  private poseSwarm(i: number) {
    const s = this.swarm[i];
    _m.compose(_p.set(s.x, s.y, s.z), _q.identity(), _s.set(1, 1, 1));
    this.swarms.setMatrixAt(i, _m);
    this.swarms.setColorAt(i, _col.setHex(s.filling ? 0xffffff : s.lured && this.lanternOn ? 0xd8ff4d : 0x7fa83a));
  }

  private fillJar(i: number, d: number) {
    if (this.done[i]) return;
    this.fill[i] = Math.min(1, this.fill[i] + d * 0.45);
    this.poseJar(i);
    if (this.fill[i] >= 1) {
      this.done[i] = true;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'firefly jar filled' });
      this.game.hud.toast(`JAR ${i + 1} FILLED!`, `+${PAY.petty} dollars - ${this.doneCount()}/4 jars`);
      this.rings[i].setColor(0x3cdc5a);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(CX + JARS[i][0], this.gy + 2, CZ + JARS[i][1]) });
      if (this.doneCount() >= 4) this.finish(true);
    }
  }

  private scatter(i: number) {
    const s = this.swarm[i];
    s.x = HOMES[i][0]; s.z = HOMES[i][1]; s.darkT = 0; s.lured = false; s.filling = false;
    this.scatters++;
    const lost = takeUpTo(this.game, PAY.petty, 'firefly swarm scattered');
    this.game.hud.toast('SWARM SCATTERED!', lost > 0 ? `-${lost} dollars - it got away` : 'It got away in the dark');
    this.poseSwarm(i);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5, position: _p.set(CX + s.x, this.gy + 2, CZ + s.z) });
  }

  private finish(won: boolean) {
    if (!this.active) return;
    this.active = false; this.lanternOn = false;
    if (won) {
      const bonus = this.scatters === 0 ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: bonus, reason: 'firefly jar auction complete' });
      this.game.hud.toast(this.scatters === 0 ? 'FLAWLESS NIGHT!' : 'AUCTION SOLD!', `4 jars - +${bonus} dollars${this.scatters === 0 ? ' - no scatters!' : ''}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'firefly-jar-auction' });
    } else {
      this.game.hud.toast('NIGHT OVER', `${this.doneCount()}/4 jars - ${this.scatters} scatters`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'firefly-jar-auction' });
    }
    this.setHud('');
  }

  private stepSwarms(d: number) {
    const p = this.game.player.position;
    for (let i = 0; i < 4; i++) {
      const s = this.swarm[i];
      s.phase += d;
      const homeD2 = (s.x - HOMES[i][0]) ** 2 + (s.z - HOMES[i][1]) ** 2;
      if (this.lanternOn) {
        const dx = p.x - CX - s.x, dz = p.z - CZ - s.z, dist = Math.hypot(dx, dz);
        if (dist < 17 && dist > 1.4) {
          const sp = 3.4 * d;
          s.x += (dx / dist) * sp; s.z += (dz / dist) * sp;
        } else if (homeD2 > 25) {
          s.x += Math.sin(s.phase * 0.6 + i) * d * 1.2; s.z += Math.cos(s.phase * 0.45 + i * 2) * d * 1.2;
        }
        s.y = 1.3 + Math.sin(s.phase * 2.1) * 0.25;
        this.rings[i].setVisible(dist < 17);
      } else {
        let best = -1, bestD2 = 64;
        for (let j = 0; j < 4; j++) {
          if (this.done[j]) continue;
          const d2 = (s.x - JARS[j][0]) ** 2 + (s.z - JARS[j][1]) ** 2;
          if (d2 < bestD2) { bestD2 = d2; best = j; }
        }
        if (best >= 0) {
          const dx = JARS[best][0] - s.x, dz = JARS[best][1] - s.z, dist = Math.hypot(dx, dz);
          if (dist < 1.4) { s.filling = true; this.fillJar(best, d); }
          else {
            s.filling = false;
            const sp = 3.0 * d;
            s.x += (dx / dist) * sp; s.z += (dz / dist) * sp;
          }
        } else {
          s.filling = false;
          s.x += Math.sin(s.phase * 0.5 + i * 2) * d * 0.8; s.z += Math.cos(s.phase * 0.4 + i) * d * 0.8;
          if (s.lured) { s.darkT += d; if (s.darkT > 2.5) { this.scatter(i); continue; } }
        }
        s.y = 1.25 + Math.sin(s.phase * 1.8) * 0.2;
        this.rings[i].setVisible(false);
      }
      this.poseSwarm(i);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    // Lantern rig: carried while running, parked at the stall when idle.
    if (this.active && !this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      this.lantern.position.set(p.x - CX, 1.05, p.z - CZ);
    } else if (!this.active) this.lantern.position.set(STALL.x, 1.05, STALL.z);
    const lit = this.active ? this.lanternOn : true;
    this.coreMat.emissiveIntensity = lit ? 2.0 + Math.sin(this.game.time * 7) * 0.35 : 0.25;
    const lx = this.lantern.position.x, lz = this.lantern.position.z;
    if (this.glow) { this.glow.set(CX + lx, this.gy + 1.85, CZ + lz, lit ? 1.1 : 0.4); this.glow.setVisible(true); }
    if (this.beam) { this.beam.set(CX + lx, this.gy + 0.3, CZ + lz, 1); this.beam.setVisible(lit && this.active); }
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(this.doneCount() >= 4); }
      else this.stepSwarms(d);
    } else {
      for (let i = 0; i < 4; i++) {
        const s = this.swarm[i]; s.phase += d;
        s.x += Math.sin(s.phase * 0.55 + i * 1.7) * d * 1.4; s.z += Math.cos(s.phase * 0.42 + i) * d * 1.4;
        const hd2 = (s.x - HOMES[i][0]) ** 2 + (s.z - HOMES[i][1]) ** 2;
        if (hd2 > 36) { s.x += (HOMES[i][0] - s.x) * d * 0.5; s.z += (HOMES[i][1] - s.z) * d * 0.5; }
        s.y = 1.3 + Math.sin(s.phase * 2.0) * 0.25;
        this.poseSwarm(i);
      }
    }
    if (!this.game.dead && !this.game.player.vehicle) {
      const p = this.game.player.position;
      const inter = (this.game as any).interact;
      if (!this.active) {
        if (this.open() && (p.x - (CX + STALL.x)) ** 2 + (p.z - (CZ + STALL.z)) ** 2 < 42) {
          inter?.offer({
            id: 'firefly-jar-start', x: CX + STALL.x, y: this.gy + 1, z: CZ + STALL.z, r: 6.5, priority: 3,
            label: `Catch fireflies - ${PAY.petty} dollars entry`,
            act: () => this.tryStart(true),
          });
        }
      } else {
        inter?.offer({
          id: 'firefly-lantern', x: p.x, y: p.y + 1, z: p.z, r: 2.5, priority: 6,
          label: this.lanternOn ? 'Kill the lantern - fill a jar' : 'Light the lantern - lure a swarm',
          act: () => this.toggleLantern(),
        });
      }
    }
    if (this.open() || this.active) this.game.frameBlips.push(this.blip);
    if (this.active) {
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      const anyFilling = this.swarm.some((s) => s.filling);
      this.setHud(`JARS ${this.doneCount()}/4 - ${this.lanternOn ? 'LIGHT ON' : anyFilling ? 'DARK: JAR FILLING' : 'DARK'} - ${clock} left`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, jars: this.doneCount(), scatters: this.scatters, lanternOn: this.lanternOn, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open(), fill: [...this.fill] };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.jars?.dispose(); this.fills?.dispose(); this.swarms?.dispose();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.glow?.remove(); this.glow = null;
    this.beam?.remove(); this.beam = null;
    this.coreMat.dispose();
    this.lanternCore?.geometry.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !(m.geometry.userData as any).shared) m.geometry.dispose(); });
    delete (this.game as any).fireflyJarAuction;
  }
}
