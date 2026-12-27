import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { charge } from '../core/Wallet';
import { PAY } from './Bank';

const CX = -12, CZ = -376;
const SHELF_X = -12.1;
const TIERS = 3, SLOTS = 9, N = TIERS * SLOTS;
const PLANK_Y = [0.55, 1.15, 1.75];
const ORDER = [2, 1, 0, 2, 1, 0];
const FLOOD_S = 150;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
const COVERS = [0x2f7a4a, 0xc9a227, 0x3d9b4f, 0xd9a441, 0x1f6f43, 0xb8860b, 0x4a9a5a, 0xe0b93a, 0x2a5c38];
const slotZ = (s: number) => CZ - 4.05 + s * 0.9;
const tierY = (t: number) => PLANK_Y[t] + 0.28;

export class CrownBookFlood implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private books: InstBatch | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private water: ReturnType<typeof inst.add> | null = null;
  private lampMat = mats.unique({ color: 0x442200, emissive: 0xffc93c, emissiveIntensity: 1.2, roughness: 0.5 });
  private seller: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private blip = { x: CX, z: CZ, color: '#35a8e8', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private cascades = 0;
  private orderIdx = 0;
  private gutterOn = true;
  private gutterT = 7;
  private wetT = 0;
  private cascading = false;
  private byPlayer = false;
  private st = new Array<number>(N).fill(0);
  private delay = new Array<number>(N).fill(0);
  private fallT = new Array<number>(N).fill(0);
  private shown = new Array<number>(N).fill(-1);

  constructor(private game: Game) {
    (game as any).crownBookFlood = this;
    this.group.name = 'crown-book-flood';
    this.live.name = 'crown-book-flood-live';
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'neon', { x: -12.3, y: 3.4, z: CZ, rotY: Math.PI / 2, text: 'BOOK', color: 0xffc93c });
    props.add(this.group, 'stall', { x: -14.7, z: CZ + 5.6, rotY: Math.PI / 2, text: 'BOOKS', color: 0x2f7a4a });
    props.add(this.group, 'sign', { x: -14.7, z: CZ - 5.6, rotY: Math.PI / 2, text: 'CROWN\nBOOKS', color: 0x2f7a4a });
    props.add(this.group, 'lamp', { x: -13.6, z: CZ + 6.6 });
    props.add(this.group, 'floodlight', { x: -15.1, z: CZ, rotY: Math.PI / 2, color: 0xffc93c });
    props.add(this.group, 'desk', { x: -13.9, z: CZ - 6.6, rotY: Math.PI / 2, text: 'SOAKED' });
    this.buildStall();
    const bulbGeo = new THREE.SphereGeometry(0.14, 10, 8);
    this.myGeos.push(bulbGeo);
    const bulb = new THREE.Mesh(bulbGeo, this.lampMat);
    bulb.position.set(-11.9, 2.42, CZ);
    bulb.castShadow = false;
    this.group.add(bulb);
    this.books = inst.batch('box', N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.55, 0.34) });
    for (let i = 0; i < N; i++) this.placeBook(i);
    this.water = inst.add('disc', { x: -11.35, y: 0.14, z: CZ, scale: 1.4, color: 0x2a7fbf, owner: this.live });
    this.water.setVisible(false);
    this.ring = inst.add('ring', { x: -11.3, y: 0.06, z: CZ, scale: 1.5, color: 0xffc93c, owner: this.group });
    this.ring.setVisible(true);
    this.live.visible = false;
    this.seller = new CharacterModel(MODELS.man);
    this.seller.applyLook(randomLook('worker', false, () => 0.31));
    this.seller.whenReady.then(() => this.seller?.play('idle', 0)).catch(() => {});
    this.seller.object.position.set(-13.4, 0, CZ + 1.5);
    this.seller.object.rotation.y = Math.PI / 2;
    this.group.add(this.seller.object);
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(-7.5, 0.9, CZ + 3.5), 0, 0x2f7a4a);
    this.car.input.handbrake = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildStall() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      const n = g.attributes.position.count;
      const cols = new Float32Array(n * 3); _c.setHex(hex);
      for (let k = 0; k < n; k++) { cols[k * 3] = _c.r; cols[k * 3 + 1] = _c.g; cols[k * 3 + 2] = _c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      parts.push(g);
    };
    box(0.4, 2.6, 9.4, -12.75, 1.3, CZ, 0x9a9a8a);
    box(0.5, 0.35, 9.6, -12.7, 0.18, CZ, 0x6f6f62);
    box(0.55, 0.3, 9.6, -12.7, 2.6, CZ, 0x2f7a4a);
    box(1.1, 0.12, 9.4, -12.2, 2.78, CZ, 0x7a5a2a);
    box(0.45, 0.09, 9.2, -12.2, PLANK_Y[0], CZ, 0x5a4026);
    box(0.45, 0.09, 9.2, -12.2, PLANK_Y[1], CZ, 0x5a4026);
    box(0.45, 0.09, 9.2, -12.2, PLANK_Y[2], CZ, 0x5a4026);
    box(0.18, 0.09, 9.2, -11.95, PLANK_Y[0] + 0.05, CZ, 0xc9a227);
    box(0.18, 0.09, 9.2, -11.95, PLANK_Y[1] + 0.05, CZ, 0xc9a227);
    box(0.18, 0.09, 9.2, -11.95, PLANK_Y[2] + 0.05, CZ, 0xc9a227);
    box(0.4, 0.28, 9.4, -12.55, 1.3, CZ - 4.55, 0x2f7a4a);
    box(0.4, 0.28, 9.4, -12.55, 1.3, CZ + 4.55, 0x2f7a4a);
    box(0.9, 0.16, 9.4, -11.35, 0.08, CZ, 0x8a8a7a);
    box(0.7, 0.06, 9.4, -11.35, 0.18, CZ, 0x2a5c38);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private placeBook(i: number) {
    const t = Math.floor(i / SLOTS), s = i % SLOTS;
    const lean = this.st[i] === 3 ? -1.35 : this.st[i] === 1 ? -0.18 : this.st[i] === 4 ? -1.35 : 0;
    const fall = this.st[i] === 3 ? this.fallT[i] : this.st[i] === 4 ? 1 : 0;
    _e.set(0, s % 2 ? 0.06 : -0.05, lean * (this.st[i] === 3 ? fall : 1));
    _q.setFromEuler(_e);
    _v.set(SHELF_X + 0.38 * fall * fall, tierY(t) - 0.1 * fall, slotZ(s));
    _m.compose(_v, _q, _s);
    this.books?.setMatrixAt(i, _m);
    if (this.st[i] === 1) _c.setHex(COVERS[s]).multiplyScalar(0.45);
    else if (this.st[i] === 3 || this.st[i] === 4) _c.setHex(COVERS[s]).multiplyScalar(0.6);
    else _c.setHex(COVERS[s]);
    this.books?.setColorAt(i, _c);
    this.shown[i] = this.st[i];
  }

  private refreshBook(i: number) {
    const key = this.st[i] * 10 + (this.st[i] === 3 ? 1 : 0);
    if (this.shown[i] === key) return;
    this.shown[i] = key;
    this.placeBook(i);
  }

  private resetTier(t: number) {
    for (let s = 0; s < SLOTS; s++) {
      const i = t * SLOTS + s;
      this.st[i] = 0; this.delay[i] = 0; this.fallT[i] = 0;
      this.shown[i] = -1;
      this.placeBook(i);
    }
  }

  private resetAll() {
    for (let t = 0; t < TIERS; t++) this.resetTier(t);
  }

  private activateTier() {
    this.cascading = false;
    this.wetT = 0;
    const t = ORDER[this.orderIdx];
    this.resetTier(t);
    this.st[t * SLOTS] = 1;
    this.shown[t * SLOTS] = -1;
    this.placeBook(t * SLOTS);
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'shelf cascade flood')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the flood`);
      return;
    }
    this.active = true;
    this.timeLeft = FLOOD_S;
    this.cascades = 0;
    this.orderIdx = 0;
    this.gutterOn = true;
    this.gutterT = 7;
    this.resetAll();
    this.activateTier();
    this.live.visible = true;
    this.water?.setVisible(true);
    this.game.hud.toast('SHELF CASCADE', 'Tip the top wet book - the shelf does the rest');
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-book-flood', text: 'Shelf cascade - 6 tiers in 150s' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: _v.set(CX, 1, CZ) });
  }

  stop(pass: boolean) {
    if (!this.active) return;
    this.active = false;
    this.live.visible = false;
    this.water?.setVisible(false);
    this.resetAll();
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'crown-book-flood' });
    this.game.hud.toast(pass ? 'SHELF CASCADE DONE' : 'FLOOD OVER', pass ? `${this.cascades} cascades banked` : `${this.cascades} cascades this flood`);
  }

  private tipActive() {
    if (!this.active || this.cascading) return;
    const t = ORDER[this.orderIdx];
    const head = t * SLOTS;
    if (!this.gutterOn || this.st[head] !== 1) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('DRY TIP', 'The gutter is dry - 10s gone');
      return;
    }
    this.byPlayer = true;
    this.cascading = true;
    for (let s = 0; s < SLOTS; s++) {
      const i = t * SLOTS + s;
      this.st[i] = 2;
      this.delay[i] = s * 0.18;
      this.fallT[i] = 0;
      this.shown[i] = -1;
    }
  }

  private completeCascade() {
    this.cascades++;
    this.game.wanted.addHeat(18);
    if (this.byPlayer) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'shelf cascade' });
      this.game.hud.toast(`CASCADE ${this.cascades}/6`, `+${PAY.petty} dollars - soaked street, heat rising`);
    } else {
      this.game.hud.toast(`CASCADE ${this.cascades}/6`, 'It tipped itself - tip the next one for cash');
    }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: _v.set(SHELF_X, 1, CZ) });
    if (this.cascades >= 6) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six shelf cascades' });
      this.game.hud.toast('SIX CASCADES', `+${PAY.job} dollars bonus`);
      this.stop(true);
      return;
    }
    this.orderIdx++;
    this.activateTier();
  }

  private stepCascade(d: number) {
    const t = ORDER[this.orderIdx];
    let done = true;
    for (let s = 0; s < SLOTS; s++) {
      const i = t * SLOTS + s;
      if (this.st[i] === 4) continue;
      done = false;
      if (this.st[i] === 2) {
        this.delay[i] -= d;
        if (this.delay[i] <= 0) { this.st[i] = 3; this.fallT[i] = 0; this.shown[i] = -1; }
      } else if (this.st[i] === 3) {
        this.fallT[i] += d / 0.45;
        if (this.fallT[i] >= 1) { this.fallT[i] = 1; this.st[i] = 4; this.shown[i] = -1; }
        this.refreshBook(i);
      }
    }
    if (done && this.cascading) { this.cascading = false; this.completeCascade(); }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if (this.disposed || (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 300 * 300) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.lampMat.emissiveIntensity = 1.1 + Math.sin(this.game.time * 3) * 0.45;
    if (cam.x - CX < 130 && cam.z - CZ < 130 && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 130 * 130) this.seller?.update(d);
    const p = this.game.player.position;
    const nearPlayer = !this.game.player.vehicle && !this.game.dead && (p.x + 11.3) ** 2 + (p.z - CZ) ** 2 < 49;
    if (!this.active) {
      this.setHud('');
      if (nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'crown-book-flood', x: -11.3, y: 1, z: CZ, r: 6, priority: 5,
          label: `Start Shelf Cascade - ${PAY.petty} dollars, 150s, 6 cascades pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }
    this.gutterT -= d;
    if (this.gutterT <= 0) {
      this.gutterOn = !this.gutterOn;
      this.gutterT = this.gutterOn ? 7 : 3;
      this.water?.setVisible(this.gutterOn);
    }
    const t = ORDER[this.orderIdx];
    const head = t * SLOTS;
    if (!this.cascading && this.st[head] === 1) {
      this.wetT += d;
      if (this.wetT > 14) { this.byPlayer = false; this.cascading = true; for (let s = 0; s < SLOTS; s++) { const i = t * SLOTS + s; this.st[i] = 2; this.delay[i] = s * 0.18; this.fallT[i] = 0; this.shown[i] = -1; } }
    }
    if (this.cascading) this.stepCascade(d);
    if (nearPlayer) {
      const z = slotZ(0);
      (this.game as any).interact?.offer({
        id: 'crown-book-flood-tip', x: -11.3, y: 1, z, r: 6, priority: 6,
        label: this.cascading ? 'Cascade running - watch the shelf' : this.gutterOn && this.st[head] === 1 ? `Tip top book - cascade pays ${PAY.petty} dollars` : 'Tip a dry book - costs 10s',
        act: () => this.tipActive(),
      });
    }
    this.setHud(`SHELF CASCADE ${this.cascades}/6 - ${this.gutterOn ? 'gutter flowing' : 'gutter dry'} - ${Math.ceil(this.timeLeft)}s`);
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, cascades: this.cascades, gutterOn: this.gutterOn, timeLeft: Math.max(0, this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.group.parent?.remove(this.group);
    this.books?.dispose();
    this.ring?.remove();
    this.water?.remove();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    this.setHud('');
    this.hud?.remove();
    delete (this.game as any).crownBookFlood;
  }
}
