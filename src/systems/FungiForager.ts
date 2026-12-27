// clearing: 60
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 644, CZ = -938;
const NEAR = 300;
const RUN_TIME = 240;
const PATCH_R = 12.5;
const FERTILISE_DELAY = 8;
const FERTILISE_RADIUS = 8.5;
const OVER_LIMIT = 16;
const START_PRESENT = 12;

interface Spot { x: number; y: number; z: number; present: boolean; rare: boolean; homeRare: boolean; pop: number; dirty: boolean; fertT: number; }
interface Forager { model: CharacterModel; x: number; z: number; tx: number; tz: number; speed: number; }

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

function shroomGeometry(): THREE.BufferGeometry {
  const paint = (g: THREE.BufferGeometry, hex: number) => {
    const c = new THREE.Color(hex);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g.toNonIndexed();
  };
  const stem = paint(new THREE.CylinderGeometry(0.06, 0.1, 0.36, 7).translate(0, 0.18, 0), 0xffe8c4);
  const cap = paint(new THREE.SphereGeometry(0.24, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.72, 1).translate(0, 0.36, 0), 0xffffff);
  const merged = mergeGeometries([stem, cap], false);
  stem.dispose(); cap.dispose();
  return merged ?? stem;
}

export class FungiForager implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private spots: Spot[] = [];
  private batch: InstBatch | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private beacon: ReturnType<typeof inst.add> | null = null;
  private foragers: Forager[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private picked = 0;
  private rares = 0;
  private paid10 = false;
  private paidRare = false;
  private pruned = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3c', size: 9 };

  constructor(private game: Game) {
    (game as any).fungiForager = this;
    this.group.name = 'fungi-forager';
    this.game.gfx.scene.add(this.group);
    this.buildSpots();
    this.buildScene();
    this.buildForagers();
    this.ring = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.06, z: CZ, scale: PATCH_R, color: 0x7ee05a, owner: this.group });
    this.beacon = inst.add('beam', { x: CX + 6, y: this.ground(CX + 6, CZ + 6) + 0.1, z: CZ + 6, sx: 0.7, sy: 9, sz: 0.7, color: 0xff2a18, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    this.resetPatch();
    this.flushSpots(0);
  }

  busy() { return this.running; }
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 24.6;
  }

  private buildSpots() {
    let seed = 644938;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let i = 0; i < 20; i++) {
      let x = CX, z = CZ;
      for (let t = 0; t < 40; t++) {
        const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * (PATCH_R - 1.2);
        const px = CX + Math.sin(a) * r, pz = CZ + Math.cos(a) * r;
        if ((px - CX) ** 2 + (pz - CZ) ** 2 < 11.6) continue;
        if (this.spots.every((s) => (s.x - px) ** 2 + (s.z - pz) ** 2 > 4.8)) { x = px; z = pz; break; }
      }
      const rare = i < 5 || rnd() < 0.18;
      this.spots.push({ x, y: this.ground(x, z), z, present: false, rare, homeRare: rare, pop: 0, dirty: true, fertT: 0 });
    }
  }

  private buildScene() {
    props.add(this.group, 'stall', { x: CX, y: this.ground(CX, CZ), z: CZ, rotY: -Math.PI * 0.75, text: 'SHROOM\nPATCH', color: 0x7a4fd8 });
    props.add(this.group, 'lamp', { x: 652, y: this.ground(652, -932), z: -932 });
    props.add(this.group, 'floodlight', { x: 654, y: this.ground(654, -930), z: -930, rotY: Math.PI });
    props.add(this.group, 'crates', { x: 634, y: this.ground(634, -928), z: -928, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: 651, y: this.ground(651, -944), z: -944, rotY: -0.2, color: 0x6a4a2a });
    props.add(this.group, 'bench', { x: 638, y: this.ground(638, -927), z: -927, rotY: -0.4 });
    if (!inst.hasKind('fungi-shroom')) inst.defineKind('fungi-shroom', shroomGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }));
    this.batch = inst.batch('fungi-shroom', this.spots.length, { owner: this.group });
  }

  private buildForagers() {
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + 0.6;
      const x = CX + Math.sin(a) * 15, z = CZ + Math.cos(a) * 15;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(x, this.ground(x, z), z);
      m.object.rotation.y = -a;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.foragers.push({ model: m, x, z, tx: x, tz: z, speed: 0.7 + i * 0.15 });
    }
  }

  private resetPatch() {
    let count = 0;
    for (const s of this.spots) {
      s.present = count < START_PRESENT; s.rare = s.homeRare; s.pop = 0; s.dirty = true; s.fertT = 0;
      if (s.present) count++;
    }
    const byDist = this.spots.filter((s) => s.present).sort((a, b) => (a.x - CX) ** 2 + (a.z - CZ) ** 2 - ((b.x - CX) ** 2 + (b.z - CZ) ** 2));
    let rareCount = byDist.filter((s) => s.rare).length;
    for (const s of byDist) { if (rareCount >= 3) break; if (!s.rare) { s.rare = true; rareCount++; } }
    this.picked = 0; this.rares = 0; this.paid10 = false; this.paidRare = false; this.pruned = 0;
  }

  start() {
    if (this.running || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'fungi forager entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry fee`);
      return;
    }
    this.running = true; this.timeLeft = RUN_TIME;
    this.resetPatch();
    this.game.bus.emit('mission', { kind: 'start', id: 'fungi-forager', text: 'Pick shrooms before the patch overruns the clearing' });
    this.game.hud.toast('SHROOM PATCH', 'Pick the reds - they fertilise neighbours; prune the commons');
  }

  stop(done = false) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.resetPatch();
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'fungi-forager' });
    this.game.hud.toast(done ? 'PATCH PRUNED' : 'PATCH CLOSED', done ? `${this.picked} shrooms picked` : 'Run ended');
  }

  private presentCount() { let n = 0; for (const s of this.spots) if (s.present) n++; return n; }

  private flushSpots(d: number) {
    if (!this.batch) return;
    for (let i = 0; i < this.spots.length; i++) {
      const s = this.spots[i];
      if (s.pop > 0) { s.pop = Math.max(0, s.pop - d * 2.2); s.dirty = true; }
      if (!s.dirty) continue;
      s.dirty = false;
      const h = this.batch.handles[i];
      if (!h) continue;
      if (!s.present && s.fertT <= 0) { h.setVisible(false); continue; }
      h.setVisible(true);
      if (!s.present) {
        h.setColor(0x8ee06a);
        const sc = 0.4 + (1 - s.fertT / FERTILISE_DELAY) * 0.5;
        _m.compose(_p.set(s.x, s.y, s.z), _q.identity(), _s.set(sc, sc, sc));
        this.batch.setMatrixAt(i, _m);
        continue;
      }
      h.setColor(s.rare ? 0xff2a18 : 0xd8cfbe);
      const sc = 1 + s.pop * 0.5;
      _m.compose(_p.set(s.x, s.y, s.z), _q.identity(), _s.set(sc, sc, sc));
      this.batch.setMatrixAt(i, _m);
    }
  }

  private sprout(s: Spot) {
    s.present = true; s.rare = Math.random() < 0.25; s.pop = 1; s.fertT = 0; s.dirty = true;
    this.game.hud.toast('SPREAD!', 'A fertilised neighbour sprouted');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/pop_001.ogg', { volume: 0.35, position: new THREE.Vector3(s.x, s.y + 1, s.z) });
    if (this.presentCount() > OVER_LIMIT) this.overrun();
  }

  private fertilise(from: Spot) {
    const near: Spot[] = [], rest: Spot[] = [];
    for (const s of this.spots) {
      if (s === from || s.present || s.fertT > 0) continue;
      ((s.x - from.x) ** 2 + (s.z - from.z) ** 2 <= FERTILISE_RADIUS * FERTILISE_RADIUS ? near : rest).push(s);
    }
    const byDist = (a: Spot, b: Spot) => (a.x - from.x) ** 2 + (a.z - from.z) ** 2 - ((b.x - from.x) ** 2 + (b.z - from.z) ** 2);
    near.sort(byDist); rest.sort(byDist);
    const targets = near.slice(0, 3);
    if (!targets.length && rest.length) targets.push(rest[0]);
    for (const s of targets) { s.fertT = FERTILISE_DELAY; s.dirty = true; }
    if (targets.length) this.game.hud.toast('FERTILISED!', `${targets.length} neighbour${targets.length > 1 ? 's' : ''} sprout in ${FERTILISE_DELAY}s`);
  }

  private tickFertilise(d: number) {
    for (const s of this.spots) {
      if (s.fertT <= 0) continue;
      s.fertT -= d; s.dirty = true;
      if (s.fertT <= 0) this.sprout(s);
    }
  }

  private overrun() {
    takeUpTo(this.game, PAY.petty, 'patch overran the clearing');
    this.game.hud.toast('PATCH OVERRAN!', `Pruned back - ${PAY.petty} dollars lost`);
    const byDist = this.spots.filter((s) => s.present).sort((a, b) => Math.hypot(b.x - CX, b.z - CZ) - Math.hypot(a.x - CX, a.z - CZ));
    let n = this.presentCount();
    for (const s of byDist) {
      if (n <= 12) break;
      s.present = false; s.fertT = 0; s.dirty = true; n--;
    }
  }

  private pick(s: Spot) {
    if (!this.running || !s.present || !s.rare) return;
    s.present = false; s.dirty = true;
    this.picked++; this.rares++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'rare red shroom' });
    this.game.hud.toast('RARE RED SHROOM!', `+${PAY.job} dollars - neighbours fertilised`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(s.x, s.y + 1, s.z) });
    this.fertilise(s);
    if (this.picked >= 10 && !this.paid10) {
      this.paid10 = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: '10 shrooms picked' });
      this.game.hud.toast('10 SHROOMS!', `Bonus +${PAY.job} dollars`);
    }
    if (this.rares >= 3 && !this.paidRare) {
      this.paidRare = true;
      this.game.bus.emit('cash', { amount: PAY.score, reason: '3 rare shrooms picked' });
      this.game.hud.toast('RARE COLLECTION!', `Bonus +${PAY.score} dollars`);
    }
  }

  private prune(s: Spot) {
    if (!this.running || !s.present || s.rare) return;
    s.present = false; s.dirty = true;
    this.pruned++;
    this.game.hud.toast('PRUNED', 'Common shroom cleared - patch thinned, no spread');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/pop_001.ogg', { volume: 0.35, position: new THREE.Vector3(s.x, s.y + 1, s.z) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearPlayer = Math.hypot(p.x - CX, p.z - CZ) < 20;

    if (!this.running) {
      if (nearPlayer && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'fungi-forager-start', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 6, priority: 5,
          label: `Shroom Patch - ${PAY.petty} dollars entry, 4 minutes`,
          act: () => this.start(),
        });
        this.setHud(`SHROOM PATCH - entry ${PAY.petty} dollars - pick reds, prune commons`);
      } else this.setHud('');
    } else if (this.game.player.vehicle || this.game.dead) this.stop(false);
    else {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) this.stop(true);
      else {
        const ox = p.x - CX, oz = p.z - CZ, od = Math.hypot(ox, oz);
        if (od > PATCH_R + 1) { p.x = CX + (ox / od) * (PATCH_R + 1); p.z = CZ + (oz / od) * (PATCH_R + 1); }
        p.y = this.ground(p.x, p.z);
        this.tickFertilise(d);
        let best: Spot | null = null, bd = 2.3;
        for (const s of this.spots) {
          if (!s.present) continue;
          const dist = Math.hypot(s.x - p.x, s.z - p.z);
          if (dist < bd) { bd = dist; best = s; }
        }
        if (best) {
          if (best.rare) {
            (this.game as any).interact?.offer({
              id: 'fungi-forager-pick', x: best.x, y: best.y + 1, z: best.z, r: 2.3, priority: 8, hold: 0.8,
              label: `Pick the rare red shroom - hold, +${PAY.job} dollars`,
              act: () => this.pick(best!),
            });
          } else {
            (this.game as any).interact?.offer({
              id: 'fungi-forager-prune', x: best.x, y: best.y + 1, z: best.z, r: 2.3, priority: 8, hold: 0.6,
              label: 'Prune the common shroom - hold, no spread',
              act: () => this.prune(best!),
            });
          }
        }
        this.setHud(`SHROOMS ${this.picked} - ${this.rares} rare - ${this.pruned} pruned - ${this.presentCount()} growing - ${Math.ceil(this.timeLeft)}s`);
      }
    }

    this.flushSpots(d);
    if (nearPlayer || this.running) this.game.frameBlips.push(this.blip);
    if (dx * dx + dz * dz < 120 * 120) {
      for (const f of this.foragers) {
        const ddx = f.tx - f.x, ddz = f.tz - f.z, dist = Math.hypot(ddx, ddz);
        if (dist < 0.4) {
          const a = Math.random() * Math.PI * 2;
          f.tx = CX + Math.sin(a) * (13 + Math.random() * 5);
          f.tz = CZ + Math.cos(a) * (13 + Math.random() * 5);
        } else {
          f.x += (ddx / dist) * f.speed * d; f.z += (ddz / dist) * f.speed * d;
          f.model.object.position.set(f.x, this.ground(f.x, f.z), f.z);
          f.model.object.rotation.y = Math.atan2(ddx, ddz);
          f.model.locomote(f.speed);
        }
        f.model.update(d);
      }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, picked: this.picked, rares: this.rares, pruned: this.pruned, fertilised: this.spots.filter((s) => s.fertT > 0).length, present: this.presentCount(), timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.batch?.dispose(); this.batch = null;
    this.ring?.remove(); this.ring = null;
    this.beacon?.remove(); this.beacon = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).fungiForager;
  }
}
