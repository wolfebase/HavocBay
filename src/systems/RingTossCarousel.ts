/**
 * S2663 - Ring-Toss Carousel: the rings remember the last throw.
 * Park at (288, 352) (S3021: moved off the z=82 road and the basketball
 * court). Eight bottles stand on a wheel under a striped neon canopy. The
 * wheel only turns on a throw: every throw steps it one stop (30 degrees),
 * so the bottle at the west (player) side keeps changing. Ring 4 different
 * bottles in 90 seconds for PAY.job. A ring that lands lights its bottle and
 * leaves a ring on it until the next run; a miss costs 5 seconds. The wheel
 * remembers where it stopped between visits.
 * An old fairground carousel turns inside the bottle circle: ten jumping horses round a mirror drum, striped tent roof
 * (CarouselModel.ts). Show spot (308, 2.2, 337) looking at (302, 2.8, 352).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { carouselBase, carouselRoof, carouselTurning, horseBody, horseTack } from '../world/CarouselModel';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 288, CZ = 357.5;       // toss stall, between the bike barn (z up to 354) and the wakeboard hut (z from 363)
const CAR_X = 302, CAR_Z = 352;   // wheel centre
const RADIUS = 5.2;               // bottle circle
const BOTTLES = 8;                // 45 degrees apart
const STEP = Math.PI / 6;         // 30 degrees per throw
const GOAL = 4;                   // distinct bottles to ring
const NEAR = 120;
const RUN_SECONDS = 90;
const HIT_WINDOW = 0.18;          // rad: a bottle must be near the west point
const IDEAL = -Math.PI / 2;       // west: nearest the player at the stall
const BARK_LINES = [
  'Four bottles, one prize car - step up!',
  'Watch the wheel, not the bottle!',
  'Every throw turns it. Aim at the next one!',
  'That last ring still glows. Keep going!',
  'Prize car behind my stall. Ring four and it is yours - well, the money is.',
];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();
const _e = new THREE.Euler();
const DECK = 0.5, POLE = 4.45, HORSES = 10, RIDE = 3.4; // platform top, pole height, horses and their circle

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  return tint(g.toNonIndexed(), hex);
}

export class RingTossCarousel implements System {
  static anchor = { x: 299, z: 352, r: 60 };
  static spot = [308, 2.2, 337, 302, 2.8, 352];
  private group = new THREE.Group();
  private spin = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private rot = 0;
  private spinFrom = 0; private spinTo = 0; private spinT = 1; private spinning = false;
  private hits = 0;
  private timeLeft = 0;
  private cool = 0;
  private flight = -1;
  private flightHit = false;
  private flightPeg = -1;
  private fx = 0; private fy = 0; private fz = 0; private tx = 0; private ty = 0; private tz = 0;
  private ringed: boolean[] = new Array(BOTTLES).fill(false);
  private lastHit = -1;
  private barkT = 4;
  private barkIdx = 0;
  private peds: CharacterModel[] = [];
  private vendor: CharacterModel | null = null;
  private prizeCar: Vehicle | null = null;
  private pegRings: InstBatch | null = null;
  private bulbs: InstBatch | null = null;
  private flightRing: InstHandle | null = null;
  private stallRing: InstHandle | null = null;
  private targetOrb: InstHandle | null = null;
  private staticGeo: THREE.BufferGeometry | null = null;
  private wheelGeo: THREE.BufferGeometry | null = null;
  private showGeos: THREE.BufferGeometry[] = [];
  private ride = new THREE.Group();
  private horses: THREE.InstancedMesh[] = [];
  private turn = 0; private pace = 0.42;
  private showBulbs: InstBatch | null = null;
  private myTex: THREE.Texture[] = [];
  private myMats: THREE.Material[] = [];
  private signGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private _near = false;

  constructor(private game: Game) {
    (game as any).ringTossCarousel = this;
    this.group.name = 'ring-toss-carousel';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.loadRot();
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private loadRot() {
    try { const v = Number(localStorage.getItem('havocbay-ringtoss-rot')); if (Number.isFinite(v)) this.rot = ((v % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2); } catch { /* first run */ }
  }
  private saveRot() {
    try { localStorage.setItem('havocbay-ringtoss-rot', String(Math.round(this.rot * 1000) / 1000)); } catch { /* private mode */ }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 14 && h < 22;
  }

  private makeSign(text: string, colorHex: number, neon: boolean): THREE.Material {
    const W = 512, H = neon ? 160 : 256;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const c = cv.getContext('2d')!, lines = text.toUpperCase().split('\n').slice(0, 3);
    const css = (k = 1) => `rgb(${Math.min(255, Math.round(((colorHex >> 16) & 255) * k))},${Math.min(255, Math.round(((colorHex >> 8) & 255) * k))},${Math.min(255, Math.round((colorHex & 255) * k))})`;
    if (neon) { c.fillStyle = '#0a0b10'; c.fillRect(0, 0, W, H); }
    else { const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#fbf3df'); g.addColorStop(1, '#eddcb8'); c.fillStyle = g; c.fillRect(0, 0, W, H); c.strokeStyle = css(0.8); c.lineWidth = 6; c.strokeRect(10, 10, W - 20, H - 20); }
    let size = Math.min(H * 0.72 / lines.length, 190);
    const font = () => { c.font = `700 ${size}px "Bebas Neue", Rajdhani, "Arial Narrow", sans-serif`; };
    for (font(); size > 14 && Math.max(...lines.map((l) => c.measureText(l).width)) > W - 52; font()) size -= 3;
    c.textAlign = 'center'; c.textBaseline = 'middle';
    lines.forEach((l, i) => {
      const y = H / 2 + (i - (lines.length - 1) / 2) * size * 1.04 + size * 0.06;
      if (neon) { c.lineJoin = 'round'; c.shadowColor = css(1); c.shadowBlur = 16; c.strokeStyle = css(0.9); c.lineWidth = Math.max(5, size * 0.055); c.strokeText(l, W / 2, y); c.shadowBlur = 0; c.strokeStyle = '#ffeef6'; c.lineWidth = Math.max(1.6, size * 0.016); c.strokeText(l, W / 2, y); }
      else { c.fillStyle = css(0.55); c.fillText(l, W / 2, y); }
    });
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    this.myTex.push(t);
    const m = neon ? mats.uniqueBasic({ map: t }) : mats.unique({ map: t, roughness: 0.6 });
    this.myMats.push(m);
    return m;
  }

  private build() {
    // One merged static mesh: stall, tent, lamps, sign boards, crates,
    // platform, pole and striped canopy (vertex colours). Cones are a real prop below.
    const parts: THREE.BufferGeometry[] = [];
    const addPart = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = part(geo, hex);
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z); parts.push(g);
    };
    // Stall at CX,CZ, front +z
    addPart(new THREE.BoxGeometry(3.5, 1.0, 1.2), 0x6b4a2e, CX, 0.5, CZ + 0.3);
    addPart(new THREE.BoxGeometry(3.7, 0.08, 1.4), 0xf3e5c0, CX, 1.04, CZ + 0.3);
    addPart(new THREE.BoxGeometry(3.5, 1.8, 0.08), 0x8a6a40, CX, 1.9, CZ - 0.9);
    addPart(new THREE.BoxGeometry(3.8, 0.12, 2.4), 0xc8322c, CX, 3.05, CZ);
    addPart(new THREE.BoxGeometry(3.9, 0.1, 0.15), 0xffd23f, CX, 3.05, CZ + 1.25);
    addPart(new THREE.BoxGeometry(1.8, 0.8, 0.08), 0xffd23f, CX, 2.3, CZ + 1.0);
    for (const sx of [-1.6, 1.6]) for (const sz of [-0.9, 1.0]) addPart(new THREE.BoxGeometry(0.12, 3.0, 0.12), 0x5a4028, CX + sx, 1.5, CZ + sz);
    // Tent at CX-5.5, CZ
    const TX = CX - 5.5;
    addPart(new THREE.BoxGeometry(4.2, 0.06, 4.2), 0x8a6a40, TX, 0.03, CZ);
    addPart(new THREE.ConeGeometry(3.0, 2.0, 4), 0xc8322c, TX, 4.9, CZ, 0, Math.PI / 4);
    addPart(new THREE.CylinderGeometry(0.09, 0.09, 0.5, 8), 0xffd23f, TX, 5.95, CZ);
    for (const sx of [-1.9, 1.9]) for (const sz of [-1.9, 1.9]) addPart(new THREE.BoxGeometry(0.12, 3.9, 0.12), 0x5a4028, TX + sx, 1.95, CZ + sz);
    // Lamps
    for (const [lx, lz] of [[CX + 2, CZ + 4.5], [CAR_X + 8.5, CAR_Z - 2]] as const) {
      addPart(new THREE.CylinderGeometry(0.07, 0.07, 3.8, 8), 0x2e3136, lx, 1.9, lz);
      addPart(new THREE.BoxGeometry(0.55, 0.15, 0.35), 0x2e3136, lx, 3.85, lz);
      addPart(new THREE.BoxGeometry(0.42, 0.08, 0.24), 0xfff2b0, lx, 3.76, lz);
    }
    // Neon backing + prize sign backing (text planes added after the mesh)
    addPart(new THREE.BoxGeometry(3.2, 1.2, 0.08), 0x111318, CX, 4.2, CZ - 1.6);
    addPart(new THREE.BoxGeometry(2.5, 2.6, 0.1), 0xf3e5c0, CX - 3.4, 1.3, CZ + 4.2, 0, 0.35);
    addPart(new THREE.BoxGeometry(0.14, 0.9, 0.14), 0x5a4028, CX - 3.4, 0.45, CZ + 4.2, 0, 0.35);
    // Crates
    addPart(new THREE.BoxGeometry(0.9, 0.9, 0.9), 0x8a6a40, CX - 3.2, 0.45, CZ + 3.4, 0, 0.3);
    addPart(new THREE.BoxGeometry(0.8, 0.8, 0.8), 0x6b4a2e, CX - 2.3, 0.4, CZ + 3.6, 0, -0.2);
    addPart(new THREE.BoxGeometry(0.7, 0.7, 0.7), 0xa8834f, CX - 3.1, 1.25, CZ + 3.5, 0, 0.5);
    // Cones line: 5 cones 1.5 m apart along x, centred on CAR_X-7.5 (real prop, not merged geometry).
    props.add(this.group, 'cones', { x: CAR_X - 7.5, z: CZ + 6, color: 0xff7722 });
    // platform, and the roof over the horses and the bottles
    for (const [list, y] of [[carouselBase(7.2, DECK), 0], [carouselRoof(8.4, 3), DECK + POLE + 0.05]] as const) for (const g of list) { g.translate(CAR_X, y, CAR_Z); parts.push(g); }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.staticGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Two text planes only: neon TOSS (facing -z) and the prize sign (rotY 0.35, offset along its front).
    const neonGeo = new THREE.PlaneGeometry(3.0, 1.0); this.signGeos.push(neonGeo);
    const neon = new THREE.Mesh(neonGeo, this.makeSign('TOSS', 0xffd23f, true));
    neon.position.set(CX, 4.2, CZ - 1.65); neon.rotation.y = Math.PI; neon.matrixAutoUpdate = false; neon.updateMatrix();
    this.group.add(neon);
    const signGeo = new THREE.PlaneGeometry(2.4, 2.5); this.signGeos.push(signGeo);
    const sign = new THREE.Mesh(signGeo, this.makeSign('4 BOTTLES\nWIN', 0xff3355, false));
    sign.position.set(CX - 3.4 + Math.sin(0.35) * 0.07, 1.3, CZ + 4.2 + Math.cos(0.35) * 0.07);
    sign.rotation.y = 0.35; sign.matrixAutoUpdate = false; sign.updateMatrix();
    this.group.add(sign);

    // One merged rotating mesh: rim, spokes, hub and 8 distinct bottles.
    const wheel: THREE.BufferGeometry[] = [];
    const rimT = new THREE.TorusGeometry(RADIUS, 0.12, 8, 36); rimT.rotateX(Math.PI / 2); rimT.translate(0, 0.55, 0);
    wheel.push(part(rimT, 0xffd23f));
    const glass = [0x2f8f5b, 0x2f6fd8, 0xc8322c, 0xd8a020, 0x35b8a8, 0x8a4ad8, 0x3cdc5a, 0xe88a2a];
    const labels = [0xffd23f, 0xffffff, 0xffd23f, 0xffffff, 0xffd23f, 0xffffff, 0xffd23f, 0xffffff];
    for (let i = 0; i < BOTTLES; i++) {
      const a = i * Math.PI / 4;
      const before = wheel.length;
      const ped = new THREE.BoxGeometry(0.5, 0.55, 0.5); ped.translate(0, 0.28, 0);
      wheel.push(part(ped, 0x6b4a2a));
      const body = new THREE.CylinderGeometry(0.17, 0.19, 0.62, 10); body.translate(0, 0.86, 0);
      wheel.push(part(body, glass[i]));
      const neck = new THREE.CylinderGeometry(0.08, 0.13, 0.3, 8); neck.translate(0, 1.32, 0);
      wheel.push(part(neck, glass[i]));
      const cap = new THREE.CylinderGeometry(0.09, 0.09, 0.12, 8); cap.translate(0, 1.52, 0);
      wheel.push(part(cap, 0xffd23f));
      const label = new THREE.BoxGeometry(0.34, 0.24, 0.03); label.translate(0, 0.9, 0.18);
      wheel.push(part(label, labels[i]));
      for (let k = before; k < wheel.length; k++) {
        wheel[k].rotateY(a);
        wheel[k].translate(Math.sin(a) * RADIUS, 0, Math.cos(a) * RADIUS);
      }
    }
    const wgeo = mergeGeometries(wheel, false);
    wheel.forEach((g) => g.dispose());
    if (wgeo) {
      this.wheelGeo = wgeo;
      const mesh = new THREE.Mesh(wgeo, mats.std({ vertexColors: true, roughness: 0.45 }));
      mesh.castShadow = false;
      mesh.userData.noBatch = true;
      this.spin.add(mesh);
    }
    this.spin.position.set(CAR_X, 0, CAR_Z);
    this.spin.rotation.y = this.rot;
    this.group.add(this.spin);

    this.pegRings = inst.batch('hoop', BOTTLES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45) });
    this.bulbs = inst.batch('orb', BOTTLES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.15, 0.15, 0.15) });
    this.flightRing = inst.add('hoop', { x: CX + 1, y: 1.6, z: CZ, scale: 0.45, color: 0xffd23f, owner: this.group, visible: false });
    this.stallRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.8, color: 0xffd23f, owner: this.group });
    this.targetOrb = inst.add('orb', { x: CAR_X - RADIUS, y: 1.6, z: CAR_Z, scale: 0.3, color: 0x3cdc5a, owner: this.group });
    this.layout(true);
    this.buildShowCarousel();

    // Prize car behind the stall (handbrake on, never driven by this feature).
    try {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      this.prizeCar = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 9, 0.9, CZ + 2.5), Math.PI / 2, 0xffd23f);
      this.prizeCar.input.handbrake = true;
    } catch { this.prizeCar = null; }

    // Barking vendor at the stall, plus a few watchers outside the wheel.
    if (this.game.player) {
      const v = new CharacterModel(MODELS.man);
      v.applyLook(randomLook('worker', false, () => 0.31));
      v.object.position.set(CX - 2.2, 0, CZ + 3.6);
      v.object.rotation.y = Math.PI / 2;
      v.whenReady.then(() => { if (!this.disposed) v.play('idle', 0); }).catch(() => {});
      this.group.add(v.object);
      this.vendor = v;
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + 0.5;
        const px = CAR_X + Math.sin(a) * 10.2, pz = CAR_Z + Math.cos(a) * 10.2;
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.11));
        m.object.position.set(px, 0, pz);
        m.object.rotation.y = Math.atan2(CAR_X - px, CAR_Z - pz);
        m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
        this.group.add(m.object);
        this.peds.push(m);
      }
    }
  }

  /** the horses: the turning deck with drum and poles, and two instanced meshes (wood, tack) that ride up and down on it */
  private buildShowCarousel() {
    const merge = (list: THREE.BufferGeometry[]) => { const g = mergeGeometries(list, false)!; list.forEach((x) => x.dispose()); this.showGeos.push(g); return g; };
    const deck = new THREE.Mesh(merge(carouselTurning(4.5, RIDE, HORSES, POLE)), mats.std({ vertexColors: true, roughness: 0.5 }));
    const body = new THREE.InstancedMesh(merge(horseBody()), mats.std({ vertexColors: true, roughness: 0.42 }), HORSES);
    const tack = new THREE.InstancedMesh(merge(horseTack()), mats.std({ vertexColors: true, roughness: 0.5 }), HORSES);
    const coats = [0xffffff, 0xf0dcc0, 0xc9ccd2, 0xd9a878, 0xfff6e8, 0x8f6b52], cloth = [0xc23a34, 0x2f7f7c, 0x2f5fa8, 0x7a4a9a, 0xd98a2a];
    for (let i = 0; i < HORSES; i++) { body.setColorAt(i, _c.setHex(coats[i % coats.length])); tack.setColorAt(i, _c.setHex(cloth[i % cloth.length])); }
    this.ride.name = 'ring-toss-horses'; this.ride.position.set(CAR_X, DECK, CAR_Z);
    for (const m of [deck, body, tack]) { m.userData.noBatch = true; m.castShadow = m !== tack; m.receiveShadow = true; this.ride.add(m); }
    this.horses = [body, tack]; this.group.add(this.ride); this.gallop(0);
    for (const m of this.horses) m.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.4, 0), 5.5);
    this.showBulbs = inst.batch('orb', 24, { owner: this.group, base: new THREE.Matrix4().makeScale(0.13, 0.13, 0.13) });
    for (let i = 0; i < 24; i++) {
      const a = i * Math.PI / 12;
      _m.makeTranslation(CAR_X + Math.sin(a) * 8.5, DECK + POLE + 0.12, CAR_Z + Math.cos(a) * 8.5);
      this.showBulbs.setMatrixAt(i, _m); this.showBulbs.setColorAt(i, _c.setHex(0xffd890));
    }
  }

  /** turn the ride: full speed in opening hours, a slow glide otherwise */
  private gallop(d: number) {
    this.pace += ((this.open() ? 0.42 : 0.06) - this.pace) * Math.min(1, d * 0.6);
    this.turn = (this.turn + this.pace * d) % (Math.PI * 20); this.ride.rotation.y = this.turn;
    for (let i = 0; i < HORSES; i++) {
      const a = i / HORSES * Math.PI * 2, w = this.turn * 3 + i * 2.2;
      _q.setFromEuler(_e.set(Math.cos(w) * -0.07, a + Math.PI / 2, 0, 'YXZ'));
      _m.compose(_v.set(Math.sin(a) * RIDE, 1.36 + Math.sin(w) * 0.24, Math.cos(a) * RIDE), _q, _s.setScalar(1.25));
      for (const h of this.horses) h.setMatrixAt(i, _m);
    }
    for (const h of this.horses) h.instanceMatrix.needsUpdate = true;
  }

  private layout(force = false) {
    if (!this.pegRings || !this.bulbs) return;
    for (let i = 0; i < BOTTLES; i++) {
      const a = this.rot + i * Math.PI / 4;
      const x = CAR_X + Math.sin(a) * RADIUS, z = CAR_Z + Math.cos(a) * RADIUS;
      _v.set(x, 1.55, z);
      _q.setFromAxisAngle(_up, a + Math.PI / 2);
      _s.set(1, 1, 1);
      _m.compose(_v, _q, _s);
      this.pegRings.setMatrixAt(i, _m);
      this.pegRings.handles[i].setVisible(this.ringed[i]);
      if (force || this.ringed[i]) this.pegRings.setColorAt(i, _c.setHex(this.ringed[i] ? 0x3cdc5a : 0xffd23f));
      _m.makeTranslation(x, 1.7, z);
      this.bulbs.setMatrixAt(i, _m);
      if (force || this.ringed[i]) this.bulbs.setColorAt(i, _c.setHex(this.ringed[i] ? 0x3cdc5a : 0x8a6a40));
    }
  }

  private startSpin() {
    this.spinFrom = this.rot;
    this.spinTo = this.rot + STEP;
    this.spinT = 0;
    this.spinning = true;
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('RING TOSS CLOSED', 'Open 14:00-22:00'); return; }
    if (!this.game.player || this.game.player.vehicle || this.game.dead) return;
    this.active = true;
    this.hits = 0; this.timeLeft = RUN_SECONDS; this.cool = 0; this.flight = -1; this.spinning = false;
    this.ringed.fill(false);
    this.layout(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'ring-toss-carousel', text: 'Ring 4 bottles on the turning wheel' });
    this.game.hud.toast('RING TOSS', 'Toss when a bottle lines up west - every throw turns the wheel 30 degrees');
  }

  private toss() {
    if (!this.active || this.cool > 0 || this.flight >= 0 || this.spinning || !this.game.player) return;
    if (this.game.player.vehicle || this.game.dead) return;
    this.cool = 0.6;
    let best = -1, bestOff = Infinity;
    for (let i = 0; i < BOTTLES; i++) {
      const a = this.rot + i * Math.PI / 4;
      let off = a - IDEAL;
      while (off > Math.PI) off -= Math.PI * 2;
      while (off < -Math.PI) off += Math.PI * 2;
      if (Math.abs(off) < Math.abs(bestOff)) { bestOff = off; best = i; }
    }
    this.flightPeg = best;
    const a = this.rot + best * Math.PI / 4;
    this.fx = CX + 1.2; this.fy = 1.6; this.fz = CZ;
    this.tx = CAR_X + Math.sin(a) * RADIUS; this.ty = 1.55; this.tz = CAR_Z + Math.cos(a) * RADIUS;
    this.flightHit = Math.abs(bestOff) <= HIT_WINDOW && !this.ringed[best];
    this.flight = 0;
    this.flightRing?.setVisible(true);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private resolveToss() {
    const peg = this.flightPeg;
    this.flight = -1;
    this.flightRing?.setVisible(false);
    this.startSpin();
    if (peg < 0) return;
    if (this.flightHit) {
      this.ringed[peg] = true; this.hits++; this.lastHit = peg;
      this.layout(true);
      this.game.hud.toast(`BOTTLE ${this.hits}/${GOAL}`, this.hits >= GOAL ? 'All four lit - wheel remembers it!' : 'Ring on - the wheel spins one stop');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.tx, 2, this.tz) });
      if (this.hits >= GOAL) this.finish(true, 'All 4 bottles ringed');
      return;
    }
    if (this.ringed[peg]) {
      this.game.hud.toast('ALREADY RINGED', 'That bottle already glows - the wheel has moved on');
      return;
    }
    this.timeLeft = Math.max(0, this.timeLeft - 5);
    this.game.hud.toast('BOTTLE MISSED', '-5 seconds - the wheel turned 30 degrees');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_003.ogg', { volume: 0.35, position: new THREE.Vector3(this.tx, 1.5, this.tz) });
    if (this.timeLeft <= 0) this.finish(false, 'Out of time');
  }

  stop() { if (this.active) this.finish(false, 'Stopped'); }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.flight = -1;
    this.flightRing?.setVisible(false);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'ring toss carousel' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ring-toss-carousel' });
      this.game.hud.toast('RING TOSS CHAMPION', `+${PAY.job} dollars - ${why}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ring-toss-carousel' });
      this.game.hud.toast('RING TOSS OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CAR_X, dz = cam.z - CAR_Z;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (near !== this._near) { this._near = near; this.group.visible = near; }
    if (!near) return;
    this.gallop(d);
    if (this.spinning) {
      this.spinT += d / 0.45;
      const t = Math.min(1, this.spinT);
      const ease = 1 - (1 - t) * (1 - t) * (1 - t);
      this.rot = this.spinFrom + (this.spinTo - this.spinFrom) * ease;
      this.spin.rotation.y = this.rot;
      this.layout();
      if (t >= 1) { this.spinning = false; this.layout(true); this.saveRot(); }
    }
    if (this.targetOrb) this.targetOrb.set(CAR_X - RADIUS, 1.6, CAR_Z, 0.3 + 0.12 * Math.sin(this.game.time * 4));
    const camD2 = dx * dx + dz * dz;
    if (camD2 < 120 * 120) {
      for (const p of this.peds) { try { p.update(d); } catch { /* not ready */ } }
      if (this.vendor) { try { this.vendor.update(d); } catch { /* not ready */ } }
    }
    if (this.cool > 0) this.cool -= d;
    if (this.flight >= 0) {
      this.flight += d / 0.38;
      if (this.flight >= 1) this.resolveToss();
      else {
        const t = this.flight;
        this.flightRing?.set(
          this.fx + (this.tx - this.fx) * t,
          this.fy + (this.ty - this.fy) * t + Math.sin(t * Math.PI) * 1.1,
          this.fz + (this.tz - this.fz) * t, 0.45, Math.atan2(this.tx - this.fx, this.tz - this.fz));
      }
    }
    const player = this.game.player;
    if (!player) { if (this.active) this.finish(false, 'Player gone'); return; }
    if (this.active) {
      if (player.vehicle || this.game.dead || !this.open()) { this.finish(false, 'Run abandoned'); return; }
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      this.setHud(`TOSS ${this.hits}/${GOAL} - ${Math.ceil(this.timeLeft)}s left`);
      this.game.frameBlips.push(this.blip);
      const p = player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: 'ring-toss-toss', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
          label: this.flight >= 0 ? 'Ring on the way...' : this.spinning ? 'Wheel turning...' : 'Toss a ring',
          act: () => this.toss(),
        });
      }
    } else {
      this.setHud('');
      if (this.open() && !this.game.dead) {
        const p = player.position;
        if (!player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          this.setHud(`RING TOSS - ring ${GOAL} bottles for ${PAY.job} dollars`);
          this.game.frameBlips.push(this.blip);
          (this.game as any).interact?.offer({
            id: 'ring-toss-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
            label: `Start ring toss - ${GOAL} bottles, ${PAY.job} dollars`,
            act: () => this.start(),
          });
        }
        this.barkT -= d;
        if (this.barkT <= 0) {
          this.barkT = 7;
          this.game.hud.toast('VENDOR', BARK_LINES[this.barkIdx++ % BARK_LINES.length]);
        }
      }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible && this._near,
      hits: this.hits, timeLeft: Math.round(Math.max(0, this.timeLeft)),
      rot: Math.round(this.rot * 100) / 100, spinning: this.spinning,
      lastHit: this.lastHit, open: this.open(), peds: this.peds.length,
      prizeCar: !!this.prizeCar && !this.prizeCar.destroyed,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.pegRings?.dispose(); this.pegRings = null;
    this.bulbs?.dispose(); this.bulbs = null;
    this.showBulbs?.dispose(); this.showBulbs = null;
    this.flightRing?.remove(); this.stallRing?.remove(); this.targetOrb?.remove();
    if (this.prizeCar && !this.prizeCar.destroyed && this.game.player?.vehicle !== this.prizeCar) {
      try { this.game.removeVehicle(this.prizeCar); } catch { /* already gone */ }
    }
    this.prizeCar = null;
    this.game.gfx.scene.remove(this.group);
    this.staticGeo?.dispose(); this.wheelGeo?.dispose(); for (const g of this.showGeos) g.dispose(); for (const h of this.horses) h.dispose(); this.horses = [];
    for (const g of this.signGeos) g.dispose();
    for (const t of this.myTex) t.dispose();
    for (const m of this.myMats) m.dispose();
    this.peds.length = 0; this.vendor = null;
    this.hud?.remove();
    delete (this.game as any).ringTossCarousel;
  }
}
