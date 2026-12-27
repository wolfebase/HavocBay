/**
 * S105 — The Bounce Yard. A 30 x 20 m inflatable obstacle course on block
 * centre (-316, 529): bounce castle, tunnel, balance beam, slide
 * and landing pool, ringed by a fence, ticket hut and striped canopy.
 * Press E at the hut for a 10 dollar, 5-minute session: hold W to bounce
 * forward, A/D to steer, thread 5 golden rings in order mid-bounce (10
 * dollars each) and land in the pool for 100-250 dollars. Fall off an
 * inflatable and the session ends at the hut. Juice cart heals 10 HP.
 * One merged kit mesh + one ring InstancedMesh + one ball InstancedMesh.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { BeltGround } from './BeltGround';

const CX = -316, CZ = 529;
const HUT = { x: -334, z: 529 };
const JUICE = { x: -316, z: 542 };
const START = { x: -329.5, z: CZ };
const POOL_X = -302.5;
const OPEN = 10, CLOSE = 20;
const SESSION = 300, TICKET = 10, JUICE_COST = 5, RING_PAY = 10;
const N_RINGS = 5;
const RINGS: { x: number; z: number }[] = [
  { x: -328, z: CZ }, { x: -322, z: CZ }, { x: -316, z: CZ }, { x: -310, z: CZ }, { x: -304, z: CZ },
];
const SEG = [
  { x0: -331, x1: -325, h: 1.0, hex: 0xe23b2e },
  { x0: -325, x1: -319, h: 1.15, hex: 0x2456d6 },
  { x0: -319, x1: -313, h: 1.0, hex: 0xf2b705 },
  { x0: -313, x1: -307, h: 2.0, hex: 0x2fa84f },
  { x0: -307, x1: -301, h: 0.55, hex: 0x26c6d9 },
];
const BALL_HEX = [0xff4757, 0xf2b705, 0x26c6d9, 0x2fa84f, 0x9b30ff, 0xff7a1a];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
const smooth = (t: number) => t * t * (3 - 2 * t);

export class BounceYard implements System {
  static anchor = { x: -318, z: 530, r: 74 };
  static spot = [-315, 2, 503.5, -318, 2, 530];
  private belt: BeltGround | null = null;
  private disposed = false;
  private group = new THREE.Group();
  private kit!: THREE.Mesh;
  private rings!: InstBatch;
  private balls!: THREE.InstancedMesh;
  private lamp!: THREE.PointLight;
  private base = 0.18;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private announced = false; private wasVisible = false;
  private session = false; private rx = START.x; private rz = START.z; private yaw = Math.PI / 2;
  private speed = 0; private vy = 0; private air = 0; private sessionT = 0;
  private nextRing = 0; private ringBonuses = 0; private finishes = 0; private falls = 0;
  private juiceCd = 0; private poolWarnCd = 0; private wasOpen = false;
  private ballPhase = new Float32Array(12);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).bounceYard = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    for (let i = 0; i < 12; i++) this.ballPhase[i] = i * 1.31;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #f2b705;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.buildRings();
    this.buildBalls();
    this.lamp = new THREE.PointLight(0xffd9a0, 0, 55, 1.6);
    this.lamp.position.set(CX, 6.5, CZ);
    this.group.add(this.lamp);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.buildShoeShelf();
    this.belt = new BeltGround(game.gfx.scene, { name: 'BOUNCE YARD', x0: -343, x1: -293, z0: 507, z1: 553, hole: [-334.5, -301.5, 517.5, 540.5], gate: ['n', -318], path: [[-318, 505.6]], floor: 'boards', edge: 'rope', trees: [[-347, 551], [-289, 551], [-347, 530], [-289, 530]], tree: 'bush', people: [[-320, 508, 0.1], [-319, 509, -2.4], [-313, 508, -0.2], [-320, 512, 2.1]] });
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.belt?.dispose(); this.belt = null;
    this.session = false;
    this.rings?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hint.remove(); this.hud.remove();
    delete (this.game as any).bounceYard;
  }

  private buildShoeShelf() {
    const parts: THREE.BufferGeometry[] = [], x = -332, z = 510, b = this.base, COL = [0xe23b2e, 0x2456d6, 0xf2b705, 0x2fa84f, 0x9b30ff, 0xff7a1a, 0x26c6d9, 0xf2e8d5];
    for (const dx of [-1.15, 1.15]) parts.push(part(new THREE.BoxGeometry(0.1, 1.05, 0.65), x + dx, b + 0.52, z, 0, 0, 0, 0x6b4a33));
    for (const dy of [0.22, 0.58, 0.94]) parts.push(part(new THREE.BoxGeometry(2.4, 0.06, 0.62), x, b + dy, z, 0, 0, 0, 0x8a6a3a));
    let pair = 0;
    for (let shelf = 0; shelf < 3; shelf++) for (let p = 0; p < 7 && pair < 20; p++, pair++) {
      const px = x - 1.05 + p * 0.35, sy = b + [0.22, 0.58, 0.94][shelf] + 0.03, hex = COL[pair % COL.length];
      for (const dz of [-0.14, 0.14]) {
        parts.push(part(new THREE.BoxGeometry(0.22, 0.09, 0.12), px, sy + 0.045, z + dz, 0, 0, 0, hex));
        parts.push(part(new THREE.SphereGeometry(0.07, 8, 6), px + 0.11, sy + 0.05, z + dz, 0, 0, 0, hex));
      }
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose()); if (!geo) return;
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'bounce-yard-shoe-shelf'; mesh.castShadow = false;
    this.group.add(mesh);
  }

  busy() { return this.session; }
  debug() {
    return {
      active: this.session, visible: this.group.visible, rings: this.nextRing, session: +this.sessionT.toFixed(1),
      ringBonuses: this.ringBonuses, finishes: this.finishes, falls: this.falls, open: this.wasOpen,
      x: +this.rx.toFixed(1), z: +this.rz.toFixed(1), speed: +this.speed.toFixed(2), air: +this.air.toFixed(2),
    };
  }

  /** Test hook: end any running session at once, paying nothing. Safe when idle. */
  stop() {
    if (this.session) this.endSession('Session stopped', 0, false);
    this.session = false; this.speed = 0; this.vy = 0; this.air = 0; this.sessionT = 0;
    this.hud.style.opacity = '0';
    if (this.lastHud !== '') { this.lastHud = ''; this.hud.textContent = ''; }
    this.setHint('');
  }

  private groundHeight(x: number, z: number): number {
    const b = this.base;
    if (x < -331.5 || x > -300.5) return b;
    if (x >= -313 && x <= -307) { // slide descends eastwards
      const t = THREE.MathUtils.clamp((x + 313) / 6, 0, 1);
      return b + 2.0 - 1.3 * smooth(t);
    }
    for (const s of SEG) {
      if (x >= s.x0 - 0.8 && x <= s.x1 + 0.8) {
        const edge = Math.min(smooth((x - (s.x0 - 0.8)) / 0.8), smooth(((s.x1 + 0.8) - x) / 0.8));
        return b + s.h * Math.min(1, edge);
      }
    }
    return b;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base;
    // ground pad + painted course stripe
    parts.push(part(new THREE.BoxGeometry(33, 0.35, 23), CX - 2, b - 0.18, CZ, 0, 0, 0, 0x9a9aa0));
    parts.push(part(new THREE.BoxGeometry(31, 0.07, 21), CX - 2, b + 0.02, CZ, 0, 0, 0, 0xb8b8be));
    parts.push(part(new THREE.BoxGeometry(30.5, 0.04, 0.7), CX - 2, b + 0.06, CZ + 8.5, 0, 0, 0, 0xf2b705));
    parts.push(part(new THREE.BoxGeometry(30.5, 0.04, 0.7), CX - 2, b + 0.06, CZ - 8.5, 0, 0, 0, 0xf2b705));
    // inflatables: vinyl block + rounded side tubes + top tubes
    for (const s of SEG) {
      const w = s.x1 - s.x0, cx = (s.x0 + s.x1) / 2, top = b + s.h;
      parts.push(part(new THREE.BoxGeometry(w - 0.2, s.h, 19.4), cx, b + s.h / 2, CZ, 0, 0, 0, s.hex));
      parts.push(part(new THREE.CylinderGeometry(0.55, 0.55, 19.4, 10), cx, top + 0.3, CZ - 9.4, Math.PI / 2, 0, 0, s.hex));
      parts.push(part(new THREE.CylinderGeometry(0.55, 0.55, 19.4, 10), cx, top + 0.3, CZ + 9.4, Math.PI / 2, 0, 0, s.hex));
      parts.push(part(new THREE.CylinderGeometry(0.45, 0.45, w - 0.2, 10), s.x0 + 0.3, top + 0.25, CZ - 9.4, 0, 0, Math.PI / 2, s.hex));
      parts.push(part(new THREE.CylinderGeometry(0.45, 0.45, w - 0.2, 10), s.x0 + 0.3, top + 0.25, CZ + 9.4, 0, 0, Math.PI / 2, s.hex));
    }
    // tunnel hoops over the blue segment
    for (let i = 0; i <= 3; i++) {
      const x = -324.7 + i * 1.9;
      parts.push(part(new THREE.TorusGeometry(9.2, 0.38, 8, 22, Math.PI), x, b + 1.15, CZ, 0, Math.PI / 2, 0, 0xffd23e));
    }
    // balance beam planks (narrow strip on the yellow segment)
    for (let i = 0; i < 6; i++) parts.push(part(new THREE.BoxGeometry(1.0, 0.18, 2.6), -318.4 + i * 1.05, b + 1.06, CZ, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(6.2, 0.5, 2.2), -316, b + 0.75, CZ, 0, 0, 0, 0xd9a419));
    // slide chute + top platform + rails
    parts.push(part(new THREE.BoxGeometry(6.6, 0.2, 4.6), -310, b + 1.4, CZ, 0, 0, 0.21, 0x2fa84f));
    parts.push(part(new THREE.BoxGeometry(2.2, 0.5, 4.6), -313.6, b + 2.05, CZ, 0, 0, 0, 0x27a844));
    for (const dz of [-2.1, 2.1]) parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 6.4, 6), -310, b + 1.65, CZ + dz, 0, 0, 0.21, 0xe8e8ec));
    // landing pool water + rim
    parts.push(part(new THREE.CylinderGeometry(2.9, 3.1, 0.22, 18), -304, b + 0.62, CZ, 0, 0, 0, 0x37b6d9));
    parts.push(part(new THREE.TorusGeometry(2.9, 0.14, 7, 20), -304, b + 0.74, CZ, Math.PI / 2, 0, 0, 0xffd23e));
    // fence: posts + two rails around the pad (gap at the west hut side)
    for (let x = -335; x <= -298; x += 3.7) {
      parts.push(part(new THREE.BoxGeometry(0.14, 1.25, 0.14), x, b + 0.62, CZ - 11, 0, 0, 0, 0x555b66));
      parts.push(part(new THREE.BoxGeometry(0.14, 1.25, 0.14), x, b + 0.62, CZ + 11, 0, 0, 0, 0x555b66));
    }
    for (let z = CZ - 11; z <= CZ + 11; z += 3.7) parts.push(part(new THREE.BoxGeometry(0.14, 1.25, 0.14), -335, b + 0.62, z, 0, 0, 0, 0x555b66));
    for (const zz of [CZ - 11, CZ + 11]) {
      parts.push(part(new THREE.BoxGeometry(37, 0.09, 0.09), -316.5, b + 1.15, zz, 0, 0, 0, 0x777d88));
      parts.push(part(new THREE.BoxGeometry(37, 0.09, 0.09), -316.5, b + 0.6, zz, 0, 0, 0, 0x777d88));
    }
    parts.push(part(new THREE.BoxGeometry(0.09, 0.09, 22), -335, b + 1.15, CZ, 0, 0, 0, 0x777d88));
    parts.push(part(new THREE.BoxGeometry(0.09, 0.09, 22), -335, b + 0.6, CZ, 0, 0, 0, 0x777d88));
    // ticket hut + striped canopy roof + counter + sign
    parts.push(part(new THREE.BoxGeometry(3.4, 2.3, 3), HUT.x - 2.2, b + 1.15, HUT.z, 0, 0, 0, 0xf2e8d5));
    parts.push(part(new THREE.BoxGeometry(3.6, 0.15, 3.2), HUT.x - 2.2, b + 2.38, HUT.z, 0, 0, 0, 0x8a5a2b));
    parts.push(part(new THREE.BoxGeometry(1.5, 0.9, 0.12), HUT.x - 0.55, b + 1.3, HUT.z, 0, Math.PI / 2, 0, 0x2456d6));
    parts.push(part(new THREE.BoxGeometry(1.3, 1.05, 0.1), HUT.x - 2.2, b + 1.05, HUT.z - 1.52, 0, 0, 0, 0x22242a));
    parts.push(part(new THREE.BoxGeometry(3.8, 0.7, 0.18), HUT.x - 2.2, b + 2.85, HUT.z, 0, 0, 0, 0xe23b2e));
    parts.push(part(new THREE.BoxGeometry(1.2, 0.12, 1.2), HUT.x, b + 0.06, HUT.z + 1.6, 0, 0, 0, 0x9a7a4a));
    // juice cart (south, clear of the show camera)
    parts.push(part(new THREE.BoxGeometry(2.4, 1.1, 1.2), JUICE.x, b + 0.55, JUICE.z, 0, 0, 0, 0xf2b705));
    parts.push(part(new THREE.CylinderGeometry(0.5, 0.5, 0.1, 12), JUICE.x, b + 1.25, JUICE.z, 0, 0, 0, 0xff6b9d));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.08, 1.4), JUICE.x, b + 1.42, JUICE.z, 0, 0, 0, 0x2fa84f));
    for (const dx of [-1, 1]) parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.12, 10), JUICE.x + dx, b + 0.3, JUICE.z + 0.7, Math.PI / 2, 0, 0, 0x333333));
    // striped canopy over the course
    for (let i = 0; i < 8; i++) {
      const x = -330 + i * 3.4;
      parts.push(part(new THREE.BoxGeometry(3.2, 0.12, 21), x, b + 6.2, CZ, 0, 0, 0, i % 2 ? 0xf2e8d5 : 0xe23b2e));
    }
    for (const [px, pz] of [[-330, CZ - 10], [-330, CZ + 10], [-302, CZ - 10], [-302, CZ + 10]]) {
      parts.push(part(new THREE.CylinderGeometry(0.1, 0.1, 6.2, 7), px, b + 3.1, pz, 0, 0, 0, 0x444a55));
      parts.push(part(new THREE.SphereGeometry(0.16, 8, 6), px, b + 5.9, pz, 0, 0, 0, 0xffe9b0));
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0.03, side: THREE.DoubleSide }));
    this.kit.name = 'bounce-yard-kit';
    this.kit.frustumCulled = false;
    this.group.add(this.kit);
  }

  private buildRings() {
    // shared glowing hoops (one draw for every checkpoint hoop in the city): radius 1.3
    this.rings = inst.batch('hoopEmber', N_RINGS, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 1.3, 1.3) });
    this.rings.name = 'bounce-yard-rings';
  }

  private buildBalls() {
    this.balls = new THREE.InstancedMesh(new THREE.SphereGeometry(0.42, 12, 9), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45 }), 12);
    this.balls.name = 'bounce-yard-balls';
    this.balls.frustumCulled = false;
    this.balls.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 12; i++) {
      this.tmp.setHex(BALL_HEX[i % BALL_HEX.length]);
      this.balls.setColorAt(i, this.tmp);
      this.ballPhase[i] = i * 1.31;
    }
    if (this.balls.instanceColor) this.balls.instanceColor.needsUpdate = true;
    this.group.add(this.balls);
  }

  private refreshRings(t: number) {
    for (let i = 0; i < N_RINGS; i++) {
      const done = i < this.nextRing, next = i === this.nextRing;
      const s = done ? 0.55 : next ? 1 + Math.sin(t * 6) * 0.12 : 1;
      this.euler.set(0, Math.PI / 2, 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(RINGS[i].x, this.groundHeight(RINGS[i].x, RINGS[i].z) + 1.5, RINGS[i].z);
      this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.rings.setMatrixAt(i, this.mat);
      this.tmp.setHex(done ? 0x2fa84f : next ? 0xffd23e : 0x9a9aa0);
      this.rings.setColorAt(i, this.tmp);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }

  private updateBalls(t: number) {
    for (let i = 0; i < 12; i++) {
      const x = -328 + (i % 6) * 5.2, z = CZ - 8 + Math.floor(i / 6) * 16;
      this.euler.set(0, 0, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(x, this.groundHeight(x, z) + 1.1 + Math.abs(Math.sin(t * 2.2 + this.ballPhase[i])) * 0.7, z);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.balls.setMatrixAt(i, this.mat);
    }
    this.balls.instanceMatrix.needsUpdate = true;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private startSession() {
    const g = this.game, p = g.player;
    if (g.gfx.timeOfDay < OPEN || g.gfx.timeOfDay >= CLOSE) {
      g.bus.emit('toast', { big: 'BOUNCE YARD CLOSED', small: `Open ${OPEN}:00-${CLOSE}:00` });
      return;
    }
    if (p.cash < TICKET) { g.bus.emit('toast', { big: 'NO TICKET MONEY', small: `A session costs ${TICKET} dollars` }); return; }
    g.bus.emit('cash', { amount: -TICKET, reason: 'Bounce Yard ticket' });
    this.session = true; this.rx = START.x; this.rz = START.z; this.yaw = Math.PI / 2;
    this.speed = 0; this.vy = 0; this.air = 0; this.sessionT = 0; this.nextRing = 0;
    p.frozen = true;
    p.teleport(new THREE.Vector3(this.rx, this.groundHeight(this.rx, this.rz), this.rz));
    p.facing = this.yaw;
    this.hud.style.opacity = '1';
    g.bus.emit('toast', { big: 'BOUNCE YARD!', small: 'Hold W to bounce forward · A/D steer · hit 5 rings mid-bounce, land in the pool' });
  }

  private endSession(reason: string, pay: number, respawnHut: boolean) {
    const g = this.game, p = g.player;
    this.session = false; this.hud.style.opacity = '0';
    p.frozen = false; p.velocity.set(0, 0, 0);
    if (respawnHut) p.teleport(new THREE.Vector3(HUT.x, this.base, HUT.z));
    else p.teleport(new THREE.Vector3(this.rx, this.groundHeight(this.rx, this.rz), this.rz));
    p.facing = this.yaw;
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Bounce Yard course' });
    g.bus.emit('toast', { big: respawnHut ? 'FELL OFF!' : 'COURSE OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateRide(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endSession('Session over', 0, true); return; }
    this.sessionT += dt;
    if (this.sessionT >= SESSION) { this.endSession('Session time is up', 0, false); return; }
    const turn = inp.axis('KeyA', 'KeyD');
    this.yaw += turn * 2.6 * dt * (this.speed < 0.5 ? 0.5 : 1);
    const want = inp.down('KeyW') ? 5.6 : inp.down('KeyS') ? -2.2 : 0;
    this.speed += (want - this.speed) * Math.min(1, (want !== 0 ? 3.4 : 4.5) * dt);
    if (inp.pressed('KeyE') && this.air <= 0 && Math.abs(this.speed) < 1) { this.endSession('Stepped off', 0, false); return; }
    this.rx += Math.sin(this.yaw) * this.speed * dt;
    this.rz += Math.cos(this.yaw) * this.speed * dt;
    const gy = this.groundHeight(this.rx, this.rz);
    if (this.air > 0) {
      this.vy -= 22 * dt;
      this.air += this.vy * dt;
      if (this.air <= 0) {
        this.air = 0; this.vy = 0;
        if (inp.down('KeyW') && Math.abs(this.speed) > 1) {
          this.vy = 5.2 + Math.abs(this.speed) * 0.28; this.air = 0.02;
          g.shake += 0.0015;
        }
      }
    } else if (inp.down('KeyW') && Math.abs(this.speed) > 1) {
      this.vy = 5.2 + Math.abs(this.speed) * 0.28; this.air = 0.02;
    }
    // mid-bounce ring clear
    if (this.air > 0.15 && this.nextRing < N_RINGS) {
      const r = RINGS[this.nextRing];
      if (Math.hypot(this.rx - r.x, this.rz - r.z) < 1.7) {
        this.nextRing++; this.ringBonuses++;
        g.bus.emit('cash', { amount: RING_PAY, reason: 'Bounce ring bonus' });
        g.bus.emit('toast', { big: `RING ${this.nextRing}/5!`, small: `Mid-bounce clear · +${RING_PAY} dollars` });
        this.refreshRings(g.time);
      }
    }
    // fell off the course?
    const onBeam = this.rx >= -319 && this.rx <= -313;
    if (this.rx < -332.5 || this.rx > -299.5 || Math.abs(this.rz - CZ) > 11.5 || (onBeam && Math.abs(this.rz - CZ) > 1.6)) {
      this.falls++;
      this.endSession('Off the inflatable — session lost', 0, true);
      return;
    }
    if (this.rx >= POOL_X) {
      if (this.nextRing >= N_RINGS) {
        this.finishes++;
        const pay = this.sessionT < 45 ? 250 : this.sessionT < 90 ? 220 : this.sessionT < 150 ? 180 : 140;
        this.endSession('Course finished in the pool', pay, false);
        return;
      }
      this.rx = POOL_X - 0.7;
      if (this.poolWarnCd <= 0) {
        this.poolWarnCd = 4;
        g.bus.emit('toast', { big: 'RINGS FIRST!', small: `Clear all 5 rings before the pool (${this.nextRing}/5)` });
      }
    }
    this.poolWarnCd = Math.max(0, this.poolWarnCd - dt);
    p.teleport(new THREE.Vector3(this.rx, gy + this.air, this.rz));
    p.facing = this.yaw;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(SESSION - this.sessionT));
      const line = `RINGS ${this.nextRing}/5  ·  ${Math.floor(Math.abs(this.speed))} m/s  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${this.air > 0 ? '\nAIRBORNE!' : '\nHold W to bounce · A/D steer'}`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (dt <= 0) return;
    const g = this.game, pp = g.player.position;
    const near = Math.hypot(pp.x - CX, pp.z - CZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    this.wasOpen = g.gfx.timeOfDay >= OPEN && g.gfx.timeOfDay < CLOSE;
    if (!this.wasVisible && !this.session) return;
    if (near && !this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'THE BOUNCE YARD', small: 'Ticket hut: 10 dollars for a 5-minute bounce course' });
    }
    g.frameBlips.push({ x: HUT.x, z: HUT.z, color: '#ff4757', size: 1.4 });
    this.lamp.intensity = g.gfx.night * 60;
    this.juiceCd = Math.max(0, this.juiceCd - dt);
    if (this.session) { this.updateRide(dt); if (this.session) return; }
    this.refreshRings(g.time);
    this.updateBalls(g.time);
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const dHut = Math.hypot(pp.x - HUT.x, pp.z - HUT.z);
    const dJuice = Math.hypot(pp.x - JUICE.x, pp.z - JUICE.z);
    if (dJuice < 3) {
      this.setHint(this.juiceCd > 0 ? 'Juice cart — restocking…' : `E — Juice · ${JUICE_COST} dollars (+10 HP)`);
      if (g.input.pressed('KeyE') && this.juiceCd <= 0) {
        if (g.player.cash < JUICE_COST) g.bus.emit('toast', { big: 'NO MONEY', small: `Juice costs ${JUICE_COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -JUICE_COST, reason: 'Bounce Yard juice' });
          g.player.health = Math.min(100, g.player.health + 10);
          this.juiceCd = 30;
          g.bus.emit('toast', { big: 'JUICE!', small: '+10 HP — bounce on' });
        }
      }
    } else if (dHut < 3.5) {
      this.setHint(this.wasOpen ? `E — Bounce ticket · ${TICKET} dollars (5 min)` : 'Bounce Yard closed — open 10:00-20:00');
      if (g.input.pressed('KeyE')) this.startSession();
    } else this.setHint('');
  }
}
