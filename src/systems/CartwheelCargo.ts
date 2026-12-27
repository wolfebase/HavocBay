import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 123, CZ = 82;              // road centre the depot sits off (z = 82 road)
const DEPOT_X = 123, DEPOT_Z = 96;   // sidewalk, 14 m off the road centre
const NEAR = 300;
const RUN_TIME = 240;
const TIP_COST = 10;
const OPEN_H = 8, CLOSE_H = 16;

// Perimeter of the block between roads x 82/164 and z 82/164: sidewalks 11 m off the road
// centres. The four corners are the sharp turns the cart must lean through.
const DROPS: { x: number; z: number }[] = [
  { x: 93, z: 96 }, { x: 93, z: 153 }, { x: 153, z: 153 },
  { x: 153, z: 96 }, { x: 153, z: 68 }, { x: 93, z: 68 },
];

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class CartwheelCargo implements System {
  static anchor = { x: 123, z: 82, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring = inst.add('ring', { x: DEPOT_X, y: 0.05, z: DEPOT_Z, scale: 2.2, color: 0xffa63d, owner: null });
  private drops: InstBatch;
  private cartMesh!: THREE.Mesh;
  private cartX = DEPOT_X - 1; private cartZ = DEPOT_Z;
  private cartYaw = -Math.PI / 2;
  private vx = 0; private vz = 0; private speed = 0;
  private prevYaw = -Math.PI / 2;
  private lean = 0; private leanV = 0;
  private active = false;
  private timeLeft = 0;
  private done: boolean[] = new Array(DROPS.length).fill(false);
  private leanThrough = 0;
  private tips = 0;
  private dropColor: number[] = new Array(DROPS.length).fill(-1);
  private leanAcc = 0;
  private wobble = 0;
  private peds: CharacterModel[] = [];
  private cityPeds = 0;
  private blip: Blip = { x: DEPOT_X, z: DEPOT_Z, color: '#ffa63d', size: 8 };

  constructor(private game: Game) {
    (game as any).cartwheelCargo = this;
    this.group.name = 'cartwheel-cargo';
    this.group.userData.noBatch = true;
    this.ring.owner = this.group;
    game.gfx.scene.add(this.group);
    this.build();
    this.drops = inst.batch('ring', DROPS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1, 1.7) });
    for (let i = 0; i < DROPS.length; i++) {
      _m.makeTranslation(DROPS[i].x, 0.05, DROPS[i].z);
      this.drops.setMatrixAt(i, _m);
    }
    this.drops.visible = false;
    this.makePeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.cityPeds = (game as any).pedestrians?.peds?.length ?? 0; } catch { this.cityPeds = 0; }
  }

  private build() {
    // Depot dressed on the sidewalk, 14 m off the road centre (z = 82).
    props.add(this.group, 'neon', { x: DEPOT_X, y: 4.2, z: DEPOT_Z + 1.2, rotY: Math.PI, text: 'CART', color: 0xffa63d });
    props.add(this.group, 'stall', { x: DEPOT_X - 5, z: DEPOT_Z + 1.6, rotY: Math.PI, text: 'CARTWHEEL\nCARGO', color: 0xff8c2e });
    props.add(this.group, 'crates', { x: DEPOT_X + 5.5, z: DEPOT_Z + 1.2, rotY: -0.4, color: 0xb9824a });
    props.add(this.group, 'cart', { x: DEPOT_X - 2.5, z: DEPOT_Z + 0.6, rotY: 0.5, color: 0xff8c2e });
    props.add(this.group, 'lamp', { x: DEPOT_X + 8, z: DEPOT_Z + 2 });
    props.add(this.group, 'bench', { x: DEPOT_X - 8, z: DEPOT_Z + 0.8, rotY: 0.1 });
    props.add(this.group, 'cones', { x: DEPOT_X + 9, z: DEPOT_Z - 3.5, rotY: Math.PI / 2 });
    this.cartMesh = this.buildCart();
    this.group.add(this.cartMesh);
    this.placeCart();
  }

  private buildCart(): THREE.Mesh {
    // One merged, vertex-coloured mesh: bed, rails, handles, four wheels, two crates.
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    const wheel = (x: number, z: number) => {
      const g = new THREE.CylinderGeometry(0.32, 0.32, 0.14, 12).toNonIndexed();
      g.rotateX(Math.PI / 2); g.translate(x, 0.32, z); parts.push(tint(g, 0x23262b));
    };
    box(1.7, 0.14, 1.1, 0, 0.62, 0, 0xd97b22);          // bed
    box(1.7, 0.42, 0.07, 0, 0.88, 0.52, 0x8a4d16);      // front rail
    box(1.7, 0.42, 0.07, 0, 0.88, -0.52, 0x8a4d16);     // back rail
    box(0.07, 0.42, 1.1, 0.82, 0.88, 0, 0x8a4d16);      // side rails
    box(0.07, 0.42, 1.1, -0.82, 0.88, 0, 0x8a4d16);
    box(0.12, 0.12, 0.9, 1.15, 0.62, 0, 0x5a3a1c);      // handles
    box(0.12, 0.12, 0.9, -1.15, 0.62, 0, 0x5a3a1c);
    wheel(0.62, 0.5); wheel(-0.62, 0.5); wheel(0.62, -0.5); wheel(-0.62, -0.5);
    box(0.62, 0.55, 0.62, 0.32, 0.97, 0.12, 0xb9824a);  // load
    box(0.55, 0.5, 0.55, -0.35, 0.94, -0.14, 0x8f6b3a);
    box(0.5, 0.12, 0.5, 0.32, 1.31, 0.12, 0x3cdc5a);    // strap / glow trim
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return new THREE.Mesh(new THREE.BoxGeometry(1.7, 1, 1.1), mats.std({ color: 0xd97b22 }));
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    return mesh;
  }

  private makePeds() {
    const spots: [number, number, number][] = [[DEPOT_X - 3.4, DEPOT_Z - 0.5, 1.2], [DEPOT_X + 3.8, DEPOT_Z - 1, -0.8], [DEPOT_X - 0.5, DEPOT_Z + 2.6, 2.6], [DEPOT_X + 6.8, DEPOT_Z - 1.5, -2.2]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private placeCart() {
    this.cartMesh.position.set(this.cartX, 0, this.cartZ);
    this.cartMesh.rotation.set(0, this.cartYaw, 0);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private start() {
    if (this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('CARTWHEEL CLOSED', `Pushes run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.timeLeft = RUN_TIME;
    this.done.fill(false); this.dropColor.fill(-1);
    this.leanThrough = 0; this.tips = 0; this.lean = 0; this.leanV = 0; this.vx = 0; this.vz = 0;
    const p = this.game.player.position;
    this.cartX = p.x - Math.sin(this.game.player.facing) * 2.2;
    this.cartZ = p.z - Math.cos(this.game.player.facing) * 2.2;
    this.cartYaw = this.game.player.facing; this.prevYaw = this.cartYaw;
    this.drops.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'cartwheel-cargo', text: 'Push 6 loads, lean through the turns' });
    this.game.hud.toast('CARTWHEEL CARGO', `6 drops - ${RUN_TIME / 60} minutes - lean, do not tip`);
    this.refreshDrops();
  }

  private finish(ok: boolean) {
    this.active = false; this.drops.visible = false;
    this.cartX = DEPOT_X - 1; this.cartZ = DEPOT_Z; this.cartYaw = -Math.PI / 2; this.prevYaw = this.cartYaw;
    this.lean = 0; this.leanV = 0; this.vx = 0; this.vz = 0; this.placeCart();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cartwheel-cargo' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cartwheel gig' });
      this.game.hud.toast('GIG BANKED', `All 6 loads - +${PAY.gig} dollars`);
    } else {
      this.game.hud.toast('RUN OVER', `${this.done.filter(Boolean).length}/6 loads delivered`);
    }
    this.setHud('');
  }

  private tip() {
    if (!this.active) return;
    this.tips++;
    this.timeLeft = Math.max(0, this.timeLeft - TIP_COST);
    this.lean = 0; this.leanV = 0; this.vx *= 0.3; this.vz *= 0.3; this.wobble = 0.7;
    this.game.hud.toast('CART TIPPED', `-${TIP_COST} seconds - slow down before the corner`);
    this.audio('/assets/audio/kenney-impact-sounds/thud_001.ogg', 0.5);
    try { (this.game as any).pedestrians?.scare?.(_p.set(this.cartX, 1, this.cartZ), 14); } catch { /* optional */ }
  }

  private deliver(i: number) {
    if (!this.active || this.done[i]) return;
    if (Math.abs(this.lean) > 1.0) { this.tip(); return; }
    this.done[i] = true;
    const leanThrough = Math.abs(this.lean) >= 0.3 && Math.abs(this.lean) <= 0.9;
    if (leanThrough) this.leanThrough++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'cartwheel drop' });
    this.game.hud.toast(leanThrough ? 'LEAN-THROUGH' : 'DELIVERED', `+${PAY.job} dollars - ${this.done.filter(Boolean).length}/6`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.45);
    this.refreshDrops();
    if (this.done.every(Boolean)) this.finish(true);
  }

  private nextDrop(): number { return this.done.findIndex((d) => !d); }

  private refreshDrops() {
    const next = this.nextDrop();
    for (let i = 0; i < DROPS.length; i++) {
      const c = this.done[i] ? 0x3cdc5a : i === next ? 0xffd23f : 0x8a8f96;
      if (this.dropColor[i] === c) continue;
      this.dropColor[i] = c; this.drops.setColorAt(i, _c.setHex(c));
    }
    if (next >= 0) { this.blip.x = DROPS[next].x; this.blip.z = DROPS[next].z; }
  }

  private audio(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* silent */ }
  }

  private stepCart(d: number) {
    const p = this.game.player.position;
    const tx = p.x - Math.sin(this.game.player.facing) * 2.2;
    const tz = p.z - Math.cos(this.game.player.facing) * 2.2;
    const dx = tx - this.cartX, dz = tz - this.cartZ;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.01) {
      // Steer toward the point behind the player, with a downhill pull toward +z/+x.
      const steerX = dx / dist, steerZ = dz / dist;
      const slope = 0.9;
      this.vx += (steerX * 6.5 + 0.35 * slope - this.vx * 1.4) * d;
      this.vz += (steerZ * 6.5 + 0.9 * slope - this.vz * 1.4) * d;
    } else { this.vx *= Math.max(0, 1 - 3 * d); this.vz *= Math.max(0, 1 - 3 * d); }
    const cap = 9.5;
    const sp = Math.hypot(this.vx, this.vz);
    if (sp > cap) { this.vx = this.vx / sp * cap; this.vz = this.vz / sp * cap; }
    this.cartX += this.vx * d; this.cartZ += this.vz * d;
    this.speed = sp;
    if (sp > 0.4) {
      const want = Math.atan2(this.vx, this.vz);
      let off = want - this.cartYaw;
      off = Math.atan2(Math.sin(off), Math.cos(off));
      this.cartYaw += off * Math.min(1, d * 6);
    }
    // Balance (G2): turning fast builds lean; A/D (stick) corrects it, hands-free spring helps.
    let turn = Math.atan2(Math.sin(this.cartYaw - this.prevYaw), Math.cos(this.cartYaw - this.prevYaw)) / Math.max(d, 0.001);
    this.prevYaw = this.cartYaw;
    const steer = this.game.input.axis('KeyA', 'KeyD');
    const drive = this.speed * turn * 0.12 - this.lean * 6 - this.leanV * 2.0 + steer * 0.7;
    this.leanV += drive * d;
    this.lean += this.leanV * d;
    if (this.lean > 1.3) this.lean = 1.3; if (this.lean < -1.3) this.lean = -1.3;
    if (this.wobble > 0) this.wobble -= d;
    this.placeCart();
    this.cartMesh.rotation.z = -this.lean * 0.55 + (this.wobble > 0 ? Math.sin(this.game.time * 30) * 0.08 * this.wobble : 0);
    this.cartMesh.rotation.x = THREE.MathUtils.clamp(this.vz * 0.012, -0.12, 0.12);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearDepot = (p.x - DEPOT_X) ** 2 + (p.z - DEPOT_Z) ** 2 < 36;
    if (!this.active && this.open() && !this.game.player.vehicle && !this.game.dead && nearDepot) {
      (this.game as any).interact?.offer({
        id: 'cartwheel-start', x: DEPOT_X, y: 1, z: DEPOT_Z, r: 5, priority: 3,
        label: `Push 6 loads - ${PAY.job} each, all 6 pays ${PAY.gig}`,
        act: () => this.start(),
      });
    }
    if (!this.active) {
      if (nearDepot && this.open()) this.setHud(`CARTWHEEL CARGO - ${PAY.job} a drop, ${PAY.gig} for all 6`);
      else this.setHud('');
      if (dx * dx + dz * dz < 120 * 120) for (const m of this.peds) m.update(d);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    this.stepCart(d);
    // Lean / tip check 1 Hz (the cart visibly leans every frame).
    this.leanAcc += d;
    if (this.leanAcc >= 1) {
      this.leanAcc = 0;
      if (Math.abs(this.lean) > 1.05 && this.speed > 1.5) this.tip();
    }
    const next = this.nextDrop();
    if (next >= 0) {
      const t = DROPS[next];
      if (!this.game.player.vehicle && !this.game.dead && (p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: `cartwheel-drop-${next}`, x: t.x, y: 1, z: t.z, r: 4, priority: 3,
          label: `Drop ${next + 1}/6 - lean through for ${PAY.job} dollars`,
          act: () => this.deliver(next),
        });
      }
      this.game.frameBlips.push(this.blip);
    }
    if (dx * dx + dz * dz < 120 * 120) for (const m of this.peds) m.update(d);
    const leanPct = Math.round(Math.abs(this.lean) * 100);
    this.setHud(`CART ${this.done.filter(Boolean).length}/6 LEAN ${leanPct}% ${Math.ceil(this.timeLeft)}s${this.leanThrough ? ` - ${this.leanThrough} lean-throughs` : ''}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      timeLeft: +this.timeLeft.toFixed(1), delivered: this.done.filter(Boolean).length,
      leanThrough: this.leanThrough, tips: this.tips,
      lean: +this.lean.toFixed(2), speed: +this.speed.toFixed(1),
      open: this.open(), cityPeds: this.cityPeds, localPeds: this.peds.length,
      cart: { x: +this.cartX.toFixed(1), z: +this.cartZ.toFixed(1) },
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.drops.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).cartwheelCargo;
  }
}
