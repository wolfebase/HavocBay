/**
 * S335 — The Ridge Goats. 12 goats plus 1 kid in 3 herds on the north
 * ridge pasture (x 950-1250, z -650..-450, ground from city.heightAt),
 * with a 16 x 10 m farm shed at (1100, -520), a fenced paddock, a milking
 * parlour bench, a cheese rack and a salt lick. Daytime/dusk only
 * (06:00-20:00) the herd grazes; at night it beds down in the shed.
 * Press E at a marked goat for a 5-minute milking shift (6 goats in
 * order, hold E 2 s each, a spooked goat resets the hold); press E at
 * the cheese rack for a 4-minute cheese shift (5 wheels, A/D to pick
 * young / aged / blue, hold E 1 s). A wandering kid blips every 20 real
 * minutes — hold E for 3 s beside it to guide it home for 75 dollars.
 * Goats and farmhands are one InstancedMesh each, the farm is one merged
 * kit. CC0 GLB attempts go through Assets.clone(); the procedural herd
 * is the always-present fallback. No per-frame allocation; skipped
 * beyond 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Assets } from '../render/Assets';
import { props } from '../render/PropKit';
import { dress } from '../render/AnimalKit';

const START = 6, END = 20, MAX_DIST = 600;
const N_GOAT = 13, KID = 12, N_HUMAN = 3;
const MILK_GOATS = 6, MILK_HOLD = 2, MILK_SECS = 300;
const CHEESE_WHEELS = 5, CHEESE_HOLD = 1, CHEESE_SECS = 240;
const KID_PAY = 75, KID_HOLD = 3, KID_EVERY = 1200;
const SHED: [number, number] = [1100, -520];
const RACK: [number, number] = [1100, -511];
const HERDS: [number, number][] = [[1020, -560], [1130, -580], [1080, -640]];
const COATS = [0xf5f0e6, 0xe8ddd0, 0xc9a67a, 0x9a7a55, 0xd8cbb0, 0xb08a5a];
const CHEESE_NAMES = ['young', 'aged', 'blue'];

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
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number) { parts.push(tint(flat(g), hex)); }

function goatGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.42, 12, 9); body.scale(0.9, 0.95, 1.45); body.translate(0, 0.78, 0); part(p, body, 0xffffff);
  const chest = new THREE.SphereGeometry(0.33, 10, 8); chest.scale(0.9, 1, 1.05); chest.translate(0, 0.74, 0.42); part(p, chest, 0xf0e8d8);
  const neck = new THREE.CylinderGeometry(0.12, 0.16, 0.5, 8); neck.rotateX(-0.5); neck.translate(0, 1.05, 0.55); part(p, neck, 0xf0e8d8);
  const head = new THREE.BoxGeometry(0.24, 0.28, 0.44); head.translate(0, 1.28, 0.82); part(p, head, 0xf8f2e6);
  const muzzle = new THREE.BoxGeometry(0.15, 0.13, 0.16); muzzle.translate(0, 1.2, 1.06); part(p, muzzle, 0xd8c8a8);
  const beard = new THREE.BoxGeometry(0.08, 0.2, 0.08); beard.translate(0, 1.06, 0.98); part(p, beard, 0xe8dcc0);
  for (const s of [-1, 1]) {
    const horn = new THREE.CylinderGeometry(0.025, 0.045, 0.34, 6); horn.rotateZ(s * 0.7); horn.rotateX(-0.4); horn.translate(s * 0.14, 1.52, 0.72); part(p, horn, 0x6a5238);
    const ear = new THREE.BoxGeometry(0.22, 0.07, 0.12); ear.rotateZ(s * 0.5); ear.translate(s * 0.2, 1.34, 0.7); part(p, ear, 0xf0e8d8);
    for (const zz of [0.38, -0.38]) {
      const leg = new THREE.CylinderGeometry(0.055, 0.045, 0.62, 7); leg.translate(s * 0.2, 0.31, zz); part(p, leg, 0xe8dcc0);
      const hoof = new THREE.BoxGeometry(0.1, 0.08, 0.14); hoof.translate(s * 0.2, 0.04, zz + 0.02); part(p, hoof, 0x3a2e22);
    }
  }
  const tail = new THREE.ConeGeometry(0.08, 0.26, 7); tail.rotateX(2.6); tail.translate(0, 0.9, -0.62); part(p, tail, 0xf8f2e6);
  return mergeGeometries(p, false)!;
}
function humanGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const legs = new THREE.BoxGeometry(0.34, 0.75, 0.24); legs.translate(0, 0.38, 0); part(p, legs, 0x3a4a6a);
  const torso = new THREE.CylinderGeometry(0.19, 0.23, 0.7, 9); torso.translate(0, 1.1, 0); part(p, torso, 0xffffff);
  const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.62, 0); part(p, head, 0xe8b88a);
  const cap = new THREE.CylinderGeometry(0.19, 0.2, 0.1, 9); cap.translate(0, 1.74, 0); part(p, cap, 0x8a6a3a);
  for (const s of [-1, 1]) { const arm = new THREE.BoxGeometry(0.11, 0.6, 0.11); arm.translate(s * 0.28, 1.1, 0); part(p, arm, 0xffffff); }
  return mergeGeometries(p, false)!;
}

export class RidgeGoats implements System {
  readonly position = new THREE.Vector3(1100, 20, -520);
  private goats!: THREE.InstancedMesh; private humans!: THREE.InstancedMesh; private kit!: THREE.Mesh;
  private hint: HTMLDivElement;
  private x = new Float32Array(N_GOAT); private z = new Float32Array(N_GOAT);
  private yaw = new Float32Array(N_GOAT); private phase = new Float32Array(N_GOAT);
  private tx = new Float32Array(N_GOAT); private tz = new Float32Array(N_GOAT);
  private wait = new Float32Array(N_GOAT); private mode = new Uint8Array(N_GOAT); // 0 graze, 1 move, 2 flee, 3 bed, 4 home
  private hx = new Float32Array(N_HUMAN); private hz = new Float32Array(N_HUMAN);
  private hyaw = new Float32Array(N_HUMAN); private hphase = new Float32Array(N_HUMAN);
  private htx = new Float32Array(N_HUMAN); private htz = new Float32Array(N_HUMAN);
  private hwait = new Float32Array(N_HUMAN); private hside = new Uint8Array(N_HUMAN);
  private shift = 0; private shiftIdx = 0; private shiftLeft = 0; private hold = 0;
  private milkSeq = new Int32Array(MILK_GOATS); private cheesePick = 0;
  private cheeseCorrect = new Uint8Array(CHEESE_WHEELS);
  private milkedTotal = 0; private cheesesTotal = 0;
  private kidState = 0; private kidNext = 0; private kidHold = 0; private kidSaved = 0;
  private loaded = 0; private wasActive = false; private announced = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).goats = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    void Promise.allSettled([Assets.clone('assets/models/goats/goat.glb'), Assets.clone('assets/models/goats/kid.glb')])
      .then((rs) => { this.loaded = rs.filter((r) => r.status === 'fulfilled').length; });
    this.kidNext = game.time + KID_EVERY;
    const rng = mulberry32(335335);
    const gmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0.01 });
    this.goats = new THREE.InstancedMesh(goatGeometry(), gmat, N_GOAT);
    this.goats.name = 'ridge-goats'; this.goats.frustumCulled = false; this.goats.visible = false;
    this.goats.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_GOAT; i++) {
      const home = HERDS[i % HERDS.length], a = rng() * Math.PI * 2, r = 4 + rng() * 13;
      this.x[i] = home[0] + Math.cos(a) * r; this.z[i] = home[1] + Math.sin(a) * r;
      this.tx[i] = this.x[i]; this.tz[i] = this.z[i];
      this.yaw[i] = rng() * Math.PI * 2; this.phase[i] = rng() * Math.PI * 2; this.wait[i] = rng() * 4;
      this.tmp.setHex(COATS[i % COATS.length]); this.goats.setColorAt(i, this.tmp);
    }
    if (this.goats.instanceColor) this.goats.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.goats);
    dress(this.goats, 'goat', { owner: this.goats, scale: 1.15 }); // real goats in place of the boxes
    this.humans = new THREE.InstancedMesh(humanGeometry(), gmat, N_HUMAN);
    this.humans.name = 'ridge-goat-hands'; this.humans.frustumCulled = false; this.humans.visible = false;
    this.humans.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_HUMAN; i++) {
      this.hx[i] = SHED[0] - 6 + i * 6; this.hz[i] = SHED[1] + 6; this.htx[i] = this.hx[i]; this.htz[i] = this.hz[i];
      this.hyaw[i] = rng() * Math.PI * 2; this.hphase[i] = rng() * Math.PI * 2; this.hwait[i] = rng() * 3;
      this.tmp.setHex([0x8a4a2a, 0x3a6a8a, 0x6a8a3a][i]); this.humans.setColorAt(i, this.tmp);
    }
    if (this.humans.instanceColor) this.humans.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.humans);
    this.buildKit();
  }

  debug() {
    return {
      active: this.wasActive, visible: this.goats.visible, goats: N_GOAT, kids: 1,
      milked: this.shift === 1 ? this.shiftIdx : this.milkedTotal, milkedTotal: this.milkedTotal,
      cheeses: this.cheesesTotal, shift: this.shift === 1 ? 'milking' : this.shift === 2 ? 'cheese' : 'none',
      shiftIdx: this.shiftIdx, kid: this.kidState, kidSaved: this.kidSaved, loaded: this.loaded,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.2;
  }
  private place(mesh: THREE.InstancedMesh, i: number, x: number, z: number, yaw: number, pitch: number, roll: number, scale: number) {
    this.euler.set(pitch, yaw, roll, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(x, this.ground(x, z), z); this.scl.setScalar(scale);
    this.mat.compose(this.pos, this.quat, this.scl); mesh.setMatrixAt(i, this.mat);
  }
  private steer(xs: Float32Array, zs: Float32Array, yaws: Float32Array, i: number, tx: number, tz: number, speed: number, dt: number): number {
    const dx = tx - xs[i], dz = tz - zs[i], d = Math.hypot(dx, dz);
    if (d < 0.4) return 0;
    const step = Math.min(d, speed * dt);
    xs[i] += (dx / d) * step; zs[i] += (dz / d) * step;
    const want = Math.atan2(dx, dz);
    let dy = want - yaws[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    yaws[i] += dy * Math.min(1, 6 * dt);
    return d - step;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.ground(SHED[0], SHED[1]);
    // shed walls + roof + door + window
    const walls = new THREE.BoxGeometry(16, 3.2, 10); walls.translate(SHED[0], gy + 1.6, SHED[1]); part(parts, walls, 0xb89a6a);
    const trim = new THREE.BoxGeometry(16.4, 0.25, 10.4); trim.translate(SHED[0], gy + 3.25, SHED[1]); part(parts, trim, 0x8a6a42);
    for (const s of [-1, 1]) {
      const roof = new THREE.BoxGeometry(17.2, 0.18, 6.4); roof.rotateX(s * 0.55); roof.translate(SHED[0], gy + 4.35, SHED[1] + s * 2.55); part(parts, roof, 0x6a4a32);
    }
    const door = new THREE.BoxGeometry(2.2, 2.6, 0.16); door.translate(SHED[0], gy + 1.3, SHED[1] + 5.1); part(parts, door, 0x5a3e22);
    const win = new THREE.BoxGeometry(2.4, 1.2, 0.12); win.translate(SHED[0] - 4, gy + 2, SHED[1] + 5.1); part(parts, win, 0x9fd4e8);
    const win2 = new THREE.BoxGeometry(2.4, 1.2, 0.12); win2.translate(SHED[0] + 4, gy + 2, SHED[1] + 5.1); part(parts, win2, 0x9fd4e8);
    // paddock fence 36 x 26 around the shed
    const fx0 = SHED[0] - 18, fx1 = SHED[0] + 18, fz0 = SHED[1] - 13, fz1 = SHED[1] + 13;
    for (let x = fx0; x <= fx1 + 0.1; x += 4.5) {
      for (const z of [fz0, fz1]) { const p = new THREE.BoxGeometry(0.18, 1.25, 0.18); p.translate(x, this.ground(x, z) + 0.62, z); part(parts, p, 0x7a5a34); }
    }
    for (let z = fz0; z <= fz1 + 0.1; z += 4.5) {
      for (const x of [fx0, fx1]) { const p = new THREE.BoxGeometry(0.18, 1.25, 0.18); p.translate(x, this.ground(x, z) + 0.62, z); part(parts, p, 0x7a5a34); }
    }
    for (const y of [0.55, 1.05]) {
      const rn = new THREE.BoxGeometry(fx1 - fx0, 0.09, 0.09); rn.translate(SHED[0], gy + y, fz0); part(parts, rn, 0x8a6a42);
      const rs = new THREE.BoxGeometry(fx1 - fx0, 0.09, 0.09); rs.translate(SHED[0], gy + y, fz1); part(parts, rs, 0x8a6a42);
      const rw = new THREE.BoxGeometry(0.09, 0.09, fz1 - fz0); rw.translate(fx0, gy + y, SHED[1]); part(parts, rw, 0x8a6a42);
      const re = new THREE.BoxGeometry(0.09, 0.09, fz1 - fz0); re.translate(fx1, gy + y, SHED[1]); part(parts, re, 0x8a6a42);
    }
    // milking parlour bench (PropKit, below) + salt lick + hay bales
    const lick = new THREE.BoxGeometry(0.7, 0.4, 0.7); lick.translate(SHED[0] + 8, gy + 0.2, SHED[1] + 8); part(parts, lick, 0xd8c8a0);
    for (let k = 0; k < 3; k++) {
      const bale = new THREE.CylinderGeometry(0.65, 0.65, 1.3, 10); bale.rotateX(Math.PI / 2); bale.translate(SHED[0] - 12 + k * 1.8, gy + 0.65, SHED[1] - 8); part(parts, bale, 0xd8b860);
    }
    // cheese rack: frame + 5 wheels at RACK
    const rgy = this.ground(RACK[0], RACK[1]);
    const rackTop = new THREE.BoxGeometry(3.6, 0.14, 1); rackTop.translate(RACK[0], rgy + 0.95, RACK[1]); part(parts, rackTop, 0x8a6a42);
    for (const dx of [-1.6, 1.6]) { const leg = new THREE.BoxGeometry(0.14, 0.95, 0.9); leg.translate(RACK[0] + dx, rgy + 0.48, RACK[1]); part(parts, leg, 0x6a4e30); }
    for (let k = 0; k < 5; k++) {
      const wheel = new THREE.CylinderGeometry(0.32, 0.32, 0.22, 12); wheel.translate(RACK[0] - 1.4 + k * 0.7, rgy + 1.15, RACK[1]);
      part(parts, wheel, k % 2 ? 0xf2e0a0 : 0xe8c86a);
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
    this.kit.name = 'ridge-goat-farm'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.game.gfx.scene.add(this.kit);
    props.add(this.kit, 'bench', { x: SHED[0] - 6, y: this.ground(SHED[0] - 6, SHED[1] + 7.5), z: SHED[1] + 7.5 });
  }

  private bedSlot(i: number): [number, number] {
    return [SHED[0] - 12 + (i % 6) * 4.8, SHED[1] - 2 + Math.floor(i / 6) * 5];
  }
  private spawnKid() {
    const home = HERDS[KID % HERDS.length], a = Math.random() * Math.PI * 2, r = 28 + Math.random() * 12;
    this.x[KID] = home[0] + Math.cos(a) * r; this.z[KID] = home[1] + Math.sin(a) * r;
    this.kidState = 1; this.kidHold = 0;
    this.game.bus.emit('toast', { big: 'WANDERING KID!', small: 'A kid has strayed from the herd — hold E beside it to guide it home' });
  }

  private updateGoats(dt: number, t: number, px: number, pz: number, day: boolean) {
    for (let i = 0; i < N_GOAT; i++) {
      const isKid = i === KID;
      if (isKid && this.kidState === 1) {
        this.wait[i] -= dt;
        if (this.wait[i] <= 0) { this.wait[i] = 2 + Math.random() * 3; const a = Math.random() * Math.PI * 2; this.tx[i] = this.x[i] + Math.cos(a) * 1.5; this.tz[i] = this.z[i] + Math.sin(a) * 1.5; }
        if (Math.hypot(this.tx[i] - this.x[i], this.tz[i] - this.z[i]) > 0.3) this.steer(this.x, this.z, this.yaw, i, this.tx[i], this.tz[i], 0.9, dt);
        this.place(this.goats, i, this.x[i], this.z[i], this.yaw[i], Math.sin(t * 3 + this.phase[i]) * 0.12, 0, 0.55);
        continue;
      }
      if (isKid && this.kidState === 2) {
        if (this.steer(this.x, this.z, this.yaw, i, SHED[0], SHED[1] - 8, 1.8, dt) <= 0.4) { this.kidState = 0; this.wait[i] = 2; }
        this.place(this.goats, i, this.x[i], this.z[i], this.yaw[i], 0, Math.sin(t * 5 + this.phase[i]) * 0.06, 0.55);
        continue;
      }
      if (!day) {
        const [bx, bz] = this.bedSlot(i);
        if (Math.hypot(bx - this.x[i], bz - this.z[i]) > 1) { this.steer(this.x, this.z, this.yaw, i, bx, bz, 1.1, dt); this.place(this.goats, i, this.x[i], this.z[i], this.yaw[i], 0, 0, isKid ? 0.55 : 1); }
        else this.place(this.goats, i, this.x[i], this.z[i], this.yaw[i], 0, Math.sin(t * 0.8 + this.phase[i]) * 0.04, isKid ? 0.55 : 1);
        continue;
      }
      // fast vehicle within 8 m -> flee
      let flee = false;
      for (const v of this.game.vehicles) if (!v.destroyed && Math.abs(v.speed) > 8 && Math.hypot(v.position.x - this.x[i], v.position.z - this.z[i]) < 8) { flee = true; break; }
      if (flee) {
        const a = Math.atan2(this.z[i] - pz, this.x[i] - px) + (Math.random() - 0.5) * 1.2;
        this.tx[i] = this.x[i] + Math.cos(a) * 22; this.tz[i] = this.z[i] + Math.sin(a) * 22;
        this.mode[i] = 2; this.wait[i] = 0;
      }
      if (this.mode[i] === 0) {
        this.wait[i] -= dt;
        const graze = Math.sin(t * 1.5 + this.phase[i]) > 0.55;
        this.place(this.goats, i, this.x[i], this.z[i], this.yaw[i], graze ? 0.45 : 0, Math.sin(t * 1.1 + this.phase[i]) * 0.04, isKid ? 0.55 : 1);
        if (this.wait[i] <= 0) {
          const home = HERDS[i % HERDS.length], a = Math.random() * Math.PI * 2, r = Math.random() * 16;
          this.tx[i] = home[0] + Math.cos(a) * r; this.tz[i] = home[1] + Math.sin(a) * r;
          this.mode[i] = 1;
        }
        continue;
      }
      const speed = this.mode[i] === 2 ? 6.5 : 1.4;
      const left = this.steer(this.x, this.z, this.yaw, i, this.tx[i], this.tz[i], speed, dt);
      this.place(this.goats, i, this.x[i], this.z[i], this.yaw[i], Math.abs(Math.sin(t * 6 + this.phase[i])) * 0.05, Math.sin(t * 5 + this.phase[i]) * 0.04, isKid ? 0.55 : 1);
      if (left < 0.6) { this.mode[i] = 0; this.wait[i] = 2 + Math.random() * 6; }
    }
    this.goats.instanceMatrix.needsUpdate = true;
  }

  private updateHumans(dt: number, t: number) {
    for (let i = 0; i < N_HUMAN; i++) {
      const home = HERDS[i % HERDS.length];
      if (this.hwait[i] > 0) {
        this.hwait[i] -= dt;
        this.place(this.humans, i, this.hx[i], this.hz[i], this.hyaw[i], Math.sin(t * 2 + this.hphase[i]) > 0.95 ? -0.2 : 0, 0, 1);
        continue;
      }
      // alternate shed <-> herd point (07-12 herding, midday shed, dusk herd again)
      const toHerd = (this.game.gfx.timeOfDay >= 7 && this.game.gfx.timeOfDay < 12) || this.game.gfx.timeOfDay >= 17;
      if (this.hside[i] === 0 && toHerd) { this.htx[i] = home[0]; this.htz[i] = home[1]; this.hside[i] = 1; }
      else if (this.hside[i] === 1 && !toHerd) { this.htx[i] = SHED[0] - 6 + i * 6; this.htz[i] = SHED[1] + 6; this.hside[i] = 0; }
      const left = this.steer(this.hx, this.hz, this.hyaw, i, this.htx[i], this.htz[i], 1.35, dt);
      this.place(this.humans, i, this.hx[i], this.hz[i], this.hyaw[i], Math.abs(Math.sin(t * 6 + this.hphase[i])) * 0.05, 0, 1);
      if (left < 0.5) this.hwait[i] = 2 + Math.random() * 4;
    }
    this.humans.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time;
    const tod = g.gfx.timeOfDay, day = tod >= START && tod < END;
    // wandering kid schedule (~20 real minutes)
    if (this.kidState === 0 && t >= this.kidNext) { this.kidNext = t + KID_EVERY + Math.random() * 120; this.spawnKid(); }
    if (this.kidState === 2) { /* returning, handled in goat loop */ }
    let near = false;
    for (const h of HERDS) if (Math.hypot(p.x - h[0], p.z - h[1]) <= MAX_DIST) near = true;
    if (Math.hypot(p.x - SHED[0], p.z - SHED[1]) <= MAX_DIST) near = true;
    this.goats.visible = this.humans.visible = this.kit.visible = near;
    this.wasActive = near;
    if (!near) { this.hint.style.opacity = '0'; return; }
    if (!this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'RIDGE GOATS', small: 'Press E beside a goat to start a milking shift — or at the cheese rack' });
    }
    this.updateGoats(dt, t, p.x, p.z, day);
    this.updateHumans(dt, t);
    if (this.kidState === 1) this.game.frameBlips.push({ x: this.x[KID], z: this.z[KID], color: '#ffd23e', size: 2 });

    const onFoot = !g.player.vehicle;
    let action = '';
    // --- active shift ---
    if (this.shift === 1) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.shift = 0; this.hold = 0; g.bus.emit('toast', { big: 'SHIFT OVER', small: 'Out of time — the herd is still waiting' }); }
      else {
        const gi = this.milkSeq[this.shiftIdx];
        this.game.frameBlips.push({ x: this.x[gi], z: this.z[gi], color: '#7CFC9A', size: 2 });
        const d = Math.hypot(p.x - this.x[gi], p.z - this.z[gi]);
        action = d < 4.5 ? `MILKING ${this.shiftIdx + 1}/${MILK_GOATS} — hold E ${Math.min(MILK_HOLD, this.hold).toFixed(1)}/${MILK_HOLD}s` : `Go to goat ${this.shiftIdx + 1} of ${MILK_GOATS} (blip)`;
        let spooked = false;
        for (const v of g.vehicles) if (!v.destroyed && Math.abs(v.speed) > 8 && Math.hypot(v.position.x - this.x[gi], v.position.z - this.z[gi]) < 8) spooked = true;
        if (d < 4.5 && onFoot && g.input.down('KeyE') && !spooked) {
          this.hold += dt;
          if (this.hold >= MILK_HOLD) {
            this.hold = 0; this.shiftIdx++;
            if (this.shiftIdx >= MILK_GOATS) {
              const pay = 150 + Math.floor(Math.random() * 151);
              this.milkedTotal += MILK_GOATS; this.shift = 0;
              g.bus.emit('cash', { amount: pay, reason: 'milking shift' });
              g.bus.emit('toast', { big: 'HERD MILKED', small: `All ${MILK_GOATS} goats done. +${pay} dollars` });
            }
          }
        } else { if (spooked && d < 4.5) g.bus.emit('toast', { big: 'GOAT SPOOKED!', small: 'A fast vehicle scared it — the hold resets' }); this.hold = Math.max(0, this.hold - dt * 2); }
      }
    } else if (this.shift === 2) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.shift = 0; this.hold = 0; g.bus.emit('toast', { big: 'SHIFT OVER', small: 'Out of time — the wheels wait' }); }
      else {
        const d = Math.hypot(p.x - RACK[0], p.z - RACK[1]);
        if (g.input.pressed('KeyA')) this.cheesePick = (this.cheesePick + 2) % 3;
        if (g.input.pressed('KeyD')) this.cheesePick = (this.cheesePick + 1) % 3;
        action = d < 4 ? `CHEESE ${this.shiftIdx + 1}/${CHEESE_WHEELS} · A/D: ${CHEESE_NAMES[this.cheesePick]} — hold E ${Math.min(CHEESE_HOLD, this.hold).toFixed(1)}/${CHEESE_HOLD}s` : `Return to the cheese rack (blip)`;
        this.game.frameBlips.push({ x: RACK[0], z: RACK[1], color: '#ffd23e', size: 2 });
        if (d < 4 && onFoot && g.input.down('KeyE')) {
          this.hold += dt;
          if (this.hold >= CHEESE_HOLD) {
            this.hold = 0;
            if (this.cheesePick === this.cheeseCorrect[this.shiftIdx]) {
              this.shiftIdx++;
              if (this.shiftIdx >= CHEESE_WHEELS) {
                const pay = 120 + Math.floor(Math.random() * 131);
                this.cheesesTotal++; this.shift = 0;
                g.bus.emit('cash', { amount: pay, reason: 'cheese shift' });
                g.bus.emit('toast', { big: 'CHEESE AGED', small: `All ${CHEESE_WHEELS} wheels done. +${pay} dollars` });
              }
            } else g.bus.emit('toast', { big: 'WRONG AGE', small: `That wheel wanted ${CHEESE_NAMES[this.cheeseCorrect[this.shiftIdx]]} — reset` });
          }
        } else this.hold = Math.max(0, this.hold - dt * 2);
      }
    } else if (this.kidState === 1 && onFoot && Math.hypot(p.x - this.x[KID], p.z - this.z[KID]) < 3.5) {
      action = `HOLD E — Guide the kid home · ${Math.min(KID_HOLD, this.kidHold).toFixed(1)}/${KID_HOLD}s`;
      if (g.input.down('KeyE')) {
        this.kidHold += dt;
        if (this.kidHold >= KID_HOLD) {
          this.kidState = 2; this.kidSaved++;
          g.bus.emit('cash', { amount: KID_PAY, reason: 'guided kid home' });
          g.bus.emit('toast', { big: 'KID HOME', small: `Safe back with the herd. +${KID_PAY} dollars` });
        }
      } else this.kidHold = Math.max(0, this.kidHold - dt * 2);
    } else {
      this.kidHold = Math.max(0, this.kidHold - dt * 2);
      let nearGoat = -1, nd = 4;
      if (onFoot) for (let i = 0; i < N_GOAT - 1; i++) {
        const d = Math.hypot(p.x - this.x[i], p.z - this.z[i]);
        if (d < nd) { nd = d; nearGoat = i; }
      }
      const nearRack = onFoot && Math.hypot(p.x - RACK[0], p.z - RACK[1]) < 3.5;
      if (nearGoat >= 0) action = `E — Start a milking shift · ${MILK_GOATS} goats`;
      else if (nearRack) action = 'E — Start a cheese-aging shift · 5 wheels';
      if (onFoot && g.input.pressed('KeyE')) {
        if (nearGoat >= 0) {
          const used = new Set<number>();
          this.milkSeq = new Int32Array(MILK_GOATS);
          for (let k = 0; k < MILK_GOATS; k++) {
            let c = Math.floor(Math.random() * (N_GOAT - 1));
            while (used.has(c)) c = Math.floor(Math.random() * (N_GOAT - 1));
            used.add(c); this.milkSeq[k] = c;
          }
          this.shift = 1; this.shiftIdx = 0; this.shiftLeft = MILK_SECS; this.hold = 0;
          g.bus.emit('toast', { big: 'MILKING SHIFT', small: `Follow the green blip — milk ${MILK_GOATS} goats in order` });
        } else if (nearRack) {
          for (let k = 0; k < CHEESE_WHEELS; k++) this.cheeseCorrect[k] = Math.floor(Math.random() * 3);
          this.cheesePick = 0; this.shift = 2; this.shiftIdx = 0; this.shiftLeft = CHEESE_SECS; this.hold = 0;
          g.bus.emit('toast', { big: 'CHEESE SHIFT', small: 'A/D to pick young / aged / blue, hold E at the rack' });
        }
      }
    }
    this.hint.textContent = action;
    this.hint.style.opacity = action ? '1' : '0';
    let ni = 0, nd = Infinity;
    for (let i = 0; i < N_GOAT; i++) { const d = Math.hypot(p.x - this.x[i], p.z - this.z[i]); if (d < nd) { nd = d; ni = i; } }
    this.position.set(this.x[ni], this.ground(this.x[ni], this.z[ni]), this.z[ni]);
  }
}
