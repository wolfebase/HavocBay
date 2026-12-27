import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 920, CZ = -1028;
const NEAR = 300;
const ROUND_S = 300;
const NEED = 4;
const PENALTY_S = 10;
const PAD_R = 14; // crate beyond this is thrown off / drifted away
const HOVER = 2.1;
const TARGETS = [
  { x: CX + 12, z: CZ },
  { x: CX - 12, z: CZ },
  { x: CX, z: CZ - 10 },
  { x: CX, z: CZ + 10 },
];
const WOODS = [0x9a743d, 0x8a5f30, 0xb0884d, 0x7d5227];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1.15, 1.15, 1.15);
const _c = new THREE.Color();

export class LevitatorLoad implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private groundY = 85;
  private running = false;
  private left = 0;
  private placed = 0;
  private nextTarget = 0;
  private crateX = CX; private crateZ = CZ;
  private crateVx = 0; private crateVz = 0;
  private crateY = 0;
  private falling = 0; private fallVy = 0;
  private tiltX = 0; private tiltZ = 0;
  private tiltAcc = 0;
  private windAng = 0;
  private batch: InstBatch;
  private rings: ReturnType<typeof inst.add>[] = [];
  private beam: ReturnType<typeof inst.add>;
  private padRing: ReturnType<typeof inst.add>;
  private shadow: ReturnType<typeof inst.add>;
  private tiltGroup = new THREE.Group();
  private emitterMat = mats.unique({ color: 0x0a2a33, emissive: 0x35e0ff, emissiveIntensity: 1.2, roughness: 0.4 });
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private parked: unknown = null;
  private geos: THREE.BufferGeometry[] = [];
  private wins = 0;

  constructor(private game: Game) {
    (game as any).levitatorLoad = this;
    this.group.name = 'levitator-load';
    this.game.gfx.scene.add(this.group);
    try { const g = this.game.city.heightAt(CX, CZ); if (Number.isFinite(g)) this.groundY = g; } catch { /* ridge fallback 85 */ }
    this.crateY = this.groundY + HOVER;
    this.build();
    this.batch = inst.batch('box', NEED + 1, { owner: this.group });
    for (let i = 0; i < NEED; i++) {
      this.rings.push(inst.add('ring', { x: TARGETS[i].x, y: this.groundY + 0.06, z: TARGETS[i].z, scale: 1.7, color: 0xffd23f, owner: this.group }));
      this.batch.handles[i].setVisible(false);
    }
    for (let i = 0; i < NEED; i++) this.batch.setColorAt(i, _c.setHex(WOODS[i]));
    this.batch.setColorAt(NEED, _c.setHex(0x35e0ff));
    this.beam = inst.add('beam', { x: CX, y: this.groundY + 0.4, z: CZ, sx: 0.7, sy: HOVER, sz: 0.7, color: 0x35e0ff, owner: this.group });
    this.padRing = inst.add('ring', { x: CX, y: this.groundY + 0.06, z: CZ, scale: 4.2, color: 0x35e0ff, owner: this.group });
    this.shadow = inst.add('shadow', { x: CX, y: this.groundY + 0.04, z: CZ, scale: 1.1, owner: this.group });
    this.writeCrate();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9feaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'levitator', name: 'LIFT', glyph: 'L', bg: '#0e7f9e',
      rows: () => [{ t: 'Levitator Load', s: this.running ? `${this.placed}/${NEED} placed - ${Math.ceil(this.left)}s left` : `09:00-18:00 - place 4 crates, pays ${PAY.job} dollars`, c: '#9feaff' },
        { t: 'Start the lift', s: 'Tilt against the drift', act: () => this.start() }],
    });
    this.spawnVan();
  }

  private build() {
    const gy = this.groundY;
    const platform = new THREE.Mesh(new THREE.BoxGeometry(34, 0.15, 24), mats.std({ color: 0x8b8578, roughness: 0.95 }));
    platform.position.set(CX, gy + 0.075, CZ); platform.receiveShadow = true;
    this.geos.push(platform.geometry);
    this.group.add(platform);
    // levitator frame: base + 4 legs + cross beams, merged into one mesh
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    add(4.6, 0.5, 4.6, CX, gy + 0.4, CZ);
    for (const [lx, lz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]] as const) add(0.35, 1.6, 0.35, CX + lx, gy + 1.5, CZ + lz);
    add(4.6, 0.3, 0.3, CX, gy + 2.4, CZ - 2); add(4.6, 0.3, 0.3, CX, gy + 2.4, CZ + 2);
    add(0.3, 0.3, 4.6, CX - 2, gy + 2.4, CZ); add(0.3, 0.3, 4.6, CX + 2, gy + 2.4, CZ);
    const frame = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (frame) { this.geos.push(frame); const mesh = new THREE.Mesh(frame, mats.std({ color: 0x3a4a55, roughness: 0.5, metalness: 0.7 })); mesh.castShadow = false; this.group.add(mesh); }
    // tilting pad plate (rotates with input)
    this.tiltGroup.position.set(CX, gy + 2.6, CZ);
    const plateGeo = new THREE.BoxGeometry(3.4, 0.22, 3.4); this.geos.push(plateGeo);
    const plate = new THREE.Mesh(plateGeo, mats.std({ color: 0x2f6f8f, roughness: 0.35, metalness: 0.6 }));
    this.tiltGroup.add(plate);
    const rimGeo = new THREE.TorusGeometry(1.55, 0.07, 8, 24); rimGeo.rotateX(Math.PI / 2); this.geos.push(rimGeo);
    this.tiltGroup.add(new THREE.Mesh(rimGeo, this.emitterMat));
    this.group.add(this.tiltGroup);
    // dressing: 12 m off the ridge track, north side open for the show camera
    props.add(this.group, 'gantry', { x: CX - 12, y: gy, z: CZ, rotY: Math.PI / 2, text: 'LIFT YARD', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX, y: gy + 4.2, z: CZ + 10, text: 'LIFT', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 10, y: gy, z: CZ + 10, rotY: 0.5, color: 0x8a6a40 });
    props.add(this.group, 'pallets', { x: CX + 11, y: gy, z: CZ - 9, rotY: -0.3, color: 0x9a7a4a });
    props.add(this.group, 'barrels', { x: CX - 12, y: gy, z: CZ - 8, rotY: 0.2, color: 0x2a6f9e });
    props.add(this.group, 'lamp', { x: CX + 13, y: gy, z: CZ + 8, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 13, y: gy, z: CZ - 9, color: 0xffe0b0 });
  }

  private spawnVan() {
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    try {
      const v = this.game.spawnVehicle('van', new THREE.Vector3(CX, this.groundY + 0.9, CZ + 18), Math.PI / 2, 0x2f8f5b);
      if (v) { if ((v as any).input) (v as any).input.handbrake = true; this.parked = v; }
    } catch { this.parked = null; }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  busy(): boolean { return this.running; }

  start() {
    if (this.disposed || this.running) return;
    this.running = true; this.left = ROUND_S; this.placed = 0; this.nextTarget = 0;
    this.crateX = CX; this.crateZ = CZ; this.crateVx = 0; this.crateVz = 0;
    this.crateY = this.groundY + HOVER; this.falling = 0; this.windAng = Math.random() * Math.PI * 2;
    for (let i = 0; i < NEED; i++) this.batch.handles[i].setVisible(false);
    this.batch.handles[NEED].setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'levitator-load', text: 'Place 4 crates - tilt against the drift' });
    this.game.hud.toast('LEVITATOR LOAD', 'Tilt against the drift - A/D and W/S, or the stick');
  }

  stop(ok = false) {
    if (!this.running) return;
    this.running = false; this.falling = 0;
    if (ok) this.game.bus.emit('mission', { kind: 'pass', id: 'levitator-load' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'levitator-load' });
    this.resetIdle();
    this.setHud('');
  }

  private resetIdle() {
    this.crateX = CX; this.crateZ = CZ; this.crateVx = 0; this.crateVz = 0;
    this.crateY = this.groundY + HOVER; this.tiltX = 0; this.tiltZ = 0;
    this.batch.handles[NEED].setVisible(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private writeCrate() {
    _e.set(0, 0, 0); _q.setFromEuler(_e);
    _m.compose(_p.set(this.crateX, this.crateY, this.crateZ), _q, _s);
    this.batch.setMatrixAt(NEED, _m);
    this.beam.set(this.crateX, this.groundY + 0.4, this.crateZ, 1, 0);
    this.beam.setTRS(this.crateX, this.groundY + 0.4, this.crateZ, 0.7, Math.max(0.2, this.crateY - this.groundY - 0.4), 0.7);
    this.shadow.set(this.crateX, this.groundY + 0.04, this.crateZ, 1.1);
  }

  private placeCrate() {
    const t = TARGETS[this.nextTarget];
    const idx = this.placed;
    _e.set(0, this.nextTarget * 0.4, 0); _q.setFromEuler(_e);
    _m.compose(_p.set(t.x, this.groundY + 0.65, t.z), _q, _s);
    this.batch.setMatrixAt(idx, _m);
    this.batch.handles[idx].setVisible(true);
    this.batch.setColorAt(idx, _c.setHex(0x3cdc5a));
    this.placed++;
    this.game.hud.toast(`CRATE PLACED ${this.placed}/${NEED}`, this.placed >= NEED ? 'All four in!' : 'Next ring - keep it slow');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: t.x, y: this.groundY + 2, z: t.z } });
    if (this.placed >= NEED) {
      this.running = false; this.wins++;
      try { localStorage.setItem('havocbay-levitator-wins', String(this.wins)); } catch { /* private mode */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'levitator-load' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'levitator load' });
      this.game.hud.toast('LEVITATOR CHAMPION', `+${PAY.job} dollars - 4 crates placed`);
      this.setHud(''); return;
    }
    this.nextTarget++;
    this.crateX = CX; this.crateZ = CZ; this.crateVx = 0; this.crateVz = 0;
    this.crateY = this.groundY + HOVER; this.falling = 0;
  }

  private throwCrate(withTilt: boolean) {
    this.left = Math.max(0, this.left - PENALTY_S);
    this.falling = 0.8; this.fallVy = 0;
    this.game.hud.toast(withTilt ? 'THROWN OFF THE PAD!' : 'DRIFT MISS!', `Minus ${PENALTY_S} seconds - back to the pad`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: { x: this.crateX, y: this.groundY + 1, z: this.crateZ } });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.running && (this.game.player.vehicle || this.game.dead)) this.stop(false);
    if (this.running) this.game.frameBlips.push(this.blip);
    else if (this.open()) this.game.frameBlips.push(this.blip);
    // one offer at the pad
    if (onFoot && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'levitator-load', x: CX, y: this.groundY + 3, z: CZ, r: 7, priority: 3,
        label: this.running ? `Stop the lift - ${this.placed}/${NEED} placed` : `Run the levitator - 4 crates pay ${PAY.job} dollars`,
        act: () => { if (this.running) this.stop(false); else this.start(); },
      });
    }
    // idle attract: crate hovers over the pad
    if (!this.running && this.falling <= 0) {
      this.crateY = this.groundY + HOVER + Math.sin(this.game.time * 1.6) * 0.08;
      this.crateX = CX; this.crateZ = CZ;
      this.tiltGroup.rotation.x = Math.sin(this.game.time * 0.7) * 0.03;
      this.tiltGroup.rotation.z = Math.cos(this.game.time * 0.6) * 0.03;
      this.emitterMat.emissiveIntensity = 1 + Math.sin(this.game.time * 3) * 0.3;
      this.writeCrate();
    }
    if (!this.running) { this.setHud(''); return; }
    // 10 Hz tilt sampling, only in a load
    this.tiltAcc += d;
    if (this.tiltAcc >= 0.1) {
      this.tiltAcc = 0;
      const tx = this.game.input.axis('KeyA', 'KeyD');
      const tz = -this.game.input.axis('KeyS', 'KeyW');
      this.tiltX += (tx - this.tiltX) * 0.6;
      this.tiltZ += (tz - this.tiltZ) * 0.6;
    }
    this.tiltGroup.rotation.x = this.tiltZ * 0.32;
    this.tiltGroup.rotation.z = -this.tiltX * 0.32;
    this.emitterMat.emissiveIntensity = 1.4 + Math.hypot(this.tiltX, this.tiltZ) * 1.2;
    if (this.falling > 0) {
      this.falling -= d; this.fallVy -= 9.8 * d; this.crateY += this.fallVy * d;
      this.crateX += this.crateVx * d; this.crateZ += this.crateVz * d;
      if (this.crateY <= this.groundY + 0.65 || this.falling <= 0) {
        this.crateX = CX; this.crateZ = CZ; this.crateVx = 0; this.crateVz = 0;
        this.crateY = this.groundY + HOVER; this.falling = 0;
      }
      this.writeCrate();
    } else {
      this.windAng += d * 0.3;
      const wind = 0.7 + this.placed * 0.3;
      const wx = Math.cos(this.windAng) * wind, wz = Math.sin(this.windAng) * wind;
      this.crateVx += (this.tiltX * 7 + wx - this.crateVx * 0.55) * d;
      this.crateVz += (this.tiltZ * 7 + wz - this.crateVz * 0.55) * d;
      this.crateX += this.crateVx * d; this.crateZ += this.crateVz * d;
      this.crateY = this.groundY + HOVER + Math.sin(this.game.time * 2) * 0.07;
      const away = Math.hypot(this.crateX - CX, this.crateZ - CZ);
      if (away > PAD_R) this.throwCrate(Math.hypot(this.tiltX, this.tiltZ) > 0.3);
      else {
        const t = TARGETS[this.nextTarget];
        const speed = Math.hypot(this.crateVx, this.crateVz);
        if (Math.hypot(this.crateX - t.x, this.crateZ - t.z) < 1.5 && speed < 1.5) this.placeCrate();
        else this.writeCrate();
      }
    }
    for (let i = 0; i < NEED; i++) {
      const t = TARGETS[i];
      this.rings[i].set(t.x, this.groundY + 0.06, t.z, i === this.nextTarget ? 1.9 : 1.5);
      this.rings[i].setColor(i < this.placed ? 0x3cdc5a : i === this.nextTarget ? 0x35e0ff : 0xffd23f);
    }
    this.left -= d;
    if (this.left <= 0) {
      this.left = 0;
      if (this.placed < NEED) { this.game.hud.toast('TIME UP', `${this.placed}/${NEED} crates placed`); this.stop(false); }
    }
    const spd = Math.hypot(this.crateVx, this.crateVz);
    this.setHud(`LIFT ${this.placed}/${NEED} - ${Math.ceil(this.left)}s - tilt against the drift${spd > 2.5 ? ' - too fast!' : ''}`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      placed: this.placed, left: Math.round(this.left), nextTarget: this.nextTarget,
      open: this.open(), wins: this.wins, tiltX: +this.tiltX.toFixed(2), tiltZ: +this.tiltZ.toFixed(2),
      crate: [Math.round(this.crateX), Math.round(this.crateZ)], groundY: this.groundY, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true; this.running = false;
    if (this.parked) { try { if ((this.parked as any) !== (this.game.player as any)?.vehicle && !(this.parked as any)?.destroyed) this.game.removeVehicle(this.parked as never); } catch { /* gone */ } this.parked = null; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.emitterMat.dispose();
    this.batch.dispose();
    for (const r of this.rings) r.remove();
    this.beam.remove(); this.padRing.remove(); this.shadow.remove();
    this.hud?.remove();
    delete (this.game as any).levitatorLoad;
  }
}
