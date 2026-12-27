import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// S2123 - Powder Track Choice. The fun is snow that changes: fresh powder is
// fast and forgiving, churned powder is slow and sticky. Ride the fresh line
// (west) first; once it churns, switch to the groomed line (east). A sticky
// patch or a groomed miss costs 10 seconds. 3 descents in 5 minutes pays PAY.gig.
const CX = 740, CZ = -924;
const PAD = { x: 752, z: -924 }; // stall, 12 m off the ridge track
const NEAR = 300;
const OPEN_FROM = 8, OPEN_TO = 16;
const RUN_TIME = 300;
const GOAL = 3;
const PENALTY = 10;
const FRESH_X = -7, GROOM_X = 7; // lateral offsets from the centre line
// Centre line down the north ridge slope (gentle, +z downhill in this valley).
const WAY: { x: number; z: number }[] = [
  { x: 740, z: -924 }, { x: 738, z: -888 }, { x: 742, z: -852 }, { x: 740, z: -816 }, { x: 738, z: -780 },
];
const STICKY_S: [number, number][] = [[30, 44], [68, 82], [106, 120]]; // distance bands on the fresh line
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const col = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const part = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) => {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  if (g.index) g = g.toNonIndexed(); g.deleteAttribute('uv');
  return tint(g, hex);
};
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) =>
  part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);

export class PowderTrackChoice implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private sled = new THREE.Group();
  private parked = new THREE.Group();
  private track!: InstBatch;
  private finishRing!: InstHandle;
  private sticky: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: PAD.x, z: PAD.z, color: '#7fe8ff', size: 8 };
  private running = false;
  private disposed = false;
  private base = 52;
  private s = 0; private totalLen = 1;
  private segLens: number[] = [];
  private speed = 0; private offset = FRESH_X; private yaw = 0;
  private left = RUN_TIME; private descents = 0; private churn = 0;
  private stickyHit = [false, false, false];
  private missHit = [false, false, false];
  private checkT = 0; private stickT = 0; private stickies = 0; private misses = 0;

  constructor(private game: Game) {
    (game as any).powderTrackChoice = this;
    this.group.name = 'powder-track-choice';
    this.base = this.ground(CX, CZ);
    for (let i = 1; i < WAY.length; i++) {
      const len = Math.hypot(WAY[i].x - WAY[i - 1].x, WAY[i].z - WAY[i - 1].z);
      this.segLens.push(len); this.totalLen += len;
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#dff3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildSled();
    this.buildSite();
    this.buildTrack();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.sled);
    this.game.gfx.scene.add(this.parked);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, open: this.open(),
      descents: this.descents, churn: +this.churn.toFixed(2), stickies: this.stickies, misses: this.misses,
      timeLeft: Math.max(0, Math.round(this.left)), speed: +this.speed.toFixed(1),
      offset: +this.offset.toFixed(2), wet: +this.wet().toFixed(2), x: CX, z: CZ,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.base;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private wet(): number {
    const w: any = (this.game as any).weather;
    if (!w) return 0;
    if (w.cur && typeof w.cur.rain === 'number') return Math.max(0, Math.min(1, w.cur.rain));
    return w.name === 'rain' || w.name === 'storm' ? 0.8 : 0;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildSled() {
    const parts: THREE.BufferGeometry[] = [
      box(0.7, 0.12, 2.6, 0, 0.16, 0, 0x35e0ff),                 // deck
      box(0.76, 0.1, 0.6, 0, 0.26, 1.05, 0xffd23f),              // nose plate
      box(0.5, 0.12, 0.5, 0, 0.26, -1.1, 0x9aa0a8),              // tail
      box(0.14, 0.3, 1.6, -0.32, 0.15, 0, 0x2a2f36),             // runners
      box(0.14, 0.3, 1.6, 0.32, 0.15, 0, 0x2a2f36),
      box(0.18, 0.34, 0.5, -0.2, 0.36, 0.1, 0x111111),           // bindings
      box(0.18, 0.34, 0.5, 0.2, 0.36, 0.1, 0x111111),
      box(0.08, 0.5, 0.08, 0, 0.55, -1.25, 0xff4433),            // tail flag pole
      box(0.42, 0.26, 0.04, 0, 0.72, -1.25, 0xff4433),           // tail flag
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.35 }));
    mesh.castShadow = false;
    this.sled.add(mesh);
    this.sled.visible = false;
    const parkedMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.3 }));
    parkedMesh.castShadow = false;
    this.parked.add(parkedMesh);
    this.parked.position.set(PAD.x - 3, this.ground(PAD.x - 3, PAD.z) + 0.1, PAD.z + 2);
    this.parked.rotation.y = 0.3;
  }

  private buildSite() {
    const gy = this.ground(PAD.x, PAD.z);
    props.add(this.group, 'stall', { x: PAD.x, y: gy, z: PAD.z, text: 'POWDER\nTRACK', color: 0x7fe8ff });
    props.add(this.group, 'neon', { x: PAD.x, y: gy + 4.4, z: PAD.z - 1.2, text: 'POWDER', color: 0x7fe8ff });
    props.add(this.group, 'lamp', { x: PAD.x + 4, y: this.ground(PAD.x + 4, PAD.z + 4), z: PAD.z + 4, color: 0xffd9a0 });
    props.add(this.group, 'crates', { x: PAD.x - 4, y: this.ground(PAD.x - 4, PAD.z - 2), z: PAD.z - 2, rotY: 0.2, color: 0xb08040 });
    props.add(this.group, 'bench', { x: PAD.x + 5, y: this.ground(PAD.x + 5, PAD.z - 3), z: PAD.z - 3, rotY: -0.3 });
    props.add(this.group, 'cones', { x: PAD.x - 5, y: this.ground(PAD.x - 5, PAD.z + 4), z: PAD.z + 4, rotY: 0.4, color: 0xff8c2a });
    props.add(this.group, 'floodlight', { x: PAD.x - 6, y: this.ground(PAD.x - 6, PAD.z - 5), z: PAD.z - 5, rotY: 0.4, color: 0xffe9a0 });
    const parts: THREE.BufferGeometry[] = [
      box(10, 0.22, 3.4, WAY[0].x, this.ground(WAY[0].x, WAY[0].z) + 0.1, WAY[0].z, 0x9aa0a8),
      box(10.3, 0.1, 0.35, WAY[0].x, this.ground(WAY[0].x, WAY[0].z) + 0.26, WAY[0].z - 1.6, 0x7fe8ff),
      box(10.3, 0.1, 0.35, WAY[0].x, this.ground(WAY[0].x, WAY[0].z) + 0.26, WAY[0].z + 1.6, 0xffd23f),
      box(10, 0.22, 3.4, WAY[WAY.length - 1].x, this.ground(WAY[WAY.length - 1].x, WAY[WAY.length - 1].z) + 0.1, WAY[WAY.length - 1].z, 0x9aa0a8),
      box(10.3, 0.1, 0.35, WAY[WAY.length - 1].x, this.ground(WAY[WAY.length - 1].x, WAY[WAY.length - 1].z) + 0.26, WAY[WAY.length - 1].z + 1.6, 0xffd23f),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const slab = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    slab.receiveShadow = true;
    this.group.add(slab);
    const f = WAY[WAY.length - 1];
    this.finishRing = inst.add('ring', { x: f.x, y: this.ground(f.x, f.z) + 0.15, z: f.z, scale: 4.5, color: 0xffd23f, owner: this.group });
  }

  // One batch: snow pads down both lanes. Fresh = white, groomed = blue.
  private buildTrack() {
    const pts: { x: number; z: number; yaw: number; fresh: boolean }[] = [];
    for (let i = 1; i < WAY.length; i++) {
      const a = WAY[i - 1], b = WAY[i];
      const len = this.segLens[i - 1], yaw = Math.atan2(b.x - a.x, b.z - a.z);
      const nx = -(b.z - a.z) / len, nz = (b.x - a.x) / len; // lateral normal, same as placeAt
      const steps = Math.max(1, Math.round(len / 11));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps, px = a.x + (b.x - a.x) * t, pz = a.z + (b.z - a.z) * t;
        pts.push({ x: px + nx * FRESH_X, z: pz + nz * FRESH_X, yaw, fresh: true });
        pts.push({ x: px + nx * GROOM_X, z: pz + nz * GROOM_X, yaw, fresh: false });
      }
    }
    // De-dupe segment joins by skipping a duplicate at each shared waypoint.
    const uniq: typeof pts = [];
    for (const p of pts) if (!uniq.length || Math.hypot(p.x - uniq[uniq.length - 1].x, p.z - uniq[uniq.length - 1].z) > 1) uniq.push(p);
    this.track = inst.batch('disc', uniq.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 1, 1.5) });
    for (let i = 0; i < uniq.length; i++) {
      const p = uniq[i];
      _m.makeRotationY(p.yaw);
      _m.setPosition(p.x, this.ground(p.x, p.z) + 0.12, p.z);
      this.track.setMatrixAt(i, _m);
      this.track.setColorAt(i, _c.setHex(p.fresh ? 0xeaf6ff : 0x6fb7e8));
    }
    // Sticky patches on the fresh line: grey-brown once the powder churns.
    for (const [a, b] of STICKY_S) {
      const mid = this.placeAt((a + b) / 2, FRESH_X);
      this.sticky.push(inst.add('disc', { x: mid.x, y: this.ground(mid.x, mid.z) + 0.14, z: mid.z, sx: 3.2, sy: 1, sz: 5, color: 0xffffff, owner: this.group }));
    }
    this.paintSticky();
  }

  private paintSticky() {
    const hex = this.churn >= 0.35 ? 0x8a7a5a : 0xeaf6ff;
    for (const h of this.sticky) h.setColor(hex);
  }

  private placeAt(s: number, offset: number) {
    let rem = s, seg = 0;
    while (seg < this.segLens.length - 1 && rem > this.segLens[seg]) { rem -= this.segLens[seg]; seg++; }
    const a = WAY[seg], b = WAY[seg + 1];
    const t = this.segLens[seg] > 0 ? Math.max(0, Math.min(1, rem / this.segLens[seg])) : 0;
    const dx = b.x - a.x, dz = b.z - a.z, len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len;
    return { x: a.x + dx * t + nx * offset, z: a.z + dz * t + nz * offset, yaw: Math.atan2(dx, dz) };
  }

  private lane(): 'fresh' | 'groomed' | 'middle' {
    return this.offset < -2 ? 'fresh' : this.offset > 2 ? 'groomed' : 'middle';
  }

  start() {
    if (this.disposed || this.running) return;
    const p = this.game.player;
    if (!p || p.vehicle || this.game.dead) return;
    this.running = true;
    this.descents = 0; this.churn = 0; this.left = RUN_TIME;
    this.stickies = 0; this.misses = 0;
    this.nextDescent(true);
    p.frozen = true; p.velocity.set(0, 0, 0);
    this.parked.visible = false;
    this.sled.visible = true;
    this.paintSticky();
    this.game.bus.emit('mission', { kind: 'start', id: 'powder-track-choice', text: '3 descents - fresh line first, groomed once it churns' });
    this.game.hud.toast('POWDER TRACK', 'Fresh powder is fast - take the west line first');
  }

  private nextDescent(first = false) {
    this.s = 0; this.speed = 8;
    this.offset = first || this.churn < 0.55 ? FRESH_X : GROOM_X;
    this.stickyHit = [false, false, false];
    this.missHit = [false, false, false];
    this.checkT = 0; this.stickT = 0;
    this.paintSticky();
    if (!first) {
      this.game.hud.toast(this.churn >= 0.55 ? 'POWDER CHURNED' : 'DESCENT DONE',
        this.churn >= 0.55 ? 'Fresh line is sticky - take the groomed east line' : 'Fresh line still fast - ride it again');
    }
  }

  stop() {
    if (!this.running) { this.setHud(''); return; }
    this.running = false;
    this.sled.visible = false;
    this.parked.visible = true;
    this.setHud('');
    const p = this.game.player;
    if (p) {
      p.frozen = false; p.velocity.set(0, 0, 0);
      p.teleport(_v.set(PAD.x, this.ground(PAD.x, PAD.z) + 0.1, PAD.z));
      p.facing = -0.3;
    }
  }

  private end(ok: boolean, big: string, small: string, pay: number) {
    const wasRunning = this.running;
    this.stop();
    if (!wasRunning) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'powder-track-choice' });
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'powder track' });
    this.game.hud.toast(big, small + (pay > 0 ? ` +${pay} dollars` : ''));
  }

  // 10 Hz only while a run is live.
  private checkSnow() {
    const lane = this.lane();
    if (lane === 'fresh' && this.churn >= 0.35) {
      for (let i = 0; i < STICKY_S.length; i++) {
        if (!this.stickyHit[i] && this.s >= STICKY_S[i][0] && this.s <= STICKY_S[i][1]) {
          this.stickyHit[i] = true; this.stickies++;
          this.stickT = 2; this.left = Math.max(0, this.left - PENALTY);
          this.game.hud.toast('STICKY PATCH', `Churned powder grabbed you - ${PENALTY} seconds lost`);
          break;
        }
      }
    }
    const third = Math.min(2, Math.max(0, Math.floor(this.s / (this.totalLen / 3))));
    if (lane === 'groomed' && Math.abs(this.offset - GROOM_X) > 4 && !this.missHit[third]) {
      this.missHit[third] = true; this.misses++;
      this.left = Math.max(0, this.left - PENALTY);
      this.game.hud.toast('GROOMED MISS', `Off the groomed line - ${PENALTY} seconds lost`);
    }
  }

  private stepRun(d: number) {
    this.left -= d;
    if (this.left <= 0) { this.end(false, 'OUT OF TIME', 'Three descents in five minutes - try again', 0); return; }
    const wet = this.wet();
    const lane = this.lane();
    let target = 13; // middle: slow, no line
    if (lane === 'fresh') target = this.churn < 0.35 ? 23 - wet * 3 : 11; // fresh fast, churned slow
    else if (lane === 'groomed') target = 15.5; // steady, forgiving
    this.speed += (target - this.speed) * Math.min(1, d * (lane === 'fresh' && this.churn < 0.35 ? 1.6 : 0.9));
    if (this.stickT > 0) { this.stickT -= d; this.speed = Math.min(this.speed, 4.5); }
    const steer = this.game.input?.axis('KeyA', 'KeyD') ?? 0;
    this.offset += steer * (8 + this.speed * 0.3) * d;
    if (wet > 0.3) this.offset += Math.sin(this.game.time * 7) * 0.5 * wet * d; // wet snow wobbles the line
    this.offset = Math.max(-11, Math.min(11, this.offset));
    this.s += this.speed * d;
    const pos = this.placeAt(this.s, this.offset);
    this.yaw = pos.yaw;
    this.sled.position.set(pos.x, this.ground(pos.x, pos.z) + 0.15, pos.z);
    this.sled.rotation.set(0, this.yaw, steer * 0.12);
    const p = this.game.player;
    if (p) { p.teleport(_v.set(pos.x, this.ground(pos.x, pos.z) + 0.1, pos.z)); p.facing = this.yaw; }
    if (this.s >= this.totalLen) {
      this.descents++;
      if (this.descents >= GOAL) {
        this.end(true, 'POWDER TRACK CLEAR', `Three descents, ${this.stickies} sticky, ${this.misses} misses`, PAY.gig);
      } else {
        this.churn = Math.min(1, this.churn + 0.35);
        this.nextDescent();
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.running) return;
    if (this.running) {
      this.checkT += dt;
      if (this.checkT >= 0.1) { this.checkT = 0; this.checkSnow(); }
      this.stepRun(Math.min(dt, 0.05));
      if (this.running) {
        const rec = this.churn >= 0.55 ? 'groomed line' : 'fresh line';
        this.setHud(`POWDER ${this.descents}/${GOAL} - ${Math.ceil(this.left)}s - ${this.lane()} line (take ${rec})`);
        this.game.frameBlips.push(this.blip);
      }
      return;
    }
    const p = this.game.player;
    if (p && !p.vehicle && !this.game.dead && this.open() &&
      (p.position.x - PAD.x) ** 2 + (p.position.z - PAD.z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'powder-track-choice', x: PAD.x, y: this.ground(PAD.x, PAD.z) + 1, z: PAD.z, r: 4, priority: 3,
        label: `Ride the powder - 3 descents pays ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud('POWDER 08:00-16:00 - fresh line first');
    } else if (p && !p.vehicle && (p.position.x - PAD.x) ** 2 + (p.position.z - PAD.z) ** 2 < 36) {
      this.setHud('POWDER - opens 08:00 to 16:00');
    } else this.setHud('');
    if (near) this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    const p = this.game.player;
    if (p) { p.frozen = false; p.velocity.set(0, 0, 0); }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.sled);
    this.game.gfx.scene.remove(this.parked);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.sled.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.parked.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.track?.dispose();
    this.finishRing?.remove();
    for (const h of this.sticky) h.remove();
    this.sticky.length = 0;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).powderTrackChoice;
  }
}
