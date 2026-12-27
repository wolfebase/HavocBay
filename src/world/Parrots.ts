/**
 * S48 — Parrot panic. 24 escaped pet parrots in 3 bright colour schemes
 * roost in 6 downtown / Palm Flats trees, fly in V formations and land on
 * lamp posts, squawking. Press E under a perched parrot with 5 dollars of
 * seed and it rides your shoulder for 60 s, repeating an original one-liner
 * in a speech bubble. 20 Central Park squirrels chase a thrown nut for
 * 5 dollars. Daytime only (07:00-19:00); parrots roost at night.
 * One InstancedMesh for parrots, one for squirrels, one nut mesh.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const N_PARROTS = 24, N_ROOSTS = 6, PER_ROOST = 4;
const N_SQUIRRELS = 20;
const PARK_X = -41, PARK_Z = -41, PARK_R = 20;
const START = 7, END = 19, MAX_DIST = 600;
const SEED_COST = 5, SHOULDER_SECS = 60, NUT_CD = 20;
const ROOSTS: [number, number][] = [
  [-41, -41], [41, -41], [-123, 41], [123, 41], [205, -41], [41, 41],
];
const SCHEMES = [0xe23b2e, 0x2456d6, 0x2fa84f]; // scarlet, cobalt, emerald
const LINES = [
  'PREE! Polly says hello!', 'SEED TIME! Feed me, human!', 'HAVOC BAY, BABY!',
  'I escaped the cage. Freedom tastes sweet.', 'Squawk at the boss for me!',
  'Best view in the city, right here.', 'Do not feed the pigeons. Feed me.',
  'I know where the cash stacks hide.', 'Parrots rule this park now.',
  'Nice hat. Squawk. Nice hat.', 'The night sky fears me. Just kidding.',
  'One more squawk and I am famous!',
];
const SQUAWKS = ['SQUAWK!', 'PREE!', 'HELLO!', 'HAVOC!', 'SEED!', 'SQUAAAWK!'];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function birdMaterial(freq: number) {
  const mat = mats.unique({ vertexColors: true, roughness: 0.85, metalness: 0.02, side: THREE.DoubleSide });
  let shader: any = null;
  mat.onBeforeCompile = (s) => {
    shader = s;
    s.uniforms.uPTime = { value: 0 };
    s.uniforms.uPFlap = { value: freq };
    s.vertexShader = 'attribute float aWing;\nattribute float aPhase;\nattribute float aFlapAmp;\nuniform float uPTime;\nuniform float uPFlap;\n'
      + s.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\nfloat pFlap = sin(uPTime * uPFlap + aPhase * 6.28318);\ntransformed.y += pFlap * 1.0 * aWing * aFlapAmp;\ntransformed.x *= 1.0 - 0.12 * aWing * (0.5 + 0.5 * pFlap) * aFlapAmp;');
  };
  return { mat, getShader: () => shader };
}

/** Parrot, +Z forward: diamond body, head, beak, long tail, swept wings. */
function parrotGeometry(n: number): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [], wing: number[] = [];
  const W = new THREE.Color(0xffffff), G = new THREE.Color(0x8a8a8a), D = new THREE.Color(0xd8d8d8);
  const tri = (a: number[], b: number[], c: number[], ca: THREE.Color, cb: THREE.Color, cc: THREE.Color, wa: number, wb: number, wc: number) => {
    pos.push(...a, ...b, ...c); col.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b); wing.push(wa, wb, wc);
  };
  const nose = [0, 0.06, 0.36], tail = [0, 0.08, -0.42], l = [-0.12, 0.02, 0.02], r = [0.12, 0.02, 0.02];
  const up = [0, 0.15, 0.0], dn = [0, -0.11, 0.0];
  tri(nose, up, l, W, W, W, 0, 0, 0); tri(nose, r, up, W, W, W, 0, 0, 0);
  tri(nose, l, dn, D, D, D, 0, 0, 0); tri(nose, dn, r, D, D, D, 0, 0, 0);
  tri(l, dn, tail, D, D, W, 0, 0, 0); tri(r, tail, dn, W, W, D, 0, 0, 0);
  tri(l, up, tail, W, W, W, 0, 0, 0); tri(r, tail, up, W, W, W, 0, 0, 0);
  const ht = [0, 0.27, 0.42], hb = [0, -0.01, 0.42], hf = [0, 0.12, 0.57], hk = [0, 0.12, 0.28];
  const hl = [-0.11, 0.12, 0.42], hr = [0.11, 0.12, 0.42];
  tri(hf, ht, hl, W, W, W, 0, 0, 0); tri(hf, hr, ht, W, W, W, 0, 0, 0);
  tri(hf, hl, hb, D, D, D, 0, 0, 0); tri(hf, hb, hr, D, D, D, 0, 0, 0);
  tri(hl, ht, hk, W, W, W, 0, 0, 0); tri(hr, hk, ht, W, W, W, 0, 0, 0);
  tri(hl, hk, hb, D, D, D, 0, 0, 0); tri(hr, hb, hk, D, D, D, 0, 0, 0);
  const beak = [0, 0.1, 0.7];
  tri(beak, hl, ht, W, W, W, 0, 0, 0); tri(beak, hr, ht, W, W, W, 0, 0, 0);
  tri(beak, hb, hl, D, D, D, 0, 0, 0); tri(beak, hr, hb, D, D, D, 0, 0, 0);
  const tl = [-0.13, 0.08, -0.8], tc = [0, 0.09, -1.0], tr = [0.13, 0.08, -0.8];
  tri(tail, tl, tc, D, D, D, 0.2, 0.6, 0.65); tri(tail, tc, tr, D, D, D, 0.2, 0.65, 0.6);
  for (const s of [-1, 1]) {
    const rf = [s * 0.09, 0.06, 0.24], rb = [s * 0.09, 0.06, -0.14];
    const mid = [s * 0.45, 0.07, 0.04], tip = [s * 0.88, 0.06, -0.16], tip2 = [s * 0.78, 0.06, -0.44];
    tri(rf, mid, rb, G, G, G, 0, 0.5, 0); tri(mid, tip, rb, G, G, G, 0.5, 1, 0);
    tri(mid, tip2, tip, G, G, G, 0.5, 0.9, 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  const phase = new Float32Array(n), flap = new Float32Array(n);
  for (let i = 0; i < n; i++) phase[i] = (i * 0.6180339887) % 1;
  geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
  geo.setAttribute('aFlapAmp', new THREE.InstancedBufferAttribute(flap, 1).setUsage(THREE.DynamicDrawUsage));
  geo.computeVertexNormals();
  return geo;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

/** Squirrel, +Z forward: body, head, ears, upright bushy tail. */
function squirrelGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.11, 10, 8); body.scale(0.9, 1, 1.35); body.translate(0, 0.13, 0);
  parts.push(tint(flat(body), 0xffffff));
  const head = new THREE.SphereGeometry(0.075, 10, 8); head.translate(0, 0.24, 0.13);
  parts.push(tint(flat(head), 0xf0e8dc));
  const snout = new THREE.BoxGeometry(0.07, 0.05, 0.07); snout.translate(0, 0.22, 0.22);
  parts.push(tint(flat(snout), 0xe8dcc8));
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.028, 0.07, 6); ear.translate(s * 0.045, 0.32, 0.12);
    parts.push(tint(flat(ear), 0xffffff));
    for (const zz of [0.07, -0.07]) {
      const leg = new THREE.CylinderGeometry(0.02, 0.018, 0.11, 6); leg.translate(s * 0.05, 0.055, zz);
      parts.push(tint(flat(leg), 0xf0e8dc));
    }
  }
  const t1 = new THREE.CylinderGeometry(0.045, 0.06, 0.2, 7); t1.rotateX(-0.7); t1.translate(0, 0.24, -0.15);
  parts.push(tint(flat(t1), 0xd8ccc0));
  const t2 = new THREE.CylinderGeometry(0.03, 0.045, 0.18, 7); t2.rotateX(0.35); t2.translate(0, 0.36, -0.22);
  parts.push(tint(flat(t2), 0xe8dcc8));
  return mergeGeometries(parts, false)!;
}

export class Parrots implements System {
  readonly position = new THREE.Vector3(-41, 9, -41);
  private mesh!: THREE.InstancedMesh;
  private squirrels!: THREE.InstancedMesh;
  private nut!: THREE.Mesh;
  private pMat = birdMaterial(16);
  private px = new Float32Array(N_PARROTS); private py = new Float32Array(N_PARROTS); private pz = new Float32Array(N_PARROTS);
  private pvx = new Float32Array(N_PARROTS); private pvy = new Float32Array(N_PARROTS); private pvz = new Float32Array(N_PARROTS);
  private pyaw = new Float32Array(N_PARROTS); private pphase = new Float32Array(N_PARROTS);
  private mode = new Uint8Array(N_PARROTS); // 0 perch, 1 fly, 2 lamp, 3 shoulder
  private dest = new Uint8Array(N_PARROTS); // 0 roost, 1 lamp, 2 formation
  private timer = new Float32Array(N_PARROTS);
  private formUntil = new Float32Array(N_PARROTS);
  private perchX = new Float32Array(N_PARROTS); private perchY = new Float32Array(N_PARROTS); private perchZ = new Float32Array(N_PARROTS);
  private roostOf = new Uint8Array(N_PARROTS);
  private sx = new Float32Array(N_SQUIRRELS); private sz = new Float32Array(N_SQUIRRELS);
  private syaw = new Float32Array(N_SQUIRRELS); private sphase = new Float32Array(N_SQUIRRELS);
  private stx = new Float32Array(N_SQUIRRELS); private stz = new Float32Array(N_SQUIRRELS);
  private swait = new Float32Array(N_SQUIRRELS); private shappy = new Float32Array(N_SQUIRRELS);
  private nutActive = false; private nutX = 0; private nutY = 0; private nutZ = 0;
  private nutVX = 0; private nutVY = 0; private nutVZ = 0;
  private nutCd = 0; private squawkCd = 0;
  private befriended = -1; private shoulderUntil = 0; private lineTimer = 0; private lineIdx = 0;
  private nutsThrown = 0; private nutsPaid = 0; private squawks = 0;
  private wasActive = false; private announced = false;
  private hint: HTMLDivElement; private bubble: HTMLDivElement;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private flapAttr!: THREE.InstancedBufferAttribute;

  constructor(private game: Game) {
    (game as any).parrots = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.bubble = document.createElement('div');
    this.bubble.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:22px;font-weight:700;letter-spacing:1px;color:#1a2a1a;background:#fffbe8;border:3px solid #333;border-radius:14px;padding:8px 16px;pointer-events:none;opacity:0;z-index:31;text-align:center;max-width:80vw';
    (document.getElementById('ui') ?? document.body).appendChild(this.bubble);

    const rng = mulberry32(4848);
    const geo = parrotGeometry(N_PARROTS);
    this.mesh = new THREE.InstancedMesh(geo, this.pMat.mat, N_PARROTS);
    this.mesh.name = 'escaped-parrots'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_PARROTS; i++) {
      const roost = Math.floor(i / PER_ROOST), k = i % PER_ROOST;
      const [rx, rz] = ROOSTS[roost];
      const a = (k / PER_ROOST) * Math.PI * 2 + rng() * 0.4;
      this.roostOf[i] = roost;
      this.perchX[i] = rx + Math.cos(a) * 1.1; this.perchZ[i] = rz + Math.sin(a) * 1.1;
      this.perchY[i] = this.ground(rx, rz) + 7.6 + rng() * 1.2;
      this.px[i] = this.perchX[i]; this.py[i] = this.perchY[i]; this.pz[i] = this.perchZ[i];
      this.pyaw[i] = rng() * Math.PI * 2; this.pphase[i] = rng() * Math.PI * 2;
      this.mode[i] = rng() < 0.5 ? 0 : 2; this.dest[i] = this.mode[i];
      this.timer[i] = 4 + rng() * 14;
      this.tmp.setHex(SCHEMES[i % 3]);
      this.mesh.setColorAt(i, this.tmp);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.flapAttr = geo.getAttribute('aFlapAmp') as THREE.InstancedBufferAttribute;
    game.gfx.scene.add(this.mesh);

    const sGeo = squirrelGeometry();
    this.squirrels = new THREE.InstancedMesh(sGeo, mats.std({ vertexColors: true, roughness: 0.9 }), N_SQUIRRELS);
    this.squirrels.name = 'park-squirrels'; this.squirrels.frustumCulled = false; this.squirrels.visible = false;
    this.squirrels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const coats = [0x8a5a34, 0x6b4a30, 0xa89880, 0x5a4030, 0x9a6a3a];
    for (let i = 0; i < N_SQUIRRELS; i++) {
      const a = rng() * Math.PI * 2, r = rng() * PARK_R * 0.8;
      this.sx[i] = PARK_X + Math.cos(a) * r; this.sz[i] = PARK_Z + Math.sin(a) * r;
      this.stx[i] = this.sx[i]; this.stz[i] = this.sz[i];
      this.syaw[i] = rng() * Math.PI * 2; this.sphase[i] = rng() * Math.PI * 2;
      this.swait[i] = rng() * 3; this.shappy[i] = 0;
      this.tmp.setHex(coats[i % coats.length]);
      this.squirrels.setColorAt(i, this.tmp);
    }
    if (this.squirrels.instanceColor) this.squirrels.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.squirrels);

    this.nut = new THREE.Mesh(new THREE.SphereGeometry(0.13, 8, 6), mats.std({ color: 0x8a5a34, roughness: 0.8 }));
    this.nut.scale.set(1, 0.75, 1); this.nut.visible = false;
    game.gfx.scene.add(this.nut);
  }

  debug() {
    return {
      active: this.wasActive, visible: this.mesh.visible,
      parrots: N_PARROTS, squirrels: N_SQUIRRELS, roosts: N_ROOSTS,
      befriended: this.befriended >= 0 && this.game.time < this.shoulderUntil,
      befriendedIndex: this.befriended, nutsThrown: this.nutsThrown, nutsPaid: this.nutsPaid,
      squawks: this.squawks, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
  private lampPoint(i: number): [number, number, number] {
    const [rx, rz] = ROOSTS[this.roostOf[i]];
    const offs: [number, number][] = [[9, 0], [-9, 0], [0, 9], [0, -9], [7, 7], [-7, -7]];
    const [dx, dz] = offs[(this.roostOf[i] * 2 + (i % PER_ROOST)) % offs.length];
    const x = rx + dx, z = rz + dz;
    return [x, this.ground(x, z) + 5.4, z];
  }
  private place(i: number, pitch: number, roll: number) {
    this.euler.set(pitch, this.pyaw[i], roll, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.px[i], this.py[i], this.pz[i]);
    this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.mesh.setMatrixAt(i, this.mat);
  }
  private zero(i: number) { this.scl.set(0, 0, 0); this.mat.compose(this.pos.set(0, -50, 0), this.quat.identity(), this.scl); this.mesh.setMatrixAt(i, this.mat); }

  private chooseDest(i: number) {
    const r = Math.random();
    this.dest[i] = r < 0.4 ? 0 : r < 0.7 ? 1 : 2;
    this.timer[i] = 0;
    if (this.dest[i] === 2) this.formUntil[i] = this.game.time + 9 + Math.random() * 8;
    if (this.dest[i] === 1) { const [x, y, z] = this.lampPoint(i); this.perchX[i] = x; this.perchY[i] = y; this.perchZ[i] = z; }
    else { const [rx, rz] = ROOSTS[this.roostOf[i]]; const a = Math.random() * Math.PI * 2;
      this.perchX[i] = rx + Math.cos(a) * 1.2; this.perchZ[i] = rz + Math.sin(a) * 1.2; this.perchY[i] = this.ground(rx, rz) + 7.6 + Math.random() * 1.2; }
  }
  private squawk(pos: THREE.Vector3, text?: string) {
    this.squawks++;
    this.game.bus.emit('bark', { text: text ?? SQUAWKS[Math.floor(Math.random() * SQUAWKS.length)], position: pos.clone().add(new THREE.Vector3(0, 0.4, 0)), kind: 'squawk' });
  }
  private befriend(i: number) {
    if (this.game.player.cash < SEED_COST) { this.game.bus.emit('toast', { big: 'SEED STASH', small: `Feeding a parrot costs ${SEED_COST} dollars` }); return; }
    this.befriended = i; this.shoulderUntil = this.game.time + SHOULDER_SECS; this.mode[i] = 3;
    this.lineIdx = Math.floor(Math.random() * LINES.length); this.lineTimer = 12;
    this.game.bus.emit('cash', { amount: -SEED_COST, reason: 'parrot seed' });
    this.game.bus.emit('toast', { big: 'SHOULDER PARROT', small: 'It rides with you for 60 seconds and talks non-stop' });
    this.showLine();
    this.squawk(this.pos.set(this.px[i], this.py[i], this.pz[i]));
  }
  private showLine() {
    this.bubble.textContent = LINES[this.lineIdx % LINES.length];
    this.bubble.style.opacity = '1';
  }
  private releaseShoulder(silent = false) {
    if (this.befriended < 0) return;
    const i = this.befriended; this.befriended = -1; this.bubble.style.opacity = '0';
    if (this.game.gfx.timeOfDay >= START && this.game.gfx.timeOfDay < END) { this.mode[i] = 1; this.chooseDest(i); }
    else this.mode[i] = 0;
    if (!silent) this.game.bus.emit('toast', { big: 'THE PARROT FLIES OFF', small: 'Freedom calls. It will roost until you befriend another' });
  }
  private throwNut() {
    const p = this.game.player;
    const fx = Math.sin(p.facing), fz = Math.cos(p.facing);
    this.nutActive = true; this.nutCd = NUT_CD; this.nutsThrown++;
    this.nutX = p.position.x + fx * 1.2; this.nutZ = p.position.z + fz * 1.2; this.nutY = p.position.y + 1.4;
    this.nutVX = fx * 11; this.nutVZ = fz * 11; this.nutVY = 7;
    this.nut.visible = true;
    this.game.bus.emit('toast', { big: 'NUT TOSSED', small: 'A squirrel will bring it back for 5 dollars' });
  }

  private updateParrots(dt: number, t: number, p: THREE.Vector3) {
    const farFromRoosts = (() => {
      let d = Infinity;
      for (const [rx, rz] of ROOSTS) d = Math.min(d, Math.hypot(p.x - rx, p.z - rz));
      return d > MAX_DIST;
    })();
    let nearest = -1, nd = Infinity;
    for (let i = 0; i < N_PARROTS; i++) {
      const isShoulder = i === this.befriended && t < this.shoulderUntil;
      if (farFromRoosts && !isShoulder) { this.zero(i); this.flapAttr.setX(i, 0); continue; }
      if (isShoulder) {
        const f = this.game.player.facing;
        this.px[i] = p.x + Math.sin(f) * 0.28; this.pz[i] = p.z + Math.cos(f) * 0.28;
        this.py[i] = p.y + 1.62 + Math.sin(t * 2.2 + this.pphase[i]) * 0.02;
        this.pyaw[i] = f;
        this.place(i, 0, Math.sin(t * 1.4 + this.pphase[i]) * 0.08);
        this.flapAttr.setX(i, 0);
        if (this.lineTimer > 0) { this.lineTimer -= dt; if (this.lineTimer <= 0) { this.lineIdx++; this.lineTimer = 12; this.showLine(); this.squawk(this.pos.set(this.px[i], this.py[i], this.pz[i])); } }
        nearest = i; nd = 0;
        continue;
      }
      const dHere = Math.hypot(p.x - this.px[i], p.z - this.pz[i]);
      if (dHere < nd) { nd = dHere; nearest = i; }
      if (this.mode[i] === 0 || this.mode[i] === 2) {
        this.timer[i] -= dt;
        this.py[i] = this.perchY[i] + Math.sin(t * 2 + this.pphase[i]) * 0.04;
        this.pyaw[i] += Math.sin(t * 0.6 + this.pphase[i]) * 0.25 * dt;
        this.place(i, Math.sin(t * 1.8 + this.pphase[i]) > 0.92 ? -0.5 : 0, 0);
        this.flapAttr.setX(i, 0);
        if (this.timer[i] <= 0) { this.mode[i] = 1; this.chooseDest(i); }
        continue;
      }
      // flying: steer to formation slot or perch/lamp point
      let tx: number, ty: number, tz: number;
      if (this.dest[i] === 2) {
        const [rx, rz] = ROOSTS[this.roostOf[i]];
        const rank = i % PER_ROOST;
        const side = rank === 0 ? 0 : rank % 2 === 1 ? -1 : 1;
        const row = rank === 0 ? 0 : Math.ceil(rank / 2);
        const ang = t * 0.22 + this.roostOf[i] * 1.1 + rank * 0.06;
        const bx = rx + Math.cos(ang) * 14, bz = rz + Math.sin(ang) * 14;
        const fx2 = -Math.sin(ang), fz2 = Math.cos(ang), pxn = Math.cos(ang), pzn = Math.sin(ang);
        tx = bx + pxn * side * row * 1.7 - fx2 * row * 2.3;
        tz = bz + pzn * side * row * 1.7 - fz2 * row * 2.3;
        ty = this.ground(rx, rz) + 9 + row * 0.6 + Math.sin(t * 0.8 + this.pphase[i]) * 1.2;
      } else { tx = this.perchX[i]; ty = this.perchY[i]; tz = this.perchZ[i]; }
      const dx = tx - this.px[i], dy = ty - this.py[i], dz = tz - this.pz[i];
      const len = Math.hypot(dx, dy, dz) || 1, speed = 9;
      const blend = 1 - Math.exp(-2.4 * dt);
      this.pvx[i] += (dx / len * speed - this.pvx[i]) * blend;
      this.pvy[i] += (dy / len * speed * 0.7 - this.pvy[i]) * blend;
      this.pvz[i] += (dz / len * speed - this.pvz[i]) * blend;
      this.px[i] += this.pvx[i] * dt; this.py[i] += this.pvy[i] * dt; this.pz[i] += this.pvz[i] * dt;
      this.py[i] = Math.max(this.py[i], this.ground(this.px[i], this.pz[i]) + 2.2);
      const sp = Math.hypot(this.pvx[i], this.pvz[i]);
      if (sp > 0.6) {
        this.pyaw[i] = Math.atan2(this.pvx[i], this.pvz[i]);
        const pitch = -Math.asin(THREE.MathUtils.clamp(this.pvy[i] / Math.max(1, Math.hypot(this.pvx[i], this.pvy[i], this.pvz[i])), -1, 1));
        this.place(i, pitch, 0);
      } else this.place(i, 0, 0);
      this.flapAttr.setX(i, Math.sin(t * 0.5 + this.pphase[i]) > 0.75 ? 0.25 : 1);
      if (this.dest[i] === 2 && t > this.formUntil[i]) this.chooseDest(i);
      else if (this.dest[i] !== 2 && len < 1.0) {
        this.mode[i] = this.dest[i] === 0 ? 0 : 2; this.timer[i] = 7 + Math.random() * 12;
        this.px[i] = this.perchX[i]; this.py[i] = this.perchY[i]; this.pz[i] = this.perchZ[i];
        this.pvx[i] = this.pvy[i] = this.pvz[i] = 0;
      }
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.flapAttr.needsUpdate = true;
    if (this.pMat.getShader()) this.pMat.getShader().uniforms.uPTime.value = t;
    if (nearest >= 0) this.position.set(this.px[nearest], this.py[nearest], this.pz[nearest]);
    return nearest;
  }

  private updateSquirrels(dt: number, t: number) {
    const p = this.game.player.position;
    if (this.nutActive) {
      this.nutX += this.nutVX * dt; this.nutY += this.nutVY * dt; this.nutZ += this.nutVZ * dt;
      this.nutVY -= 18 * dt;
      const gy = this.ground(this.nutX, this.nutZ) + 0.12;
      if (this.nutY <= gy) { this.nutY = gy; this.nutActive = false; }
      this.nut.position.set(this.nutX, this.nutY, this.nutZ);
    } else this.nut.visible = false;
    for (let i = 0; i < N_SQUIRRELS; i++) {
      if (this.shappy[i] > 0) this.shappy[i] -= dt;
      let tx = this.stx[i], tz = this.stz[i], speed = 1.6;
      if (this.nutActive && Math.hypot(p.x - this.sx[i], p.z - this.sz[i]) < 40) {
        // nearest three squirrels chase the nut
        let chasers = 0;
        for (let j = 0; j < i; j++) if (Math.hypot(this.sx[j] - this.nutX, this.sz[j] - this.nutZ) < Math.hypot(this.sx[i] - this.nutX, this.sz[i] - this.nutZ)) chasers++;
        if (chasers < 3) { tx = this.nutX; tz = this.nutZ; speed = 3.4; }
      }
      const dx = tx - this.sx[i], dz = tz - this.sz[i], d = Math.hypot(dx, dz);
      const moving = d > 0.35 && (this.nutActive ? d > 0.35 : this.swait[i] <= 0);
      if (!this.nutActive) {
        this.swait[i] -= dt;
        if (this.swait[i] <= 0 && d <= 0.35) {
          const a = Math.random() * Math.PI * 2, r = 2 + Math.random() * 14;
          this.stx[i] = THREE.MathUtils.clamp(PARK_X + Math.cos(a) * r, PARK_X - PARK_R, PARK_X + PARK_R);
          this.stz[i] = THREE.MathUtils.clamp(PARK_Z + Math.sin(a) * r, PARK_Z - PARK_R, PARK_Z + PARK_R);
          this.swait[i] = 1 + Math.random() * 3;
        }
      }
      if (moving && d > 0.001) {
        const step = Math.min(d, speed * dt);
        this.sx[i] += (dx / d) * step; this.sz[i] += (dz / d) * step;
        const want = Math.atan2(dx, dz);
        let dy = want - this.syaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        this.syaw[i] += dy * Math.min(1, 8 * dt);
      }
      const gy = this.ground(this.sx[i], this.sz[i]);
      const hop = moving ? Math.abs(Math.sin(t * 9 + this.sphase[i])) * 0.09 : 0;
      const happy = this.shappy[i] > 0 ? Math.abs(Math.sin(t * 12 + i)) * 0.12 : 0;
      this.euler.set(moving ? 0.12 : 0, this.syaw[i], 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.sx[i], gy + hop + happy, this.sz[i]);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.squirrels.setMatrixAt(i, this.mat);
    }
    // pickup: first squirrel on the landed nut collects it for 5 dollars
    if (!this.nutActive && this.nutY > 0 && this.nut.visible) {
      for (let i = 0; i < N_SQUIRRELS; i++) {
        if (Math.hypot(this.sx[i] - this.nutX, this.sz[i] - this.nutZ) < 0.5) {
          this.shappy[i] = 1.2; this.nutsPaid++; this.nutY = 0; this.nut.visible = false;
          this.game.bus.emit('cash', { amount: 5, reason: 'squirrel nut delivery' });
          this.game.bus.emit('toast', { big: 'NUT DELIVERED', small: 'The squirrel brings it back. +5 dollars' });
          break;
        }
      }
    }
    this.squirrels.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay, t = this.game.time, p = this.game.player.position;
    this.nutCd = Math.max(0, this.nutCd - dt);
    this.squawkCd = Math.max(0, this.squawkCd - dt);
    if (tod < START || tod >= END) {
      if (this.befriended >= 0) this.releaseShoulder(true);
      this.wasActive = false;
      this.mesh.visible = false; this.squirrels.visible = false; this.nut.visible = false; this.nutActive = false; this.nutY = 0;
      this.hint.style.opacity = '0'; this.bubble.style.opacity = '0';
      return;
    }
    if (this.befriended >= 0 && (t >= this.shoulderUntil || this.game.player.vehicle)) this.releaseShoulder();
    let near = Infinity;
    for (const [rx, rz] of ROOSTS) near = Math.min(near, Math.hypot(p.x - rx, p.z - rz));
    near = Math.min(near, Math.hypot(p.x - PARK_X, p.z - PARK_Z));
    if (near > MAX_DIST && this.befriended < 0) {
      this.wasActive = false;
      this.mesh.visible = false; this.squirrels.visible = false;
      this.hint.style.opacity = '0';
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      if (!this.announced) { this.announced = true; this.game.bus.emit('toast', { big: 'PARROT PANIC', small: 'Stand under a perched parrot and press E with 5 dollars of seed' }); }
    }
    this.mesh.visible = true;
    const showSquirrels = Math.hypot(p.x - PARK_X, p.z - PARK_Z) <= MAX_DIST;
    this.squirrels.visible = showSquirrels;
    this.updateParrots(dt, t, p);
    if (showSquirrels) this.updateSquirrels(dt, t);
    // ambient squawk when a parrot is close overhead
    if (this.squawkCd <= 0) {
      for (let i = 0; i < N_PARROTS; i++) {
        if (this.mode[i] === 0 || this.mode[i] === 2) {
          if (Math.hypot(p.x - this.px[i], p.z - this.pz[i]) < 15 && !this.game.player.vehicle) {
            this.squawk(this.pos.set(this.px[i], this.py[i], this.pz[i])); this.squawkCd = 4 + Math.random() * 4;
            break;
          }
        }
      }
    }
    // E: befriend a perched parrot overhead, else throw a nut in the park
    let action = '';
    let nearParrot = -1;
    if (!this.game.player.vehicle && this.befriended < 0) {
      for (let i = 0; i < N_PARROTS; i++) {
        if ((this.mode[i] === 0 || this.mode[i] === 2) && Math.hypot(p.x - this.px[i], p.z - this.pz[i]) < 5) { nearParrot = i; break; }
      }
      if (nearParrot >= 0) action = `E — Feed seed to the parrot · ${SEED_COST} dollars`;
      else if (Math.hypot(p.x - PARK_X, p.z - PARK_Z) < 35 && this.nutCd <= 0 && !this.nutActive) action = 'E — Throw a nut for the squirrels';
      else if (this.nutCd > 0 && Math.hypot(p.x - PARK_X, p.z - PARK_Z) < 35) action = `Nut ready in ${Math.ceil(this.nutCd)}s`;
    }
    if (this.befriended >= 0 && t < this.shoulderUntil) action = 'Your parrot is on your shoulder';
    this.hint.textContent = action;
    this.hint.style.opacity = action ? '1' : '0';
    if (this.game.input.pressed('KeyE') && !this.game.player.vehicle) {
      if (nearParrot >= 0) this.befriend(nearParrot);
      else if (this.befriended < 0 && Math.hypot(p.x - PARK_X, p.z - PARK_Z) < 35 && this.nutCd <= 0 && !this.nutActive) this.throwNut();
    }
  }
}
