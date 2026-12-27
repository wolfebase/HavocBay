import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

// Melt Bucket Relay - ice that runs out. Lift a bucket (melting starts),
// carry it to the crate of its colour and pour before it turns to water.
// Each pour banks PAY.petty; four pours pay PAY.job, four with no melt-out
// pays PAY.score. Every pour makes the next bucket melt faster (push luck).
const CX = 453, CZ = -670;
const GY = 0.5; // fallback ground height from tools/near
const NEAR = 300;
const SESSION = 240;
const CRATE_COLS = [0x35e0ff, 0xff5544, 0x3cdc5a, 0xffd23f];
const CRATE_NAMES = ['BLUE', 'RED', 'GREEN', 'GOLD'];
const CRATES: { x: number; z: number }[] = [
  { x: 443, z: -682 }, { x: 449, z: -682 }, { x: 457, z: -682 }, { x: 463, z: -682 },
];
const RACK_X = 450, RACK_Z = -667.5;
const _m = new THREE.Matrix4();
const _ms = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

export class MeltBucketRelay implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = GY;
  private buckets!: InstBatch;
  private crateRings: InstHandle[] = [];
  private carryRing!: InstHandle;
  private standsGeo: THREE.BufferGeometry | null = null;
  private rackGeo: THREE.BufferGeometry | null = null;
  private porters: CharacterModel[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#7ee8ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private running = false;
  private left = 0;
  private pours = 0;
  private melts = 0;
  private banked = 0;
  private paidJob = false;
  private paidScore = false;
  private best = 0;
  private carry = -1; // bucket index, -1 = hands free
  private meltLeft = 0;
  private meltMax = 30;
  private pulse = 0;

  constructor(private game: Game) {
    (game as any).meltBucketRelay = this;
    this.group.name = 'melt-bucket-relay';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    try { this.best = Number(localStorage.getItem('havocbay-melt-bucket-best')) || 0; } catch { /* first run */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdf3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'melt-bucket', name: 'MELT BUCKETS', glyph: 'B', bg: '#1f7fa8',
      rows: () => [
        { t: 'Melt Bucket Relay', s: this.running ? `${this.pours} pours - ${Math.ceil(this.left)}s left` : 'Open 09:00-19:00 - entry ' + PAY.petty, c: '#7ee8ff' },
        { t: 'Start a shift', s: `${SESSION / 60} minutes`, act: () => this.start() },
      ],
    });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    parts.push(g);
  }

  private build() {
    const gy = this.gy;
    props.add(this.group, 'stall', { x: CX, y: gy, z: CZ, rotY: Math.PI, text: 'MELT BUCKET\nRELAY', color: 0x35b6d8 });
    props.add(this.group, 'neon', { x: CX, y: gy + 4.2, z: CZ - 5.5, rotY: Math.PI, text: 'ICE FAST', color: 0x7ee8ff });
    props.add(this.group, 'lamp', { x: 459, y: this.ground(459, -667), z: -667 });
    props.add(this.group, 'floodlight', { x: 446, y: this.ground(446, -676), z: -676, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: 466, y: this.ground(466, -669), z: -669, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: 439, y: this.ground(439, -669), z: -669, rotY: -0.3 });

    // Four crate stands: one merged wood/pallet mesh, one coloured top each.
    const parts: THREE.BufferGeometry[] = [];
    for (const c of CRATES) {
      const gyC = this.ground(c.x, c.z);
      this.box(parts, 2.2, 0.18, 2.2, c.x, gyC + 0.09, c.z);
      this.box(parts, 1.7, 1.1, 1.7, c.x, gyC + 0.73, c.z);
      this.box(parts, 0.16, 1.1, 0.16, c.x - 1.0, gyC + 0.55, c.z - 1.0);
      this.box(parts, 0.16, 1.1, 0.16, c.x + 1.0, gyC + 0.55, c.z - 1.0);
      this.box(parts, 0.16, 1.1, 0.16, c.x - 1.0, gyC + 0.55, c.z + 1.0);
      this.box(parts, 0.16, 1.1, 0.16, c.x + 1.0, gyC + 0.55, c.z + 1.0);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.standsGeo = merged;
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x8a6238, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (let i = 0; i < 4; i++) {
      const c = CRATES[i];
      const top = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.14, 1.9), mats.std({ color: CRATE_COLS[i], roughness: 0.5, emissive: CRATE_COLS[i], emissiveIntensity: 0.25 }));
      top.position.set(c.x, this.ground(c.x, c.z) + 1.35, c.z);
      top.castShadow = false;
      top.name = 'melt-crate-top-' + i;
      this.group.add(top);
      this.crateRings.push(inst.add('ring', { x: c.x, y: this.ground(c.x, c.z) + 0.06, z: c.z, scale: 1.9, color: CRATE_COLS[i], owner: this.group }));
    }

    // Bucket rack: plank on four legs, five buckets in one inst batch.
    const rp: THREE.BufferGeometry[] = [];
    this.box(rp, 5.6, 0.14, 1.2, RACK_X, gy + 1.02, RACK_Z);
    this.box(rp, 0.16, 1.0, 0.16, RACK_X - 2.5, gy + 0.5, RACK_Z - 0.45);
    this.box(rp, 0.16, 1.0, 0.16, RACK_X + 2.5, gy + 0.5, RACK_Z - 0.45);
    this.box(rp, 0.16, 1.0, 0.16, RACK_X - 2.5, gy + 0.5, RACK_Z + 0.45);
    this.box(rp, 0.16, 1.0, 0.16, RACK_X + 2.5, gy + 0.5, RACK_Z + 0.45);
    const rackGeo = mergeGeometries(rp, false);
    rp.forEach((g) => g.dispose());
    if (rackGeo) {
      this.rackGeo = rackGeo;
      const mesh = new THREE.Mesh(rackGeo, mats.std({ color: 0x6e4f2c, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.buckets = inst.batch('box', 5, { owner: this.group, base: _m.makeScale(0.55, 0.5, 0.55) });
    for (let i = 0; i < 5; i++) {
      this.buckets.setColorAt(i, _c.setHex(CRATE_COLS[i % 4]));
      this.placeBucket(i);
    }
    this.carryRing = inst.add('ring', { x: CX, y: gy + 0.07, z: CZ, scale: 1.4, color: 0x7ee8ff, owner: this.group, visible: false });

    // Four porters watching the crates.
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'casual' : 'worker', i % 2 === 1, () => 0.22 + i * 0.13));
      const x = CRATES[i].x, z = CRATES[i].z + 3.4;
      m.object.position.set(x, this.ground(x, z), z);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.porters.push(m);
    }
  }

  private rackSlot(i: number): [number, number] { return [RACK_X - 2 + i * 1.0, RACK_Z]; }

  private placeBucket(i: number) {
    const [x, z] = this.rackSlot(i);
    _m.makeTranslation(x, this.gy + 1.38, z);
    this.buckets.setMatrixAt(i, _m);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 19;
  }

  private audio(url: string, volume: number) {
    (this.game as any).audio?.play(url, { volume, position: _v.set(CX, this.gy + 1.5, CZ) });
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('MELT BUCKET RELAY', 'Open 09:00-19:00'); return; }
    if (!charge(this.game, PAY.petty, 'melt bucket relay entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true;
    this.left = SESSION;
    this.pours = 0; this.melts = 0; this.banked = 0;
    this.paidJob = false; this.paidScore = false;
    this.carry = -1; this.meltMax = 30;
    this.game.bus.emit('mission', { kind: 'start', id: 'melt-bucket-relay', text: 'Melt Bucket Relay - pour before it melts' });
    this.game.hud.toast('MELT BUCKET RELAY', `Hold to lift a bucket - ${SESSION / 60} minutes`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() {
    if (!this.running) { this.dropCarry(); return; }
    this.running = false;
    this.dropCarry();
    this.setHud('');
    this.crateRings.forEach((r, j) => r.setColor(CRATE_COLS[j]));
  }

  private dropCarry() {
    if (this.carry >= 0) { this.placeBucket(this.carry); this.carry = -1; }
    this.carryRing.setVisible(false);
  }

  private lift() {
    if (!this.running || this.carry >= 0 || this.game.player.vehicle) return;
    for (let k = 0; k < 5; k++) {
      const i = (this.pours + this.melts + k) % 5;
      if (this.carry === i) continue;
      this.carry = i;
      break;
    }
    if (this.carry < 0) return;
    this.meltMax = Math.max(16, 30 - this.pours * 2);
    this.meltLeft = this.meltMax;
    this.crateRings.forEach((r, j) => r.setColor(j === this.carry % 4 ? 0xffffff : CRATE_COLS[j]));
    this.game.hud.toast('BUCKET LIFTED', `Pour it at the ${CRATE_NAMES[this.carry % 4]} crate before it melts`);
    this.audio('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.45);
  }

  private pour(idx: number) {
    if (!this.running || this.carry < 0) return;
    const target = this.carry % 4;
    if (idx !== target) {
      this.meltLeft -= 4;
      this.game.hud.toast('WRONG CRATE', `This bucket is ${CRATE_NAMES[target]} - melt faster`);
      this.audio('/assets/audio/kenney-impact-sounds/thud_001.ogg', 0.4);
      if (this.meltLeft <= 0) this.meltOut();
      return;
    }
    this.pours++;
    this.banked += PAY.petty;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'melt bucket pour' });
    this.game.hud.toast('POURED!', `+${PAY.petty} dollars - ${this.pours} pours`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
    if (this.pours === 4 && !this.paidJob) {
      this.paidJob = true;
      this.banked += PAY.job;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'four melt bucket pours' });
      this.game.hud.toast('FOUR POURS!', `+${PAY.job} dollars bonus`);
    }
    if (this.pours === 4 && this.melts === 0 && !this.paidScore) {
      this.paidScore = true;
      this.banked += PAY.score;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'flawless melt bucket shift' });
      this.game.hud.toast('FLAWLESS!', `+${PAY.score} dollars - not one melted`);
    }
    if (this.pours > this.best) {
      this.best = this.pours;
      try { localStorage.setItem('havocbay-melt-bucket-best', String(this.best)); } catch { /* private mode */ }
    }
    this.dropCarry();
  }

  private meltOut() {
    if (this.carry < 0) return;
    this.melts++;
    const lost = takeUpTo(this.game, PAY.petty, 'melted bucket');
    this.game.hud.toast('MELTED!', lost > 0 ? `-${lost} dollars - next bucket ready` : 'Water! Next bucket ready');
    this.audio('/assets/audio/kenney-impact-sounds/thud_001.ogg', 0.45);
    this.dropCarry();
  }

  private endShift() {
    const ok = this.pours > 0;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'melt-bucket-relay' });
    this.game.hud.toast('SHIFT OVER', `${this.pours} pours - banked ${this.banked} dollars`);
    this.stop();
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.pulse += d;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (onFoot && dx * dx + dz * dz < 14400) {
      for (const m of this.porters) m.update(d);
    }
    if (this.open() && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 8100) this.game.frameBlips.push(this.blip);

    const atStall = onFoot && Math.abs(p.x - CX) < 5 && Math.abs(p.z - CZ) < 5;
    const atRack = onFoot && (p.x - RACK_X) ** 2 + (p.z - RACK_Z) ** 2 < 12.25;

    if (!this.running) {
      this.setHud('');
      if (this.open() && atStall) {
        (this.game as any).interact?.offer({
          id: 'melt-bucket-start', x: CX, y: this.gy + 1, z: CZ, r: 5, priority: 3,
          label: `Melt Bucket Relay - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.endShift(); return; }
    if (this.game.player.vehicle && this.carry >= 0) {
      this.game.hud.toast('BUCKET DROPPED', 'Hands full - walk to pour');
      this.dropCarry();
    }

    if (this.carry >= 0) {
      this.meltLeft -= d;
      if (this.meltLeft <= 0) this.meltOut();
      else {
        const frac = Math.max(0.05, this.meltLeft / this.meltMax);
        const s = 0.6 + 0.4 * frac;
        _m.makeTranslation(p.x + Math.sin(this.game.player.facing) * 0.65, p.y + 1.05, p.z + Math.cos(this.game.player.facing) * 0.65);
        _m.multiply(_ms.makeScale(s, s, s));
        this.buckets.setMatrixAt(this.carry, _m);
        this.carryRing.set(p.x, p.y + 0.07, p.z, 1.5 * frac);
        this.carryRing.setColor(frac > 0.5 ? 0x7ee8ff : frac > 0.25 ? 0xffd23f : 0xff5533);
        this.carryRing.setVisible(true);
        const bars = Math.ceil(frac * 8);
        const bar = '\u2588'.repeat(bars) + '\u2591'.repeat(8 - bars);
        this.setHud(`${CRATE_NAMES[this.carry % 4]} CRATE - melt ${bar} ${Math.ceil(this.meltLeft)}s - pours ${this.pours} - ${Math.ceil(this.left)}s`);
      }
    } else {
      this.carryRing.setVisible(false);
      if (atRack) {
        (this.game as any).interact?.offer({
          id: 'melt-bucket-lift', x: RACK_X, y: this.gy + 1, z: RACK_Z, r: 3.5, priority: 4, hold: 1,
          label: 'Lift a bucket - melting starts',
          act: () => this.lift(),
        });
        this.setHud(`Hands free - lift a bucket - pours ${this.pours} - ${Math.ceil(this.left)}s`);
      } else {
        this.setHud(`Pours ${this.pours} - banked ${this.banked} - ${Math.ceil(this.left)}s left`);
      }
    }

    if (this.carry >= 0) {
      for (let i = 0; i < 4; i++) {
        const c = CRATES[i];
        if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 12.25) {
          const isTarget = i === this.carry % 4;
          (this.game as any).interact?.offer({
            id: `melt-bucket-pour-${i}`, x: c.x, y: this.gy + 1, z: c.z, r: 3.5, priority: 5, hold: 1,
            label: isTarget ? `Pour into ${CRATE_NAMES[i]} crate` : `Wrong crate - bucket is ${CRATE_NAMES[this.carry % 4]}`,
            act: () => this.pour(i),
          });
        }
      }
      // target ring pulses so the right crate reads at a glance
      const tr = this.crateRings[this.carry % 4];
      const c = CRATES[this.carry % 4];
      tr.set(c.x, this.gy + 0.06, c.z, 1.9 + Math.sin(this.pulse * 6) * 0.25);
    }
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      carrying: this.carry >= 0,
      meltLeft: Math.max(0, Math.ceil(this.meltLeft)),
      pours: this.pours,
      melts: this.melts,
      banked: this.banked,
      left: Math.max(0, Math.ceil(this.left)),
      open: this.open(),
      best: this.best,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    if (this.standsGeo) this.standsGeo.dispose();
    if (this.rackGeo) this.rackGeo.dispose();
    this.buckets.dispose();
    for (const r of this.crateRings) r.remove();
    this.carryRing.remove();
    this.hud?.remove();
    delete (this.game as any).meltBucketRelay;
  }
}
