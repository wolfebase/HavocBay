/**
 * S1373 - Ice Slide Market: low friction, heavy crates.
 * 08:00-19:00 at (264, 380), in the beach park (slab at
 * (264, 372), clear of the fountain). Show spot:
 * 257,2,393,12,264,2,380. On foot. A hold offer starts a 4-minute shift
 * over 4 blipped crates (R8): hold to shove the current crate away from you,
 * then coast it on the ice - friction is near zero, so aim early. Hold to
 * brake when the crate is moving: braking inside its stall ring under 1 m/s
 * pays PAY.petty, a clean (slow, undamaged) stop pays double, and braking
 * hard from over 5 m/s wrecks the load (no double). A crate shoved into a
 * crowd ped costs 10 s. All 4 in time pays PAY.gig. Perf: one ice slab,
 * 4 crate meshes, one ped, one blip, 1 Hz delivery check, skip in a vehicle.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 264, CZ = 380; // start ring, south of the ice slab
const SX = 264, SZ = 372; // ice slab centre, 8 m north of the start ring
const NEAR = 320;
const TOTAL = 4, SHIFT_S = 240, RING_R = 2.4, HOLD_S = 0.4;
const ICE = 8; // slab half-extent: 256..272, 364..380
const PUSH_V = 3.4, BRAKE_DECEL = 14, WRECK_V = 5, CLEAN_V = 1.6;

const TARGETS: { x: number; z: number }[] = [
  { x: SX - 6, z: SZ - 6 }, { x: SX + 6, z: SZ - 6 },
  { x: SX - 6, z: SZ + 6 }, { x: SX + 6, z: SZ + 6 },
];
const SPAWNS: { x: number; z: number }[] = [
  { x: SX - 3, z: SZ + 4 }, { x: SX - 1, z: SZ + 4 },
  { x: SX + 1, z: SZ + 4 }, { x: SX + 3, z: SZ + 4 },
];
const CRATE_COLS = [0xc97b2d, 0x2a6fd8, 0x2fae5a, 0xd8382a];

interface Crate { x: number; z: number; vx: number; vz: number; mesh: THREE.Mesh; ring: InstHandle; done: boolean; damaged: boolean; inRing: boolean; enterV: number; enterBraking: boolean }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  list.push(tint(g.translate(x, y, z).toNonIndexed(), hex));
}

export class IceSlideMarket implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private crates: Crate[] = [];
  private crateGeo: THREE.BufferGeometry | null = null;
  private beam: InstHandle;
  private startRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7de3ff', size: 11 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private brakeT = 0;
  private acc = 0;
  private pedCd = 0;
  private wins = 0;
  private base = 0;
  private vendor: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).iceSlideMarket = this;
    this.group.name = 'ice-slide-market';
    game.gfx.scene.add(this.group);
    this.set.name = 'ice-slide-market-set';
    this.group.add(this.set);
    this.base = this.ground(CX, CZ);
    this.buildSlab();
    this.buildCrates();
    this.startRing = inst.add('ring', { x: CX, y: this.base + 0.1, z: CZ, scale: 3, color: 0x7de3ff, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.4, sy: 18, sz: 1.4, color: 0x7de3ff, owner: this.set, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnVendor();
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ice-market', name: 'ICE MARKET', glyph: 'I', bg: '#2a7fb8',
        rows: () => [
          { t: 'Ice Slide Market', s: this.active ? `Crate ${this.idx + 1}/${TOTAL} - ${Math.ceil(this.timeLeft)}s left` : '08:00-19:00, 4 crates, finish pays gig', c: '#7de3ff' },
          { t: 'Start a shift', s: this.active ? 'Shift live' : `Finish pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    this.set.visible = false;
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-shift'); });
  }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* flat fallback */ }
    return 0;
  }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private current(): Crate | null { return this.active && this.idx < TOTAL ? this.crates[this.idx] : null; }
  busy(): boolean { return this.active; }

  private buildSlab() {
    const gy = this.base;
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(ICE * 2, 0.14, ICE * 2), 0x9fd8ec, SX, gy + 0.07, SZ);
    part(parts, new THREE.BoxGeometry(ICE * 2 + 1.2, 0.3, 1.2), 0x5a4632, SX, gy + 0.15, SZ - ICE - 0.5);
    part(parts, new THREE.BoxGeometry(ICE * 2 + 1.2, 0.3, 1.2), 0x5a4632, SX, gy + 0.15, SZ + ICE + 0.5);
    part(parts, new THREE.BoxGeometry(1.2, 0.3, ICE * 2 + 1.2), 0x5a4632, SX - ICE - 0.5, gy + 0.15, SZ);
    part(parts, new THREE.BoxGeometry(1.2, 0.3, ICE * 2 + 1.2), 0x5a4632, SX + ICE + 0.5, gy + 0.15, SZ);
    for (let i = 0; i < 4; i++) {
      const t = TARGETS[i];
      part(parts, new THREE.BoxGeometry(4.6, 0.9, 0.25), 0x2a6fd8, t.x, gy + 0.45, t.z - 2.6);
      part(parts, new THREE.BoxGeometry(0.25, 0.9, 5.2), 0x2a6fd8, t.x - 2.6, gy + 0.45, t.z);
      part(parts, new THREE.BoxGeometry(0.25, 0.9, 5.2), 0x2a6fd8, t.x + 2.6, gy + 0.45, t.z);
      part(parts, new THREE.BoxGeometry(4.6, 0.9, 0.25), 0x2a6fd8, t.x, gy + 0.45, t.z + 2.6);
    }
    part(parts, new THREE.BoxGeometry(0.25, 3.4, 0.25), 0x8a8f96, SX - 3.2, gy + 1.7, SZ - 4.5);
    part(parts, new THREE.BoxGeometry(0.25, 3.4, 0.25), 0x8a8f96, SX + 3.2, gy + 1.7, SZ - 4.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.18, metalness: 0.1 }));
    mesh.name = 'ice-slab'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.set.add(mesh);
    props.add(this.set, 'neon', { x: SX, y: gy + 3.2, z: SZ - 4.6, text: 'ICE MARKET', color: 0x7de3ff });
    props.add(this.group, 'stall', { x: CX + 4, z: CZ + 1.5, text: 'ICE MARKET', color: 0x7de3ff });
    props.add(this.group, 'crates', { x: SX - 9.5, z: SZ - 9.5, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: SX + 9.5, z: SZ - 9.5, rotY: -0.2 });
  }

  private buildCrates() {
    this.crateGeo = new THREE.BoxGeometry(1.3, 1.3, 1.3);
    for (let i = 0; i < TOTAL; i++) {
      const mesh = new THREE.Mesh(this.crateGeo, mats.std({ color: CRATE_COLS[i], roughness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.name = `ice-crate-${i}`;
      this.set.add(mesh);
      const ring = inst.add('ring', { x: TARGETS[i].x, y: this.base + 0.1, z: TARGETS[i].z, scale: RING_R, color: 0x888888, owner: this.set });
      this.crates.push({ x: SPAWNS[i].x, z: SPAWNS[i].z, vx: 0, vz: 0, mesh, ring, done: false, damaged: false, inRing: false, enterV: 0, enterBraking: false });
    }
    this.resetCrateMeshes();
  }

  private resetCrateMeshes() {
    for (let i = 0; i < TOTAL; i++) {
      const c = this.crates[i], s = SPAWNS[i];
      c.x = s.x; c.z = s.z; c.vx = 0; c.vz = 0; c.done = false; c.damaged = false; c.inRing = false;
      c.mesh.position.set(c.x, this.base + 0.79, c.z);
      c.mesh.rotation.set(0, i * 0.3, 0);
    }
  }

  private spawnVendor() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(CX, this.base + 0.15, CZ - 3.4);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.vendor = m;
    } catch { this.vendor = null; }
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('ICE MARKET CLOSED', 'Shifts run 08:00-19:00'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('ICE SLIDE MARKET', `Go to the start ring at (${CX}, ${CZ}) first`); return; }
    this.set.visible = true;
    this.active = true; this.idx = 0; this.timeLeft = SHIFT_S; this.brakeT = 0; this.acc = 0; this.pedCd = 0;
    this.resetCrateMeshes();
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'ice-slide-market', text: `Slide ${TOTAL} crates to their rings in 4 minutes` });
    this.game.hud.toast('ICE SHIFT!', `Shove, coast, brake under 1 m/s in the ring - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() { this.end(false, 'Shift ended'); }
  cancel() { this.stop(); }

  private end(ok: boolean, why = '') {
    if (!this.active) return;
    this.set.visible = false;
    this.active = false; this.brakeT = 0;
    this.beam.setVisible(false);
    this.setHud('');
    for (const c of this.crates) c.ring.setColor(0x888888);
    if (ok) {
      this.wins++;
      try { localStorage.setItem('havocbay-ice-market-wins', String(this.wins)); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ice slide market gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ice-slide-market', text: `4 crates slid clean - +${PAY.gig} dollars` });
      this.game.hud.toast('GIG BANKED!', `All 4 crates delivered - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ice-slide-market', text: why || 'shift failed' });
      if (why) this.game.hud.toast('SHIFT OVER', why);
    }
  }

  private refreshRings() {
    for (let i = 0; i < TOTAL; i++) {
      const c = this.crates[i];
      if (c.done) c.ring.setColor(0x2fae5a);
      else if (i === this.idx) c.ring.setColor(0x7de3ff);
      else c.ring.setColor(0x888888);
    }
    if (this.active && this.idx < TOTAL) {
      this.beam.set(TARGETS[this.idx].x, this.base + 0.1, TARGETS[this.idx].z, 1.4);
      this.beam.setVisible(true);
    } else this.beam.setVisible(false);
  }

  private pushCrate(c: Crate) {
    const p = this.game.player.position;
    let dx = c.x - p.x, dz = c.z - p.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len; dz /= len;
    c.vx += dx * PUSH_V; c.vz += dz * PUSH_V;
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactWood_medium_000.ogg', { volume: 0.4, position: new THREE.Vector3(c.x, 1, c.z) }); } catch { /* optional */ }
  }

  private brakeCrate(c: Crate) {
    const sp = Math.hypot(c.vx, c.vz);
    if (sp <= 0.2) return;
    this.brakeT = 1.1;
    if (sp > WRECK_V && !c.damaged) {
      c.damaged = true;
      this.game.hud.toast('LOAD WRECKED!', 'Hard stop damaged the crate - no double pay');
    }
  }

  private stepCrate(d: number) {
    const c = this.current();
    if (!c) return;
    this.brakeT = Math.max(0, this.brakeT - d);
    if (this.brakeT > 0) {
      const sp = Math.hypot(c.vx, c.vz);
      if (sp > 0) {
        const ns = Math.max(0, sp - BRAKE_DECEL * d);
        c.vx = c.vx / sp * ns; c.vz = c.vz / sp * ns;
      }
    } else {
      const drag = Math.exp(-0.18 * d); // ice: barely slows on its own
      c.vx *= drag; c.vz *= drag;
    }
    c.x += c.vx * d; c.z += c.vz * d;
    if (c.x < SX - ICE + 1.2) { c.x = SX - ICE + 1.2; c.vx = Math.abs(c.vx) * 0.4; }
    if (c.x > SX + ICE - 1.2) { c.x = SX + ICE - 1.2; c.vx = -Math.abs(c.vx) * 0.4; }
    if (c.z < SZ - ICE + 1.2) { c.z = SZ - ICE + 1.2; c.vz = Math.abs(c.vz) * 0.4; }
    if (c.z > SZ + ICE - 1.2) { c.z = SZ + ICE - 1.2; c.vz = -Math.abs(c.vz) * 0.4; }
    const sp = Math.hypot(c.vx, c.vz);
    if (sp > 0.05) c.mesh.rotation.y = Math.atan2(c.vx, c.vz);
    c.mesh.position.set(c.x, this.base + 0.79, c.z);
    const t = TARGETS[this.idx];
    const inRing = (c.x - t.x) ** 2 + (c.z - t.z) ** 2 < RING_R * RING_R;
    if (inRing && !c.inRing) { c.inRing = true; c.enterV = sp; c.enterBraking = this.brakeT > 0; }
    if (!inRing) c.inRing = false;
    this.pedHit(c, sp);
  }

  private pedHit(c: Crate, sp: number) {
    if (sp < 1.5 || this.pedCd > 0) return;
    let hx = 0, hz = 0, hit = false;
    const tryHit = (x: number, z: number) => {
      if ((c.x - x) ** 2 + (c.z - z) ** 2 < 1.44) { hx = x; hz = z; hit = true; }
    };
    if (this.vendor) tryHit(this.vendor.object.position.x, this.vendor.object.position.z);
    if (!hit) {
      const peds = (this.game as any).pedestrians?.peds as { position?: { x: number; z: number }; alive?: boolean }[] | undefined;
      if (peds) for (const p of peds) {
        if (p && p.alive !== false && p.position) { tryHit(p.position.x, p.position.z); if (hit) break; }
      }
    }
    if (!hit) return;
    this.pedCd = 2;
    this.timeLeft -= 10;
    const dx = c.x - hx, dz = c.z - hz, len = Math.hypot(dx, dz) || 1;
    c.vx = dx / len * 1.5; c.vz = dz / len * 1.5;
    try { (this.game as any).pedestrians?.scare?.(new THREE.Vector3(hx, 1, hz), 18); } catch { /* optional */ }
    this.game.hud.toast('PED SHOVED!', 'Crate hit the crowd - 10 seconds off');
  }

  private checkDelivery() {
    const c = this.current();
    if (!c) return;
    const t = TARGETS[this.idx];
    const sp = Math.hypot(c.vx, c.vz);
    if ((c.x - t.x) ** 2 + (c.z - t.z) ** 2 >= RING_R * RING_R || sp >= 1) return;
    const clean = !c.damaged && c.enterV < CLEAN_V;
    const pay = PAY.petty * (clean ? 2 : 1);
    c.done = true; c.vx = 0; c.vz = 0; this.brakeT = 0;
    this.game.bus.emit('cash', { amount: pay, reason: `ice crate ${this.idx + 1}${clean ? ' clean stop' : ''}` });
    this.game.hud.toast(`CRATE ${this.idx + 1} SLID!`, `+${pay} dollars${clean ? ' - CLEAN STOP, DOUBLE' : c.damaged ? ' - load was wrecked' : ' - entered too hot'}`);
    this.idx++;
    if (this.idx >= TOTAL) { this.refreshRings(); this.end(true); return; }
    const next = this.current();
    if (next) { next.vx = 0; next.vz = 0; }
    this.refreshRings();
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
    if (this.vendor && dx * dx + dz * dz < 120 * 120) { try { this.vendor.update(dt); } catch { /* clip optional */ } }
    const d = Math.min(dt, 0.05);
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.active) {
      this.pedCd = Math.max(0, this.pedCd - d);
      if (!onFoot) this.setHud('ICE MARKET - hop out to slide crates');
      else {
        this.timeLeft -= d;
        this.stepCrate(d);
        const c = this.current();
        if (c) {
          const sp = Math.hypot(c.vx, c.vz);
          const inRing = (c.x - TARGETS[this.idx].x) ** 2 + (c.z - TARGETS[this.idx].z) ** 2 < RING_R * RING_R;
          this.setHud(`ICE MARKET ${this.idx + 1}/${TOTAL} - ${Math.ceil(this.timeLeft)}s - crate ${sp.toFixed(1)} m/s${inRing && sp >= 1 ? ' - HOLD TO BRAKE!' : ''}${c.damaged ? ' - LOAD WRECKED' : ''}`);
        } else this.setHud('');
      }
      this.acc += d;
      if (this.acc >= 1) { this.acc = 0; this.checkDelivery(); }
      if (this.timeLeft <= 0) this.end(false, `Shift over - ${this.idx}/${TOTAL} crates delivered`);
      const cur = this.current();
      if (cur && onFoot) {
        if (Math.hypot(cur.vx, cur.vz) > 0.8) {
          (this.game as any).interact?.offer({ id: 'ice-slide-brake', x: cur.x, y: this.base + 1, z: cur.z, r: 3.4, priority: 8, hold: HOLD_S,
            label: `Hold to brake crate ${this.idx + 1} - stop under 1 m/s in the ring`, act: () => this.brakeCrate(cur) });
        } else {
          (this.game as any).interact?.offer({ id: 'ice-slide-push', x: cur.x, y: this.base + 1, z: cur.z, r: 3.4, priority: 7, hold: HOLD_S,
            label: `Hold to shove crate ${this.idx + 1} - coast it to the blue ring`, act: () => this.pushCrate(cur) });
        }
        this.blip.x = TARGETS[this.idx].x; this.blip.z = TARGETS[this.idx].z;
        this.game.frameBlips.push(this.blip);
      }
    } else if (onFoot) {
      const p = this.game.player.position;
      if (Math.hypot(p.x - CX, p.z - CZ) < 5) {
        if (this.openHours()) (this.game as any).interact?.offer({ id: 'ice-slide-start', x: CX, y: this.base + 1, z: CZ, r: 5, priority: 5, hold: 1,
          label: `Start ice shift - ${TOTAL} crates, finish pays ${PAY.gig} dollars`, act: () => this.start() });
        else (this.game as any).interact?.offer({ id: 'ice-slide-closed', x: CX, y: this.base + 1, z: CZ, r: 5, priority: 3,
          label: 'Ice market closed - shifts 08:00-19:00', act: () => this.game.hud.toast('ICE MARKET CLOSED', 'Shifts run 08:00-19:00') });
        this.setHud(`ICE SLIDE MARKET - shove, coast, brake clean - ${TOTAL} crates pay ${PAY.petty} each, finish ${PAY.gig} dollars - shifts ${this.wins}`);
      } else this.setHud('');
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, delivered: this.idx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), wins: this.wins };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.set.visible = false;
    this.game.gfx.scene.remove(this.group);
    if (this.crateGeo) this.crateGeo.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.crateGeo) m.geometry.dispose(); });
    for (const c of this.crates) c.ring.remove();
    this.beam.remove();
    this.startRing.remove();
    this.hud?.remove();
    delete (this.game as any).iceSlideMarket;
  }
}
