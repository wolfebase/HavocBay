/**
 * S3100 — Paper planes over the beach: golden-hour rings over the surf.
 * A launch pad on the sand west of Sunset Pier at (-100, 535) faces the sea
 * (+z) and fires a low-poly paper plane on a decaying arc out over the surf
 * and back along the water line. Steer with A/D yaw and W/S pitch and thread
 * 6 floating rings in order, highest first, falling away to the last, for
 * 25 dollars each. Three planes per in-game day; the best run (most rings
 * in one flight) is saved in profile ns `paperplanes`. One merged kit
 * mesh, one ring InstancedMesh, one plane mesh, plus PropKit dressing
 * behind the pad — nothing else.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';

const CX = -100, CZ = 535;
const PAD = { x: -100, z: 535 };
const COURSE_MIN_X = -112, COURSE_MAX_X = -48, COURSE_MIN_Z = 528, COURSE_MAX_Z = 592;
const MAX_PLANES = 3;
const FLIGHT_TIME = 20;
const RING_R = 1.5;
const RING_HIT = 1.9;

// Falling curve out over the surf and back along the water line: highest first.
// Lowest ring is 4.2 m up, i.e. 4.8 m above the sea surface (SEA = -0.6).
const RINGS: { x: number; y: number; z: number }[] = [
  { x: -100, y: 6.6, z: 554 },
  { x: -99, y: 6.1, z: 566 },
  { x: -91, y: 5.6, z: 576 },
  { x: -81, y: 5.1, z: 581 },
  { x: -70, y: 4.6, z: 580 },
  { x: -59, y: 4.2, z: 574 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class PaperPlanes implements System {
  static anchor = { x: -100, z: 535, r: 140 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private plane!: THREE.Mesh;
  private padRing!: InstHandle;
  private hud: HTMLDivElement;
  private lastHud = '';
  private base = 0.18;
  private wasVisible = false;
  private flying = false;
  private cooldown = 0;
  private dayKey = 0;
  private lastTod = 16;
  private lastDay = -1e9;
  private disposed = false;
  private planesLeft = MAX_PLANES;
  private nextRing = 0;
  private threaded = 0;
  private flightT = 0;
  private px = PAD.x; private py = 2; private pz = PAD.z;
  private yaw = 0; private pitch = 0; private speed = 0;
  private insideHit = false;
  private best = 0;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3(1, 1, 1);
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).paperPlanes = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    try {
      const p = (game as any).profile as { get?: <T>(ns: string, k: string, d: T) => T } | undefined;
      if (p?.get) this.best = p.get<number>('paperplanes', 'best', 0) || 0;
    } catch { /* profile optional */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;text-align:center;white-space:pre';
    this.hud.style.display = 'none';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.buildKit();
    this.padRing = inst.add('ring', { x: PAD.x, y: this.base + 0.06, z: PAD.z, scale: 3.4, color: 0xffb400, owner: this.group });
    // Dressing on the sand behind the pad (landward, z < PAD.z), facing the player.
    props.add(this.group, 'stall', { x: PAD.x, z: PAD.z - 4.5, rotY: Math.PI, text: 'PAPER PLANES', color: 0xffb400 });
    props.add(this.group, 'lamp', { x: PAD.x - 4.5, z: PAD.z - 3 });
    props.add(this.group, 'bench', { x: PAD.x + 4.5, z: PAD.z - 3, rotY: 0.4 });
    props.add(this.group, 'crates', { x: PAD.x - 5.5, z: PAD.z - 4.5, rotY: -0.3 });
    this.buildRings();
    this.buildPlane();
    this.group.name = 'paper-planes';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.flying || this.cooldown > 0, visible: this.group.visible,
      flying: this.flying, rings: this.nextRing, threaded: this.threaded,
      planesLeft: this.planesLeft, best: this.best, day: this.dayKey,
    };
  }

  busy() { return this.flying || this.cooldown > 0; }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.game.player.frozen = false;
    this.padRing?.remove();
    this.rings?.dispose();
    // Only the two merged meshes built here: PropKit props share cached geometry.
    for (const o of this.group.children) if (o.name === 'paper-planes-kit' || o.name === 'paper-planes-plane') (o as THREE.Mesh).geometry.dispose();
    this.hud?.remove();
    delete (this.game as any).paperPlanes;
  }

  /** Test hook: end any flight at once, paying nothing and starting no cooldown. Safe when idle. */
  stop() {
    if (this.disposed) return;
    if (!this.flying && this.cooldown <= 0) { this.setHud(''); return; }
    this.flying = false; this.cooldown = 0;
    this.plane.visible = false;
    this.game.player.frozen = false;
    this.nextRing = 0; this.threaded = 0; this.flightT = 0; this.insideHit = false;
    this.setHud('');
    this.refreshRings(this.game.time);
  }

  private buildKit() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(6, 0.22, 3), PAD.x, b + 0.11, PAD.z, 0, 0, 0, 0xd9c98a));
    parts.push(part(new THREE.BoxGeometry(6.4, 0.1, 3.4), PAD.x, b + 0.26, PAD.z, 0, 0, 0, 0xf2e8c8));
    for (const dx of [-2.8, 2.8]) {
      parts.push(part(new THREE.BoxGeometry(0.12, 1.5, 0.12), PAD.x + dx, b + 0.75, PAD.z - 1.3, 0, 0, 0, 0x4a4038));
      parts.push(part(new THREE.BoxGeometry(0.12, 1.5, 0.12), PAD.x + dx, b + 0.75, PAD.z + 1.3, 0, 0, 0, 0x4a4038));
    }
    // Sign and flag stand on the sea side (+z): the course runs over the surf.
    parts.push(part(new THREE.BoxGeometry(4.6, 0.8, 0.1), PAD.x, b + 1.6, PAD.z + 1.3, 0, 0, 0, 0xffb400));
    parts.push(part(new THREE.BoxGeometry(4.4, 0.62, 0.06), PAD.x, b + 1.6, PAD.z + 1.24, 0, 0, 0, 0xffe9b0));
    parts.push(part(new THREE.BoxGeometry(1.1, 0.6, 0.7), PAD.x + 1.6, b + 0.55, PAD.z - 0.6, 0, 0, 0, 0x6b4f35));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.BoxGeometry(0.5, 0.04, 0.34), PAD.x + 1.6, b + 0.88 + i * 0.05, PAD.z - 0.6, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 3.2, 8), PAD.x - 3.4, b + 1.6, PAD.z, 0, 0, 0, 0x8a8a90));
    parts.push(part(new THREE.BoxGeometry(1.0, 0.55, 0.04), PAD.x - 2.9, b + 3.0, PAD.z, 0, 0, 0, 0xe23b2e));
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'paper-planes-kit';
    mesh.castShadow = false;
    this.group.add(mesh);
  }

  private buildRings() {
    this.rings = inst.batch('hoopEmber', RINGS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(RING_R, RING_R, RING_R) });
    this.rings.name = 'paper-planes-rings';
    this.rings.frustumCulled = false;
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.refreshRings(0);
  }

  private buildPlane() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1.7, 0.03, 0.4), 0, 0, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.16, 0.1, 0.95), 0, 0, 0, 0, 0, 0, 0xf2e8d5));
    parts.push(part(new THREE.BoxGeometry(0.55, 0.03, 0.28), 0, 0.06, -0.55, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.03, 0.22, 0.3), 0, 0.1, -0.55, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.02, 0.18, 0.3), 0, -0.05, 0.4, 0, 0, 0, 0xd9c98a));
    this.plane = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.6, side: THREE.DoubleSide }));
    this.plane.name = 'paper-planes-plane';
    this.plane.visible = false;
    this.plane.castShadow = false;
    this.group.add(this.plane);
  }

  private refreshRings(t: number) {
    const golden = this.game.gfx.timeOfDay >= 15.5 && this.game.gfx.timeOfDay <= 19.5;
    for (let i = 0; i < RINGS.length; i++) {
      const r = RINGS[i];
      const prev = i === 0 ? RINGS[0] : RINGS[i - 1];
      const bob = Math.sin(t * 1.3 + i * 1.7) * 0.25;
      const done = i < this.nextRing;
      const isNext = i === this.nextRing && this.flying;
      const s = isNext ? 1 + Math.sin(t * 5) * 0.07 : 1;
      this.euler.set(0, Math.atan2(r.x - prev.x, r.z - prev.z), 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(r.x, r.y + bob, r.z);
      this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.rings.setMatrixAt(i, this.mat);
      this.tmp.setHex(done ? 0x2fa84f : isNext ? 0xffb400 : golden ? 0xffd98a : 0xcfd8e3);
      this.rings.setColorAt(i, this.tmp);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }

  private launch() {
    if (this.flying || this.cooldown > 0 || this.planesLeft <= 0) return;
    this.planesLeft--;
    this.nextRing = 0; this.threaded = 0; this.flightT = 0;
    this.px = PAD.x; this.py = this.base + 2.2; this.pz = PAD.z;
    this.yaw = 0; this.pitch = 0.35; this.speed = 15; this.insideHit = false;
    this.flying = true;
    this.plane.visible = true;
    this.game.player.frozen = true;
    this.game.bus.emit('toast', { big: 'PAPER PLANE AWAY!', small: 'Thread the gold rings in order - A/D steer, W/S pitch' });
    this.refreshRings(this.game.time);
  }

  private endFlight(crashed: boolean) {
    this.flying = false;
    this.plane.visible = false;
    this.game.player.frozen = false;
    if (this.threaded > this.best) {
      this.best = this.threaded;
      try {
        const p = (this.game as any).profile as { set?: (ns: string, k: string, v: unknown) => boolean } | undefined;
        p?.set?.('paperplanes', 'best', this.best);
      } catch { /* profile optional */ }
    }
    this.setHud('');
    if (crashed) {
      this.game.shake += 0.01;
      this.game.bus.emit('toast', { big: 'PLANE DOWN', small: this.threaded > 0 ? `${this.threaded} ring${this.threaded === 1 ? '' : 's'} threaded` : 'No rings - relaunching' });
    } else {
      this.game.bus.emit('toast', { big: 'GENTLE LANDING', small: this.threaded > 0 ? `${this.threaded} ring${this.threaded === 1 ? '' : 's'} threaded` : 'Thread the gold ring first' });
    }
    if (this.planesLeft > 0) this.cooldown = 3;
    this.refreshRings(this.game.time);
  }

  private setHud(text: string) {
    if (text === this.lastHud) return;
    this.lastHud = text;
    this.hud.textContent = text;
    this.hud.style.display = text ? 'block' : 'none';
  }

  private updateFlight(dt: number) {
    const g = this.game, inp = g.input;
    this.flightT += dt;
    const turn = inp.axis('KeyA', 'KeyD');
    this.yaw += turn * 1.7 * dt * Math.min(1, this.speed / 8);
    const wantPitch = inp.down('KeyW') ? 0.55 : inp.down('KeyS') ? -0.45 : 0.08;
    this.pitch += (wantPitch - this.pitch) * Math.min(1, 2.2 * dt);
    this.speed = Math.max(3.5, this.speed * Math.exp(-0.16 * dt));
    const climb = Math.sin(this.pitch) * 7 - 1.1;
    this.px += Math.sin(this.yaw) * Math.cos(this.pitch) * this.speed * dt;
    this.pz += Math.cos(this.yaw) * Math.cos(this.pitch) * this.speed * dt;
    this.py += climb * dt;
    this.plane.position.set(this.px, this.py, this.pz);
    this.plane.rotation.set(-this.pitch * 0.8, this.yaw, Math.sin(this.yaw) * 0.05);
    if (this.nextRing < RINGS.length) {
      const r = RINGS[this.nextRing];
      const bob = Math.sin(g.time * 1.3 + this.nextRing * 1.7) * 0.25;
      const d = Math.hypot(this.px - r.x, this.py - (r.y + bob), this.pz - r.z);
      if (d < RING_HIT && !this.insideHit) {
        this.insideHit = true;
        this.nextRing++; this.threaded++;
        g.bus.emit('cash', { amount: 25, reason: 'Paper plane ring' });
        g.bus.emit('toast', { big: `RING ${this.threaded}/6!`, small: this.nextRing < RINGS.length ? 'Next ring is gold' : 'Full course - nice flying!' });
        this.refreshRings(g.time);
      } else if (d >= RING_HIT) this.insideHit = false;
    }
    if (this.flightT >= FLIGHT_TIME) { this.endFlight(false); return; }
    if (this.py <= this.base + 0.35 || this.px < COURSE_MIN_X - 4 || this.px > COURSE_MAX_X + 4 || this.pz < COURSE_MIN_Z - 4 || this.pz > COURSE_MAX_Z + 4 || this.py > 30) {
      this.endFlight(true);
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, p = g.player.position;
    // Real timer only: the showreel jumps the clock backwards, which is not a new day.
    if (g.gfx.timeOfDay >= 6 && this.lastTod >= 0 && this.lastTod < 6 && g.time - this.lastDay > 300) {
      this.dayKey++; this.lastDay = g.time; this.planesLeft = MAX_PLANES;
    }
    this.lastTod = g.gfx.timeOfDay;
    const near = Math.hypot(p.x - CX, p.z - CZ) <= 260;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near && !this.flying) this.setHud(''); }
    if (!near && !this.flying) return;
    this.refreshRings(g.time);
    if (this.cooldown > 0) {
      this.cooldown -= dt;
      if (this.cooldown <= 0 && !g.player.vehicle && !g.dead) this.launch();
      return;
    }
    if (this.flying) {
      if (g.player.vehicle || g.dead || g.player.health <= 0) { this.endFlight(false); return; }
      this.updateFlight(dt);
      if (this.flying) {
        this.setHud(`RINGS ${this.threaded}/6  ·  ${Math.ceil(FLIGHT_TIME - this.flightT)}s  ·  ${Math.floor(this.speed)} m/s\nA/D steer · W climb · S dive`);
      }
      return;
    }
    if (g.player.vehicle || g.dead) return;
    const interact = (g as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    if (this.planesLeft <= 0) {
      if (Math.hypot(p.x - PAD.x, p.z - PAD.z) < 3.5) {
        interact.offer({ id: 'paper-planes-done', x: PAD.x, y: this.base + 1.2, z: PAD.z, r: 3.5, priority: 3, label: `Paper planes done for today (best ${this.best}/6)`, act: () => {} });
      }
      return;
    }
    interact.offer({
      id: 'paper-planes-launch', x: PAD.x, y: this.base + 1.2, z: PAD.z, r: 3.5, priority: 4,
      label: `Launch a paper plane - ${this.planesLeft} left today, best ${this.best}/6`,
      act: () => this.launch(),
    });
  }
}
