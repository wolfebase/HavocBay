/**
 * S2870 — Guarded nesting beach at (82, 580). Night: loggerheads dig 3
 * rope-fenced nests. Day: the mother waddles south with a sight cone and
 * only hatchlings led inside it bank 75 dollars (1/day); a fox in the
 * cone sends the hatchling home — shoo the fox first. 3 nest guards pay
 * 100–200 dollars. One merged kit, one turtle InstancedMesh per age.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';

const ADULTS = 8, HATCH = 12, NESTS = 3, MAX_DIST = 600;
const CX = 82, CZ = 580;
const FEED_COST = 5, HATCH_PAY = 75, FOLLOW_SECS = 120;
const CONE_RANGE = 14, CONE_HALF = 0.55;
const NEST_POS: [number, number][] = [[70, 572], [82, 578], [94, 570]];
const SHELLS = [0x6b7a4a, 0x7d8a55, 0x5c6e42, 0x86945f, 0x71804e, 0x5e7350];
const _UP = new THREE.Vector3(0, 1, 0), _DIR = new THREE.Vector3();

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

/** Loggerhead, +Z forward: domed shell, plastron, head, 4 flippers, tail. */
function turtleGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const shell = new THREE.SphereGeometry(1, 14, 10); shell.scale(0.62, 0.38, 0.78); shell.translate(0, 0.38, 0);
  parts.push(tint(flat(shell), 0xffffff));
  const rim = new THREE.TorusGeometry(0.62, 0.07, 7, 20); rim.rotateX(Math.PI / 2); rim.scale(1, 1, 1.25); rim.translate(0, 0.16, 0);
  parts.push(tint(flat(rim), 0x4a5a38));
  const belly = new THREE.SphereGeometry(1, 12, 8); belly.scale(0.55, 0.16, 0.68); belly.translate(0, 0.14, 0);
  parts.push(tint(flat(belly), 0xe8e0c8));
  const head = new THREE.SphereGeometry(0.22, 10, 8); head.scale(1, 0.85, 1.3); head.translate(0, 0.28, 0.88);
  parts.push(tint(flat(head), 0x9aa877));
  for (const s of [-1, 1]) {
    const eye = new THREE.SphereGeometry(0.035, 7, 5); eye.translate(s * 0.11, 0.36, 1.0);
    parts.push(tint(flat(eye), 0x141414));
    for (const [fx, fz] of [[0.72, 0.45], [0.72, -0.45]] as [number, number][]) {
      const flip = new THREE.BoxGeometry(0.52, 0.07, 0.3); flip.rotateZ(s * 0.45); flip.rotateY(s * (fz > 0 ? 0.3 : -0.3));
      flip.translate(s * fx, 0.18, fz);
      parts.push(tint(flat(flip), 0x8a9a6a));
    }
  }
  const tail = new THREE.ConeGeometry(0.09, 0.34, 7); tail.rotateX(-Math.PI / 2); tail.translate(0, 0.24, -0.92);
  parts.push(tint(flat(tail), 0x9aa877));
  return mergeGeometries(parts, false)!;
}

/** Fox, +Z forward: orange body, pointed head and ears, raised tail. */
function foxGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.BoxGeometry(0.46, 0.34, 0.95); body.translate(0, 0.42, 0);
  parts.push(tint(flat(body), 0xd87a2e));
  const chest = new THREE.BoxGeometry(0.4, 0.3, 0.4); chest.translate(0, 0.4, 0.32);
  parts.push(tint(flat(chest), 0xf0ddb8));
  const head = new THREE.BoxGeometry(0.34, 0.3, 0.36); head.translate(0, 0.58, 0.58);
  parts.push(tint(flat(head), 0xd87a2e));
  const snout = new THREE.ConeGeometry(0.11, 0.3, 7); snout.rotateX(Math.PI / 2); snout.translate(0, 0.52, 0.86);
  parts.push(tint(flat(snout), 0xf0ddb8));
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.09, 0.26, 6); ear.translate(s * 0.13, 0.82, 0.52);
    parts.push(tint(flat(ear), 0xd87a2e));
    const leg = new THREE.BoxGeometry(0.1, 0.38, 0.12); leg.translate(s * 0.16, 0.19, 0.34);
    parts.push(tint(flat(leg), 0xb85e1e));
    const leg2 = new THREE.BoxGeometry(0.1, 0.38, 0.12); leg2.translate(s * 0.16, 0.19, -0.34);
    parts.push(tint(flat(leg2), 0xb85e1e));
  }
  const tail = new THREE.CylinderGeometry(0.09, 0.05, 0.7, 6); tail.rotateX(1.0); tail.translate(0, 0.55, -0.62);
  parts.push(tint(flat(tail), 0xd87a2e));
  return mergeGeometries(parts, false)!;
}

export class Turtles implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  readonly position = new THREE.Vector3(CX, 0, CZ);
  private group = new THREE.Group();
  private adults!: THREE.InstancedMesh;
  private hatch!: THREE.InstancedMesh;
  private threats!: THREE.InstancedMesh;
  private kit!: THREE.Mesh;
  private fox!: THREE.Mesh;
  private cone!: THREE.Mesh;
  private coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
  private lanterns: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private coneCol = -1;
  private disposed = false;
  private ax = new Float32Array(ADULTS); private az = new Float32Array(ADULTS);
  private ayaw = new Float32Array(ADULTS); private aphase = new Float32Array(ADULTS);
  private ascale = new Float32Array(ADULTS); private astate = new Uint8Array(ADULTS); // 0 rest,1 crawl,2 dig,3 sea
  private atimer = new Float32Array(ADULTS);
  private nestOf = new Uint8Array(ADULTS);
  private hx = new Float32Array(HATCH); private hz = new Float32Array(HATCH);
  private hyaw = new Float32Array(HATCH); private hphase = new Float32Array(HATCH);
  private hstate = new Uint8Array(HATCH); // 0 buried,1 waddle,2 sea,3 lost
  private ht = new Float32Array(HATCH); private htx = new Float32Array(HATCH); private htz = new Float32Array(HATCH);
  private threatX = new Float32Array(3); private threatZ = new Float32Array(3);
  private fed = -1; private fedUntil = 0; private fedCount = 0;
  private guarding = -1; private guardT = 0; private guardWins = 0;
  private threatIdx = -1; private threatHold = 0; private threatFrom = new THREE.Vector3();
  private lost = -1; private lostHold = 0; private lostNext = 600; private guidedToday = -1;
  private mx = CX; private mz = 552; // escort mother (adult 0) patrol
  private fx = 0; private fz = 0; private fyaw = 0; private foxState = 0; // 0 away,1 approach,2 lurking,3 fleeing
  private foxTimer = 14; private relost = false; private relostT = 0;
  private dayKey = 0; private lastTod = 12; private hatchDone = false; private wasNight = false; private wasActive = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(); private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).turtles = this;
    this.group.name = 'turtle-colony';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const rng = mulberry32(192192);
    const mat = mats.std({ vertexColors: true, roughness: 0.65 });
    this.adults = new THREE.InstancedMesh(turtleGeometry(), mat, ADULTS);
    this.adults.name = 'loggerhead-adults'; this.adults.frustumCulled = false; this.adults.visible = false;
    this.adults.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < ADULTS; i++) {
      this.nestOf[i] = i % NESTS;
      this.ax[i] = CX + (rng() - 0.5) * 40; this.az[i] = 612 + rng() * 14;
      this.ayaw[i] = Math.PI; this.aphase[i] = rng() * Math.PI * 2; this.ascale[i] = 1.0 + rng() * 0.25;
      this.tmp.setHex(SHELLS[i % SHELLS.length]); this.adults.setColorAt(i, this.tmp); this.atimer[i] = rng() * 2;
    }
    if (this.adults.instanceColor) this.adults.instanceColor.needsUpdate = true;
    this.hatch = new THREE.InstancedMesh(turtleGeometry(), mat, HATCH);
    this.hatch.name = 'loggerhead-hatchlings'; this.hatch.frustumCulled = false; this.hatch.visible = false;
    this.hatch.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < HATCH; i++) {
      const n = NEST_POS[i % NESTS];
      this.hx[i] = n[0] + (rng() - 0.5) * 1.2; this.hz[i] = n[1] + (rng() - 0.5) * 1.2;
      this.hphase[i] = rng() * Math.PI * 2; this.ht[i] = rng() * 3;
      this.tmp.setHex(0x8a9a6a); this.hatch.setColorAt(i, this.tmp);
    }
    if (this.hatch.instanceColor) this.hatch.instanceColor.needsUpdate = true;
    const tg = new THREE.SphereGeometry(0.34, 9, 7); tg.scale(1.3, 0.5, 1);
    this.threats = new THREE.InstancedMesh(tint(flat(tg), 0xe07830), mat, 3);
    this.threats.name = 'nest-threats'; this.threats.frustumCulled = false; this.threats.visible = false;
    this.threats.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 3; i++) this.threats.setMatrixAt(i, this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0));
    this.group.add(this.adults, this.hatch, this.threats);
    this.buildKit();
    this.fox = new THREE.Mesh(foxGeometry(), mat);
    this.fox.name = 'nest-fox'; this.fox.frustumCulled = false; this.fox.visible = false;
    this.group.add(this.fox);
    const coneGeo = new THREE.CircleGeometry(CONE_RANGE, 18, -Math.PI / 2 - CONE_HALF, CONE_HALF * 2).rotateX(-Math.PI / 2);
    this.cone = new THREE.Mesh(coneGeo, this.coneMat);
    this.cone.name = 'mother-cone'; this.cone.frustumCulled = false; this.cone.visible = false;
    this.group.add(this.cone);
    this.game.gfx.scene.add(this.group);
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0.3;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  /** Cylinder segment between two points, tinted, for rope fences. Build-time only. */
  private seg(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number): THREE.BufferGeometry {
    _DIR.set(x2 - x1, y2 - y1, z2 - z1);
    const len = Math.max(0.01, _DIR.length());
    const g = new THREE.CylinderGeometry(r, r, len, 5);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(_UP, _DIR.normalize()));
    g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
    return tint(flat(g), hex);
  }
  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const vc = mats.std({ vertexColors: true, roughness: 0.9 });
    for (const [nx, nz] of NEST_POS) {
      const gy = this.ground(nx, nz);
      const mound = new THREE.SphereGeometry(1.5, 12, 8); mound.scale(1, 0.35, 1); mound.translate(nx, gy + 0.1, nz);
      parts.push(tint(flat(mound), 0xd9c68a));
      for (let r = 0; r < 3; r++) { // sand ripples around the mound
        const rip = new THREE.TorusGeometry(1.8 + r * 0.55, 0.035, 5, 26); rip.rotateX(Math.PI / 2); rip.scale(1, 1, 1.15);
        rip.translate(nx, gy + 0.06, nz);
        parts.push(tint(flat(rip), 0xcbb478));
      }
      // Rope fence: 8 posts, rope sagging slightly between tops.
      const tops: [number, number, number][] = [];
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2, px = nx + Math.cos(a) * 2.7, pz = nz + Math.sin(a) * 2.7;
        const post = new THREE.CylinderGeometry(0.06, 0.07, 0.9, 6); post.translate(px, gy + 0.45, pz);
        parts.push(tint(flat(post), 0x6a4a2a));
        tops.push([px, gy + 0.88, pz]);
      }
      for (let i = 0; i < 8; i++) {
        const a = tops[i], b = tops[(i + 1) % 8];
        parts.push(this.seg(a[0], a[1], a[2], b[0], b[1] - 0.18, b[2], 0.035, 0x9a7b4f));
        parts.push(this.seg(b[0], b[1] - 0.18, b[2], b[0], b[1], b[2], 0.035, 0x9a7b4f));
      }
    }
    // Lantern posts along the dry edge (z 556) — glow orbs added as instanced handles.
    for (let i = 0; i < 5; i++) {
      const lx = 62 + i * 10, lz = 556, gy = this.ground(lx, lz);
      const post = new THREE.CylinderGeometry(0.07, 0.09, 2.6, 6); post.translate(lx, gy + 1.3, lz);
      parts.push(tint(flat(post), 0x3a2e1e));
      const arm = new THREE.BoxGeometry(0.7, 0.07, 0.07); arm.translate(lx + 0.3, gy + 2.55, lz);
      parts.push(tint(flat(arm), 0x3a2e1e));
      const lamp = new THREE.BoxGeometry(0.34, 0.4, 0.34); lamp.translate(lx + 0.55, gy + 2.32, lz);
      parts.push(tint(flat(lamp), 0x2a2114));
      this.lanterns.push(inst.add('orb', { x: lx + 0.55, y: gy + 2.32, z: lz, scale: 0.22, color: 0xffc46a, owner: this.group }));
    }
    for (const [dx, dz] of [[-14, 34], [12, 36], [20, 28], [-20, 30]] as [number, number][]) {
      const drift = new THREE.CylinderGeometry(0.16, 0.2, 3.4, 6); drift.rotateZ(Math.PI / 2 - 0.2);
      drift.translate(CX + dx, this.ground(CX + dx, CZ + dz) + 0.25, CZ + dz);
      parts.push(tint(flat(drift), 0x7a5c36));
    }
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.kit = new THREE.Mesh(geo, vc);
      this.kit.name = 'turtle-nests'; this.kit.frustumCulled = false;
      this.group.add(this.kit);
    }
    // Six PropKit props only: sign, stall, bench, floodlight, neon, lamp.
    props.add(this.group, 'sign', { x: 66, y: this.ground(66, 554), z: 554, rotY: 0.3, text: 'TURTLES', color: 0x2f8f5b });
    props.add(this.group, 'stall', { x: 98, y: this.ground(98, 554), z: 554, rotY: -0.4, text: 'NEST WATCH', color: 0xffd23e });
    props.add(this.group, 'bench', { x: CX, y: this.ground(CX, 548), z: 548, rotY: 0, color: 0x2f8f5b });
    props.add(this.group, 'floodlight', { x: 62, y: this.ground(62, 556), z: 556, rotY: Math.PI / 2, color: 0xffd23e });
    props.add(this.group, 'neon', { x: CX, y: this.ground(CX, 548) + 2.6, z: 548, rotY: Math.PI, text: 'NEST', color: 0xffd23e });
    props.add(this.group, 'lamp', { x: 102, y: this.ground(102, 556), z: 556, rotY: 0, color: 0xffc46a });
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    for (const h of this.lanterns) h.remove();
    this.lanterns.length = 0;
    delete (this.game as any).turtles;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.coneMat.dispose();
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.wasActive, visible: this.group.visible,
      adults: ADULTS, hatchlings: HATCH, nests: NESTS,
      fed: this.fed, fedCount: this.fedCount, guarding: this.guarding, guardWins: this.guardWins,
      lost: this.lost, guidedToday: this.guidedToday,
      mother: [Math.round(this.mx), Math.round(this.mz)], fox: this.foxState, foxInCone: this.inCone(this.fx, this.fz),
      tod: +this.game.gfx.timeOfDay.toFixed(2), dist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1),
    };
  }
  busy(): boolean { return this.lost >= 0 || this.guarding >= 0 || this.foxState !== 0; }
  /** Test hook: release a lost hatchling immediately. */
  releaseLost(): boolean { if (this.lost >= 0) return false; this.spawnLost(); return this.lost >= 0; }
  /** Test hook: start a guard session at nest 0. */
  startGuard(): boolean { if (this.guarding >= 0) return false; this.beginGuard(0); return true; }

  private inCone(x: number, z: number): boolean {
    const dx = x - this.mx, dz = z - this.mz, d = Math.hypot(dx, dz);
    if (d > CONE_RANGE) return false;
    return Math.abs(Math.atan2(Math.sin(Math.atan2(dx, dz)), Math.cos(Math.atan2(dx, dz)))) < CONE_HALF;
  }
  private place(mesh: THREE.InstancedMesh, i: number, x: number, z: number, yaw: number, pitch: number, roll: number, scale: number, yOff: number) {
    this.euler.set(pitch, yaw, roll, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(x, this.ground(x, z) + yOff, z); this.scl.setScalar(scale);
    this.mat.compose(this.pos, this.quat, this.scl); mesh.setMatrixAt(i, this.mat);
  }
  private steer(x: number, z: number, tx: number, tz: number, dt: number, speed: number): [number, number] {
    const dx = tx - x, dz = tz - z, d = Math.hypot(dx, dz);
    if (d < 0.4) return [x, z];
    const step = Math.min(d, speed * dt);
    return [x + (dx / d) * step, z + (dz / d) * step];
  }
  private beginGuard(n: number) {
    this.guarding = n; this.guardT = 60; this.guardWins = 0; this.threatIdx = -1; this.threatHold = 0;
    const nx = NEST_POS[n][0], nz = NEST_POS[n][1];
    this.game.bus.emit('toast', { big: 'GUARDING THE NEST', small: 'Hold the prompt near the nest when a threat closes in — 3 good guards pay' });
    this.game.frameBlips.push({ x: nx, z: nz, color: '#ffd23e', size: 3 });
  }
  private spawnLost() {
    for (let i = 0; i < HATCH; i++) if (this.hstate[i] === 2 || this.hstate[i] === 1) {
      this.lost = i; this.hstate[i] = 3; this.lostHold = 0; this.ht[i] = 0;
      this.game.bus.emit('toast', { big: 'LOST HATCHLING!', small: 'Lead it inside the mother\u2019s cone and hold the prompt — a fox in the cone sends it home' });
      return;
    }
  }
  private hatchReset() {
    this.hatchDone = true; this.mx = CX; this.mz = 552;
    for (let i = 0; i < HATCH; i++) {
      const n = NEST_POS[i % NESTS];
      this.hx[i] = n[0] + (Math.random() - 0.5) * 1.4; this.hz[i] = n[1] + (Math.random() - 0.5) * 1.4;
      this.hstate[i] = 1; this.ht[i] = Math.random() * 2;
      this.htx[i] = CX + (Math.random() - 0.5) * 16; this.htz[i] = 602 + Math.random() * 10;
    }
  }
  private feedAdult(i: number) {
    const g = this.game;
    if (g.player.cash < FEED_COST) { g.bus.emit('toast', { big: 'NO FISH', small: `Feeding a loggerhead costs ${FEED_COST} dollars` }); return; }
    g.bus.emit('cash', { amount: -FEED_COST, reason: 'loggerhead fish' });
    this.fed = i; this.fedUntil = g.time + FOLLOW_SECS; this.fedCount++;
    g.bus.emit('toast', { big: 'FED!', small: 'The loggerhead settles beside you for 2 minutes' });
  }
  private shooFox() {
    if (this.foxState === 0) return;
    this.foxState = 3;
    this.game.bus.emit('toast', { big: 'FOX OFF THE SAND', small: 'The mother\u2019s cone is safe again — escort the hatchling' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time, tod = g.gfx.timeOfDay;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    this.group.visible = dist <= MAX_DIST;
    if (dist > MAX_DIST) { this.wasActive = false; this.setHud(''); return; }
    this.wasActive = true;
    if (tod < this.lastTod - 12) { this.dayKey++; this.guidedToday = -1; }
    this.lastTod = tod;
    const night = tod >= 19 || tod < 4;
    const day = tod >= 7 && tod < 19;
    const raining = (g as any).weather?.raining === true;
    if (night && !this.wasNight) {
      for (let i = 0; i < ADULTS; i++) { this.ax[i] = CX + (Math.random() - 0.5) * 40; this.az[i] = 612 + Math.random() * 14; this.astate[i] = 1; this.atimer[i] = 0; }
      g.bus.emit('toast', { big: 'LOGGERHEADS ASHORE', small: 'Adults are nesting — tap the prompt near one to feed it for 5 dollars' });
    }
    if (day && !this.hatchDone) this.hatchReset();
    if (!day && !night) this.hatchDone = false;
    this.wasNight = night;
    if (this.fed >= 0 && t >= this.fedUntil) this.fed = -1;
    this.adults.visible = night || day;
    this.hatch.visible = day;
    const nightGlow = typeof (g.gfx as any).night === 'number' ? (g.gfx as any).night : night ? 1 : 0;
    for (const h of this.lanterns) h.setVisible(nightGlow > 0.3);

    // --- Offers (on foot only) ---
    const inter = (g as any).interact;
    let nearAdult = -1, nd = 4.5;
    if (!g.player.vehicle && night) for (let i = 0; i < ADULTS; i++) {
      if (i === this.fed) continue;
      const d = Math.hypot(p.x - this.ax[i], p.z - this.az[i]);
      if (d < nd) { nd = d; nearAdult = i; }
    }
    let nearNest = -1, ndd = 4;
    if (!g.player.vehicle) for (let n = 0; n < NESTS; n++) {
      const d = Math.hypot(p.x - NEST_POS[n][0], p.z - NEST_POS[n][1]);
      if (d < ndd) { ndd = d; nearNest = n; }
    }
    if (inter && typeof inter.offer === 'function' && !g.player.vehicle && !g.dead) {
      if (this.foxState === 1 || this.foxState === 2) {
        if (Math.hypot(p.x - this.fx, p.z - this.fz) < 4.5)
          inter.offer({ id: 'turtle-fox', x: this.fx, y: 1, z: this.fz, r: 4.5, priority: 6, hold: 1.5, label: 'Shoo the fox off the sand', act: () => this.shooFox() });
      } else if (this.lost >= 0 && Math.hypot(p.x - this.hx[this.lost], p.z - this.hz[this.lost]) < 3.5)
        inter.offer({ id: 'turtle-guide', x: this.hx[this.lost], y: 1, z: this.hz[this.lost], r: 3.5, priority: 5, hold: 3, label: `Lead the hatchling in the mother\u2019s cone — ${HATCH_PAY} dollars`, act: () => {} });
      else if (this.guarding >= 0 && this.threatIdx >= 0 && Math.hypot(p.x - NEST_POS[this.guarding][0], p.z - NEST_POS[this.guarding][1]) < 4)
        inter.offer({ id: 'turtle-guard', x: NEST_POS[this.guarding][0], y: 1, z: NEST_POS[this.guarding][1], r: 4, priority: 5, hold: 2, label: `Guard the nest — ${this.guardWins}/3`, act: () => {} });
      else if (nearNest >= 0 && day && this.guarding < 0)
        inter.offer({ id: 'turtle-guard-start', x: NEST_POS[nearNest][0], y: 1, z: NEST_POS[nearNest][1], r: 4, priority: 3, label: `Guard nest ${nearNest + 1} for 60 s`, act: () => this.beginGuard(nearNest) });
      else if (nearAdult >= 0)
        inter.offer({ id: 'turtle-feed', x: this.ax[nearAdult], y: 1, z: this.az[nearAdult], r: 4.5, priority: 3, label: `Feed the loggerhead · ${FEED_COST} dollars`, act: () => this.feedAdult(nearAdult) });
    }

    // --- Mother patrol (day): waddles south with her cone. ---
    if (day) {
      this.mz += 0.85 * dt;
      if (this.mz > 598) this.mz = 552;
      this.ax[0] = this.mx; this.az[0] = this.mz; this.ayaw[0] = 0;
      this.place(this.adults, 0, this.mx, this.mz, 0, 0, Math.sin(t * 2 + this.aphase[0]) * 0.08, this.ascale[0], Math.abs(Math.sin(t * 2.4 + this.aphase[0])) * 0.12);
      this.cone.visible = true;
      this.cone.position.set(this.mx, this.ground(this.mx, this.mz) + 0.08, this.mz);
      this.cone.rotation.y = 0;
      const foxIn = this.inCone(this.fx, this.fz) && this.foxState !== 0 && this.foxState !== 3;
      const hatchIn = this.lost >= 0 && this.inCone(this.hx[this.lost], this.hz[this.lost]);
      const col = foxIn ? 0xff4433 : hatchIn ? 0x66ff99 : this.lost >= 0 ? 0xffc833 : 0x66ff99;
      if (col !== this.coneCol) { this.coneCol = col; this.coneMat.color.setHex(col); }
    } else this.cone.visible = false;

    // --- Fox: approaches the cone, lurks in it, flees when shooed. ---
    if (!day && this.foxState !== 0) { this.foxState = 0; this.fox.visible = false; }
    if (day && this.foxState === 0 && this.lost >= 0) {
      this.foxTimer -= dt;
      if (this.foxTimer <= 0) {
        this.foxState = 1;
        const a = Math.random() * Math.PI * 2;
        this.fx = this.mx + Math.cos(a) * 18; this.fz = this.mz + Math.sin(a) * 18;
        g.bus.emit('toast', { big: 'A FOX ON THE SAND', small: 'It is heading for the mother\u2019s cone — shoo it before it gets in' });
      }
    }
    if (this.foxState === 1 || this.foxState === 2 || this.foxState === 3) {
      this.fox.visible = day;
      if (this.foxState === 1) {
        const tx = this.mx, tz = this.mz + 9.5;
        const [sx, sz] = this.steer(this.fx, this.fz, tx, tz, dt, 2.3);
        this.fx = sx; this.fz = sz; this.fyaw = Math.atan2(tx - this.fx, tz - this.fz);
        if (Math.hypot(tx - this.fx, tz - this.fz) < 1.2 || this.inCone(this.fx, this.fz)) {
          this.foxState = 2;
          if (this.lost >= 0) { // fox inside the cone: hatchling flees back to its nest
            const i = this.lost, n = NEST_POS[i % NESTS];
            this.hx[i] = n[0]; this.hz[i] = n[1]; this.hstate[i] = 1;
            this.htx[i] = CX; this.htz[i] = 604; this.lost = -1; this.lostHold = 0;
            this.relost = true; this.relostT = 3;
            g.bus.emit('toast', { big: 'FOX IN THE CONE!', small: 'The hatchling ran back to its nest — shoo the fox first' });
          }
        }
      } else if (this.foxState === 2) {
        this.fyaw = Math.atan2(this.mx - this.fx, this.mz - this.fz);
      } else {
        const px = this.fx, pz = this.fz;
        const [sx, sz] = this.steer(this.fx, this.fz, this.fx + (this.fx - this.mx) * 2, this.mz - 18, dt, 4.5);
        this.fx = sx; this.fz = sz; this.fyaw = Math.atan2(sx - px, sz - pz);
        if (this.fz < this.mz - 16 || Math.hypot(p.x - CX, p.z - CZ) > 100) { this.foxState = 0; this.fox.visible = false; this.foxTimer = 16 + Math.random() * 8; }
      }
      if (this.fox.visible) {
        this.fox.position.set(this.fx, this.ground(this.fx, this.fz), this.fz);
        this.fox.rotation.y = this.fyaw;
        this.fox.position.y += Math.abs(Math.sin(t * 8 + this.fx)) * 0.04;
      }
    } else this.fox.visible = false;

    // --- Lost hatchling schedule / re-release after a fox scare. ---
    if (this.lost < 0 && day && !this.relost) {
      this.lostNext -= dt;
      if (this.lostNext <= 0) { this.lostNext = 1200 + Math.random() * 120; this.spawnLost(); }
    }
    if (this.relost && this.foxState === 0) {
      this.relostT -= dt;
      if (this.relostT <= 0) { this.relost = false; this.spawnLost(); }
    }
    if (this.lost >= 0 && day) {
      const i = this.lost;
      g.frameBlips.push({ x: this.hx[i], z: this.hz[i], color: '#ffd23e', size: 2 });
      const guiding = !g.player.vehicle && Math.hypot(p.x - this.hx[i], p.z - this.hz[i]) < 3.5 && g.input.down('KeyE');
      if (guiding) {
        const [sx, sz] = this.steer(this.hx[i], this.hz[i], p.x, p.z, dt, 1.0);
        this.hx[i] = sx; this.hz[i] = sz; this.hyaw[i] = Math.atan2(p.x - this.hx[i], p.z - this.hz[i]);
        if (this.inCone(this.hx[i], this.hz[i])) this.lostHold += dt;
        else this.lostHold = Math.max(0, this.lostHold - dt * 0.5);
        if (this.lostHold >= 3) {
          const paid = this.guidedToday !== this.dayKey;
          this.guidedToday = this.dayKey; this.lost = -1; this.lostHold = 0;
          this.hstate[i] = 1; this.htx[i] = CX; this.htz[i] = 604;
          if (paid) { g.bus.emit('cash', { amount: HATCH_PAY, reason: 'guided hatchling home' }); g.bus.emit('toast', { big: 'HATCHLING HOME', small: `+${HATCH_PAY} dollars` }); }
          else g.bus.emit('toast', { big: 'HATCHLING HOME', small: 'Already paid for one today' });
        }
      } else this.lostHold = Math.max(0, this.lostHold - dt * 0.5);
    }

    // --- Guard session ---
    if (this.guarding >= 0) {
      this.guardT -= dt;
      const [nx, nz] = NEST_POS[this.guarding];
      if (this.threatIdx < 0 && Math.random() < dt * 0.14 && this.guardT > 8) {
        this.threatIdx = 0;
        const a = Math.random() * Math.PI * 2;
        this.threatFrom.set(nx + Math.cos(a) * 14, 0, nz + Math.sin(a) * 14);
        this.threatX[0] = this.threatFrom.x; this.threatZ[0] = this.threatFrom.z; this.threatHold = 0;
      }
      if (this.threatIdx >= 0) {
        const d = Math.hypot(nx - this.threatX[0], nz - this.threatZ[0]);
        if (d > 1.4) { const [sx, sz] = this.steer(this.threatX[0], this.threatZ[0], nx, nz, dt, 1.6); this.threatX[0] = sx; this.threatZ[0] = sz; }
        if (d < 3.2 && !g.player.vehicle && Math.hypot(p.x - nx, p.z - nz) < 4 && g.input.down('KeyE')) {
          this.threatHold += dt;
          if (this.threatHold >= 2) {
            this.guardWins++; this.threatHold = 0;
            g.bus.emit('toast', { big: 'THREAT REPELLED', small: `${this.guardWins}/3 guards` });
            this.threatX[0] = nx + 20; this.threatZ[0] = nz + 20;
            if (this.guardWins >= 3) {
              const pay = 100 + Math.floor(Math.random() * 101);
              g.bus.emit('cash', { amount: pay, reason: 'nest guard' });
              g.bus.emit('toast', { big: 'NEST SAFE', small: `+${pay} dollars — the eggs are undisturbed` });
              this.guarding = -1; this.threatIdx = -1;
            } else this.threatIdx = -1;
          }
        } else this.threatHold = Math.max(0, this.threatHold - dt * 2);
        if (d <= 1.4 && this.threatIdx >= 0) {
          this.threatIdx = -1; this.threatHold = 0;
          g.bus.emit('toast', { big: 'IT GOT TO THE NEST', small: 'Guard missed — stay on the nest and hold the prompt' });
        }
      }
      if (this.guarding >= 0 && this.guardT <= 0) {
        this.guarding = -1; this.threatIdx = -1;
        if (this.guardWins > 0) g.bus.emit('toast', { big: 'GUARD OVER', small: `You repelled ${this.guardWins} threat${this.guardWins === 1 ? '' : 's'} — 3 needed for pay` });
      }
      this.threats.visible = this.threatIdx >= 0;
      if (this.threats.visible) this.place(this.threats, 0, this.threatX[0], this.threatZ[0], 0, 0, 0, 1, 0.2);
      for (let i = 1; i < 3; i++) this.threats.setMatrixAt(i, this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0));
      this.threats.instanceMatrix.needsUpdate = true;
    } else this.threats.visible = false;

    // --- Adults (mother handled above during the day) ---
    for (let i = 0; i < ADULTS; i++) {
      if (day && i === 0) continue;
      if (i === this.fed && night) {
        const tx = THREE.MathUtils.clamp(p.x - Math.sin(g.player.facing) * 3, CX - 20, CX + 20);
        const tz = THREE.MathUtils.clamp(p.z - Math.cos(g.player.facing) * 3, 545, 595);
        const [sx, sz] = this.steer(this.ax[i], this.az[i], tx, tz, dt, 1.2);
        this.ax[i] = sx; this.az[i] = sz;
        this.ayaw[i] = Math.atan2(tx - this.ax[i], tz - this.az[i]);
        this.place(this.adults, i, this.ax[i], this.az[i], this.ayaw[i], 0, Math.sin(t * 2 + this.aphase[i]) * 0.08, this.ascale[i], Math.abs(Math.sin(t * 2.4 + this.aphase[i])) * 0.12);
        continue;
      }
      if (!night) { this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0); this.adults.setMatrixAt(i, this.mat); continue; }
      if (this.astate[i] === 1) {
        const n = NEST_POS[this.nestOf[i]];
        const [sx, sz] = this.steer(this.ax[i], this.az[i], n[0], n[1], dt, 0.85);
        this.ax[i] = sx; this.az[i] = sz; this.ayaw[i] = Math.atan2(n[0] - this.ax[i], n[1] - this.az[i]);
        if (Math.hypot(n[0] - this.ax[i], n[1] - this.az[i]) < 0.6) { this.astate[i] = 2; this.atimer[i] = 0; }
        this.place(this.adults, i, this.ax[i], this.az[i], this.ayaw[i], 0, Math.sin(t * 3 + this.aphase[i]) * 0.1, this.ascale[i], Math.abs(Math.sin(t * 3.4 + this.aphase[i])) * 0.1);
      } else if (this.astate[i] === 2) {
        this.atimer[i] += dt;
        this.place(this.adults, i, this.ax[i], this.az[i], this.ayaw[i], -0.25 * Math.abs(Math.sin(t * 4 + this.aphase[i])), 0, this.ascale[i], 0.02);
        if (this.atimer[i] > 6) { this.astate[i] = 3; this.atimer[i] = 0; }
      } else {
        const [sx, sz] = this.steer(this.ax[i], this.az[i], CX + (i - 4) * 4, 620, dt, 0.7);
        this.ax[i] = sx; this.az[i] = sz; this.ayaw[i] = Math.atan2(620 - this.az[i], CX - this.ax[i]);
        this.place(this.adults, i, this.ax[i], this.az[i], this.ayaw[i], -0.15, Math.sin(t * 1.5 + this.aphase[i]) * 0.06, this.ascale[i], -0.15);
      }
    }
    this.adults.instanceMatrix.needsUpdate = true;

    // --- Hatchlings ---
    for (let i = 0; i < HATCH; i++) {
      if (!day || this.hstate[i] === 0) { this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0); this.hatch.setMatrixAt(i, this.mat); continue; }
      if (this.hstate[i] === 3) { // lost: led by the player while guiding, else wanders
        if (!(this.lost === i && !g.player.vehicle && Math.hypot(p.x - this.hx[i], p.z - this.hz[i]) < 3.5 && g.input.down('KeyE'))) {
          this.ht[i] -= dt;
          if (this.ht[i] <= 0) { this.ht[i] = 2 + Math.random() * 3; this.htx[i] = this.hx[i] + (Math.random() - 0.5) * 6; this.htz[i] = this.hz[i] + (Math.random() - 0.5) * 6; }
          const [sx, sz] = this.steer(this.hx[i], this.hz[i], this.htx[i], this.htz[i], dt, 0.9);
          this.hx[i] = sx; this.hz[i] = sz; this.hyaw[i] = Math.atan2(this.htx[i] - this.hx[i], this.htz[i] - this.hz[i]);
        }
        this.place(this.hatch, i, this.hx[i], this.hz[i], this.hyaw[i], 0, Math.sin(t * 6 + this.hphase[i]) * 0.2, 0.22, Math.abs(Math.sin(t * 7 + this.hphase[i])) * 0.05);
      } else if (this.hstate[i] === 1) {
        const [sx, sz] = this.steer(this.hx[i], this.hz[i], this.htx[i], this.htz[i], dt, raining ? 0.4 : 0.65);
        this.hx[i] = sx; this.hz[i] = sz; this.hyaw[i] = Math.atan2(this.htx[i] - this.hx[i], this.htz[i] - this.hz[i]);
        if (this.hz[i] > 600) this.hstate[i] = 2;
        this.place(this.hatch, i, this.hx[i], this.hz[i], this.hyaw[i], 0, Math.sin(t * 7 + this.hphase[i]) * 0.18, 0.22, Math.abs(Math.sin(t * 8 + this.hphase[i])) * 0.05);
      } else {
        const cx = CX + Math.cos(t * 0.25 + this.hphase[i] * 2) * 10, cz = 608 + Math.sin(t * 0.2 + this.hphase[i]) * 6;
        const [sx, sz] = this.steer(this.hx[i], this.hz[i], cx, cz, dt, 1.1);
        this.hx[i] = sx; this.hz[i] = sz; this.hyaw[i] = Math.atan2(cx - this.hx[i], cz - this.hz[i]);
        this.place(this.hatch, i, this.hx[i], this.hz[i], this.hyaw[i], -0.2, Math.sin(t * 2 + this.hphase[i]) * 0.1, 0.22, -0.12);
      }
    }
    this.hatch.instanceMatrix.needsUpdate = true;

    if (this.foxState === 2) this.setHud('FOX IN THE CONE — shoo it first, then escort again');
    else if (this.lost >= 0) this.setHud(this.inCone(this.hx[this.lost], this.hz[this.lost]) ? `ESCORT ${this.lostHold.toFixed(1)}/3s — in the mother\u2019s cone, keep it there` : `ESCORT ${this.lostHold.toFixed(1)}/3s — lead the hatchling into the mother\u2019s cone`);
    else if (this.guarding >= 0) this.setHud(this.threatIdx >= 0 ? `GUARD ${this.guardWins}/3 — hold the prompt on the nest` : `GUARD ${this.guardWins}/3 — ${Math.max(0, this.guardT).toFixed(0)}s left`);
    else this.setHud('');
    this.position.set(CX, this.ground(CX, CZ), CZ);
  }
}
