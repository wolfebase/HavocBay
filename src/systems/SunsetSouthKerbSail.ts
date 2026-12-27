/**
 * S4130 - Sunset south kerb sail.
 * The flag is the throttle: the sail cart only runs while the kerb wind
 * flag streams. Sail on the stream and wait out the lull. Tap in a lull
 * and the run costs 10 s. 6 clean runs pay PAY.job. Auto-starts every
 * 6 real minutes at 11:00-18:00, lasts 60-90 s. At rest only the SAIL
 * neon and one 3 m ring show at -60, 480 (pavement north of z = 492).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = -60, CZ = 480;
const NEAR = 300;
const RAIL_X0 = CX - 10, RAIL_X1 = CX + 10, RAIL_Z = CZ + 1;
const GOAL = 6;
const PENALTY_S = 10;
const AUTO_EVERY_S = 360;
const SAND = 0xe8c98a, CORAL = 0xff6b4a, TURQ = 0x2fe8d8;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SunsetSouthKerbSail implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: TURQ, owner: this.group });
  private blip = { x: CX, z: CZ, color: '#2fe8d8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private sailor: CharacterModel;
  private cart: Vehicle | null = null;
  private frontGeo: THREE.BufferGeometry | null = null;
  private sailGeo: THREE.BufferGeometry | null = null;
  private flagGeo: THREE.BufferGeometry | null = null;
  private windMat = mats.unique({ color: 0x332211, emissive: TURQ, emissiveIntensity: 1.6 });
  private sailMat = mats.unique({ color: CORAL, roughness: 0.9, side: THREE.DoubleSide });
  private sailPivot = new THREE.Group();
  private flagPivot = new THREE.Group();
  private live = false;
  private startAt = 0;
  private dur = 75;
  private runs = 0;
  private nextAuto = -1e9;
  private flagAcc = 0;
  private streaming = true;
  private wind = 0.8;
  private sailAngle = -0.12;
  private cartX = RAIL_X0;
  private cartDir = 1;
  private cartGoing = false;
  private cartCd = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).sunsetSouthKerbSail = this;
    this.group.name = 'sunset-south-kerb-sail';
    this.liveGroup.name = 'sunset-south-kerb-sail-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 5.8, text: 'SAIL', color: TURQ });
    this.buildFront();
    props.add(this.liveGroup, 'lamp', { x: CX - 5, z: CZ - 2, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: CX + 5, z: CZ - 2, rotY: Math.PI, color: CORAL });
    props.add(this.liveGroup, 'stall', { x: CX + 1, z: CZ - 4.4, text: 'SAIL CART', color: TURQ });
    this.sailor = new CharacterModel(MODELS.man);
    try { this.sailor.applyLook(randomLook('beach', true, () => 0.37)); } catch { /* queued */ }
    this.sailor.object.position.set(CX - 2, 0, CZ - 1);
    this.sailor.object.rotation.y = Math.PI / 2;
    this.sailor.whenReady.then(() => { if (!this.disposed) { try { this.sailor.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
    this.liveGroup.add(this.sailor.object);
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8f4ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less */ }
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => { g.translate(x, y, z); parts.push(tint(g, hex)); };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => add(new THREE.BoxGeometry(w, h, d).toNonIndexed(), x, y, z, hex);
    // Cart rail on the pavement (z = CZ + 1, road edge is CZ + 3).
    box(22, 0.16, 0.16, CX, 0.14, RAIL_Z - 0.55, 0x445060);
    box(22, 0.16, 0.16, CX, 0.14, RAIL_Z + 0.55, 0x445060);
    for (let i = 0; i < 11; i++) box(0.35, 0.1, 1.6, RAIL_X0 + i * 2, 0.05, RAIL_Z, 0x8a5a3a);
    // Mast and crossbar at the west end of the rail.
    box(0.4, 5, 0.4, RAIL_X0, 2.5, CZ - 3.2, 0x8a5a3a);
    box(0.35, 0.35, 3.4, RAIL_X0, 4.9, CZ - 2.2, 0x6b4226);
    box(0.9, 0.35, 0.9, RAIL_X0, 0.18, CZ - 3.2, SAND);
    // Head board in sand, coral and turquoise.
    box(8, 1.1, 0.3, CX, 1.5, CZ - 5.4, SAND);
    box(8.3, 0.18, 0.34, CX, 2.12, CZ - 5.4, CORAL);
    box(8.3, 0.18, 0.34, CX, 0.88, CZ - 5.4, TURQ);
    box(0.4, 1.1, 0.3, CX - 3.8, 1.5, CZ - 5.4, CORAL);
    box(0.4, 1.1, 0.3, CX + 3.8, 1.5, CZ - 5.4, TURQ);
    // Wind lamp pole (the emissive globe itself uses the unique windMat).
    box(0.14, 0.14, 0.14, CX + 5, 2.9, CZ - 2, 0x445060);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.frontGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    const globe = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), this.windMat);
    globe.position.set(CX + 5, 3.1, CZ - 2);
    globe.castShadow = false;
    this.liveGroup.add(globe);
    // Sail: one plane pivoting on the mast, streams east on wind, droops in a lull.
    this.sailGeo = new THREE.PlaneGeometry(3.6, 2.2);
    this.sailGeo.translate(1.8, 0, 0);
    const sail = new THREE.Mesh(this.sailGeo, this.sailMat);
    sail.castShadow = false;
    this.sailPivot.position.set(RAIL_X0, 3.6, CZ - 3.2);
    this.sailPivot.add(sail);
    this.liveGroup.add(this.sailPivot);
    // Wind flag on its own pivot at the mast top.
    this.flagGeo = new THREE.PlaneGeometry(1.3, 0.7);
    this.flagGeo.translate(0.65, 0, 0);
    const flag = new THREE.Mesh(this.flagGeo, this.sailMat);
    flag.castShadow = false;
    this.flagPivot.position.set(RAIL_X0, 4.7, CZ - 3.2);
    this.flagPivot.add(flag);
    this.liveGroup.add(this.flagPivot);
  }

  private spawnCart() {
    this.removeCart();
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback';
      this.cart = this.game.spawnVehicle(kind, new THREE.Vector3(RAIL_X0, 0.9, RAIL_Z), Math.PI / 2, TURQ);
      this.cart.input.handbrake = true; this.cart.input.throttle = 0; this.cart.input.steer = 0;
      this.placeCart();
    } catch { this.cart = null; }
  }

  private placeCart() {
    if (!this.cart || this.cart.destroyed) return;
    try {
      const yaw = this.cartDir > 0 ? Math.PI / 2 : -Math.PI / 2;
      this.cart.body.setTranslation({ x: this.cartX, y: 0.9, z: RAIL_Z }, true);
      this.cart.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      this.cart.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.cart.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* physics busy */ }
    this.cart.input.handbrake = true; this.cart.input.throttle = 0; this.cart.input.steer = 0;
  }

  private removeCart() {
    if (this.cart && !this.cart.destroyed && this.game.player.vehicle !== this.cart) {
      try { this.game.removeVehicle(this.cart); } catch { /* already gone */ }
    }
    this.cart = null;
  }

  start() { if (!this.live && !this.disposed) this.begin(); }
  stop() { if (this.live) this.end(false); }
  busy() { return this.live; }

  private begin() {
    this.live = true;
    this.liveGroup.visible = true;
    this.startAt = this.game.time;
    this.dur = 60 + Math.floor(Math.random() * 31);
    this.runs = 0;
    this.cartX = RAIL_X0; this.cartDir = 1; this.cartGoing = false; this.cartCd = 0;
    this.checkFlag();
    try { this.sailor.play('idle', 0); } catch { /* loading */ }
    this.spawnCart();
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-south-kerb-sail', text: 'Sail the cart only while the flag streams' });
    this.game.hud.toast('SAIL CART', `Flag streams - ${GOAL} clean runs pay ${PAY.job}`);
  }

  private end(won: boolean) {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.cartGoing = false;
    this.removeCart();
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'sunset-south-kerb-sail' });
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset south kerb sail' });
      this.game.hud.toast('SAILED CLEAN', `+${PAY.job} dollars - ${GOAL} runs on the stream`);
    } else if (this.runs > 0) {
      this.game.hud.toast('WIND DIED', `${this.runs} of ${GOAL} clean runs - no pay`);
    }
    this.setHud('');
  }

  private sailAttempt() {
    if (!this.live || this.disposed || this.cartGoing || this.cartCd > 0) return;
    if (!this.streaming) {
      this.startAt -= PENALTY_S;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('LULL!', `${PENALTY_S} seconds off - wait for the flag to stream`);
      return;
    }
    if (this.cartX >= RAIL_X1 - 0.5) this.cartDir = -1;
    else if (this.cartX <= RAIL_X0 + 0.5) this.cartDir = 1;
    this.cartGoing = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.6, position: new THREE.Vector3(this.cartX, 2, RAIL_Z) });
  }

  private checkFlag() {
    const wx = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    const wSpeed = wx ? Math.min(1, Math.hypot(wx.x, wx.z) / 10) : 0.15;
    const gust = 0.5 + 0.5 * Math.sin(this.game.time * 0.45 + 1.3) + 0.12 * Math.sin(this.game.time * 1.7);
    this.wind = Math.max(0, Math.min(1.3, 0.3 + 0.85 * gust + 0.3 * wSpeed));
    this.streaming = this.wind > 0.62;
    this.windMat.emissive.setHex(this.streaming ? TURQ : CORAL);
    this.windMat.emissiveIntensity = this.streaming ? 2.2 : 0.7;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !camFar;
    if (camFar) return;
    const p = this.game.player.position;
    const pDist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const nearPlayer = pDist2 < 49 && !this.game.player.vehicle && !this.game.dead;
    const inter = (this.game as any).interact;
    const offer = (o: Record<string, unknown>) => { if (inter && typeof inter.offer === 'function') inter.offer(o); };
    if (!this.live) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 11 && h < 18 && this.game.time >= this.nextAuto && pDist2 < 2500) {
        this.nextAuto = this.game.time + AUTO_EVERY_S;
        this.begin();
      } else {
        this.setHud('');
        if (nearPlayer) offer({
          id: 'sunset-south-kerb-sail-join', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Join the sail cart - ${GOAL} clean runs pay ${PAY.job}`,
          act: () => this.begin(),
        });
        return;
      }
    }
    const left = this.dur - (this.game.time - this.startAt);
    if (left <= 0) { this.end(false); return; }
    // Flag check 10 Hz, only while live.
    this.flagAcc += dt;
    if (this.flagAcc >= 0.1) { this.flagAcc = 0; this.checkFlag(); }
    const target = this.streaming ? -0.1 : -1.15;
    this.sailAngle += (target - this.sailAngle) * Math.min(1, dt * 5);
    this.sailPivot.rotation.z = this.sailAngle;
    this.flagPivot.rotation.z = this.sailAngle * 1.1;
    if (this.cartCd > 0) this.cartCd -= dt;
    if (this.cartGoing && this.cart) {
      this.cartX += this.cartDir * (3.5 + 4.5 * Math.min(1, this.wind)) * dt;
      const done = this.cartDir > 0 ? this.cartX >= RAIL_X1 : this.cartX <= RAIL_X0;
      if (done) {
        this.cartX = this.cartDir > 0 ? RAIL_X1 : RAIL_X0;
        this.cartGoing = false; this.cartCd = 1.2;
        this.runs++;
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
        this.game.hud.toast(`CLEAN RUN ${this.runs}/${GOAL}`, this.runs >= GOAL ? 'Sailed clean!' : 'On the stream - sail again');
        this.placeCart();
        if (this.runs >= GOAL) { this.end(true); return; }
      } else this.placeCart();
    } else if (this.cart) this.placeCart();
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) {
      try { this.sailor.update(dt); } catch { /* loading */ }
      this.sailor.object.rotation.y = Math.atan2(-(p.x - (CX - 2)), -(p.z - (CZ - 1)));
    }
    if (pDist2 < 625) {
      this.setHud(this.streaming
        ? `FLAG STREAMING - sail! ${this.runs}/${GOAL} - ${Math.ceil(left)}s`
        : `LULL - wait for the flag ${this.runs}/${GOAL} - ${Math.ceil(left)}s`);
    } else this.setHud('');
    this.game.frameBlips.push(this.blip);
    if (nearPlayer) offer({
      id: 'sunset-south-kerb-sail-run', x: CX, y: 1, z: CZ, r: 6, priority: 4,
      label: this.cartGoing ? 'Cart sailing...' : this.streaming ? `Sail the cart - ${this.runs}/${GOAL}` : `Lull - sailing costs ${PENALTY_S}s`,
      act: () => this.sailAttempt(),
    });
  }

  debug() {
    return { active: this.live, visible: this.group.visible, streaming: this.streaming, wind: Math.round(this.wind * 100) / 100, runs: this.runs, left: this.live ? Math.max(0, Math.round(this.dur - (this.game.time - this.startAt))) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.ring.remove();
    this.frontGeo?.dispose();
    this.sailGeo?.dispose();
    this.flagGeo?.dispose();
    this.windMat.dispose();
    this.sailMat.dispose();
    this.removeCart();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).sunsetSouthKerbSail;
  }
}
