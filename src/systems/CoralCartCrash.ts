import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

/**
 * Coral Cart Crash - stop the fruit before the traffic (Palm Flats, 410 / -164 crossing).
 * The fun is: the fruit is physics - a tipped cart launches balls that roll toward the lane and
 * chain into the pile, so you stop the cascade, not the cart. A crash auto-starts every 5 real
 * minutes for 90 s. Stand in a rolling ball's path and hold to work 1 s to stop it: each stopped
 * ball pays PAY.petty, 10 stopped pays PAY.job. A ball that reaches the lane is lost and
 * resets to the cart. Cart, fruit, cones and vendor appear only while a crash is live; the
 * static stall, neon, lamp, desk and floodlight sit 12 m north of the road centre, lanes free.
 */

const CX = 410;
const CZ = -164;
const CART_X = 422;
const CART_Z = -152; // 12 m north of the z = -164 road centre line
const LANE_Z = -155.2; // kerb edge: a ball at or south of this has reached the lane
const NEAR = 300;
const DURATION = 90;
const CYCLE = 300; // 5 real minutes
const BALLS = 12;
const GOAL = 10;
const FRUIT_COLORS = [0xff5a3c, 0xff8c1a, 0xffd23f, 0x3cdc5a, 0xff3b8d, 0x9a6bff, 0xff6a3c, 0xe8e63c, 0x35e0ff, 0xff5a8c, 0xc8ff3c, 0xffd23f];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
const _axis = new THREE.Vector3(1, 0, 0);

interface Ball {
  x: number; y: number; z: number; vx: number; vz: number;
  state: 'rest' | 'rolling' | 'stopped' | 'lost';
  delay: number; spin: number; moved: boolean;
}

function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}

export class CoralCartCrash implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private live = new THREE.Group();
  private ringMarker: InstHandle;
  private cart: THREE.Group | null = null;
  private fruit: THREE.InstancedMesh | null = null;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CART_X, z: CART_Z, color: '#ff5a3c', size: 9, job: true };
  private disposed = false;
  private active = false;
  private joined = false;
  private stopped = 0;
  private missed = 0;
  private bonusPaid = false;
  private timeLeft = 0;
  private nextIn = 15; // first crash rolls up fast so the show spot is alive
  private tip = 0; // 0 upright, 1 fully tipped
  private simAcc = 0;
  private balls: Ball[] = [];

  constructor(private game: Game) {
    (game as any).coralCartCrash = this;
    this.group.name = 'coral-cart-crash';
    this.live.name = 'coral-cart-live';
    this.live.visible = false;
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);

    this.buildStand();
    props.add(this.group, 'lamp', { x: CART_X + 12, z: CART_Z });
    this.ringMarker = inst.add('ring', { x: CART_X, y: 0.06, z: CART_Z, scale: 2.4, color: 0xef6a5a, owner: this.group });

    this.buildCart();
    this.buildFruit();
    this.buildPed();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffab8a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, joined: this.joined, stopped: this.stopped, missed: this.missed, timeLeft: Math.round(Math.max(0, this.timeLeft)), nextIn: Math.round(Math.max(0, this.nextIn)) };
  }

  /** Fruit stand behind the cart: sloping trays, scalloped coral/cream awning, tags, scales. */
  private buildStand() {
    const Z = CART_Z + 1.5;
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(3.6, 0.14, 1.1), 0x6b4a33, CART_X, 0.9, Z));
    parts.push(part(new THREE.BoxGeometry(3.4, 0.7, 0.08), 0xefe4cc, CART_X, 0.55, Z + 0.5));
    for (const dx of [-1.7, 1.7]) for (const dz of [-0.45, 0.45]) parts.push(part(new THREE.BoxGeometry(0.12, 1.7, 0.12), 0x3f5a47, CART_X + dx, 0.85, Z + dz));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.BoxGeometry(0.82, 0.07, 1.05), 0xd9b98a, CART_X - 1.2 + i * 0.8, 1.02 + (i % 2) * 0.04, Z, 0.35));
    parts.push(part(new THREE.BoxGeometry(3.4, 0.5, 0.08), 0x6b4a33, CART_X, 1.95, Z + 0.55));
    parts.push(part(new THREE.BoxGeometry(3.4, 0.12, 0.1), 0xef6a5a, CART_X, 1.78, Z + 0.56));
    for (let i = 0; i < 7; i++) parts.push(part(new THREE.BoxGeometry(0.52, 0.06, 1.7), i % 2 ? 0xefe4cc : 0xef6a5a, CART_X - 1.5 + i * 0.5, 2.45, Z - 0.15, -0.5));
    for (let i = 0; i < 7; i++) { const s = new THREE.SphereGeometry(0.14, 8, 6); s.scale(1, 0.55, 1); parts.push(part(s, i % 2 ? 0xefe4cc : 0xef6a5a, CART_X - 1.5 + i * 0.5, 1.92, Z - 0.95)); }
    for (let i = 0; i < 4; i++) {
      parts.push(part(new THREE.BoxGeometry(0.05, 0.3, 0.05), 0x8a6a40, CART_X - 1.2 + i * 0.8, 1.25, Z - 0.45));
      parts.push(part(new THREE.BoxGeometry(0.22, 0.15, 0.03), 0xfff6e0, CART_X - 1.2 + i * 0.8, 1.42, Z - 0.45, 0.3));
    }
    for (const dx of [-1.1, 1.1]) {
      parts.push(part(new THREE.CylinderGeometry(0.03, 0.03, 0.55, 6), 0xb8924e, CART_X + dx, 1.95, Z - 0.3));
      parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 0.05, 12), 0xb8924e, CART_X + dx, 1.65, Z - 0.3));
      parts.push(part(new THREE.CylinderGeometry(0.02, 0.02, 0.2, 6), 0xb8924e, CART_X + dx, 1.82, Z - 0.3));
    }
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.ConeGeometry(0.09, 0.28, 8), 0x3f7a3a, CART_X - 1.35 + i * 0.9, 1.42, Z + 0.35));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // One instanced sphere set: melons, oranges, grapes and pineapples in clean rows.
    const palette: [number, number][] = [[0x4a8f3c, 1.5], [0xff8c1a, 1.0], [0x7a4a9a, 0.7], [0xb8924e, 1.0]];
    const rows: [number, number][] = [[Z - 0.3, 1.12], [Z + 0.05, 1.2], [Z + 0.4, 1.28]];
    const fruit = new THREE.InstancedMesh(new THREE.SphereGeometry(0.13, 10, 8), mats.std({ roughness: 0.4 }), 28);
    fruit.castShadow = false; fruit.receiveShadow = true;
    let idx = 0;
    for (let r = 0; r < rows.length; r++) for (let i = 0; i < 7; i++) {
      const [hex, sc] = palette[(r * 7 + i) % 4];
      _m.compose(_v.set(CART_X - 1.35 + i * 0.45, rows[r][1], rows[r][0]), _q.identity(), _s.set(sc, sc, sc));
      fruit.setMatrixAt(idx, _m); fruit.setColorAt(idx, _c.setHex(hex)); idx++;
    }
    if (fruit.instanceColor) fruit.instanceColor.needsUpdate = true;
    fruit.instanceMatrix.needsUpdate = true;
    this.group.add(fruit);
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(1.7, 0.16, 1.3), 0x8a4a2a, 0, 0.72, 0),
      part(new THREE.BoxGeometry(1.7, 0.3, 0.08), 0xd8322a, 0, 0.98, 0.61),
      part(new THREE.BoxGeometry(1.7, 0.3, 0.08), 0xd8322a, 0, 0.98, -0.61),
      part(new THREE.BoxGeometry(0.08, 0.3, 1.3), 0xd8322a, 0.81, 0.98, 0),
      part(new THREE.BoxGeometry(0.08, 0.3, 1.3), 0xd8322a, -0.81, 0.98, 0),
      part(new THREE.BoxGeometry(0.12, 0.72, 0.12), 0x5a4630, 0.75, 0.36, 0.55),
      part(new THREE.BoxGeometry(0.12, 0.72, 0.12), 0x5a4630, -0.75, 0.36, 0.55),
      part(new THREE.BoxGeometry(0.12, 0.72, 0.12), 0x5a4630, 0.75, 0.36, -0.55),
      part(new THREE.BoxGeometry(0.12, 0.72, 0.12), 0x5a4630, -0.75, 0.36, -0.55),
      part(new THREE.BoxGeometry(0.14, 0.9, 0.14), 0x6b4a2f, 0.8, 1.15, 0.55),
      part(new THREE.BoxGeometry(0.14, 0.9, 0.14), 0x6b4a2f, -0.8, 1.15, 0.55),
      part(new THREE.BoxGeometry(0.14, 0.9, 0.14), 0x6b4a2f, 0.8, 1.15, -0.55),
      part(new THREE.BoxGeometry(0.14, 0.9, 0.14), 0x6b4a2f, -0.8, 1.15, -0.55),
      part(new THREE.BoxGeometry(2.1, 0.1, 1.6), 0xff8c1a, 0, 1.66, 0),
      part(new THREE.BoxGeometry(2.1, 0.08, 0.3), 0xffd23f, 0, 1.58, 0.75),
      part(new THREE.BoxGeometry(0.9, 0.12, 0.12), 0x5a4630, -1.15, 0.62, 0, 0, 0, 0.5),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.cart = new THREE.Group();
    this.cart.position.set(CART_X, 0, CART_Z);
    this.cart.rotation.y = Math.PI; // front toward the lane, -z
    this.cart.add(mesh);
    this.live.add(this.cart);
  }

  private buildFruit() {
    const geo = new THREE.SphereGeometry(0.28, 12, 10);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.35 }), BALLS);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    for (let i = 0; i < BALLS; i++) mesh.setColorAt(i, _c.setHex(FRUIT_COLORS[i]));
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.fruit = mesh;
    this.live.add(mesh);
    this.resetBalls();
    this.syncFruit();
  }

  private buildPed() {
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('beach', true, () => 0.42));
      m.object.position.set(CART_X + 1.4, 0, CART_Z + 0.6);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.live.add(m.object);
      this.ped = m;
    } catch { /* ped optional */ }
  }

  private resetBalls() {
    this.balls.length = 0;
    for (let i = 0; i < BALLS; i++) {
      const col = i % 3, row = Math.floor(i / 3); // 3 across, 4 deep
      this.balls.push({
        x: CART_X + (col - 1) * 0.5, y: 1.05, z: CART_Z + (row - 1.5) * 0.36,
        vx: 0, vz: 0, state: 'rest', delay: 0.2 + i * 0.22, spin: 0, moved: true,
      });
    }
  }

  /** Start a crash (no arguments: the on-air test calls this when idle). */
  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.joined = false;
    this.stopped = 0;
    this.missed = 0;
    this.bonusPaid = false;
    this.timeLeft = DURATION;
    this.tip = 0;
    this.simAcc = 0;
    this.resetBalls();
    this.syncFruit();
    this.live.visible = true;
    if (this.cart) this.cart.rotation.x = 0;
    props.add(this.live, 'cones', { x: CART_X + 8, z: CART_Z, rotY: Math.PI / 2 });
    this.game.hud.toast('FRUIT CART TIPPED', 'Stop the balls before the lane');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CART_X, 1.5, CART_Z) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.live.visible = false;
    this.nextIn = CYCLE;
    for (let i = this.live.children.length - 1; i >= 0; i--) {
      const c = this.live.children[i];
      if ((c as any).userData?.prop === 'cones') this.live.remove(c);
    }
    this.setHud('');
  }

  private join() {
    if (this.active) this.joined = true;
  }

  private stopBall(i: number) {
    const b = this.balls[i];
    if (!b || b.state !== 'rolling') return;
    b.state = 'stopped'; b.vx = 0; b.vz = 0; b.moved = true;
    this.stopped++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'fruit stopped' });
    this.game.hud.toast(`FRUIT STOPPED ${this.stopped}/${GOAL}`, `+${PAY.petty} dollars`);
    if (this.stopped >= GOAL && !this.bonusPaid) {
      this.bonusPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'ten fruit stopped' });
      this.game.hud.toast('TEN STOPPED', `Bonus ${PAY.job} dollars`);
    }
  }

  private stepBalls(d: number) {
    // Launch rest balls in sequence once the cart has tipped.
    for (const b of this.balls) {
      if (b.state !== 'rest') continue;
      b.delay -= d;
      if (b.delay <= 0) {
        b.state = 'rolling';
        b.vx = (b.x - CART_X) * 1.6 + (Math.random() - 0.5) * 1.2;
        b.vz = -(4.2 + Math.random() * 2.2);
        b.moved = true;
      }
    }
    // Rolling: drift toward the lane, gentle friction, then chain into resting balls.
    for (let i = 0; i < this.balls.length; i++) {
      const b = this.balls[i];
      if (b.state !== 'rolling') continue;
      b.x += b.vx * d;
      b.z += b.vz * d;
      b.vx *= 1 - 0.12 * d;
      b.vz *= 1 - 0.08 * d;
      b.spin += d * 6;
      b.moved = true;
      if (b.z <= LANE_Z) {
        this.missed++;
        if (this.joined) this.game.hud.toast('FRUIT IN THE LANE', `${this.missed} got past`); // spilt fruit is nobody's crime: no heat
        // Reset that ball back onto the cart pile so the cascade can run again.
        const col = i % 3, row = Math.floor(i / 3);
        b.x = CART_X + (col - 1) * 0.5; b.y = 1.05; b.z = CART_Z + (row - 1.5) * 0.36;
        b.vx = 0; b.vz = 0; b.state = 'rest'; b.delay = 0.4 + Math.random() * 1.2; b.moved = true;
        continue;
      }
      for (let j = 0; j < this.balls.length; j++) {
        if (i === j) continue;
        const o = this.balls[j];
        if (o.state !== 'rest') continue;
        const dx = o.x - b.x, dz = o.z - b.z;
        if (dx * dx + dz * dz < 0.45) { // chain reaction: the rolling ball knocks the pile loose
          o.state = 'rolling';
          o.vx = b.vx * 1.1 + dx * 1.4;
          o.vz = Math.min(b.vz * 1.1, -3.6);
          o.moved = true;
        }
      }
    }
    // Rolling balls bump each other apart instead of stacking.
    for (let i = 0; i < this.balls.length; i++) {
      const a = this.balls[i];
      if (a.state !== 'rolling') continue;
      for (let j = i + 1; j < this.balls.length; j++) {
        const c = this.balls[j];
        if (c.state !== 'rolling') continue;
        const dx = c.x - a.x, dz = c.z - a.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 0.31 && d2 > 1e-6) {
          const dist = Math.sqrt(d2), push = (0.56 - dist) * 0.5;
          const nx = dx / dist, nz = dz / dist;
          a.x -= nx * push; a.z -= nz * push;
          c.x += nx * push; c.z += nz * push;
          a.moved = c.moved = true;
        }
      }
    }
  }

  private syncFruit() {
    if (!this.fruit) return;
    let dirty = false;
    for (let i = 0; i < this.balls.length; i++) {
      const b = this.balls[i];
      if (!b.moved) continue;
      _axis.set(1, 0, 0);
      _q.setFromAxisAngle(_axis, b.state === 'rolling' ? b.spin : 0);
      _m.compose(_v.set(b.x, b.y, b.z), _q, _s);
      this.fruit.setMatrixAt(i, _m);
      b.moved = false;
      dirty = true;
    }
    if (dirty) this.fruit.instanceMatrix.needsUpdate = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;

    if (!this.active) {
      this.nextIn -= d;
      if (this.nextIn <= 0) this.start();
      this.setHud('');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(); return; }
    this.tip = Math.min(1, this.tip + d * 1.4);
    if (this.cart) this.cart.rotation.x = -0.55 * this.tip;
    if (this.ped && (p.x - CART_X) ** 2 + (p.z - CART_Z) ** 2 < 144) this.ped.update(dt);
    this.game.frameBlips.push(this.blip);

    // Ball physics at 30 Hz, only while live.
    this.simAcc += d;
    while (this.simAcc >= 1 / 30) {
      this.simAcc -= 1 / 30;
      this.stepBalls(1 / 30);
    }
    this.syncFruit();

    const interact = (this.game as any).interact;
    if (interact && !this.game.dead && !this.game.player.vehicle) {
      if (!this.joined && (p.x - CART_X) ** 2 + (p.z - CART_Z) ** 2 < 36) {
        interact.offer({
          id: 'coral-cart-join', x: CART_X, y: 1, z: CART_Z, r: 4, priority: 3,
          label: 'Join the fruit stop - hold a rolling ball',
          act: () => this.join(),
        });
      }
      let best = -1, bestD = 12.25; // 3.5 m
      for (let i = 0; i < this.balls.length; i++) {
        const b = this.balls[i];
        if (b.state !== 'rolling') continue;
        const dd = (p.x - b.x) ** 2 + (p.z - b.z) ** 2;
        if (dd < bestD) { best = i; bestD = dd; }
      }
      if (best >= 0) {
        const b = this.balls[best];
        interact.offer({
          id: `coral-cart-ball-${best}`, x: b.x, y: 1, z: b.z, r: 3.5, priority: 6, hold: 1,
          label: `Hold to stop the fruit - ${this.stopped}/${GOAL}, +${PAY.petty} dollars`,
          act: () => this.stopBall(best),
        });
      }
    }
    this.setHud(`CORAL CRASH - stopped ${this.stopped}/${GOAL} - ${Math.ceil(this.timeLeft)}s - ${this.missed} in the lane`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.ringMarker.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).coralCartCrash;
  }
}
