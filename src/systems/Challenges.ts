import { markers } from './InstancedMarkers';
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City, rng } from '../world/City';
import { IS_STREAM } from '../ui/play/mode';

const TRAP_KEY = 'havocbay-speedtraps';
const ALL_TRAPS_KEY = 'havocbay-speedtraps-all';
const TAG_KEY = 'havocbay-tags';
const TAG_TOTAL = 30;
const TAG_R = 2.2;

interface Gate {
  axis: 'x' | 'z'; fixed: number; at: number;
  mat: THREE.MeshStandardMaterial; flashUntil: number; prevSign: number; lastHit: number;
}

interface Tag {
  x: number; z: number; y: number; group: THREE.Group; icon: THREE.Mesh; ring: THREE.Mesh; phase: number; lastPing: number;
}

/** 10 emissive speed-trap arches across the grid + 30 hidden glowing tags.
 *  Crossing a gate in the player's car records its best speed (localStorage) and
 *  pays cash only on a new personal best; tags are collected on foot or in a car. */
export class Challenges implements System {
  private gates: Gate[] = [];
  private tags: Tag[] = [];
  private collected = new Set<number>();
  private crossed = new Set<number>();
  private allTrapsDone = false;
  private counter: HTMLDivElement;
  private lastCounter = '';
  private _v = new THREE.Vector3();
  private _sparks(v: { position: { x: number; y: number; z: number } } | null, x: number, y: number, z: number, opts: Record<string, number>) { this._v.set(x, y, z); if (v) this._v.copy(v.position).setY(1); (this.game as any).fx?.emit?.('sparks', this._v, opts); }
  private tagGeo = new THREE.OctahedronGeometry(0.34);
  private tagMat = new THREE.MeshStandardMaterial({ color: 0xffd700, emissive: 0xffb800, emissiveIntensity: 2.2, roughness: 0.3, metalness: 0.2 });
  private tagRingMat = new THREE.MeshBasicMaterial({ color: 0xffd700, transparent: true, opacity: 0.8, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });

  constructor(private game: Game) {
    this.buildGates();
    const savedBests = this.loadBests();
    for (const i of Object.keys(savedBests)) if (savedBests[+i] > 0) this.crossed.add(+i);
    try { this.allTrapsDone = localStorage.getItem(ALL_TRAPS_KEY) === '1'; } catch { /* storage unavailable */ }
    if (this.allTrapsDone) this.applyAllTrapsGold(true);
    this.seedTags();
    try {
      const saved = JSON.parse(localStorage.getItem(TAG_KEY) ?? '[]') as number[];
      for (const i of saved) if (this.tags[i]) { this.collected.add(i); this.tags[i].group.visible = false; }
    } catch { /* fresh run */ }
    (game as any).challenges = this;
    this.counter = document.createElement('div');
    this.counter.id = 'challenge-tags';
    if (IS_STREAM) this.counter.style.setProperty('display', 'none', 'important'); // a player's counter; on the stream it sat under the model panel
    this.setCounter();
    (document.getElementById('ui') ?? document.body).appendChild(this.counter);
    const style = document.createElement('style');
    style.textContent = `#challenge-tags { position:absolute; left:26px; bottom:272px; font-family:'Bebas Neue'; font-size:24px; letter-spacing:3px; color:#ffd700; text-shadow:0 2px 8px rgba(0,0,0,.9), 0 0 14px rgba(255,180,0,.6); }`;
    document.head.appendChild(style);
  }

  private buildGates() {
    const P = City.PITCH;
    // [axis, road centre, along-road position]: 'z' gates span a vertical road (x = fixed).
    const defs: [Gate['axis'], number, number][] = [
      ['z', -4 * P, -3 * P + 27], ['z', -2 * P, -P + 27], ['z', 0, P + 27],
      ['z', 2 * P, 3 * P + 27], ['z', 4 * P, 2 * P + 27],
      ['x', -4 * P, -3 * P + 27], ['x', -2 * P, -P + 27], ['x', 0, P + 27],
      ['x', 2 * P, 3 * P + 27], ['x', 4 * P, 2 * P + 27],
    ];
    const postGeo = new THREE.BoxGeometry(0.35, 8.1, 0.35); // beam above the chase camera (about 5 m up)
    const beamGeo = new THREE.BoxGeometry(20.2, 0.5, 0.5);
    const stripeGeo = new THREE.BoxGeometry(19.6, 0.06, 0.4);
    for (const [axis, fixed, at] of defs) {
      const mat = new THREE.MeshStandardMaterial({ color: 0xff9a1f, emissive: 0xff8c00, emissiveIntensity: 1.6, roughness: 0.4 });
      const group = new THREE.Group(); group.name = 'speed-gate'; // (the stream show films without them)
      const perp = axis === 'z' ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
      const centre = axis === 'z' ? new THREE.Vector3(fixed, 0, at) : new THREE.Vector3(at, 0, fixed);
      for (const s of [-1, 1]) {
        const post = new THREE.Mesh(postGeo, mat);
        post.position.copy(centre).addScaledVector(perp, s * 9.8); post.position.y = 4.05;
        group.add(post);
      }
      const beam = new THREE.Mesh(beamGeo, mat);
      beam.position.set(centre.x, 8.2, centre.z);
      if (axis === 'x') beam.rotation.y = Math.PI / 2;
      group.add(beam);
      const stripe = new THREE.Mesh(stripeGeo, mat);
      stripe.position.set(centre.x, 0.05, centre.z);
      if (axis === 'x') stripe.rotation.y = Math.PI / 2;
      group.add(stripe);
      this.game.gfx.scene.add(group);
      this.gates.push({ axis, fixed, at, mat, flashUntil: 0, prevSign: 0, lastHit: 0 });
    }
  }

  private seedTags() {
    const R = rng(0x7a62026);
    const { PITCH, HALF, BLOCK, SIDEWALK } = City;
    const edge = BLOCK / 2 - SIDEWALK / 2;
    const spots: [number, number, number][] = [];
    // 18 sidewalk edges (like pickups, but sparser / seed-own).
    for (let i = 0; i < 18; i++) {
      const bi = Math.floor(R() * (2 * HALF)) - HALF;
      const bj = Math.floor(R() * (2 * HALF)) - HALF;
      const cx = (bi + 0.5) * PITCH, cz = (bj + 0.5) * PITCH;
      const side = Math.floor(R() * 4), t = (R() - 0.5) * (BLOCK - SIDEWALK - 2);
      spots.push([side === 0 ? cx - edge : side === 1 ? cx + edge : cx + t, side === 2 ? cz - edge : side === 3 ? cz + edge : cz + t, 0.18]);
    }
    // 6 kerb corners at intersections.
    for (let i = 0; i < 6; i++) {
      const k = Math.floor(R() * (2 * HALF + 1)) - HALF;
      const j = Math.floor(R() * (2 * HALF + 1)) - HALF;
      spots.push([k * PITCH + (R() < 0.5 ? -10.5 : 10.5), j * PITCH + (R() < 0.5 ? -10.5 : 10.5), 0]);
    }
    // 6 park centres when parks exist (open ground, no buildings), else more sidewalk edges.
    const parks = this.game.city.parks;
    for (let i = 0; i < 6; i++) {
      if (parks.length) {
        const p = parks[Math.floor(R() * parks.length)];
        spots.push([p.x + (R() < 0.5 ? -13 : 13), p.z + (R() < 0.5 ? -13 : 13), 0.2]);
      } else {
        spots.push([(Math.floor(R() * (2 * HALF)) - HALF + 0.5) * PITCH, (Math.floor(R() * (2 * HALF)) - HALF + 0.5) * PITCH, 0.18]);
      }
    }
    for (const [x, z, y] of spots.slice(0, TAG_TOTAL)) {
      const group = new THREE.Group();
      const icon = new THREE.Mesh(this.tagGeo, this.tagMat);
      icon.position.y = 0.55;
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.62, 24), this.tagRingMat);
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.06;
      group.add(icon, ring);
      group.position.set(x, y, z);
      this.game.gfx.scene.add(group);
      { const mk = markers(this.game); mk.adopt(icon); mk.adopt(ring); }
      this.tags.push({ x, z, y, group, icon, ring, phase: Math.random() * Math.PI * 2, lastPing: -Infinity });
    }
  }

  /** Counter text, with ` · Nm` for the nearest uncollected tag while it is within 25 m. */
  private setCounter(nearestM: number | null = null) {
    const text = nearestM === null ? `TAGS ${this.collected.size}/${TAG_TOTAL}` : `TAGS ${this.collected.size}/${TAG_TOTAL} · ${nearestM} m`;
    if (text !== this.lastCounter) { this.lastCounter = text; this.counter.textContent = text; }
  }

  /** Clear collected tags and re-show every tag (cheat `reset tags`). Returns tags cleared. */
  resetTags(): number {
    const cleared = this.collected.size;
    this.collected.clear();
    for (const t of this.tags) { t.group.visible = true; t.lastPing = -Infinity; }
    this.setCounter();
    try { localStorage.removeItem(TAG_KEY); } catch { /* storage unavailable */ }
    return cleared;
  }

  private loadBests(): Record<number, number> {
    try { return JSON.parse(localStorage.getItem(TRAP_KEY) ?? '{}') as Record<number, number>; } catch { return {}; }
  }

  private applyAllTrapsGold(on: boolean) {
    for (const gate of this.gates) {
      gate.mat.color.setHex(on ? 0xffd700 : 0xff9a1f);
      gate.mat.emissive.setHex(on ? 0xffb800 : 0xff8c00);
    }
  }

  /** Clear gate bests + the all-gates bonus flag and restore orange beams (cheat `reset traps`). */
  resetTraps(): number {
    const cleared = Object.keys(this.loadBests()).length;
    this.crossed.clear();
    this.allTrapsDone = false;
    for (const gate of this.gates) { gate.flashUntil = 0; gate.prevSign = 0; }
    this.applyAllTrapsGold(false);
    try { localStorage.removeItem(TRAP_KEY); localStorage.removeItem(ALL_TRAPS_KEY); } catch { /* storage unavailable */ }
    return cleared;
  }

  private checkAllTraps(bests: Record<number, number>, idx = -1) {
    if (this.allTrapsDone || this.gates.length === 0) return;
    for (let i = 0; i < this.gates.length; i++) if (!(bests[i] > 0)) return;
    this.allTrapsDone = true;
    try { localStorage.setItem(ALL_TRAPS_KEY, '1'); } catch { /* storage full */ }
    this.applyAllTrapsGold(true);
    this.game.bus.emit('cash', { amount: 1000, reason: 'speedTrapAll' });
    this.game.hud.toast('ALL TRAPS!', 'ALL 10 GATES · +$1000');
    this.game.shake = Math.max(this.game.shake, 0.02);
    this._sparks(this.game.player.vehicle, 0, 1, 0, { count: 24, intensity: 1.2 });
    if (idx >= 0 && idx < this.gates.length) {
      const gate = this.gates[idx];
      const cx = gate.axis === 'z' ? gate.fixed : gate.at;
      const cz = gate.axis === 'z' ? gate.at : gate.fixed;
      this._sparks(null, cx, 2.5, cz, { count: 36, intensity: 1.6, color: 0xffd700 });
    }
  }

  /** ` · TRAPS n/10` while the all-gates bonus is still being chased (empty once done). */
  private trapsLine(bests: Record<number, number>): string {
    if (this.allTrapsDone || this.gates.length === 0) return '';
    const n = Object.values(bests).filter((v) => v > 0).length;
    return n < this.gates.length ? ` · TRAPS ${n}/${this.gates.length}` : '';
  }

  private onGate(gate: Gate, idx: number, kmh: number) {
    const bests = this.loadBests();
    const prev = bests[idx] ?? 0;
    const isBest = kmh > prev;
    gate.flashUntil = this.game.time + 0.7;
    gate.lastHit = this.game.time;
    if (isBest) {
      this.crossed.add(idx);
      bests[idx] = kmh;
      try { localStorage.setItem(TRAP_KEY, JSON.stringify(bests)); } catch { /* storage full */ }
      const cash = 50 + Math.floor(kmh / 10) * 10;
      this.game.bus.emit('cash', { amount: cash, reason: 'speedTrap' });
      this.game.hud.toast(`SPEED TRAP · ${kmh} KM/H`, `NEW BEST · +$${cash}${this.trapsLine(bests)}`);
    } else {
      this.game.hud.toast(`SPEED TRAP · ${kmh} KM/H`, `BEST ${prev} KM/H${this.trapsLine(bests)}`);
    }
    this.game.shake = Math.max(this.game.shake, 0.012);
    this._sparks(this.game.player.vehicle, gate.fixed, 1, gate.at, { count: 10, intensity: 0.8 });
    this.checkAllTraps(bests, idx);
  }

  update(dt: number) {
    const g = this.game;
    if (g.dead) return;
    const pl = g.player;
    const v = pl.vehicle;
    let nearestIdx = -1, nearestD2 = 40 * 40;
    if (v && !v.destroyed && v.driver === 'player' && Math.abs(v.speed) > 20) {
      for (let i = 0; i < this.gates.length; i++) {
        if (this.crossed.has(i)) continue;
        const gate = this.gates[i];
        const cx = gate.axis === 'z' ? gate.fixed : gate.at;
        const cz = gate.axis === 'z' ? gate.at : gate.fixed;
        const dx = v.position.x - cx, dz = v.position.z - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 < nearestD2) { nearestD2 = d2; nearestIdx = i; }
      }
    }
    for (let i = 0; i < this.gates.length; i++) {
      const gate = this.gates[i];
      const cx = gate.axis === 'z' ? gate.fixed : gate.at;
      const cz = gate.axis === 'z' ? gate.at : gate.fixed;
      const dx = pl.position.x - cx, dz = pl.position.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < 150 * 150) {
        if (i === nearestIdx) g.frameBlips.push({ x: cx, z: cz, color: v && Math.abs(v.speed) > 30 ? '#ffffff' : '#ffd700', size: 15 + Math.sin(g.time * 10) * 5 });
        else g.frameBlips.push({ x: cx, z: cz, color: this.allTrapsDone ? '#ffd700' : '#ff9a1f' });
      }
      if (v && !v.destroyed && v.driver === 'player' && v.grounded >= 1) {
        const along = gate.axis === 'z' ? v.position.z - gate.at : v.position.x - gate.at;
        const lateral = gate.axis === 'z' ? Math.abs(v.position.x - gate.fixed) : Math.abs(v.position.z - gate.fixed);
        if (lateral < 10) {
          const sign = Math.sign(along);
          if (sign !== 0 && gate.prevSign !== 0 && sign !== gate.prevSign && g.time - gate.lastHit > 1) {
            const kmh = Math.round(Math.abs(v.speedKmh));
            if (kmh >= 30) this.onGate(gate, i, kmh);
          }
          if (sign !== 0) gate.prevSign = sign;
        } else gate.prevSign = 0;
      }
      gate.mat.emissiveIntensity = g.time < gate.flashUntil ? 4.5 : i === nearestIdx ? 3.2 + Math.sin(g.time * 10) * 1.6 : 1.6 + Math.sin(g.time * 3 + i * 1.7) * 0.35;
    }
    let nearestTagIdx = -1, nearestTagD2 = Infinity;
    for (let i = 0; i < this.tags.length; i++) {
      const t = this.tags[i];
      if (this.collected.has(i)) continue;
      const dx = pl.position.x - t.x, dz = pl.position.z - t.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < 150 * 150) {
        t.icon.rotation.y += dt * 2.6;
        t.icon.position.y = 0.55 + Math.sin(g.time * 2.4 + t.phase) * 0.14;
        const s = 1 + Math.sin(g.time * 3 + t.phase) * 0.14;
        t.ring.scale.set(s, s, 1);
      }
      if (d2 < nearestTagD2 && Math.abs(pl.position.y - t.y) < 3) { nearestTagD2 = d2; nearestTagIdx = i; }
      if (d2 < 150 * 150 && Math.abs(pl.position.y - t.y) < 3) g.frameBlips.push({ x: t.x, z: t.z, color: '#ffd700' });
      if (d2 < 25 * 25 && Math.abs(pl.position.y - t.y) < 3 && g.time - t.lastPing >= (d2 < 12 * 12 ? 1.2 : 2.5)) {
        t.lastPing = g.time;
        g.bus.emit('ping', { kind: 'tag', threshold: d2 < 12 * 12 ? 12 : 25, distance: Math.sqrt(d2), position: this._v.set(t.x, t.y + 0.55, t.z) });
      }
      if (d2 < TAG_R * TAG_R && Math.abs(pl.position.y - t.y) < 3) {
        this.collected.add(i);
        t.group.visible = false;
        try { localStorage.setItem(TAG_KEY, JSON.stringify([...this.collected])); } catch { /* storage full */ }
        const bonus = this.collected.size >= TAG_TOTAL ? 1000 : 25;
        g.bus.emit('cash', { amount: bonus, reason: 'tag' });
        g.hud.toast('TAG FOUND', this.collected.size >= TAG_TOTAL ? `ALL ${TAG_TOTAL} TAGS · +$${bonus}` : `TAGS ${this.collected.size}/${TAG_TOTAL} · +$${bonus}`);
        g.shake = Math.max(g.shake, 0.012);
        (g as any).fx?.emit?.('sparks', this._v.set(t.x, t.y + 0.55, t.z), { count: 12, intensity: 0.9 });
      }
    }
    if (nearestTagIdx >= 0 && this.collected.has(nearestTagIdx)) nearestTagD2 = Infinity;
    this.setCounter(nearestTagD2 < 25 * 25 ? Math.round(Math.sqrt(nearestTagD2)) : null);
  }
}
