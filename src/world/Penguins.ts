/**
 * S3953 — Sunset Shore Penguins, now the penguin picks the lead.
 * 8 penguins (last 2 are chicks) in one InstancedMesh on the sandbar at
 * (287, 0, 540), shallows z 520-580, ground y 0. The penguin is a witness:
 * pay PAY.petty at the pen front to start a 120 s Penguin Lead round. The
 * lead penguin waddles to the next pen and waits, turning to face you.
 * Tap to feed it only while it faces you; chasing a turned (back-to-you)
 * penguin costs 10 s and it flees. 6 fed leads pay PAY.job, and a round
 * with no chase clears 25 heat. At rest: pen front, PENGUINS neon, one
 * 3 m ring, the colony and one parked car. Skip all work beyond 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const N = 8, NEAR = 300, ROUND_S = 120, NEED = 6, CHASE_COST = 10;
const PENS: ReadonlyArray<readonly [number, number]> = [
  [287, 540], [280, 548], [294, 550], [269, 535], [305, 533], [287, 566],
];
const ANCHORS: ReadonlyArray<readonly [number, number]> = [[287, 540], [276, 552], [298, 534]];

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
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

/** Low-poly penguin, +Z forward: black upright body, white belly, orange beak/feet, flippers, tail. */
function penguinGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.32, 12, 10); body.scale(0.85, 1.35, 0.9); body.translate(0, 0.52, 0);
  parts.push(tint(flat(body), 0x23262e));
  const belly = new THREE.SphereGeometry(0.27, 12, 10); belly.scale(0.78, 1.2, 0.75); belly.translate(0, 0.5, 0.09);
  parts.push(tint(flat(belly), 0xf2f4f6));
  const head = new THREE.SphereGeometry(0.21, 12, 10); head.translate(0, 0.98, 0.02);
  parts.push(tint(flat(head), 0x1d2026));
  const beak = new THREE.ConeGeometry(0.06, 0.2, 8); beak.rotateX(Math.PI / 2); beak.translate(0, 0.96, 0.26);
  parts.push(tint(flat(beak), 0xf08a2e));
  for (const s of [-1, 1]) {
    const eye = new THREE.SphereGeometry(0.028, 6, 5); eye.translate(s * 0.09, 1.03, 0.16);
    parts.push(tint(flat(eye), 0xffffff));
    const pupil = new THREE.SphereGeometry(0.015, 6, 5); pupil.translate(s * 0.09, 1.03, 0.185);
    parts.push(tint(flat(pupil), 0x111111));
    const flip = new THREE.BoxGeometry(0.07, 0.42, 0.2); flip.rotateZ(s * 0.35); flip.translate(s * 0.33, 0.55, 0);
    parts.push(tint(flat(flip), 0x1d2026));
    const foot = new THREE.BoxGeometry(0.14, 0.04, 0.22); foot.translate(s * 0.12, 0.02, 0.08);
    parts.push(tint(flat(foot), 0xf08a2e));
  }
  const tail = new THREE.ConeGeometry(0.11, 0.3, 6); tail.rotateX(-Math.PI / 2.4); tail.translate(0, 0.68, -0.3);
  parts.push(tint(flat(tail), 0x1d2026));
  return mergeGeometries(parts, false)!;
}

export class Penguins implements System {
  static anchor = { x: 287, z: 540, r: 60 };
  readonly position = new THREE.Vector3(287, 0, 540);
  private mesh!: THREE.InstancedMesh;
  private frontGroup = new THREE.Group();
  private activeGroup = new THREE.Group();
  private frontMesh!: THREE.Mesh;
  private frontRing!: InstHandle;
  private marker!: THREE.Mesh;
  private bulb!: THREE.Mesh;
  private glow = mats.unique({ color: 0xffe9a8, emissive: 0xffb347, emissiveIntensity: 1.2, roughness: 0.4 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private x = new Float32Array(N); private z = new Float32Array(N);
  private homeX = new Float32Array(N); private homeZ = new Float32Array(N);
  private anchorOf = new Uint8Array(N);
  private yaw = new Float32Array(N); private phase = new Float32Array(N);
  private scale = new Float32Array(N); private wait = new Float32Array(N);
  private tx = new Float32Array(N); private tz = new Float32Array(N);
  private speed = new Float32Array(N); private mode = new Uint8Array(N); // 0 idle/preen 1 waddle 2 slide 3 dive
  private diveT = new Float32Array(N);
  private frozenSet = new Set<number>();
  private car: Vehicle | null = null;
  private running = false; private timeLeft = 0; private fed = 0; private pen = 1;
  private waiting = false; private chases = 0; private chaseCd = 0; private fleeT = 0;
  private feeds = 0; private dives = 0; private wasActive = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).penguins = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);

    const rng = mulberry32(150);
    this.mesh = new THREE.InstancedMesh(penguinGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.02, flatShading: true }), N);
    this.mesh.name = 'escaped-penguins'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) {
      const chick = i >= N - 2;
      this.anchorOf[i] = i % 3;
      const a = ANCHORS[this.anchorOf[i]];
      const ang = rng() * Math.PI * 2, r = rng() * 9;
      this.homeX[i] = a[0] + Math.cos(ang) * r; this.homeZ[i] = a[1] + Math.sin(ang) * r;
      this.x[i] = this.homeX[i]; this.z[i] = this.homeZ[i];
      this.tx[i] = this.homeX[i]; this.tz[i] = this.homeZ[i];
      this.yaw[i] = rng() * Math.PI * 2; this.phase[i] = rng() * Math.PI * 2;
      this.scale[i] = chick ? 0.45 + rng() * 0.08 : 0.85 + rng() * 0.3;
      this.wait[i] = rng() * 4; this.speed[i] = chick ? 0.9 : 1.2;
      this.tmp.setHSL(chick ? 0.55 : 0.6, chick ? 0.25 : 0.12, chick ? 0.62 : 0.5 + rng() * 0.15);
      this.mesh.setColorAt(i, this.tmp);
      this.place(i, 0, 0, 0, this.scale[i]);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.mesh);
    this.buildFront();
    this.buildActive();
    this.marker = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.glow);
    this.marker.name = 'penguin-lead-marker'; this.marker.visible = false; this.marker.castShadow = false;
    this.game.gfx.scene.add(this.marker);
    try {
      this.car = game.spawnVehicle('sedan', new THREE.Vector3(302, 0.9, 531), -0.6, 0x1fb6a6);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  /** Coral pen front (merged, vertex-coloured): posts, rails, turquoise trim, lamp post + bulb. */
  private buildFront() {
    this.frontGroup.name = 'penguins-front';
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number) => parts.push(tint(flat(g), hex));
    const FZ = 534;
    for (let i = 0; i <= 8; i++) {
      const px = 279 + i * 2;
      const post = new THREE.BoxGeometry(0.28, 1.15, 0.28); post.translate(px, 0.58, FZ); add(post, 0xff6a5e);
      const cap = new THREE.BoxGeometry(0.4, 0.12, 0.4); cap.translate(px, 1.2, FZ); add(cap, 0x1fb6a6);
    }
    for (const ry of [0.55, 0.95]) { const rail = new THREE.BoxGeometry(16.4, 0.12, 0.1); rail.translate(287, ry, FZ + 0.1); add(rail, 0xff6a5e); }
    for (const [bx, bz] of [[283, 536], [291, 544], [264, 552], [310, 533]]) {
      const bowl = new THREE.CylinderGeometry(0.28, 0.2, 0.12, 10); bowl.translate(bx, 0.07, bz); add(bowl, 0x1fb6a6);
      const fish = new THREE.BoxGeometry(0.3, 0.05, 0.08); fish.translate(bx, 0.15, bz); add(fish, 0xf08a2e);
    }
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2, sx = 287 + Math.cos(a) * 5, sz = 540 + Math.sin(a) * 3.5;
      const stone = new THREE.DodecahedronGeometry(0.35 + (i % 3) * 0.12); stone.translate(sx, 0.2, sz); add(stone, 0x8a8f96);
    }
    const lampPost = new THREE.CylinderGeometry(0.07, 0.09, 3.4, 8); lampPost.translate(295.5, 1.7, FZ); add(lampPost, 0x2a6f66);
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.frontMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, flatShading: true }));
      this.frontMesh.name = 'penguin-pen-front'; this.frontMesh.castShadow = false; this.frontMesh.receiveShadow = true;
      this.frontGroup.add(this.frontMesh);
    }
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.glow);
    bulb.position.set(295.5, 3.55, FZ); bulb.castShadow = false; bulb.name = 'penguin-pen-lamp';
    this.bulb = bulb;
    this.frontGroup.add(bulb);
    props.add(this.frontGroup, 'neon', { x: 287, y: 3.4, z: FZ - 0.2, rotY: Math.PI, text: 'PENGUINS', color: 0x1fb6a6 });
    this.frontRing = inst.add('ring', { x: 287, y: 0.05, z: 540, scale: 3, color: 0x1fb6a6, owner: this.frontGroup });
    this.game.gfx.scene.add(this.frontGroup);
  }

  /** Round dressing only (hidden at rest): 5 more PropKit props, coral/turquoise. */
  private buildActive() {
    this.activeGroup.name = 'penguins-active';
    props.add(this.activeGroup, 'stall', { x: 281, z: 538, rotY: 0.4, text: 'FISH', color: 0xff6a5e });
    props.add(this.activeGroup, 'desk', { x: 293, z: 538, rotY: -0.3, text: 'PENS' });
    props.add(this.activeGroup, 'lamp', { x: 279, z: 543 });
    props.add(this.activeGroup, 'floodlight', { x: 296, z: 545, rotY: -0.5, color: 0x1fb6a6 });
    props.add(this.activeGroup, 'cones', { x: 287, z: 529, rotY: Math.PI / 2, color: 0xff6a5e });
    this.activeGroup.visible = false;
    this.game.gfx.scene.add(this.activeGroup);
  }

  dispose() {
    this.frontRing?.remove();
    this.game.gfx.scene.remove(this.frontGroup);
    this.game.gfx.scene.remove(this.activeGroup);
    this.game.gfx.scene.remove(this.marker);
    this.game.gfx.scene.remove(this.mesh);
    if (this.mesh) { this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose(); }
    if (this.frontMesh) this.frontMesh.geometry.dispose();
    if (this.bulb) this.bulb.geometry.dispose();
    this.marker.geometry.dispose();
    this.glow.dispose();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).penguins;
  }

  setFrozen(i: number, frozen: boolean): void {
    if (i < 0 || i >= N) return;
    if (frozen) this.frozenSet.add(i); else this.frozenSet.delete(i);
  }
  isFrozen(i: number): boolean { return this.frozenSet.has(i); }
  clearFrozen(): void { this.frozenSet.clear(); }
  frozenCount(): number { return this.frozenSet.size; }
  readPositions(xs: Float32Array, zs: Float32Array): void {
    const n = Math.min(N, xs.length, zs.length);
    for (let i = 0; i < n; i++) { xs[i] = this.x[i]; zs[i] = this.z[i]; }
  }
  penguinCount(): number { return N; }
  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.wasActive, visible: this.mesh.visible, penguins: N, chicks: 2, frozen: this.frozenSet.size,
      running: this.running, fed: this.fed, pen: this.pen, waiting: this.waiting, chases: this.chases,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), feeds: this.feeds, dives: this.dives,
      tod: +this.game.gfx.timeOfDay.toFixed(2), leaderX: +this.x[0].toFixed(1), leaderZ: +this.z[0].toFixed(1),
    };
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return THREE.MathUtils.clamp(y, -0.55, 0.6); } catch { /* fallback */ }
    return 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private facingPlayer(i: number, px: number, pz: number): boolean {
    const dx = px - this.x[i], dz = pz - this.z[i], d = Math.hypot(dx, dz) || 1;
    return (Math.sin(this.yaw[i]) * dx + Math.cos(this.yaw[i]) * dz) / d > 0.35;
  }

  private startRound() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'penguin lead')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return;
    }
    this.running = true; this.timeLeft = ROUND_S; this.fed = 0; this.pen = 1; this.chases = 0;
    this.chaseCd = 0; this.fleeT = 0; this.waiting = false;
    const t = PENS[1]; this.tx[0] = t[0]; this.tz[0] = t[1]; this.mode[0] = 1; this.speed[0] = 3;
    this.game.bus.emit('mission', { kind: 'start', id: 'penguin-lead', text: 'Feed the lead penguin at each pen' });
    this.game.hud.toast('PENGUIN LEAD!', `Follow the lead penguin - feed it ${NEED} times, ${ROUND_S} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(287, 1, 540) });
  }

  private feedLeader() {
    if (!this.running || !this.waiting) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.x[0], p.z - this.z[0]) > 4.5 || !this.facingPlayer(0, p.x, p.z)) return;
    this.feeds++; this.fed++; this.waiting = false;
    this.game.bus.emit('toast', { big: 'FED!', small: `Lead ${this.fed}/${NEED} - it waddles to the next pen` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: this.pos.set(this.x[0], 1, this.z[0]) });
    if (this.fed >= NEED) { this.finishRound(true); return; }
    this.pen = (this.pen + 1) % PENS.length;
    const t = PENS[this.pen]; this.tx[0] = t[0]; this.tz[0] = t[1]; this.mode[0] = 1; this.speed[0] = 3;
  }

  private finishRound(ok: boolean) {
    const clean = ok && this.chases === 0;
    this.running = false; this.waiting = false;
    this.tx[0] = this.homeX[0]; this.tz[0] = this.homeZ[0]; this.mode[0] = 1; this.speed[0] = 1.2;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'penguin lead' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'penguin-lead' });
      this.game.hud.toast('ALL PENS FED!', `+${PAY.job} dollars${clean ? ' - clean round, 25 heat cleared' : ''}`);
      if (clean) { try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ } }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(287, 1, 540) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'penguin-lead' });
      this.game.hud.toast('TIME UP', `Fed ${this.fed}/${NEED} - the penguins roost`);
    }
    this.setHud('');
  }

  private place(i: number, pitch: number, roll: number, sink: number, scale: number) {
    this.euler.set(pitch, this.yaw[i], roll, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.x[i], this.groundY(this.x[i], this.z[i]) + sink, this.z[i]);
    this.scl.setScalar(scale);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.mesh.setMatrixAt(i, this.mat);
  }

  private moveTo(i: number, dt: number) {
    const dx = this.tx[i] - this.x[i], dz = this.tz[i] - this.z[i], d = Math.hypot(dx, dz) || 1;
    if (d < 0.5) return;
    const step = Math.min(d, this.speed[i] * dt);
    this.x[i] += (dx / d) * step; this.z[i] += (dz / d) * step;
    const want = Math.atan2(dx, dz);
    let dy = want - this.yaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw[i] += dy * Math.min(1, 7 * dt);
  }

  private pickTarget(i: number) {
    const a = ANCHORS[this.anchorOf[i]];
    const ang = Math.random() * Math.PI * 2, r = Math.random() * 9;
    this.tx[i] = a[0] + Math.cos(ang) * r; this.tz[i] = a[1] + Math.sin(ang) * r;
    this.tz[i] = THREE.MathUtils.clamp(this.tz[i], 518, 582);
    this.x[i] = THREE.MathUtils.clamp(this.x[i], 250, 325); this.z[i] = THREE.MathUtils.clamp(this.z[i], 518, 582);
    const roll = Math.random();
    if (roll < 0.12) { this.mode[i] = 3; this.diveT[i] = 2.2 + Math.random(); }
    else if (roll < 0.32) { this.mode[i] = 2; this.speed[i] = 3.6 + Math.random(); }
    else { this.mode[i] = 1; this.speed[i] = i >= N - 2 ? 0.9 : 1.1 + Math.random() * 0.5; }
  }

  private splash(x: number, z: number, speed: number) {
    this.pos.set(x, this.groundY(x, z) + 0.2, z);
    this.game.bus.emit('splash', { position: this.pos, speed, kind: 'penguin' });
    (this.game as any).fx?.emit?.('waterSplash', this.pos, { intensity: 0.45 });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, t = g.time, p = g.player.position;
    const cam = g.gfx.camera.position;
    const camD2 = (cam.x - 287) * (cam.x - 287) + (cam.z - 540) * (cam.z - 540);
    const near = camD2 < NEAR * NEAR;
    this.frontGroup.visible = near; this.mesh.visible = near;
    if (!near) { this.activeGroup.visible = false; this.marker.visible = false; this.setHud(''); return; }
    if (!this.wasActive) { this.wasActive = true; this.setHud(''); }

    if (this.running) {
      this.timeLeft -= dt; this.chaseCd -= dt;
      if (this.timeLeft <= 0) this.finishRound(false);
    }

    for (let i = 0; i < N; i++) {
      if (this.frozenSet.has(i)) continue;
      const isLead = i === 0 && this.running;
      if (isLead) {
        if (this.chaseCd <= 0 && !this.waiting && this.fleeT <= 0) {
          const d = Math.hypot(p.x - this.x[0], p.z - this.z[0]);
          if (d < 5 && !this.facingPlayer(0, p.x, p.z) && !g.player.vehicle) {
            this.chases++; this.chaseCd = 6; this.fleeT = 2.5;
            if (this.running) this.timeLeft = Math.max(1, this.timeLeft - CHASE_COST);
            const away = Math.atan2(this.x[0] - p.x, this.z[0] - p.z);
            this.tx[0] = THREE.MathUtils.clamp(this.x[0] + Math.sin(away) * 8, 256, 318);
            this.tz[0] = THREE.MathUtils.clamp(this.z[0] + Math.cos(away) * 8, 522, 578);
            this.waiting = false;
            this.game.hud.toast('CHASED!', `Back to you - ${CHASE_COST} s gone. Feed, do not chase`);
          }
        }
        if (this.fleeT > 0) { this.fleeT -= dt; this.speed[0] = 4.5; }
        else if (this.waiting) this.speed[0] = 0;
        const d = Math.hypot(this.tx[0] - this.x[0], this.tz[0] - this.z[0]);
        if (d < 0.8 && this.fleeT <= 0) {
          if (!this.waiting) { this.waiting = true; this.speed[0] = 0; }
          if (Math.hypot(p.x - this.x[0], p.z - this.z[0]) < 20) {
            const want = Math.atan2(p.x - this.x[0], p.z - this.z[0]);
            let dy = want - this.yaw[0]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
            this.yaw[0] += dy * Math.min(1, 3 * dt);
          }
          this.place(0, Math.sin(t * 2 + this.phase[0]) * 0.04, 0, 0, this.scale[0]);
        } else if (this.fleeT <= 0 && this.waiting) {
          this.waiting = false;
        } else {
          if (this.fleeT <= 0) this.speed[0] = 3;
          this.moveTo(0, dt);
          this.place(0, Math.abs(Math.sin(t * 9 + this.phase[0])) * 0.09, 0, 0, this.scale[0]);
        }
        continue;
      }
      if (this.mode[i] === 3) {
        this.diveT[i] -= dt;
        const k = 1 - Math.max(0, this.diveT[i] / 2.2);
        this.place(i, -0.4 * Math.sin(Math.PI * k), 0, -1.1 * Math.sin(Math.PI * k), this.scale[i]);
        if (this.diveT[i] <= 0) { this.mode[i] = 0; this.wait[i] = 2 + Math.random() * 4; this.splash(this.x[i], this.z[i], 3); }
        continue;
      }
      if (this.mode[i] === 0) {
        this.wait[i] -= dt;
        if (this.wait[i] <= 0) this.pickTarget(i);
        this.place(i, Math.sin(t * 1.6 + this.phase[i]) > 0.9 ? -0.32 : Math.sin(t * 2.1 + this.phase[i]) * 0.04,
          Math.sin(t * 0.9 + this.phase[i] * 2) * 0.1, 0, this.scale[i]);
        continue;
      }
      const d = Math.hypot(this.tx[i] - this.x[i], this.tz[i] - this.z[i]);
      if (d < 0.5) {
        this.mode[i] = 0; this.wait[i] = 2 + Math.random() * 5;
        this.place(i, 0, 0, 0, this.scale[i]); continue;
      }
      this.moveTo(i, dt);
      if (this.mode[i] === 2) {
        this.place(i, -1.05, 0, 0.06, this.scale[i]);
        if (Math.random() < dt * 2) this.splash(this.x[i], this.z[i], 1.5);
      } else this.place(i, Math.abs(Math.sin(t * 9 + this.phase[i])) * 0.09, 0, 0, this.scale[i]);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.position.set(this.x[0], 0, this.z[0]);

    // one moving lamp glow: pen lamp bulb + lead marker share the unique material
    const pulse = 0.9 + Math.sin(t * 3) * 0.35;
    if (this.glow.emissiveIntensity !== pulse) this.glow.emissiveIntensity = pulse;
    this.activeGroup.visible = this.running;
    this.marker.visible = this.running;
    if (this.marker.visible) {
      this.marker.position.set(this.x[0], this.groundY(this.x[0], this.z[0]) + 1.7 + Math.sin(t * 4) * 0.1, this.z[0]);
    }

    if (!g.player.vehicle && !g.dead) {
      if (!this.running && Math.hypot(p.x - 287, p.z - 540) < 5) {
        (g as any).interact?.offer({ id: 'penguin-lead-start', x: 287, y: 1, z: 540, r: 5, priority: 3,
          label: `Start Penguin Lead - ${PAY.petty} dollars`, act: () => this.startRound() });
      } else if (this.running && this.waiting && this.facingPlayer(0, p.x, p.z) && Math.hypot(p.x - this.x[0], p.z - this.z[0]) < 4.5) {
        (g as any).interact?.offer({ id: 'penguin-lead-feed', x: this.x[0], y: 1, z: this.z[0], r: 4.5, priority: 4,
          label: `Feed the penguin - ${this.fed}/${NEED}`, act: () => this.feedLeader() });
      }
    }
    this.setHud(this.running ? `Penguin Lead ${this.fed}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))} s${this.chases ? ` - ${this.chases} chase${this.chases > 1 ? 's' : ''}` : ''}` : '');
  }
}
