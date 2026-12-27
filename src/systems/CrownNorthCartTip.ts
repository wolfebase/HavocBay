/**
 * S3578 - Crown Heights north row: a market cart tips its fruit on the z = -492 kerb.
 * The fruit chains: one tipped crate knocks the next toward the kerb, so you stop
 * the chain at the kerb, not at the cart. Pavement at (-224, -480), ground y 0.
 * A tip auto-starts every 5 real minutes and lasts 60-90 s. Hold 1 s on a rolling
 * crate for PAY.petty; a crate lost past the kerb costs 10 s; 6 stopped pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -224, CZ = -480;
const NEAR = 300;
const CART_Z = -478.5;
const KERB_Z = -483.0;
const LOST_Z = -484.2;
const N_CRATES = 8;
const NEED = 6;
const HOLD_S = 1;
const STEP = 1 / 30;

const FRUIT = [0xe0492f, 0xffb13c, 0x3fbf4a, 0xd83a6e, 0xffe14d, 0x9be15d, 0xff7a2a, 0xc86dd8];

interface Crate { state: 'queued' | 'rolling' | 'stopped' | 'lost'; x: number; y: number; z: number; vx: number; vy: number; vz: number; travel: number; rot: number; spin: number; }

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(0.55, 0.55, 0.55);

export class CrownNorthCartTip implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private cartGroup = new THREE.Group();
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 });
  private crates!: ReturnType<typeof inst.batch>;
  private ring!: ReturnType<typeof inst.add>;
  private ped: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 75;
  private elapsed = 0;
  private stopped = 0;
  private lost = 0;
  private nextAuto = 300;
  private simAcc = 0;
  private sinceLaunch = 99;
  private cratesArr: Crate[] = [];
  private lastVisible: boolean | null = null;
  private lastRingKey = '';

  constructor(private game: Game) {
    (game as any).crownNorthCartTip = this;
    this.group.name = 'crown-north-cart-tip';
    this.liveGroup.name = 'crown-north-cart-tip-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.buildCart();
    this.liveGroup.add(this.cartGroup);
    this.crates = inst.batch(prop('crateUnit'), N_CRATES, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55) });
    for (let i = 0; i < N_CRATES; i++) {
      this.crates.setColorAt(i, new THREE.Color(FRUIT[i]));
      this.cratesArr.push({ state: 'queued', x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, travel: 0, rot: 0, spin: 0 });
    }
    this.poseCrates();
    props.add(this.group, 'neon', { x: CX - 3.4, y: 3.0, z: CART_Z - 0.5, rotY: Math.PI, text: 'CART', color: 0xffd23f });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.spawnPed();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-tip'); });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Tip called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    this.active = true;
    this.left = 60 + Math.random() * 30;
    this.elapsed = 0; this.stopped = 0; this.lost = 0;
    this.simAcc = 0; this.sinceLaunch = 99;
    for (const c of this.cratesArr) { c.state = 'queued'; c.travel = 0; c.vx = 0; c.vy = 0; c.vz = 0; c.rot = 0; c.spin = 0; }
    this.poseCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-north-cart-tip', text: `Stop ${NEED} crates before the kerb` });
    this.game.hud.toast('CART TIPPING!', `Stop ${NEED} crates at the kerb - ${Math.ceil(this.left)} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    const cz = CART_Z;
    // Foot, bed and rails - wood with a teal paint trim.
    put(new THREE.BoxGeometry(2.2, 0.14, 1.4), 0x6b4a2a, CX, 0.42, cz);
    put(new THREE.BoxGeometry(2.2, 0.22, 1.4), 0x8a5a3a, CX, 0.58, cz);
    put(new THREE.BoxGeometry(2.2, 0.16, 0.08), 0x2f8f8f, CX, 0.82, cz - 0.66);
    put(new THREE.BoxGeometry(2.2, 0.16, 0.08), 0x2f8f8f, CX, 0.82, cz + 0.66);
    put(new THREE.BoxGeometry(0.08, 0.16, 1.4), 0x2f8f8f, CX - 1.06, 0.82, cz);
    put(new THREE.BoxGeometry(0.08, 0.16, 1.4), 0x2f8f8f, CX + 1.06, 0.82, cz);
    // Four spoked wheels.
    for (const wx of [-0.85, 0.85]) for (const wz of [-0.5, 0.5]) {
      put(new THREE.CylinderGeometry(0.36, 0.36, 0.12, 12), 0x3a3f44, CX + wx, 0.36, cz + wz, Math.PI / 2);
      put(new THREE.CylinderGeometry(0.08, 0.08, 0.16, 8), 0xd4a017, CX + wx, 0.36, cz + wz, Math.PI / 2);
    }
    // Handles toward the vendor, canopy posts and a striped awning over the fruit.
    put(new THREE.BoxGeometry(0.08, 0.08, 0.9), 0x2f8f8f, CX - 0.8, 0.95, cz + 1.1, 0.35);
    put(new THREE.BoxGeometry(0.08, 0.08, 0.9), 0x2f8f8f, CX + 0.8, 0.95, cz + 1.1, 0.35);
    for (const px of [-0.95, 0.95]) for (const pz of [-0.55, 0.55]) put(new THREE.BoxGeometry(0.09, 1.7, 0.09), 0x6b4a2a, CX + px, 1.8, cz + pz);
    for (let i = 0; i < 5; i++) put(new THREE.BoxGeometry(0.46, 0.06, 1.3), i % 2 ? 0xffffff : 0xe0492f, CX - 0.95 + i * 0.48, 2.68, cz);
    // A couple of melons sitting on the bed beside the crate stack.
    put(new THREE.SphereGeometry(0.16, 10, 8), 0x3fbf4a, CX - 0.75, 0.85, cz - 0.35);
    put(new THREE.SphereGeometry(0.16, 10, 8), 0x3fbf4a, CX + 0.78, 0.85, cz + 0.4);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    const mesh = new THREE.Mesh(merged, this.hullMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.cartGroup.add(mesh);
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.47));
      m.object.position.set(CX + 1.7, 0, CZ - 1.2);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private stackPos(i: number, out: { x: number; y: number; z: number }) {
    const layer = Math.floor(i / 4), slot = i % 4;
    out.x = CX - 0.34 + (slot % 2) * 0.68;
    out.z = CART_Z - 0.34 + Math.floor(slot / 2) * 0.68;
    out.y = 0.98 + layer * 0.56;
  }

  private poseCrates() {
    const p = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < N_CRATES; i++) {
      const c = this.cratesArr[i];
      if (c.state === 'queued') this.stackPos(i, p);
      else { p.x = c.x; p.y = c.y; p.z = c.z; }
      if (c.state === 'lost') { this.crates.handles[i].setVisible(false); continue; }
      this.crates.handles[i].setVisible(true);
      _e.set(0, c.rot, 0); _q.setFromEuler(_e);
      _v.set(p.x, p.y, p.z);
      _m.compose(_v, _q, _s);
      this.crates.setMatrixAt(i, _m);
    }
  }

  private launchNext() {
    for (let i = 0; i < N_CRATES; i++) {
      const c = this.cratesArr[i];
      if (c.state !== 'queued') continue;
      const p = { x: 0, y: 0, z: 0 };
      this.stackPos(i, p);
      c.state = 'rolling'; c.x = p.x; c.y = p.y; c.z = p.z - 0.15;
      c.vx = (i % 2 ? 0.16 : -0.16) + (Math.random() - 0.5) * 0.1;
      c.vy = 1.5; c.vz = -(1.35 + i * 0.08);
      c.travel = 0; c.spin = (Math.random() - 0.5) * 1.6;
      this.sinceLaunch = 0;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.4, position: new THREE.Vector3(c.x, 1, c.z) });
      return;
    }
  }

  private stepSim() {
    this.sinceLaunch += STEP;
    let rolling: Crate | null = null;
    for (const c of this.cratesArr) if (c.state === 'rolling') { rolling = c; break; }
    if (!rolling && this.sinceLaunch > 0.6) this.launchNext();
    else if (rolling && (this.sinceLaunch > 2.3 || rolling.travel > 1.8)) this.launchNext();
    for (const c of this.cratesArr) {
      if (c.state !== 'rolling') continue;
      c.vy -= 9.8 * STEP;
      c.x += c.vx * STEP; c.y += c.vy * STEP; c.z += c.vz * STEP;
      c.vz *= 1 - 0.12 * STEP;
      if (c.y < 0.28) { c.y = 0.28; c.vy = 0; }
      c.travel += Math.abs(c.vz) * STEP;
      c.rot += c.spin * STEP;
      if (c.z <= LOST_Z) {
        c.state = 'lost'; this.lost++;
        this.left = Math.max(0, this.left - 10);
        this.game.hud.toast('PAST THE KERB!', `Crate ${this.lost} lost -10 s`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(c.x, 1, c.z) });
      }
    }
    this.poseCrates();
  }

  private stopCrate(c: Crate) {
    if (!this.active || c.state !== 'rolling') return;
    c.state = 'stopped'; c.vx = 0; c.vy = 0; c.vz = 0;
    this.stopped++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'cart tip crate stopped' });
    this.game.hud.toast(`CRATE STOPPED ${this.stopped}/${NEED}`, `+${PAY.petty} dollars - held at the kerb`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(c.x, 1, c.z) });
    this.poseCrates();
    if (this.stopped >= NEED) this.end(true, `${NEED} crates held - the row cheered`);
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.liveGroup.visible = false;
    this.cartGroup.rotation.x = 0;
    this.nextAuto = this.game.time + 300;
    for (const c of this.cratesArr) { c.state = 'queued'; c.vx = 0; c.vy = 0; c.vz = 0; c.rot = 0; }
    this.poseCrates();
    this.lastRingKey = 'rest'; this.ring.set(CX, 0.06, CZ, 3);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'cart tip six stopped' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-north-cart-tip', text: `${NEED} crates stopped` });
      this.game.hud.toast('TIP SAVED!', `${why} - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-north-cart-tip', text: why });
      this.game.hud.toast('TIP OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const distSq = dx * dx + dz * dz;
    if (!this.active && distSq < NEAR * NEAR && this.game.time >= this.nextAuto) this.start();
    if (distSq > NEAR * NEAR) {
      if (this.lastVisible !== false) { this.lastVisible = false; this.group.visible = false; }
      return;
    }
    if (this.lastVisible !== true) { this.lastVisible = true; this.group.visible = true; }
    this.liveGroup.visible = this.active;
    const d = Math.min(dt, 0.05);
    if (this.active) {
      this.left -= d; this.elapsed += d;
      this.simAcc += d;
      while (this.simAcc >= STEP) { this.simAcc -= STEP; this.stepSim(); }
      const lean = Math.min(1, this.elapsed / 1.5) * -0.055;
      if (Math.abs(this.cartGroup.rotation.x - lean) > 1e-4) this.cartGroup.rotation.x = lean;
      if (this.left <= 0) { this.end(false, 'The tip window closed'); return; }
      if (this.cratesArr.every((c) => c.state === 'stopped' || c.state === 'lost')) {
        this.end(this.stopped >= NEED, `${this.stopped} stopped, ${this.lost} lost`); return;
      }
    } else if (Math.abs(this.cartGroup.rotation.x) > 1e-4) {
      this.cartGroup.rotation.x = 0;
    }
    if (this.active && distSq < 120 * 120) this.ped?.update(dt);
    const p = this.game.player.position;
    const nearCart = !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 7;
    if (!this.active) {
      if (nearCart) {
        (this.game as any).interact?.offer({
          id: 'crown-north-cart-tip-start', x: CX, y: 1.2, z: CZ, r: 6, priority: 4,
          label: `Tip the cart - stop ${NEED} crates for ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud('CART TIP - tap the prompt to tip the cart');
      } else this.setHud('');
      if (this.lastRingKey !== 'rest') { this.lastRingKey = 'rest'; this.ring.set(CX, 0.06, CZ, 3); }
      return;
    }
    this.game.frameBlips.push(this.blip);
    // One offer: the nearest rolling crate to the player, hold 1 s to stop it.
    let target: Crate | null = null, best = 49;
    for (const c of this.cratesArr) {
      if (c.state !== 'rolling') continue;
      const dd = (p.x - c.x) ** 2 + (p.z - c.z) ** 2;
      if (dd < best) { best = dd; target = c; }
    }
    if (target && !this.game.player.vehicle && !this.game.dead && (nearCart || best < 36)) {
      (this.game as any).interact?.offer({
        id: 'crown-north-cart-tip-stop', x: target.x, y: 1, z: target.z, r: 3.5, priority: 5, hold: HOLD_S,
        label: `Hold to stop the crate - ${this.stopped + 1}/${NEED}, +${PAY.petty} dollars`,
        act: () => this.stopCrate(target!),
      });
    }
    if (target) {
      const key = 'crate';
      if (this.lastRingKey !== key) this.lastRingKey = key;
      this.ring.set(target.x, 0.06, target.z, 1.3);
    } else if (this.lastRingKey !== 'rest') {
      this.lastRingKey = 'rest'; this.ring.set(CX, 0.06, CZ, 3);
    }
    this.setHud(`CART TIP ${this.stopped}/${NEED} stopped, ${this.lost} lost - ${Math.ceil(this.left)}s`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, stopped: this.stopped, lost: this.lost, left: Math.ceil(this.left) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.ped) { this.liveGroup.remove(this.ped.object); this.ped = null; }
    this.crates?.dispose();
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.hullMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).crownNorthCartTip;
  }
}
