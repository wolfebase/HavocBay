/**
 * S688 - Tidepool Lab Shift: count the critters, keep them wet.
 * At the tide-pool lab bench - the real lab's jar bench when game.tidePoolLab
 * reports it, otherwise the portable field bench at the fallback show spot
 * (356, -12) - an interact.offer starts a 3-minute count. Five pools, in a
 * shuffled order, each blipped one at a time: hold to work 1 s to count the
 * critters for PAY.petty, and finishing all five pays PAY.job. A pool is
 * drying 40% of the time (the last pool is forced dry if none dried yet, so
 * the mechanic always shows): hold to work 1 s to re-wet it, or the count
 * is lost when its 20 s grace runs out. One blip, one pool-marker set, no
 * work at all when no shift is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const BX = 356, BZ = -12;           // portable field bench on the pavement of street z = 0 (12 m off its centre line)
const SHIFT_SECONDS = 180;
const DRY_GRACE = 20;
const DRY_CHANCE = 0.4;
const NEAR = 300;
const POOLS = 5;
// pool offsets from the bench, in the park north of it (south would be the street)
const OFFSETS: [number, number][] = [[-6, -5], [-4, -7], [-2, -8], [0, -7], [2, -5]];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

interface PoolSpot { x: number; z: number; }

export class TidepoolLabShift implements System {
  static anchor = { x: BX, z: BZ, r: 60 };
  private group = new THREE.Group();
  private benchRing!: InstHandle;
  private poolRings: InstHandle[] = [];
  private poolDiscs: InstHandle[] = [];
  private poolOrbs: InstHandle[] = [];
  private blip: Blip = { x: BX, z: BZ, color: '#7fe8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private bench: PoolSpot = { x: BX, z: BZ };
  private spots: PoolSpot[] = [];
  private order: number[] = [0, 1, 2, 3, 4];
  private done = 0;
  private timeLeft = 0;
  private drying = false;
  private dryLeft = 0;
  private anyDried = false;
  private shifts = 0;
  private bestLeft = 0;
  private peds: CharacterModel[] = [];

  constructor(private game: Game) {
    (game as any).tidepoolLabShift = this;
    this.group.name = 'tidepool-lab-shift';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildBench();
    this.benchRing = inst.add('ring', { x: BX, y: 0.06, z: BZ, scale: 2.4, color: 0x7fe8ff, owner: this.group });
    for (let i = 0; i < POOLS; i++) {
      this.poolRings.push(inst.add('ring', { x: BX, y: 0.06, z: BZ, scale: 1.9, color: 0xffd23f, owner: this.group, visible: false }));
      this.poolDiscs.push(inst.add('disc', { x: BX, y: 0.04, z: BZ, scale: 1.5, color: 0x2fa8c8, owner: this.group, visible: false }));
      this.poolOrbs.push(inst.add('orb', { x: BX, y: 0.35, z: BZ, scale: 0.16, color: 0xe87aa0, owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-count'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tidepool-shift', name: 'TIDE LAB', glyph: 'T', bg: '#17606e',
        rows: () => [
          { t: 'Tidepool Lab Shift', s: this.active ? `Pool ${this.done + 1}/${POOLS} - ${Math.ceil(this.timeLeft)}s left` : '3 minutes, 5 pools, keep them wet', c: '#7fe8ff' },
          { t: 'Start a count', s: this.active ? 'Count live' : `Finish pays ${PAY.job} dollars`, act: () => this.startShift(this.bench) },
        ],
      });
    } catch { /* phone optional */ }
    this.spawnPeds();
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-tidepool-shift') ?? '{}');
      this.shifts = Number(s.shifts) || 0;
      this.bestLeft = Number(s.bestLeft) || 0;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-tidepool-shift', JSON.stringify({ shifts: this.shifts, bestLeft: this.bestLeft })); } catch { /* private mode */ }
  }

  /** Real lab bench (jar bench, 6 m west / 3.8 m south of the lab centre) or null. */
  private labBench(): PoolSpot | null {
    try {
      const d = (this.game as any).tidePoolLab?.debug?.() as { x?: number; z?: number } | undefined;
      const dx = d?.x, dz = d?.z;
      if (typeof dx === 'number' && typeof dz === 'number' && Number.isFinite(dx) && Number.isFinite(dz)) return { x: dx - 6, z: dz - 3.8 };
    } catch { /* lab may not be streamed in */ }
    return null;
  }
  private labPresent(): boolean { return this.labBench() !== null; }

  private buildBench() {
    const parts: THREE.BufferGeometry[] = [];
    // bench, top, back shelf with jars, canopy + posts, sample crates, tide gauge
    part(parts, new THREE.BoxGeometry(7, 0.9, 1.2), 0x5e452a, BX, 0.45, BZ);
    part(parts, new THREE.BoxGeometry(7.3, 0.08, 1.4), 0x8a6a42, BX, 0.94, BZ);
    part(parts, new THREE.BoxGeometry(7, 0.08, 0.3), 0x5e452a, BX, 1.9, BZ - 0.45);
    for (let i = 0; i < 6; i++) part(parts, new THREE.CylinderGeometry(0.11, 0.11, 0.34, 8), [0x7fe8ff, 0xf2a03c, 0xe87aa0, 0x7ab8a0, 0xf2e9d2, 0x9ab8e8][i], BX - 2.6 + i * 1.04, 1.15, BZ - 0.45);
    part(parts, new THREE.BoxGeometry(8, 0.08, 2.4), 0x2a9ab8, BX, 3.1, BZ - 0.3);
    for (const dx of [-3.8, 3.8]) part(parts, new THREE.BoxGeometry(0.14, 3.1, 0.14), 0x5e452a, BX + dx, 1.55, BZ - 0.9);
    part(parts, new THREE.BoxGeometry(0.12, 0.5, 0.12), 0x1a5a6e, BX - 1.6, 1.2, BZ - 0.1);
    part(parts, new THREE.CylinderGeometry(0.14, 0.2, 0.34, 8), 0x2a9ab8, BX - 1.6, 1.6, BZ - 0.1);
    part(parts, new THREE.BoxGeometry(0.9, 0.6, 0.9), 0x3f8a96, BX - 4.4, 0.3, BZ + 0.8);
    part(parts, new THREE.BoxGeometry(0.9, 0.6, 0.9), 0x8a8478, BX + 4.4, 0.3, BZ + 0.8);
    part(parts, new THREE.BoxGeometry(0.06, 1.6, 0.9), 0xf2ead8, BX - 3.9, 1.7, BZ + 0.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'tidepool-shift-bench'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    props.add(this.group, 'neon', { x: BX, y: 2.55, z: BZ - 1.0, text: 'TIDE LAB', color: 0x7fe8ff });
    props.add(this.group, 'lamp', { x: BX + 4.4, z: BZ + 1.0 });
  }

  private spawnPeds() {
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(i ? MODELS.man : MODELS.woman);
      try { m.applyLook(randomLook('casual', i === 0, () => 0.2 + i * 0.13)); } catch { /* default look */ }
      m.object.position.set(BX - 2.2 + i * 4.4, 0, BZ - 1.6);
      m.object.rotation.y = 0;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private currentSpot(): PoolSpot | null { return this.spots[this.order[this.done]] ?? null; }

  private startShift(bench: PoolSpot) {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - bench.x, p.z - bench.z) > 6.5) { this.game.hud.toast('TIDE LAB SHIFT', 'Go to the lab bench first'); return; }
    this.active = true; this.bench = { x: bench.x, z: bench.z };
    this.done = 0; this.timeLeft = SHIFT_SECONDS; this.drying = false; this.anyDried = false;
    this.spots = OFFSETS.map(([dx, dz]) => ({ x: bench.x + dx, z: bench.z + dz }));
    this.order = [0, 1, 2, 3, 4];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.armPool();
    this.game.bus.emit('mission', { kind: 'start', id: 'tidepool-lab-shift', text: 'Count 5 tidepools - keep them wet' });
    this.game.hud.toast('TIDE LAB SHIFT', `Count 5 pools in 3 minutes - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  /** Roll the drying state for the pool just reached, then show its markers. */
  private armPool() {
    const last = this.done === POOLS - 1;
    this.drying = Math.random() < DRY_CHANCE || (last && !this.anyDried);
    this.dryLeft = DRY_GRACE;
    if (this.drying) this.anyDried = true;
    this.showCurrent();
  }

  private showCurrent() {
    const spot = this.currentSpot();
    this.poolRings.forEach((h, i) => h.setVisible(false));
    this.poolDiscs.forEach((h, i) => h.setVisible(false));
    this.poolOrbs.forEach((h, i) => h.setVisible(false));
    for (let d = 0; d < this.done; d++) {
      const s = this.spots[this.order[d]]; if (!s) continue;
      this.poolDiscs[this.order[d]].set(s.x, 0.04, s.z, 1.5);
      this.poolDiscs[this.order[d]].setColor(0x3fbf7a);
      this.poolDiscs[this.order[d]].setVisible(true);
    }
    if (!spot) return;
    const idx = this.order[this.done];
    this.blip.x = spot.x; this.blip.z = spot.z; this.blip.color = this.drying ? '#ff9a3a' : '#7fe8ff'; this.blip.size = 9;
    this.poolRings[idx].set(spot.x, 0.06, spot.z, 1.9);
    this.poolRings[idx].setColor(this.drying ? 0xff9a3a : 0xffd23f);
    this.poolRings[idx].setVisible(true);
    this.poolDiscs[idx].set(spot.x, 0.04, spot.z, 1.5);
    this.poolDiscs[idx].setColor(this.drying ? 0xe6d9b8 : 0x2fa8c8);
    this.poolDiscs[idx].setVisible(true);
    this.poolOrbs[idx].set(spot.x, 0.35, spot.z, 0.16);
    this.poolOrbs[idx].setVisible(true);
  }

  private countCritters() {
    if (!this.active || this.drying) return;
    const spot = this.currentSpot(); if (!spot) return;
    const critters = 3 + Math.floor(Math.random() * 10);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'tidepool critter count' });
    this.game.hud.toast(`POOL ${this.done + 1}/${POOLS} COUNTED`, `${critters} critters - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.done++;
    if (this.done >= POOLS) { this.finishShift(); return; }
    this.armPool();
  }

  private rewet() {
    if (!this.active || !this.drying) return;
    this.drying = false;
    this.showCurrent();
    this.game.hud.toast('POOL RE-WET', 'Water back in - count the critters now');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private finishShift() {
    this.shifts++;
    this.bestLeft = Math.max(this.bestLeft, Math.round(this.timeLeft));
    this.save();
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'tidepool lab shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'tidepool-lab-shift', text: `5 pools counted - +${PAY.job} dollars` });
    this.game.hud.toast('SHIFT BANKED!', `All 5 pools counted - +${PAY.job} dollars`);
    this.endShift(true);
  }

  private endShift(ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.drying = false;
    this.poolRings.forEach((h) => h.setVisible(false));
    this.poolDiscs.forEach((h) => h.setVisible(false));
    this.poolOrbs.forEach((h) => h.setVisible(false));
    this.setHud('');
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tidepool-lab-shift', text: why });
      this.game.hud.toast('COUNT LOST', why);
    }
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const lab = this.labBench();
    const camNearBench = Math.hypot(cam.x - BX, cam.z - BZ) < NEAR;
    const camNearLab = lab ? Math.hypot(cam.x - lab.x, cam.z - lab.z) < NEAR : false;
    this.group.visible = camNearBench || camNearLab || this.active;
    if (!camNearBench && !camNearLab && !this.active) return;
    const p = this.game.player.position;

    if (!this.active) {
      if (camNearBench) {
        this.benchRing.set(BX, 0.06, BZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.benchRing.setVisible(true);
        if (Math.hypot(cam.x - BX, cam.z - BZ) < 120) for (const m of this.peds) { try { m.update(dt); } catch { /* not ready */ } }
      } else this.benchRing.setVisible(false);
      if (!this.game.dead && !this.game.player.vehicle) {
        if ((p.x - BX) ** 2 + (p.z - BZ) ** 2 < 42) {
          (this.game as any).interact?.offer({
            id: 'tidepool-lab-shift-start', x: BX, y: 1, z: BZ, r: 4.5, priority: 4,
            label: `Start tidepool count - 5 pools, finish pays ${PAY.job} dollars`,
            act: () => this.startShift({ x: BX, z: BZ }),
          });
        } else if (lab && (p.x - lab.x) ** 2 + (p.z - lab.z) ** 2 < 42) {
          (this.game as any).interact?.offer({
            id: 'tidepool-lab-shift-start-lab', x: lab.x, y: 1, z: lab.z, r: 4.5, priority: 4,
            label: `Start tidepool count - 5 pools, finish pays ${PAY.job} dollars`,
            act: () => this.startShift(lab),
          });
        }
      }
      this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.drying) {
      this.dryLeft -= dt;
      if (this.dryLeft <= 0) { this.endShift(false, 'A pool dried out - the count is lost'); return; }
    }
    if (this.timeLeft <= 0) { this.endShift(false, `Out of time on pool ${this.done + 1} of ${POOLS}`); return; }
    // exactly one blip, and only while a shift is live
    this.game.frameBlips.push(this.blip);
    const spot = this.currentSpot();
    if (spot) {
      const idx = this.order[this.done];
      const pulse = 1.9 + Math.sin(this.game.time * 5) * 0.25;
      this.poolRings[idx].set(spot.x, 0.06, spot.z, pulse);
      this.poolOrbs[idx].set(spot.x, 0.35 + Math.sin(this.game.time * 2 + idx) * 0.05, spot.z, 0.16 + (this.drying ? Math.sin(this.game.time * 8) * 0.04 : 0));
      if ((p.x - spot.x) ** 2 + (p.z - spot.z) ** 2 < 12.25) {
        if (this.drying) {
          (this.game as any).interact?.offer({
            id: 'tidepool-lab-shift-rewet', x: spot.x, y: 1.2, z: spot.z, r: 3.5, priority: 5, hold: 1,
            label: `Pool ${this.done + 1} is drying - hold to re-wet - ${Math.ceil(this.dryLeft)}s left`,
            act: () => this.rewet(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'tidepool-lab-shift-count', x: spot.x, y: 1.2, z: spot.z, r: 3.5, priority: 5, hold: 1,
            label: `Count pool ${this.done + 1}/${POOLS} - hold to work, +${PAY.petty} dollars`,
            act: () => this.countCritters(),
          });
        }
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    const dist = spot ? Math.round(Math.hypot(p.x - spot.x, p.z - spot.z)) : 0;
    this.setHud(this.drying
      ? `DRYING! POOL ${this.done + 1}/${POOLS} - RE-WET NOW - ${Math.ceil(this.dryLeft)}s left - ${mins}:${String(secs).padStart(2, '0')} shift left`
      : `POOL ${this.done + 1}/${POOLS} - ${mins}:${String(secs).padStart(2, '0')} left - ${dist}m to the pool`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, counted: this.done, pools: POOLS,
      drying: this.drying, dryLeft: Math.max(0, Math.round(this.dryLeft * 10) / 10),
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), shifts: this.shifts,
      bestLeft: this.bestLeft, lab: this.labPresent(), x: BX, z: BZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try {
      this.benchRing.remove();
      this.poolRings.forEach((h) => h.remove());
      this.poolDiscs.forEach((h) => h.remove());
      this.poolOrbs.forEach((h) => h.remove());
    } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).tidepoolLabShift;
  }
}
