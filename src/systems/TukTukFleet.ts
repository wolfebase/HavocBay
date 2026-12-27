/**
 * S304 - Tuk-tuk taxi fleet. 8 bright three-wheelers weave short-hop loops
 * around the downtown grid (no 'tuk-tuk' kind exists in VEHICLE_SPECS, so
 * they are one instanced procedural mesh: 1 draw, no physics bodies - cheap
 * on the 14 fps live stream). 12 signed fare boards + a depot kiosk at
 * (41,-41) in one merged kit. Press E at a board for a 3-dollar hop to the
 * next board on that loop; press E at the depot for a 5-minute driver
 * shift: your assigned tuk follows you and each board you stop at picks
 * up a passenger. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const N_TUK = 8, N_BOARDS = 12, N_WAIT = 16;
const FARE = 3, SHIFT_SECS = 300, MAX_D = 600;
const DEPOT = { x: 41, z: -41 };
const PAINTS = [0xffc42e, 0xff5a5a, 0x2fd6c9, 0x5aa2ff, 0x8dff5a, 0xff7ac8, 0xff8a3c, 0xd8d8e0];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return tint(flat(g), hex);
};
const cyl = (r: number, h: number, x: number, y: number, z: number, hex: number, seg = 8, rx = 0, rz = 0) => {
  const g = new THREE.CylinderGeometry(r, r, h, seg); if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
};

/** Three-wheeler, +Z forward: tub, canopy, cowl, driver, one front + two rear wheels. */
function tukGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [
    box(1.35, 0.55, 2.5, 0, 0.62, 0.1, 0xffffff),          // tub (painted by instanceColor)
    box(1.05, 0.5, 1.15, 0, 1.05, -0.35, 0xf2ede2),      // driver bench
    box(1.25, 0.06, 1.5, 0, 1.42, -0.15, 0x27313d),      // roof slab
    box(0.06, 0.85, 0.06, -0.58, 1.05, 0.45, 0x27313d), box(0.06, 0.85, 0.06, 0.58, 1.05, 0.45, 0x27313d),
    box(0.06, 0.85, 0.06, -0.58, 1.05, -0.75, 0x27313d), box(0.06, 0.85, 0.06, 0.58, 1.05, -0.75, 0x27313d),
    box(1.15, 0.62, 0.55, 0, 0.95, 1.18, 0xffe9a8),       // front cowl
    box(0.9, 0.12, 0.5, 0, 1.12, 1.18, 0xffe9a8),         // headlamp bar
    cyl(0.32, 0.18, 0, 0.32, 1.45, 0x17191d, 10, Math.PI / 2), // front wheel
    cyl(0.3, 0.18, -0.62, 0.3, -0.95, 0x17191d, 10, Math.PI / 2),
    cyl(0.3, 0.18, 0.62, 0.3, -0.95, 0x17191d, 10, Math.PI / 2),
    cyl(0.07, 0.55, 0, 1.02, 0.55, 0x111111, 6, Math.PI / 2), // handlebar
    cyl(0.22, 0.5, 0, 1.35, -0.15, 0xffd9a0, 8),           // driver torso
    cyl(0.16, 0.16, 0, 1.68, -0.15, 0xf0c8a0, 8),          // driver head
  ];
  return mergeGeometries(p, false)!;
}

function personGeometry(): THREE.BufferGeometry {
  return mergeGeometries([
    cyl(0.2, 0.95, 0, 0.85, 0, 0xffffff, 7),               // coat (instance colour)
    cyl(0.14, 0.16, 0, 1.5, 0, 0xf0c8a0, 8),               // head
    box(0.32, 0.3, 0.12, 0, 0.95, 0.16, 0x27313d),         // parcel box
  ], false)!;
}

interface Board { x: number; z: number; loop: number; name: string; }
interface Loop { pts: { x: number; z: number }[]; name: string; }

// Road-centre loops offset +4.6 m to a running lane; corners are crossings.
const LOOPS: Loop[] = [
  { name: 'Midline Loop', pts: [{ x: -164, z: -82 }, { x: 164, z: -82 }, { x: 164, z: 82 }, { x: -164, z: 82 }] },
  { name: 'Neon Loop', pts: [{ x: -246, z: -164 }, { x: 246, z: -164 }, { x: 246, z: 41 }, { x: -246, z: 41 }] },
  { name: 'Crown Loop', pts: [{ x: -82, z: -246 }, { x: 82, z: -246 }, { x: 82, z: 246 }, { x: -82, z: 246 }] },
  { name: 'Shore Loop', pts: [{ x: -328, z: 164 }, { x: 328, z: 164 }, { x: 328, z: 328 }, { x: -328, z: 328 }] },
];
const BOARDS: Board[] = [
  { x: -154, z: -71, loop: 0, name: 'Midline West' }, { x: 154, z: -71, loop: 0, name: 'Midline East' },
  { x: 175, z: 92, loop: 0, name: 'Midline Arcade' }, { x: -175, z: 92, loop: 0, name: 'Midline Park' },
  { x: -235, z: -153, loop: 1, name: 'Neon Gate' }, { x: 235, z: -153, loop: 1, name: 'Neon Tower' },
  { x: 257, z: 52, loop: 1, name: 'Neon Strip' }, { x: -257, z: 52, loop: 1, name: 'Rust Gate' },
  { x: -71, z: -235, loop: 2, name: 'Crown North' }, { x: 93, z: -235, loop: 2, name: 'Crown Plaza' },
  { x: 93, z: 257, loop: 2, name: 'Shore Steps' }, { x: -71, z: 257, loop: 2, name: 'Shore Market' },
  { x: 339, z: 175, loop: 3, name: 'Shore East' },
];
const lane = (x: number, z: number) => ({ x: x + 4.6, z: z + 4.6 });

export class TukTukFleet implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private mesh!: THREE.InstancedMesh;
  private waiters!: THREE.InstancedMesh;
  private kit!: THREE.Mesh;
  private hint: HTMLDivElement;
  private x = new Float32Array(N_TUK); private z = new Float32Array(N_TUK);
  private yaw = new Float32Array(N_TUK); private seg = new Uint8Array(N_TUK);
  private pause = new Float32Array(N_TUK);
  private speed = new Float32Array(N_TUK); private phase = new Float32Array(N_TUK);
  private lastHint = ''; private visible = false;
  private ride: { tuk: number; to: number } | null = null;
  private shift: { left: number; picked: number; target: number; order: number[]; blocked: number } | null = null;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).tuktuks = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);

    this.mesh = new THREE.InstancedMesh(tukGeometry(), mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.25 }), N_TUK);
    this.mesh.name = 'tuk-tuks'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_TUK; i++) {
      const loop = LOOPS[i % LOOPS.length];
      const start = lane(loop.pts[(i / 2 | 0) % loop.pts.length].x, loop.pts[(i / 2 | 0) % loop.pts.length].z);
      this.x[i] = start.x; this.z[i] = start.z; this.seg[i] = (i / 2 | 0) % loop.pts.length;
      this.speed[i] = 9 + (i % 3) * 1.5; this.phase[i] = i * 1.37;
      this.tmp.setHex(PAINTS[i]); this.mesh.setColorAt(i, this.tmp);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.mesh);

    this.waiters = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), N_WAIT);
    this.waiters.name = 'tuk-waiters'; this.waiters.frustumCulled = false; this.waiters.visible = false;
    this.waiters.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const wc = [0x3fa9ff, 0xff6a5a, 0x7dd87d, 0xf2d06b, 0xc98ae0, 0x5ad0c0];
    for (let i = 0; i < N_WAIT; i++) {
      const b = BOARDS[i % N_BOARDS];
      this.tmp.setHex(wc[i % wc.length]); this.waiters.setColorAt(i, this.tmp);
      this.placePerson(i, b.x + (i % 2 ? 1.4 : -1.4), b.z + ((i / 2 | 0) % 2 ? 1.2 : -1.2), Math.sin(i * 2.1) * 3);
    }
    if (this.waiters.instanceColor) this.waiters.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.waiters);
    this.folk = dressPeople(this.waiters, 'casual', { trial: true, owner: this.waiters });

    this.kit = new THREE.Mesh(this.buildKit(), mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15, side: THREE.DoubleSide }));
    this.kit.name = 'tuk-boards-depot'; this.kit.frustumCulled = false; this.kit.visible = false;
    game.gfx.scene.add(this.kit);

    game.bus.on('impact', () => {
      if (this.shift && this.shift.blocked <= 0) { this.shift.blocked = 10; game.bus.emit('toast', { big: 'TUK-TUK SHIFT', small: 'Hard impact - next pickup held 10 s' }); }
    });
  }

  private buildKit(): THREE.BufferGeometry {
    const p: THREE.BufferGeometry[] = [];
    for (const b of BOARDS) { // pole + sign + roof at every fare board
      p.push(cyl(0.07, 3.1, b.x, 1.55, b.z, 0x27313d, 6));
      p.push(box(2.2, 0.9, 0.12, b.x, 2.7, b.z, 0xffc42e));
      p.push(box(2.24, 0.16, 0.16, b.x, 3.2, b.z, 0x111111));
      p.push(box(2.6, 0.1, 1.2, b.x, 3.55, b.z, 0xff5a3c));
      p.push(cyl(0.06, 0.4, b.x - 0.9, 3.4, b.z, 0x27313d, 6)); p.push(cyl(0.06, 0.4, b.x + 0.9, 3.4, b.z, 0x27313d, 6));
    }
    const d = DEPOT; // depot kiosk hut + counter + canopy
    p.push(box(4.4, 2.6, 3.4, d.x, 1.3, d.z, 0xffe9a8));
    p.push(box(5, 0.18, 4, d.x, 2.75, d.z, 0xff5a3c));
    p.push(box(4.6, 1.0, 0.3, d.x, 0.5, d.z + 1.85, 0x27313d));
    p.push(box(3.2, 0.9, 0.12, d.x, 2.15, d.z + 1.75, 0x2fd6c9));
    p.push(cyl(0.08, 3.4, d.x - 2, 1.7, d.z + 1.9, 0x27313d, 6)); p.push(cyl(0.08, 3.4, d.x + 2, 1.7, d.z + 1.9, 0x27313d, 6));
    p.push(box(4.8, 0.12, 3.8, d.x, 3.55, d.z + 1.0, 0xffc42e));
    return mergeGeometries(p, false)!;
  }

  private place(i: number, x: number, z: number, yaw: number) {
    this.euler.set(0, yaw, 0); this.quat.setFromEuler(this.euler);
    this.mat.compose(this.pos.set(x, 0.18, z), this.quat, this.scl);
    this.mesh.setMatrixAt(i, this.mat);
  }
  private placePerson(i: number, x: number, z: number, yaw: number) {
    this.euler.set(0, yaw, 0); this.quat.setFromEuler(this.euler);
    this.mat.compose(this.pos.set(x, 0.18, z), this.quat, this.scl);
    this.waiters.setMatrixAt(i, this.mat);
  }

  private nearestBoard(p: THREE.Vector3, max: number): { i: number; d: number } {
    let best = -1, bd = max;
    for (let i = 0; i < N_BOARDS; i++) { const d = Math.hypot(p.x - BOARDS[i].x, p.z - BOARDS[i].z); if (d < bd) { bd = d; best = i; } }
    return { i: best, d: bd };
  }
  private pay(n: number): boolean {
    if (this.game.player.cash < n) { this.game.bus.emit('toast', { big: 'TUK-TUK', small: `Need ${n} dollars for that` }); return false; }
    this.game.bus.emit('cash', { amount: -n, reason: 'tuk-tuk' }); return true;
  }

  private startRide(boardIdx: number) {
    // nearest tuk on this board's loop; it turns up and carries the player to the next board
    let tuk = 0, bd = Infinity;
    for (let i = 0; i < N_TUK; i++) if (i % LOOPS.length === BOARDS[boardIdx].loop) {
      const d = Math.hypot(this.x[i] - BOARDS[boardIdx].x, this.z[i] - BOARDS[boardIdx].z); if (d < bd) { bd = d; tuk = i; }
    }
    if (!this.pay(FARE)) return;
    const next = (boardIdx + 1) % N_BOARDS;
    this.ride = { tuk, to: next };
    this.game.player.frozen = true; this.game.player.velocity.set(0, 0, 0);
    this.game.bus.emit('toast', { big: 'TUK-TUK', small: `${BOARDS[boardIdx].name} to ${BOARDS[next].name} - ${FARE} dollars` });
  }
  private endRide() {
    this.ride = null; this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.game.bus.emit('toast', { big: 'ALIGHT', small: 'Thanks - the next tuk is close behind' });
  }
  private startShift() {
    if (this.shift) return;
    const order: number[] = [];
    for (let k = 0; k < 6; k++) order.push((k * 2 + 1) % N_BOARDS);
    this.shift = { left: SHIFT_SECS, picked: 0, target: order[0], order, blocked: 0 };
    this.game.bus.emit('toast', { big: 'DRIVER SHIFT', small: 'Lead your tuk to the marked boards - 6 pickups, 5 minutes' });
  }
  private endShift(ok: boolean) {
    const s = this.shift!; this.shift = null;
    if (ok) { const pay = Math.min(400, 200 + s.picked * 33); this.game.bus.emit('cash', { amount: pay, reason: 'tuk-tuk shift' }); this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `6 pickups - +${pay} dollars` }); }
    else this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: `${s.picked}/6 pickups - the depot keeps the fare box` });
  }

  debug() {
    return { active: this.visible, visible: this.mesh.visible, tuks: N_TUK, boards: N_BOARDS,
      riders: this.ride ? 1 : 0, shift: this.shift ? this.shift.picked : 0,
      hero: { x: +this.x[0].toFixed(1), z: +this.z[0].toFixed(1) } };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    let near = false;
    for (let i = 0; i < N_TUK; i++) if (Math.hypot(p.x - this.x[i], p.z - this.z[i]) < MAX_D) { near = true; break; }
    if (!near && Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) >= MAX_D) {
      this.visible = false; this.mesh.visible = this.waiters.visible = this.kit.visible = false;
      this.setHint(''); return;
    }
    this.visible = true; this.mesh.visible = this.waiters.visible = this.kit.visible = true;

    for (let i = 0; i < N_TUK; i++) {
      const loop = LOOPS[i % LOOPS.length];
      if (this.ride?.tuk === i) { // ride tuk: head straight to the destination board
        const b = BOARDS[this.ride.to];
        const dx = b.x - this.x[i], dz = b.z - this.z[i], d = Math.hypot(dx, dz);
        if (d < 3) { this.endRide(); continue; }
        this.yaw[i] = Math.atan2(dx, dz); this.x[i] += dx / d * Math.min(d, 11 * dt); this.z[i] += dz / d * Math.min(d, 11 * dt);
        p.x = this.x[i] - Math.sin(this.yaw[i]) * 0.4; p.z = this.z[i] - Math.cos(this.yaw[i]) * 0.4; p.y = 0.9;
        g.player.facing = this.yaw[i];
      } else if (this.shift && i === 0) { // your shift tuk trails you, keeping 7 m back
        const dx = p.x - this.x[i], dz = p.z - this.z[i], d = Math.hypot(dx, dz);
        if (d > 7) { this.yaw[i] = Math.atan2(dx, dz); this.x[i] += dx / d * Math.min(d - 7, 10 * dt); this.z[i] += dz / d * Math.min(d - 7, 10 * dt); }
        else this.yaw[i] += Math.sin(g.time * 0.8 + this.phase[i]) * dt * 0.4;
      } else {
        if (this.pause[i] > 0) { this.pause[i] -= dt; }
        else {
          const a = lane(loop.pts[this.seg[i]].x, loop.pts[this.seg[i]].z);
          const b = lane(loop.pts[(this.seg[i] + 1) % loop.pts.length].x, loop.pts[(this.seg[i] + 1) % loop.pts.length].z);
          const dx = b.x - this.x[i], dz = b.z - this.z[i], d = Math.hypot(dx, dz);
          if (d < 0.6) { this.seg[i] = (this.seg[i] + 1) % loop.pts.length; this.pause[i] = 1.4; }
          else {
            this.yaw[i] = Math.atan2(dx, dz) + Math.sin(g.time * 0.9 + this.phase[i]) * 0.06; // weave
            const step = Math.min(d, this.speed[i] * dt);
            this.x[i] += dx / d * step; this.z[i] += dz / d * step;
          }
        }
      }
      this.place(i, this.x[i], this.z[i], this.yaw[i]);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < N_WAIT; i++) { // waiting peds bob in place
      const b = BOARDS[i % N_BOARDS];
      this.placePerson(i, b.x + (i % 2 ? 1.4 : -1.4), b.z + ((i / 2 | 0) % 2 ? 1.2 : -1.2), Math.sin(i * 2.1) + Math.sin(g.time * 1.5 + i) * 0.08);
    }
    this.waiters.instanceMatrix.needsUpdate = true;

    let hint = '';
    if (this.shift) {
      this.shift.left -= dt; if (this.shift.blocked > 0) this.shift.blocked -= dt;
      const b = BOARDS[this.shift.target];
      hint = `SHIFT ${Math.ceil(this.shift.left)}s - PICKUP ${this.shift.picked + 1}/6 at ${b.name}`;
      if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 200) g.frameBlips.push({ x: b.x, z: b.z, color: '#ffc42e' });
      if (this.shift.left <= 0) { this.endShift(this.shift.picked >= 6); }
      else if (Math.hypot(p.x - b.x, p.z - b.z) < 4 && g.input.pressed('KeyE')) {
        if (this.shift.blocked > 0) g.bus.emit('toast', { big: 'TUK-TUK', small: `Held - ${Math.ceil(this.shift.blocked)} s after that impact` });
        else { this.shift.picked++; g.bus.emit('toast', { big: 'PASSENGER', small: `${this.shift.picked}/6 picked up` });
          if (this.shift.picked >= 6) this.endShift(true); else this.shift.target = this.shift.order[this.shift.picked]; }
      }
    } else if (this.ride) hint = `TUK-TUK to ${BOARDS[this.ride.to].name} - E to alight`;
    else if (!g.player.vehicle) {
      const nb = this.nearestBoard(p, 4);
      if (nb.i >= 0) hint = `E - TUK-TUK to ${BOARDS[(nb.i + 1) % N_BOARDS].name} - ${FARE} dollars`;
      else if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 4) hint = 'E - DRIVER SHIFT - 6 pickups in 5 minutes';
      if (nb.i >= 0 && g.input.pressed('KeyE')) this.startRide(nb.i);
      else if (nb.i < 0 && Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 4 && g.input.pressed('KeyE')) this.startShift();
    }
    if (this.ride && g.input.pressed('KeyE')) this.endRide();
    this.setHint(hint);
  }
  private setHint(h: string) {
    if (h === this.lastHint) return; this.lastHint = h;
    this.hint.textContent = h; this.hint.style.opacity = h ? '1' : '0';
  }
}
