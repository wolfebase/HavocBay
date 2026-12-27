/**
 * S199 — The night city. 20:00–06:00 the city changes shift: 48 night-shift
 * workers (6 archetypes x 8) walk home<->work routines as one InstancedMesh
 * of hi-vis figures, with one real Pedestrians.spawnAt / goTo leader per
 * archetype riding the existing sidewalk-ring system. 4 cab queues get real
 * 'taxi' vehicles driven by traffic.adopt(); 2 Neon Strip buskers play
 * 21:00–02:00. Player: E at a queue for a 3 dollar cab ride (frozen, teleports
 * on arrival, like BusNetwork), E at the night kiosk for a 5-minute porter
 * shift (5 hold-E deliveries, 120–250 dollars), E at a busker hat for a
 * 2 dollar tip (+10 HP, 30 s cooldown). Wanted players get no greeting.
 * Director ticks at 1 Hz; workers beyond 600 m of the player are skipped.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import type { Vehicle } from '../entities/Vehicle';
import type { Ped } from '../ai/PedTypes';
import { props } from '../render/PropKit';

const MAXD = 600;
const FARE = 3, TIP = 2, SHIFT_SECS = 300, HOLD = 2;

const ARCH: { name: string; vest: number; speed: number }[] = [
  { name: 'cleaner', vest: 0xd8e83a, speed: 1.35 },
  { name: 'paramedic', vest: 0xff5a4a, speed: 1.6 },
  { name: 'night-bus driver', vest: 0x3ab8ff, speed: 1.2 },
  { name: 'cab driver', vest: 0xffd23a, speed: 1.3 },
  { name: 'late shop assistant', vest: 0xff8ad8, speed: 1.45 },
  { name: 'security guard', vest: 0x9a9aa8, speed: 1.5 },
];
// district anchors [x, z] — home/work blocks for the routines
const ANCHORS: [number, number][] = [
  [-41, -41], [-41, 41], [41, -41], [41, 41], [164, 0], [-164, 41], [123, 123], [41, 369],
];
const QUEUES: [number, number][] = [[-41, 11.5], [152.5, 11.5], [-152.5, 30], [41, 369]];
const BUSKERS: [number, number][] = [[175.5, 57], [152.5, -23]];
const KIOSK: [number, number] = [-41, -41];
const PARCELS: [number, number][] = [[-123, 11.5], [11.5, 41], [41, -41], [-152.5, 30], [41, 41]];
const GREET = ['Night shift, keep it safe.', 'Mind the wet kerbs.', 'Welcome to the night city.', 'All quiet out here.', 'Stay lit, stay kind.'];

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

/** Low-poly night worker, +Z forward: legs, hi-vis vest torso, head. */
function workerGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) parts.push(box(0.22, 0.82, 0.24, s * 0.13, 0.41, 0, 0x2c3440));
  parts.push(box(0.52, 0.68, 0.3, 0, 1.16, 0, 0x3a4a5a)); // torso
  parts.push(box(0.56, 0.16, 0.34, 0, 1.24, 0, 0xd8e83a)); // hi-vis band
  parts.push(box(0.34, 0.08, 0.36, 0, 1.48, 0, 0xd8e83a));
  const head = new THREE.SphereGeometry(0.16, 10, 8); head.translate(0, 1.68, 0);
  parts.push(tint(flat(head), 0xe8b898));
  const cap = new THREE.CylinderGeometry(0.17, 0.17, 0.09, 10); cap.translate(0, 1.8, 0);
  parts.push(tint(flat(cap), 0xd8e83a));
  for (const s of [-1, 1]) parts.push(box(0.13, 0.62, 0.2, s * 0.33, 1.16, 0, 0x3a4a5a)); // arms
  return mergeGeometries(parts, false)!;
}

export class NightLife implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private mesh!: THREE.InstancedMesh;
  private props!: THREE.Mesh;
  private propGroup = new THREE.Group();
  private hint: HTMLDivElement;
  private x = new Float32Array(48); private z = new Float32Array(48);
  private yaw = new Float32Array(48); private phase = new Float32Array(48);
  private tx = new Float32Array(48); private tz = new Float32Array(48);
  private leg = new Uint8Array(48); // 0 home, 1 work
  private dwell = new Float32Array(48);
  private arch = new Uint8Array(48);
  private homeA = new Uint8Array(48); private workA = new Uint8Array(48);
  private leaders: (Ped | null)[] = [null, null, null, null, null, null];
  private leaderCd = 0;
  private taxis: (Vehicle | null)[] = [null, null, null, null];
  private dirT = 0; private announced = false; private greetCd = 0;
  private riding: { from: number; to: number; left: number; total: number } | null = null;
  private shift: { idx: number; hold: number; left: number } | null = null;
  private tipCd = [0, 0];
  private blip: { x: number; z: number; color: string } | null = null;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).nightLife = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);

    this.mesh = new THREE.InstancedMesh(workerGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 48);
    this.mesh.name = 'nightlife-workers'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 48; i++) {
      const a = Math.floor(i / 8);
      this.arch[i] = a;
      this.homeA[i] = i % ANCHORS.length;
      this.workA[i] = (this.homeA[i] + 3 + ((i % 3) + 1)) % ANCHORS.length;
      const [hx, hz] = ANCHORS[this.homeA[i]];
      const j = ((i * 37 + 11) % 17) - 8;
      this.x[i] = hx + j; this.z[i] = hz + ((i * 13) % 11) - 5;
      this.tx[i] = this.x[i]; this.tz[i] = this.z[i];
      this.yaw[i] = Math.random() * Math.PI * 2; this.phase[i] = Math.random() * Math.PI * 2;
      this.dwell[i] = Math.random() * 3;
      this.tmp.setHex(ARCH[a].vest).lerp(new THREE.Color(0xffffff), 0.35);
      this.mesh.setColorAt(i, this.tmp);
      this.place(i);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.mesh);
    this.folk = dressPeople(this.mesh, 'worker', { trial: true, owner: this.mesh });
    this.buildProps();
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
  private place(i: number) {
    this.euler.set(Math.abs(Math.sin(this.game.time * 8 + this.phase[i])) * 0.05, this.yaw[i], Math.sin(this.game.time * 2 + this.phase[i]) * 0.03, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.x[i], this.ground(this.x[i], this.z[i]) + 0.02, this.z[i]);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.mesh.setMatrixAt(i, this.mat);
  }
  private buildProps() {
    this.propGroup.name = 'nightlife-propkit'; this.propGroup.visible = false;
    this.game.gfx.scene.add(this.propGroup);
    const parts: THREE.BufferGeometry[] = [];
    for (const [qx, qz] of QUEUES) {
      // Queues stand on pavements, so keep the sign / bench / lamp on the
      // block side of the nearest vertical street, not back in its lane.
      const away = qx < Math.round(qx / 82) * 82 ? -1 : 1;
      parts.push(box(0.25, 3.4, 0.25, qx + away * 4.5, 1.7, qz + 4.5, 0x555f6a)); // sign pole
      parts.push(box(2.4, 0.7, 0.15, qx + away * 4.5, 3.1, qz + 4.5, 0xffd23a)); // CAB sign
      props.add(this.propGroup, 'bench', { x: qx, y: this.ground(qx, qz + 11), z: qz + 11, scale: 2.2 / 1.8 });
      props.add(this.propGroup, 'lamp', { x: qx + away * 11, y: this.ground(qx + away * 11, qz + 11), z: qz + 11, scale: 3 / 3.8 });
      parts.push(box(0.5, 0.5, 0.5, qx + 1, 0.25, qz + 2, 0x3ab8ff)); // queue marker
    }
    // night kiosk at (-41,-41)
    props.add(this.propGroup, 'stall', { x: KIOSK[0], y: this.ground(KIOSK[0], KIOSK[1]), z: KIOSK[1], scale: 0.9, color: 0xffd23a });
    // busker hats + guitar-ish boxes
    for (const [bx, bz] of BUSKERS) {
      const hat = new THREE.CylinderGeometry(0.55, 0.55, 0.12, 12); hat.translate(bx, 0.24, bz);
      parts.push(tint(flat(hat), 0x2a2a30));
      parts.push(box(1.4, 0.18, 0.5, bx + 0.8, 0.35, bz + 0.6, 0x8a5a2a));
      parts.push(box(0.25, 3, 0.25, bx - 3, 1.5, bz, 0x555f6a));
      parts.push(box(0.7, 0.3, 0.7, bx - 3, 3.15, bz, 0xffd9a0));
    }
    this.props = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
    this.props.name = 'nightlife-props'; this.props.frustumCulled = false; this.props.visible = false;
    this.propGroup.add(this.props);
  }

  private isNight(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 6; }
  private isBuskerHour(): boolean { const h = this.game.gfx.timeOfDay; return h >= 21 || h < 2; }
  private wanted(): boolean { try { return this.game.wanted.level > 0; } catch { return false; } }

  private nextTarget(i: number) {
    const a = this.leg[i] === 0 ? this.workA[i] : this.homeA[i];
    const [wx, wz] = ANCHORS[a];
    // L-shaped route via a corner, so workers walk kerbs, not roads
    if (this.leg[i] === 0) { this.tx[i] = wx; this.tz[i] = this.z[i]; }
    else { this.tx[i] = this.x[i]; this.tz[i] = wz; }
    this.leg[i] = this.leg[i] === 0 ? 1 : 0;
    this.dwell[i] = 0;
    // final leg handled by arrive check below using the anchor directly
    this.tx[i] = wx; this.tz[i] = wz;
  }
  private moveWorker(i: number, dt: number) {
    const dx = this.tx[i] - this.x[i], dz = this.tz[i] - this.z[i], d = Math.hypot(dx, dz);
    if (d < 0.6) {
      this.dwell[i] += dt;
      if (this.dwell[i] > 3 + ((i * 7) % 5)) { this.nextTarget(i); this.dwell[i] = 0; }
      return;
    }
    const sp = Math.min(d, ARCH[this.arch[i]].speed * dt);
    this.x[i] += (dx / d) * sp; this.z[i] += (dz / d) * sp;
    const want = Math.atan2(dx, dz), dy = Math.atan2(Math.sin(want - this.yaw[i]), Math.cos(want - this.yaw[i]));
    this.yaw[i] += dy * Math.min(1, 8 * dt);
  }

  private director() {
    const night = this.isNight();
    // taxis: one per queue at night, driven by the existing traffic AI
    for (let q = 0; q < 4; q++) {
      if (!night) {
        if (this.taxis[q]) { try { this.game.removeVehicle(this.taxis[q]!); } catch { /* already gone */ } this.taxis[q] = null; }
        continue;
      }
      const v = this.taxis[q];
      if (!v || v.destroyed) {
        const [qx, qz] = QUEUES[q];
        const yaw = q % 2 ? Math.PI / 2 : -Math.PI / 2;
        try {
          const nv = this.game.spawnVehicle('taxi', new THREE.Vector3(qx + (q % 2 ? 6.4 : -6.4), 0.9, qz + (q % 2 ? 2.2 : -2.2)), yaw, 0xffd23a);
          const d = this.game.traffic.adopt(nv, 0); d.civilian = false; d.cruise = 8;
          const [nx, nz] = QUEUES[(q + 1) % 4];
          d.goal = new THREE.Vector3(nx + 6.4, 0, nz); d.hold = false;
          this.taxis[q] = nv;
        } catch { /* vehicle budget */ }
      }
    }
    // one real ped leader per archetype via Pedestrians (spawnAt + goTo = PedRoute)
    this.leaderCd -= 1;
    if (night && this.leaderCd <= 0) {
      this.leaderCd = 20;
      const ps = (this.game as any).pedestrians;
      if (!ps) return;
      const pp = this.game.player.position;
      for (let a = 0; a < 6 && this.leaderCd <= 20; a++) {
        if (this.leaders[a]) continue;
        const [hx, hz] = ANCHORS[a * 2 % ANCHORS.length];
        if (Math.hypot(pp.x - hx, pp.z - hz) > 190 || !ps.canSpawnAt(hx, hz, 55)) continue;
        try {
          const p: Ped | null = ps.spawnAt(hx, hz, 0, 'worker', (q: Ped) => { q.role = ARCH[a].name; q.speed = ARCH[a].speed; });
          if (p) {
            const [wx, wz] = ANCHORS[(a * 2 + 3) % ANCHORS.length];
            ps.goTo(p, wx, wz, null, ARCH[a].speed);
            this.leaders[a] = p;
          }
        } catch { /* ped pool busy — instanced workers still cover the scene */ }
        break;
      }
    }
  }

  private greet() {
    if (this.wanted() || this.greetCd > 0) return;
    this.greetCd = 60;
    this.game.bus.emit('toast', { big: 'NIGHT SHIFT', small: GREET[Math.floor(Math.random() * GREET.length)] });
  }

  private endShift(pay: boolean) {
    if (this.blip) { const i = this.game.blips.indexOf(this.blip); if (i >= 0) this.game.blips.splice(i, 1); this.blip = null; }
    if (pay && this.shift) {
      const payAmt = 120 + Math.floor(Math.random() * 130);
      this.game.bus.emit('cash', { amount: payAmt, reason: 'porter shift' });
      this.game.bus.emit('toast', { big: 'PORTER SHIFT DONE', small: `All 5 parcels delivered · +${payAmt} dollars` });
    }
    this.shift = null;
  }

  private onInteract() {
    const p = this.game.player.position;
    if (this.riding) {
      const [dx, dz] = QUEUES[this.riding.to];
      this.riding = null; this.game.player.frozen = false;
      this.game.player.teleport(new THREE.Vector3(dx, 0.18, dz));
      this.game.bus.emit('toast', { big: 'ALIGHTED', small: 'Thanks for riding the night cab.' });
      return;
    }
    if (this.game.player.vehicle) return;
    // cab queues (next district, clockwise)
    for (let q = 0; q < 4; q++) {
      const [qx, qz] = QUEUES[q];
      if (Math.hypot(p.x - qx, p.z - qz) < 8) {
        if (this.game.player.cash < FARE) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Cab fare is ${FARE} dollars.` }); return; }
        this.game.bus.emit('cash', { amount: -FARE, reason: 'cab fare' });
        const to = (q + 1) % 4;
        const dist = Math.hypot(QUEUES[to][0] - qx, QUEUES[to][1] - qz);
        this.riding = { from: q, to, left: dist / 9, total: dist / 9 };
        this.game.player.frozen = true;
        this.greet();
        this.game.bus.emit('toast', { big: 'NIGHT CAB', small: `To the next district · press E to alight early` });
        return;
      }
    }
    // night kiosk porter shift
    if (!this.shift && Math.hypot(p.x - KIOSK[0], p.z - KIOSK[1]) < 5) {
      this.shift = { idx: 0, hold: 0, left: SHIFT_SECS };
      this.blip = { x: PARCELS[0][0], z: PARCELS[0][1], color: '#ffd23a' };
      this.game.blips.push(this.blip);
      this.game.bus.emit('toast', { big: 'PORTER SHIFT', small: 'Carry 5 parcels in order — hold E at each door for 2 seconds' });
      return;
    }
    // busker tips
    for (let b = 0; b < 2; b++) {
      const [bx, bz] = BUSKERS[b];
      if (Math.hypot(p.x - bx, p.z - bz) < 3.5 && this.game.time >= this.tipCd[b]) {
        if (this.game.player.cash < TIP) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A tip is ${TIP} dollars.` }); return; }
        this.game.bus.emit('cash', { amount: -TIP, reason: 'busker tip' });
        this.game.player.health = Math.min(100, this.game.player.health + 10);
        this.tipCd[b] = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'TIP LEFT', small: '+10 health — the busker plays on' });
        return;
      }
    }
  }

  debug() {
    let near = 0; const p = this.game.player.position;
    for (let i = 0; i < 48; i++) if (Math.hypot(p.x - this.x[i], p.z - this.z[i]) < MAXD) near++;
    return { active: this.isNight(), visible: this.mesh.visible, workers: near, cabs: this.taxis.filter(Boolean).length, riding: !!this.riding, shift: !!this.shift, leaders: this.leaders.filter(Boolean).length, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  update(dt: number) {
    if (dt <= 0) return;
    this.dirT -= dt; this.greetCd = Math.max(0, this.greetCd - dt);
    if (this.dirT <= 0) { this.dirT = 1; this.director(); }
    const night = this.isNight();
    const p = this.game.player.position;
    this.mesh.visible = night; this.props.visible = night; this.propGroup.visible = night;
    if (!night) {
      if (this.riding) { this.riding = null; this.game.player.frozen = false; }
      if (this.shift) this.endShift(false);
      this.hint.style.opacity = '0'; this.announced = false;
      return;
    }
    if (!this.announced) { this.announced = true; this.greet(); }
    // riding cab: fake passenger ride (BusNetwork pattern), teleport on arrival
    if (this.riding) {
      this.riding.left -= dt;
      if (this.riding.left <= 0) {
        const [dx, dz] = QUEUES[this.riding.to]; this.riding = null; this.game.player.frozen = false;
        this.game.player.teleport(new THREE.Vector3(dx, 0.18, dz));
        this.game.bus.emit('toast', { big: 'ARRIVED', small: 'Next district — thanks for riding the night cab.' });
      }
    }
    // porter shift: hold E at the current door
    if (this.shift) {
      this.shift.left -= dt;
      if (this.shift.left <= 0) { this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'Time ran out — take the shift again when you are ready.' }); this.endShift(false); }
      else {
        const [tx, tz] = PARCELS[this.shift.idx];
        if (Math.hypot(p.x - tx, p.z - tz) < 3.5 && this.game.input.down('KeyE')) {
          this.shift.hold += dt;
          if (this.shift.hold >= HOLD) {
            this.shift.hold = 0; this.shift.idx++;
            if (this.blip) { const i = this.game.blips.indexOf(this.blip); if (i >= 0) this.game.blips.splice(i, 1); }
            if (this.shift.idx >= PARCELS.length) this.endShift(true);
            else { this.blip = { x: PARCELS[this.shift.idx][0], z: PARCELS[this.shift.idx][1], color: '#ffd23a' }; this.game.blips.push(this.blip); this.game.bus.emit('toast', { big: `PARCEL ${this.shift.idx}/5`, small: 'Delivered — next door is marked' }); }
          }
        } else this.shift.hold = 0;
      }
    }
    // 48 instanced workers; skip districts beyond 600 m
    for (let i = 0; i < 48; i++) {
      if (Math.hypot(p.x - this.x[i], p.z - this.z[i]) > MAXD) continue;
      // busker listeners stand around the hat 21:00–02:00
      if (this.isBuskerHour() && i >= 42) {
        const [bx, bz] = BUSKERS[i % 2];
        this.tx[i] = bx + Math.cos(this.phase[i] * 3) * 1.6; this.tz[i] = bz + Math.sin(this.phase[i] * 3) * 1.6;
      }
      this.moveWorker(i, dt);
      this.place(i);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    // hint + interaction
    let text = '';
    if (this.riding) text = `NIGHT CAB · ${Math.ceil(this.riding.left)}s LEFT · E TO ALIGHT EARLY`;
    else if (this.shift) text = `PORTER ${this.shift.idx}/5 · ${Math.ceil(this.shift.left)}s · HOLD E AT THE DOOR (${this.shift.hold.toFixed(1)}/${HOLD}s)`;
    else if (!this.game.player.vehicle) {
      for (const [qx, qz] of QUEUES) if (Math.hypot(p.x - qx, p.z - qz) < 8) { text = `E — Night cab to the next district · ${FARE} dollars`; break; }
      if (!text && Math.hypot(p.x - KIOSK[0], p.z - KIOSK[1]) < 5) text = 'E — Porter shift · 5 parcels · 120–250 dollars';
      if (!text) for (const [bx, bz] of BUSKERS) if (Math.hypot(p.x - bx, p.z - bz) < 3.5) { text = `E — Tip the busker · ${TIP} dollars · +10 health`; break; }
    }
    this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
    if (this.game.input.pressed('KeyE')) this.onInteract();
  }
}
