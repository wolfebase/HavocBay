/**
 * S18 — "Havoc Heights": a freestanding residential tower at (41,-41) with a walk-in lobby,
 * a working elevator (press E at the call panel: 6 s ride with a floor counter), a furnished
 * penthouse at 27 m (bed = save + skip 8 hours, wardrobe hook, TV, balcony to base-jump from —
 * 27 m is above the parachute START_AGL of 25 m) and a roof deck door. One DressKit mesh +
 * a live elevator car, 3 CharacterModels, 2 lights. Hidden beyond 600 m. debug() for on-air.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook, type Look } from '../entities/CharacterModel';
import { mats } from '../render/Mats';

const CX = 41, CZ = -41;
const W = 14, D = 12, FY = 0.18, LH = 3.4;
const PH_Y = 27, TOP = 30.2; // penthouse floor top / tower roof slab top
const EX = CX - 4.5, EZ = CZ - 3.4; // elevator shaft centre
const EW = 2.2, ED = 2.6;
const WOOD = 0x8a5a34, CREAM = 0xe6ddc8, TEAL = 0x2a7a72, DARK = 0x23252a, GOLD = 0xc9a227;
const RIDE = 6; // seconds

export class RoomApartments implements System {
  private group = new THREE.Group();
  private hint: HTMLDivElement;
  private car = new THREE.Group();
  private lobbyLight = new THREE.PointLight(0xffd9a0, 0, 14, 1.6);
  private phLight = new THREE.PointLight(0xffe2b8, 0, 16, 1.6);
  private lobbyBlocker!: RAPIER.Collider;
  private phBlocker!: RAPIER.Collider;
  private doorPivot = new THREE.Group();
  private doorCol!: RAPIER.Collider;
  private doorOpen = 0;
  private roofPivot = new THREE.Group();
  private roofCol!: RAPIER.Collider;
  private roofOpen = 0;
  private tvMat!: THREE.MeshStandardMaterial;
  private tvCh = 0;
  private people: CharacterModel[] = [];
  private visitor!: CharacterModel;
  private vPos = new THREE.Vector3(CX + 4, FY, CZ + 1);
  private vTo = new THREE.Vector3(CX + 4, FY, CZ + 4);
  private vDir = 1;
  private visible = false;
  private carFloor = 0; // 0 lobby, 1 penthouse
  private riding = false;
  private rideT = 0;
  private fromFloor = 0;
  private rides = 0;
  private sleeps = 0;

  constructor(private game: Game) {
    (game as any).apartments = this;
    this.hint = document.createElement('div');
    this.hint.id = 'apartments-hint';
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.build();
    this.buildPeople();
    this.lobbyLight.position.set(CX, FY + 2.9, CZ + 1);
    this.phLight.position.set(CX + 1, PH_Y + 2.6, CZ + 1);
    this.group.add(this.lobbyLight, this.phLight);
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.visible, visible: this.visible, x: CX, z: CZ,
      carFloor: this.carFloor, riding: this.riding, rideT: +this.rideT.toFixed(2),
      carY: +this.car.position.y.toFixed(2), rides: this.rides, sleeps: this.sleeps,
      doorOpen: +this.doorOpen.toFixed(2), roofOpen: +this.roofOpen.toFixed(2),
      playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    return this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.8));
  }
  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }

  private build() {
    const k = new DressKit(256);
    // ---- tower shaft: glazed ground floor + banded residential tower, roof slab
    k.box(CX, FY, CZ, W + 0.4, 0.14, D + 0.4, 0x8a8a86);
    for (let i = 0; i < 14; i++) for (let j = 0; j < 12; j++) k.box(this.X(-W / 2 + 0.5 + i), FY + 0.14, this.Z(-D / 2 + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0x3c3f45 : 0x4a4e55);
    k.box(CX, FY, this.Z(-D / 2), W, LH, 0.15, 0x9aa4ac); // back wall
    for (const s of [-1, 1]) k.box(this.X(s * W / 2), FY, CZ, 0.15, LH, D, 0x9aa4ac);
    for (const s of [-1, 1]) k.box(this.X(s * 3.6), FY, this.Z(D / 2), 3.4, LH, 0.15, 0x9aa4ac); // front with 2.8 m door gap
    k.box(CX, FY + 2.6, this.Z(D / 2), 2.8, LH - 2.6, 0.15, 0x9aa4ac);
    for (let f = 0; f < 8; f++) { // residential bands above the lobby
      const y = FY + LH + f * 3.3;
      for (const s of [-1, 1]) { k.box(this.X(s * W / 2), y, CZ, 0.12, 3.3, D, f % 2 ? 0x5a5e66 : 0x646a73); k.box(CX, y, this.Z(s * D / 2), W, 3.3, 0.12, f % 2 ? 0x5a5e66 : 0x646a73); }
      for (let i = 0; i < 6; i++) { const x = this.X(-5 + i * 2); k.box(x, y + 1.1, this.Z(D / 2 - 0.06), 1.1, 1.2, 0.03, i % 2 ? 0xffd9a0 : 0x24303a, 0, i % 3 === 0 ? 1.6 : 0); k.box(x, y + 1.1, this.Z(-D / 2 + 0.06), 1.1, 1.2, 0.03, 0x24303a); }
    }
    k.box(CX, TOP - 0.2, CZ, W + 0.5, 0.2, D + 0.5, 0x3a3a40);
    for (const s of [-1, 1]) { k.box(this.X(s * (W / 2 + 0.06)), TOP, CZ, 0.2, 0.5, D + 0.5, DARK); k.box(CX, TOP, this.Z(s * (D / 2 + 0.06)), W + 0.5, 0.5, 0.2, DARK); }
    // neon sign
    const signTex = canvasTex(640, 96, (g) => {
      g.fillStyle = '#0a1018'; g.fillRect(0, 0, 640, 96);
      g.font = 'bold 58px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 18; g.fillStyle = '#fff3c4'; g.fillText('HAVOC HEIGHTS', 320, 50);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(8, 1.2), new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 }));
    sign.position.set(CX, TOP + 0.9, this.Z(D / 2 + 0.15)); this.group.add(sign);
    // lobby interior: reception desk, plants, sofa, elevator shaft + call panel
    k.box(CX + 3.5, FY, this.Z(D / 2 - 0.9), 3.6, 1.05, 0.7, WOOD);
    k.box(CX + 3.5, FY + 1.05, this.Z(D / 2 - 0.9), 3.7, 0.05, 0.75, 0xd8c9a8);
    for (const [u, v] of [[-4.5, 1.5], [5, -2.5], [-2, 4.5]] as [number, number][]) {
      k.prism(this.X(u), FY, this.Z(v), 0.18, 0.7, 0x5a3a22, 6); k.lump(this.X(u), FY + 0.7, this.Z(v), 0.45, 0.5, 0.45, 0x3a7a34, 0, 0);
    }
    k.box(this.X(-2.5), FY, this.Z(-1.5), 2.2, 0.45, 0.85, TEAL); k.box(this.X(-2.5), FY + 0.45, this.Z(-1.5), 2.2, 0.35, 0.85, 0x2f8a80);
    k.box(this.X(1.5), FY, CZ, 0.1, 2.1, 0.1, DARK); k.box(this.X(1.5), FY + 2.1, CZ, 0.5, 0.06, 0.3, GOLD, 0, 1.6); // lobby lamp
    // elevator shaft enclosure (south gap = entrance), full height
    k.box(EX, FY, EZ - ED / 2, EW, TOP, 0.12, 0x9aa4ac);
    for (const s of [-1, 1]) k.box(EX + s * EW / 2, FY, EZ, 0.12, TOP, ED, 0x9aa4ac);
    for (const s of [-1, 1]) k.box(EX + s * 0.85, FY, EZ + ED / 2, 0.7, TOP, 0.12, 0x9aa4ac);
    k.box(EX, FY + 1.4, EZ + ED / 2 + 0.05, 0.4, 0.3, 0.03, 0xffd76a, 0, 1.8); // call panel light
    this.solid(EX, FY, EZ - ED / 2, EW / 2, TOP / 2, 0.07);
    for (const s of [-1, 1]) this.solid(EX + s * EW / 2, FY, EZ, 0.07, TOP / 2, ED / 2);
    for (const s of [-1, 1]) this.solid(EX + s * 0.85, FY, EZ + ED / 2, 0.36, TOP / 2, 0.07);
    this.lobbyBlocker = this.solid(EX, FY, EZ + ED / 2, 0.8, 1.3, 0.06);
    this.phBlocker = this.solid(EX, PH_Y, EZ + ED / 2, 0.8, 1.3, 0.06);
    this.lobbyBlocker.setEnabled(false); // car starts at lobby: entrance open
    // lobby shell colliders + door leaf
    this.solid(CX, FY, this.Z(-D / 2), W / 2, LH / 2, 0.08);
    for (const s of [-1, 1]) this.solid(this.X(s * W / 2), FY, CZ, 0.08, LH / 2, D / 2);
    for (const s of [-1, 1]) this.solid(this.X(s * 3.6), FY, this.Z(D / 2), 1.7, LH / 2, 0.08);
    this.solid(CX, FY + 2.6, this.Z(D / 2), 1.4, (LH - 2.6) / 2, 0.08);
    this.solid(CX + 3.5, FY, this.Z(D / 2 - 0.9), 1.8, 0.53, 0.36);
    const dg = new THREE.BoxGeometry(2.8, 2.58, 0.05).translate(1.4, 1.29, 0);
    this.doorPivot.add(new THREE.Mesh(dg, mats.std({ color: 0xc9a227, roughness: 0.35, metalness: 0.5 })));
    this.doorPivot.position.set(this.X(-1.4), FY, this.Z(D / 2));
    this.group.add(this.doorPivot);
    this.doorCol = this.solid(CX, FY, this.Z(D / 2), 1.4, 1.3, 0.06);
    // ---- penthouse: floor slab, walls, roof deck (north extension), balcony (south)
    k.box(CX, PH_Y - 0.25, CZ, W, 0.25, D, 0x6a6a6e);
    k.box(CX, PH_Y - 0.25, CZ - D / 2 - 2, W, 0.25, 4, 0x6a6a6e); // roof deck slab
    k.box(CX, PH_Y, this.Z(-D / 2 - 2), W, 0.12, 0.15, DARK);
    for (const s of [-1, 1]) k.box(this.X(s * W / 2), PH_Y, CZ - D / 2 - 2, 0.15, 0.12, 4, DARK);
    k.box(CX, PH_Y, this.Z(-D / 2 - 4), W, 0.12, 0.15, DARK);
    for (const s of [-1, 1]) { k.box(this.X(s * W / 2), PH_Y, CZ - 1, 0.15, 3.2, D - 2, CREAM); } // side walls (penthouse)
    k.box(CX, PH_Y, this.Z(-D / 2), W, 3.2, 0.15, CREAM); // north wall
    for (const s of [-1, 1]) k.box(this.X(s * 3.6), PH_Y, this.Z(D / 2), 3.4, 3.2, 0.15, CREAM); // south wall with balcony gap
    k.box(CX, PH_Y + 2.6, this.Z(D / 2), 2.8, 0.6, 0.15, CREAM);
    k.box(CX, PH_Y + 3.2, CZ, W + 0.3, 0.12, D + 0.3, 0x3a3a40); // penthouse ceiling (tower roof underside)
    k.box(CX, PH_Y, CZ - D / 2 - 2, W, 0.12, 0.15, CREAM); // deck front wall strip (visual, gap for door is west side)
    // balcony slab + low railing posts (visual only: jump off the south edge)
    k.box(CX, PH_Y - 0.12, this.Z(D / 2 + 1.25), 6.4, 0.12, 2.5, 0x7a7e84);
    for (let i = 0; i <= 8; i++) k.prism(this.X(-3.2 + i * 0.8), PH_Y, this.Z(D / 2 + 2.4), 0.05, 0.9, DARK, 6);
    for (const s of [-1, 1]) { for (let i = 0; i <= 3; i++) k.prism(this.X(s * 3.2), PH_Y, this.Z(D / 2 + 0.2 + i * 0.75), 0.05, 0.9, DARK, 6); }
    k.box(CX, PH_Y + 0.9, this.Z(D / 2 + 2.4), 6.4, 0.06, 0.06, GOLD, 0, 1.2);
    // furniture: bed, sofa, kitchen counter, table, TV, wardrobe, plant
    k.box(this.X(-4.5), PH_Y, this.Z(-3.5), 1.6, 0.45, 2.2, 0x5a3a5a); k.box(this.X(-4.5), PH_Y + 0.45, this.Z(-3.5), 1.5, 0.18, 2.1, 0xf0ead8);
    k.box(this.X(-4.5), PH_Y + 0.63, this.Z(-4.4), 1.5, 0.14, 0.5, 0xffffff);
    k.box(this.X(3.8), PH_Y, this.Z(-3.8), 3.2, 1.0, 0.7, WOOD); k.box(this.X(3.8), PH_Y + 1.0, this.Z(-3.8), 3.3, 0.05, 0.75, 0xf2ead8);
    k.box(this.X(3.8), PH_Y + 1.05, this.Z(-3.8), 0.7, 0.5, 0.4, 0xb8bec4); k.box(this.X(4.6), PH_Y + 1.05, this.Z(-3.8), 0.5, 0.35, 0.4, DARK);
    k.box(this.X(-1), PH_Y, this.Z(1), 2.4, 0.45, 1.0, TEAL); k.box(this.X(-1), PH_Y + 0.45, this.Z(1), 2.4, 0.4, 1.0, 0x2f8a80);
    k.box(this.X(0.5), PH_Y, this.Z(3.2), 1.8, 0.75, 1.0, WOOD); for (const s of [-1, 1]) k.prism(this.X(0.5 + s * 0.8), PH_Y, this.Z(3.2), 0.05, 0.75, DARK, 6);
    k.box(this.X(-5.6), PH_Y, CZ - 1, 0.9, 2.2, 1.8, 0x4a3a28); k.box(this.X(-5.6), PH_Y + 2.2, CZ - 1, 1.0, 0.06, 1.9, GOLD, 0, 1.4); // wardrobe
    k.prism(this.X(5.5), PH_Y, this.Z(3.5), 0.18, 0.7, 0x5a3a22, 6); k.lump(this.X(5.5), PH_Y + 0.7, this.Z(3.5), 0.5, 0.55, 0.5, 0x3a7a34, 0, 0);
    for (const [u, v] of [[-3, 0], [2.5, 0], [0, -2]] as [number, number][]) { k.box(this.X(u), PH_Y + 3.2 - 0.35, this.Z(v), 0.015, 0.35, 0.015, 0x1a1a1c); k.lump(this.X(u), PH_Y + 3.2 - 0.65, this.Z(v), 0.16, 0.16, 0.16, 0xfff0d0, 0, 1.8); }
    // TV: live mesh so E cycles colour
    this.tvMat = mats.unique({ color: 0x101418, emissive: 0x36d8ff, emissiveIntensity: 1.2, roughness: 0.3 });
    const tv = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.95, 0.06), this.tvMat);
    tv.position.set(this.X(-5.4), PH_Y + 1.3, this.Z(2.5)); tv.rotation.y = Math.PI / 2; this.group.add(tv);
    // penthouse colliders (floor, walls, furniture) + roof-deck door
    this.solid(CX, PH_Y - 0.25, CZ, W / 2, 0.13, D / 2);
    this.solid(CX, PH_Y - 0.25, CZ - D / 2 - 2, W / 2, 0.13, 2);
    this.solid(CX, PH_Y, this.Z(-D / 2), W / 2, 1.6, 0.08);
    for (const s of [-1, 1]) this.solid(this.X(s * W / 2), PH_Y, CZ, 0.08, 1.6, D / 2);
    for (const s of [-1, 1]) this.solid(this.X(s * 3.6), PH_Y, this.Z(D / 2), 1.7, 1.6, 0.08);
    this.solid(CX, PH_Y + 2.6, this.Z(D / 2), 1.4, 0.3, 0.08);
    this.solid(this.X(-4.5), PH_Y, this.Z(-3.5), 0.8, 0.35, 1.1);
    this.solid(this.X(3.8), PH_Y, this.Z(-3.8), 1.6, 0.53, 0.36);
    this.solid(this.X(-5.6), PH_Y, CZ - 1, 0.46, 1.1, 0.9);
    // roof-deck door in the west wall of the penthouse, opening north onto the deck
    const rg = new THREE.BoxGeometry(1.6, 2.2, 0.05).translate(0.8, 1.1, 0);
    this.roofPivot.add(new THREE.Mesh(rg, mats.std({ color: 0x2a7a72, roughness: 0.4, metalness: 0.4 })));
    this.roofPivot.position.set(this.X(-W / 2), PH_Y, this.Z(-D / 2 - 1));
    this.roofPivot.rotation.y = Math.PI / 2;
    this.group.add(this.roofPivot);
    this.roofCol = this.solid(this.X(-W / 2), PH_Y, this.Z(-D / 2 - 1), 0.06, 1.1, 0.8);
    // elevator car (live mesh, floor moves FY..PH_Y)
    const carMat = mats.std({ color: 0xb8bec4, roughness: 0.35, metalness: 0.6 });
    const carBody = new THREE.Mesh(new THREE.BoxGeometry(EW - 0.16, 2.3, ED - 0.16), carMat);
    carBody.position.y = 1.15; this.car.add(carBody);
    const doors = new THREE.Mesh(new THREE.BoxGeometry(1.5, 2.1, 0.06), mats.std({ color: 0xd8dde2, roughness: 0.3, metalness: 0.7 }));
    doors.position.set(0, 1.08, ED / 2 - 0.08); this.car.add(doors);
    const ceil = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.05, 1.9), mats.std({ color: 0xfff4d0, emissive: 0xffd9a0, emissiveIntensity: 1.4 }));
    ceil.position.y = 2.32; this.car.add(ceil);
    this.car.position.set(EX, FY, EZ);
    this.group.add(this.car);
    k.flush(this.group, 'apartments', sharedDressMaterial(), 420, true);
  }

  private person(def: typeof MODELS.man, look: Look, x: number, y: number, z: number, yaw: number, clip: 'idle' | 'walk') {
    const m = new CharacterModel(def);
    m.applyLook(look);
    m.object.position.set(x, y, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push(m);
    return m;
  }

  private buildPeople() {
    const conc = randomLook('casual', false, () => 0.41); conc.top = 0x24344a;
    this.person(MODELS.man, conc, CX + 3.5, FY, this.Z(D / 2 - 1.8), Math.PI, 'idle'); // concierge behind desk
    const vLook = randomLook('casual', true, () => 0.73);
    this.visitor = this.person(MODELS.woman, vLook, this.vPos.x, FY, this.vPos.z, Math.PI, 'walk');
    const res = randomLook('casual', false, () => 0.27);
    this.person(MODELS.man, res, this.X(1), PH_Y, this.Z(0.5), 0.6, 'idle'); // resident, penthouse
  }

  private startRide(target: number) {
    if (this.riding || this.carFloor === target) return;
    this.fromFloor = this.carFloor;
    this.carFloor = target;
    this.riding = true; this.rideT = 0; this.rides++;
    this.game.player.frozen = true;
    this.game.bus.emit('toast', { big: 'ELEVATOR', small: `Riding to floor ${target === 1 ? 'PENTHOUSE' : 'LOBBY'} - 6 seconds` });
  }

  private endRide() {
    this.riding = false;
    const y = this.carFloor === 1 ? PH_Y : FY;
    const x = this.carFloor === 1 ? EX + 1.9 : EX + 1.9;
    this.game.player.teleport(new THREE.Vector3(x, y, EZ + 1.6));
    this.game.player.frozen = false;
    this.game.bus.emit('toast', { big: this.carFloor === 1 ? 'PENTHOUSE' : 'LOBBY', small: 'Elevator doors open. Enjoy the view.' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < 600;
    if (!near) { if (this.visible) { this.visible = false; this.group.visible = false; this.hint.style.opacity = '0'; } return; }
    if (!this.visible) { this.visible = true; this.group.visible = true; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    this.lobbyLight.intensity = 0.3 + this.game.gfx.night * 2.4;
    this.phLight.intensity = 0.3 + this.game.gfx.night * 2.4;
    // elevator car
    if (this.riding) {
      this.rideT += dt;
      const e = THREE.MathUtils.clamp(this.rideT / RIDE, 0, 1);
      const s = e * e * (3 - 2 * e);
      const y = FY + (PH_Y - FY) * (this.fromFloor === 0 ? s : 1 - s);
      this.car.position.y = y;
      this.game.player.teleport(new THREE.Vector3(EX, y, EZ));
      if (e >= 1) this.endRide();
    } else {
      this.car.position.y = this.carFloor === 1 ? PH_Y : FY;
    }
    // entrance door (auto, like the diner) + roof-deck door
    const dDoor = Math.hypot(p.x - CX, p.z - this.Z(D / 2));
    this.doorOpen = THREE.MathUtils.clamp(this.doorOpen + ((dDoor < 2.4 && Math.abs(p.y - FY) < 2.5 ? 1 : -1)) * dt / 0.4, 0, 1);
    if (this.doorOpen > 0 && this.doorCol.isEnabled()) this.doorCol.setEnabled(false);
    if (this.doorOpen === 0 && this.doorCol.isEnabled() === false) this.doorCol.setEnabled(true);
    this.doorPivot.rotation.y = -this.doorOpen * this.doorOpen * (3 - 2 * this.doorOpen) * 1.9;
    const dRoof = Math.hypot(p.x - this.X(-W / 2), p.z - this.Z(-D / 2 - 1));
    this.roofOpen = THREE.MathUtils.clamp(this.roofOpen + ((dRoof < 2.2 && Math.abs(p.y - PH_Y) < 2.5 ? 1 : -1)) * dt / 0.4, 0, 1);
    if (this.roofOpen > 0 && this.roofCol.isEnabled()) this.roofCol.setEnabled(false);
    if (this.roofOpen === 0 && this.roofCol.isEnabled() === false) this.roofCol.setEnabled(true);
    this.roofPivot.rotation.y = Math.PI / 2 - this.roofOpen * 1.9;
    // blockers: the car opening is shut when the car is on the other floor
    if (this.lobbyBlocker.isEnabled() !== (this.carFloor !== 0)) this.lobbyBlocker.setEnabled(this.carFloor !== 0);
    if (this.phBlocker.isEnabled() !== (this.carFloor !== 1)) this.phBlocker.setEnabled(this.carFloor !== 1);
    // people
    for (const m of this.people) { m.object.visible = true; m.update(dt); }
    const dx = this.vTo.x - this.vPos.x, dz = this.vTo.z - this.vPos.z, dist = Math.hypot(dx, dz);
    if (dist < 0.15) { this.vDir *= -1; this.vTo.set(this.vPos.x, FY, this.vDir > 0 ? CZ + 4 : CZ + 1); }
    else { const step = Math.min(1.1 * dt, dist); this.vPos.x += (dx / dist) * step; this.vPos.z += (dz / dist) * step; this.visitor.object.position.copy(this.vPos); this.visitor.object.rotation.y = Math.atan2(dx, dz); }
    // interactions (on foot only)
    const onFoot = !this.game.player.vehicle && !this.riding;
    const atLobby = Math.abs(p.y - FY) < 2.5;
    const atPH = Math.abs(p.y - PH_Y) < 2.5;
    const dElev = onFoot ? Math.hypot(p.x - (EX + 1.5), p.z - (EZ + ED / 2 + 0.8)) : 99;
    const dBed = onFoot && atPH ? Math.hypot(p.x - this.X(-4.5), p.z - this.Z(-3.2)) : 99;
    const dWard = onFoot && atPH ? Math.hypot(p.x - this.X(-5.1), p.z - (CZ - 1)) : 99;
    const dTV = onFoot && atPH ? Math.hypot(p.x - this.X(-4.6), p.z - this.Z(2.5)) : 99;
    const dBalcony = onFoot && atPH ? Math.hypot(p.x - CX, p.z - this.Z(D / 2 + 2.4)) : 99;
    let text = '';
    if (this.riding) text = `ELEVATOR - FLOOR ${this.fromFloor === 0 ? 'LOBBY -> PENTHOUSE' : 'PENTHOUSE -> LOBBY'} · ${Math.ceil(RIDE - this.rideT)}s`;
    else if (dElev < 2.2) text = `E - Ride elevator to ${this.carFloor === 0 ? 'penthouse (27 m)' : 'lobby'}`;
    else if (dBed < 2.1) text = 'E - Sleep: save + skip 8 hours, heal to full';
    else if (dWard < 2.1) text = 'E - Wardrobe';
    else if (dTV < 2.1) text = `E - TV: channel ${this.tvCh + 1} of 3`;
    else if (dBalcony < 2.2) text = 'Balcony - jump south and press SPACE for a parachute ride';
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
    if (!onFoot || !this.game.input.pressed('KeyE')) return;
    if (dElev < 2.2) this.startRide(this.carFloor === 0 ? 1 : 0);
    else if (dBed < 2.1) {
      this.sleeps++;
      this.game.player.health = 100;
      this.game.gfx.timeOfDay = (this.game.gfx.timeOfDay + 8) % 24;
      try { localStorage.setItem('havocbay-apartments', JSON.stringify({ x: this.X(-4.5), y: PH_Y, z: this.Z(-3.5), tod: this.game.gfx.timeOfDay, sleeps: this.sleeps })); } catch { /* private mode */ }
      this.game.bus.emit('toast', { big: 'SWEET DREAMS', small: 'Saved. The city ticks on without you for 8 hours.' });
    } else if (dWard < 2.1) {
      const w = (this.game as any).wardrobe;
      if (w?.open) w.open(); else this.game.bus.emit('toast', { big: 'WARDROBE', small: 'Fitting room is out of order tonight.' });
    } else if (dTV < 2.1) {
      this.tvCh = (this.tvCh + 1) % 3;
      this.tvMat.emissive.setHex([0x36d8ff, 0xffa040, 0xff3a8a][this.tvCh]);
      this.game.bus.emit('toast', { big: 'TV', small: `Channel ${this.tvCh + 1}: ${['Bay Breeze News', 'Midnight Pie', 'Neon Pier'][this.tvCh]}` });
    }
  }
}
