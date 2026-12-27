/**
 * S148 — The Daily Life job boards. 48 people in 12 trades have a home block and a work block. At commuting hours those near the player walk
 * there as normal pedestrians (ai/Pedestrians: same bodies, same crowd limit): on the pavements, over the road only at the crossings.
 * Outside those hours nobody stands around; the pupils' way to school is in KidsLife. Six sidewalk job boards
 * list 3 shift slots each: press E to sign on (A/D pick, hold E 2 s), then
 * hold E for 2 s at 4 marked task points in order for 120-250 dollars.
 * Workers greet a wanted-free player within 4 m. One merged mesh for the boards. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { interiorSpots } from '../world/Interiors';
import type { LookKind } from '../entities/CharacterModel';
import type { Pedestrians } from '../ai/Pedestrians';
import type { Ped } from '../ai/PedTypes';
import { blockOf, ringSnap, rnd, P as PITCH } from '../ai/PedCommon';

const MAX_DIST = 600;
const OUT_MAX = 8; // commuters on the street at the same time
const ARCHETYPES: { name: string; kind: LookKind; role?: string; greet: string }[] = [
  { name: 'office worker', kind: 'business', greet: 'Morning! Lovely day for a commute.' },
  { name: 'docker', kind: 'worker', role: 'hivis', greet: 'Watch the crates, mate!' },
  { name: 'nurse', kind: 'casual', greet: 'Hope you are feeling well today.' },
  { name: 'teacher', kind: 'business', greet: 'Class starts at nine sharp!' },
  { name: 'driver', kind: 'casual', greet: 'Right lane, always!' },
  { name: 'cook', kind: 'casual', greet: 'Fresh out of the oven!' },
  { name: 'clerk', kind: 'business', greet: 'Forms on the counter, please.' },
  { name: 'mechanic', kind: 'worker', greet: 'Bring it to the bay!' },
  { name: 'guard', kind: 'business', greet: 'All clear. Have a good one.' },
  { name: 'cleaner', kind: 'worker', greet: 'Shine of the day!' },
  { name: 'shop assistant', kind: 'casual', greet: 'Can I help you find anything?' },
  { name: 'gardener', kind: 'worker', greet: 'These hedges do not trim themselves!' },
];
const BOARDS: { x: number; z: number }[] = [
  { x: -41, z: -41 }, { x: 41, z: -41 }, { x: -164, z: 41 },
  { x: 164, z: -41 }, { x: 41, z: -123 }, { x: -123, z: 123 },
];
const FALLBACK_SPOTS: { name: string; x: number; z: number }[] = [
  { name: 'Starlite Diner', x: 41, z: 41 }, { name: 'Pelican Pantry', x: -41, z: 41 },
  { name: 'Club Marea', x: -164, z: 41 }, { name: 'Thread & Tide', x: 82, z: -41 },
  { name: 'Brass & Barrel', x: -82, z: -41 }, { name: 'Hotel Fortuna', x: 205, z: 41 },
  { name: 'Neon Strip', x: 164, z: 41 }, { name: 'Rust Docks', x: -287, z: 41 },
  { name: 'Sunset Shore', x: 41, z: 369 }, { name: 'Midline', x: -123, z: 41 },
  { name: 'Crown Heights', x: -41, z: -123 }, { name: 'Palm Flats', x: 205, z: -41 },
];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

interface Worker { arch: number; homeX: number; homeZ: number; workX: number; workZ: number; leaveAt: number; homeAt: number; ped: Ped | null; done: '' | 'work' | 'home' }

export class DailyLife implements System {
  private boardMesh!: THREE.Mesh;
  private workers: Worker[] = [];
  private spotsReady = false;
  private tickT = 0; private greetT = 0;
  private hint: HTMLDivElement;
  private holdT = 0; private holdKey = '';
  private slot = 0;
  private shift: { board: number; slot: number; tasks: { x: number; z: number }[]; ti: number; until: number; hold: number; hx: number; hz: number } | null = null;
  private pos = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).dailyLife = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const boardParts: THREE.BufferGeometry[] = [];
    for (const b of BOARDS) {
      const post = new THREE.BoxGeometry(0.14, 2.3, 0.14); post.translate(b.x, 1.15, b.z); boardParts.push(tint(flat(post), 0x4a4a52));
      const panel = new THREE.BoxGeometry(1.7, 1.25, 0.08); panel.translate(b.x, 1.85, b.z); boardParts.push(tint(flat(panel), 0x1e5a8a));
      const back = new THREE.BoxGeometry(1.58, 1.13, 0.02); back.translate(b.x, 1.85, b.z - 0.05); boardParts.push(tint(flat(back), 0xe8e4d8));
      for (let s = 0; s < 3; s++) {
        const strip = new THREE.BoxGeometry(1.4, 0.3, 0.02); strip.translate(b.x, 2.12 - s * 0.36, b.z - 0.07);
        boardParts.push(tint(flat(strip), [0xffd76a, 0x7ad6ff, 0xff9a6a][s]));
      }
      const dot = new THREE.SphereGeometry(0.07, 8, 6); dot.translate(b.x + 0.7, 2.12, b.z - 0.09); boardParts.push(tint(flat(dot), 0xff4040));
    }
    this.boardMesh = new THREE.Mesh(mergeGeometries(boardParts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }));
    this.boardMesh.name = 'daily-life-boards'; this.boardMesh.castShadow = true;
    this.game.gfx.scene.add(this.boardMesh);
  }

  /** Lazy: interiorSpots() is cached after the first City build; call on first update. */
  private buildWorkers() {
    if (this.spotsReady) return; this.spotsReady = true;
    const rng = mulberry32(148);
    const spots: { name: string; x: number; z: number; y: number }[] = [];
    try {
      for (const s of interiorSpots()) {
        const b = s.bounds; const cx = (b[0] + b[3]) / 2, cz = (b[2] + b[5]) / 2;
        spots.push({ name: s.name, x: cx, z: cz, y: b[1] });
        if (s.seats.length >= 4) spots.push({ name: s.name, x: s.seats[0], z: s.seats[2], y: s.seats[1] });
      }
    } catch { /* fall through to fallbacks */ }
    while (spots.length < 12) { const f = FALLBACK_SPOTS[spots.length % FALLBACK_SPOTS.length]; spots.push({ name: f.name, x: f.x, z: f.z, y: 0 }); }
    for (let i = 0; i < 48; i++) {
      const arch = i % 12, work = spots[i % spots.length];
      const hx = FALLBACK_SPOTS[i % FALLBACK_SPOTS.length].x + (rng() - 0.5) * 48;
      const hz = FALLBACK_SPOTS[i % FALLBACK_SPOTS.length].z + (rng() - 0.5) * 48;
      this.workers.push({
        arch, homeX: hx, homeZ: hz, workX: work.x, workZ: work.z,
        leaveAt: 7.3 + rng() * 1.4, homeAt: 17.0 + rng() * 1.5,
        ped: null, done: '',
      });
    }
  }

  /** Every 1.5 s: let go of people who are gone, and send one more commuter on the way while the hour and the crowd limit allow it. */
  private commute(tod: number) {
    const ps = (this.game as any).pedestrians as Pedestrians | undefined; if (!ps?.beh) return;
    let out = 0; for (const w of this.workers) { if (w.ped && (!w.ped.alive || !ps.peds.includes(w.ped))) w.ped = null; if (w.ped) out++; }
    const morning = tod >= 7.3 && tod < 9.2, evening = tod >= 17 && tod < 19; if (!morning && !evening) return;
    if (out >= OUT_MAX || ps.peds.length >= ps.cap - 3 || ps.beh.queue.length > 4) return;
    const n = this.workers.length, start = (Math.random() * n) | 0;
    for (let i = 0; i < n; i++) {
      const w = this.workers[(start + i) % n], trip = morning ? 'work' as const : 'home' as const;
      if (w.ped || w.done === trip || tod < (morning ? w.leaveAt : w.homeAt)) continue;
      const fx = morning ? w.homeX : w.workX, fz = morning ? w.homeZ : w.workZ, tx = morning ? w.workX : w.homeX, tz = morning ? w.workZ : w.homeZ;
      const at = ringSnap(blockOf(fx), blockOf(fz), fx, fz, 0); if (!ps.canSpawnAt(at.x, at.z)) continue;
      const a = ARCHETYPES[w.arch]; w.done = trip;
      ps.beh.queue.push({ x: at.x, z: at.z, yaw: 0, kind: a.kind, role: a.role, expire: this.game.time + 6, setup: (p) => {
        w.ped = p; p.speed = rnd(1.3, 1.55); p.jay = false; p.goal = ps.beh.shopGoal(blockOf(tx), blockOf(tz), 'shop', rnd(6, 12));
      } });
      return;
    }
  }

  private nearBoard(): number {
    const p = this.game.player.position;
    if (this.game.player.vehicle) return -1;
    for (let i = 0; i < BOARDS.length; i++) if (Math.hypot(p.x - BOARDS[i].x, p.z - BOARDS[i].z) < 3.2) return i;
    return -1;
  }

  update(dt: number) {
    this.buildWorkers();
    const g = this.game, tod = g.gfx.timeOfDay, p = g.player.position;
    this.tickT -= dt; if (this.tickT <= 0) { this.tickT = 1.5; this.commute(tod); }
    this.handleShift(dt);
    this.handleBoard(dt);
    this.greet(dt, p.x, p.z);
    if (this.shift) {
      const t = this.shift.tasks[this.shift.ti];
      if (Math.hypot(p.x - t.x, p.z - t.z) < MAX_DIST) g.frameBlips.push({ x: t.x, z: t.z, color: '#ffd76a' });
    }
  }

  private handleBoard(dt: number) {
    const idx = this.shift ? -1 : this.nearBoard();
    if (idx >= 0) {
      this.hint.style.opacity = '1';
      this.hint.textContent = `E - Job board: A/D pick slot ${this.slot + 1} of 3, hold E to sign on`;
      if (this.game.input.pressed('KeyA')) this.slot = (this.slot + 2) % 3;
      if (this.game.input.pressed('KeyD')) this.slot = (this.slot + 1) % 3;
      if (this.game.input.down('KeyE')) {
        this.holdT += dt;
        if (this.holdT >= 2) { this.holdT = 0; this.startShift(idx); }
      } else this.holdT = 0;
    } else if (!this.shift) { this.hint.style.opacity = '0'; this.holdT = 0; }
  }

  private startShift(boardIdx: number) {
    const b = BOARDS[boardIdx];
    const spots = interiorSpots();
    const near = [...spots].sort((a, c) => Math.hypot(a.door[0] - b.x, a.door[2] - b.z) - Math.hypot(c.door[0] - b.x, c.door[2] - b.z))[0];
    const door = near ? near.door : [b.x, 0, b.z + 8];
    const tasks = [
      { x: door[0] + 3, z: door[2] + 3 }, { x: door[0] - 3, z: door[2] + 3 },
      { x: door[0], z: door[2] - 4 }, { x: b.x + (this.slot - 1) * 6, z: b.z + 4 },
    ];
    this.shift = { board: boardIdx, slot: this.slot, tasks, ti: 0, until: this.game.time + 300, hold: 0, hx: 0, hz: 0 };
    this.game.hud.toast('SHIFT STARTED', `Slot ${this.slot + 1} at ${near?.name ?? 'the block'} - 4 tasks, 5 minutes`);
    this.game.bus.emit('mission', { kind: 'start', id: 'dailylife', text: 'Job board shift' });
  }

  private handleShift(dt: number) {
    const s = this.shift; if (!s) return;
    const p = this.game.player.position;
    if (this.game.time > s.until) {
      this.shift = null; this.hint.style.opacity = '0';
      this.game.hud.toast('SHIFT FAILED', 'Out of time - the board took your slot');
      return;
    }
    const t = s.tasks[s.ti];
    const d = Math.hypot(p.x - t.x, p.z - t.z);
    if (d < 2.6) {
      if (s.hx === 0 && s.hz === 0) { s.hx = p.x; s.hz = p.z; }
      if (Math.hypot(p.x - s.hx, p.z - s.hz) > 2.5) { s.hold = 0; s.hx = p.x; s.hz = p.z; }
      else s.hold += dt;
      this.hint.style.opacity = '1';
      this.hint.textContent = `TASK ${s.ti + 1} of 4 - hold E... ${Math.round(s.hold * 100)}%`;
      if (this.game.input.down('KeyE') && s.hold >= 2) {
        s.hold = 0; s.hx = 0; s.hz = 0; s.ti++;
        this.game.bus.emit('mission', { kind: 'objective', id: 'dailylife', text: `Task ${s.ti} done` });
        if (s.ti >= s.tasks.length) {
          const pay = 120 + s.slot * 40 + Math.floor(Math.random() * 51);
          this.shift = null; this.hint.style.opacity = '0';
          this.game.bus.emit('cash', { amount: pay, reason: 'job board shift' });
          this.game.hud.toast('SHIFT DONE', `+${pay} dollars`);
        }
      }
    } else {
      s.hold = 0;
      this.hint.style.opacity = '1';
      this.hint.textContent = `SHIFT - task ${s.ti + 1} of 4, ${Math.max(0, Math.ceil(s.until - this.game.time))}s left`;
    }
  }

  private greet(dt: number, px: number, pz: number) {
    this.greetT -= dt;
    if (this.greetT > 0 || this.game.wanted.level > 0 || this.game.player.vehicle) return;
    for (const w of this.workers) {
      const q = w.ped; if (!q || !q.alive || q.state === 'flee') continue;
      const d = Math.hypot(q.position.x - px, q.position.z - pz);
      if (d < 4 && d > 0.5) {
        this.greetT = 6;
        this.game.bus.emit('bark', { text: ARCHETYPES[w.arch].greet, position: this.pos.copy(q.position), kind: 'greet' });
        return;
      }
    }
  }

  debug() {
    const p = this.game.player.position;
    let commuting = 0; for (const w of this.workers) if (w.ped) commuting++;
    const board = BOARDS.some((b) => Math.hypot(b.x - p.x, b.z - p.z) < MAX_DIST);
    return {
      active: this.workers.length > 0, visible: commuting > 0 || board, workers: this.workers.length, commuting,
      onShift: !!this.shift, slot: this.slot,
      hour: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }
}
