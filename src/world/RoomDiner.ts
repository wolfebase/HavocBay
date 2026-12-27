/**
 * S3696 - The Corner Diner: the jukebox track sets the whole shift. 12 x 9 m
 * pavilion at -104,-104, front facing +z, ground y 0. Glass front, checker
 * awning, lettered CORNER DINER sign, lit jukebox bay, one parked car in the
 * kerb bay. The Track Shift: one offer starts it, the player picks one of
 * three tracks, then counter orders pay that track's price - slow pays
 * PAY.job x5, mid 80 x7, fast pays PAY.petty x10. A wrong-track order costs
 * 10 s. Idle jukebox cycles ambient tracks for the glow. Open 06:00-23:00.
 * Own materials: DressKit shared dress, one glass, one unique glow (jukebox,
 * pass lamp, door lamp, counter-lamp bulbs), one door steel = 4.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import { DressKit, sharedDressMaterial } from './DressKit';
import { CharacterModel, MODELS, randomLook, type Look } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -104, CZ = -104;
const W = 12, D = 9, FY = 0.18, H = 3.4;
const CREAM = 0xe8dcc0, RED = 0xb0202a, CHROME = 0xc8ccd0, DARK = 0x202224;
const MEAL_PRICE = 12;
const SHIFT_TIME = 120, WRONG_COST = 10, FAR = 300;

interface Track { name: string; dish: string; price: number; need: number; color: number; tempo: number; tag: string }
const TRACKS: Track[] = [
  { name: 'Bay Breeze Waltz', dish: 'Bay Breeze Pie', price: PAY.job, need: 5, color: 0xffa040, tempo: 1.6, tag: 'Slow' },
  { name: 'Neon Pie Blues', dish: 'Neon Pie', price: 80, need: 7, color: 0xff3a8a, tempo: 2.4, tag: 'Mid' },
  { name: 'Midnight Counter Shuffle', dish: 'Midnight Milkshake', price: PAY.petty, need: 10, color: 0x36d8ff, tempo: 3.4, tag: 'Fast' },
];

export class RoomDiner implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private doorPivot = new THREE.Group();
  private doorCol!: RAPIER.Collider;
  private cols: RAPIER.Collider[] = [];
  private doorOpen = 0;
  private doorTarget = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private light: THREE.PointLight;
  private glowMat!: THREE.MeshStandardMaterial;
  private ambient = 0;
  private ambientT = 0;
  private flashT = 0;
  private meals = 0;
  private mealCd = 0;
  private people: CharacterModel[] = [];
  private waitress!: CharacterModel;
  private wPos = new THREE.Vector3(CX - 4, FY, CZ - 0.2);
  private wTo = new THREE.Vector3(CX + 3.5, FY, CZ + 2.2);
  private wDir = 1;
  private visible = false;
  private ring!: InstHandle;
  private car: Vehicle | null = null;
  private blip = { x: CX, z: CZ, color: '#ff9a4a' };
  private phase: 'idle' | 'pick' | 'serving' = 'idle';
  private chosen = 0;
  private timeLeft = 0;
  private served = 0;
  private earned = 0;
  private available = [true, true, true];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).diner = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.buildPeople();
    this.light = new THREE.PointLight(0xffd9a0, 0, 16, 1.6);
    this.light.position.set(CX, FY + 2.9, CZ);
    this.group.add(this.light);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ + D / 2 + 1.2, scale: 1.5, color: 0xffc060, owner: this.group });
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.endShift(false); });
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.phase !== 'idle', visible: this.visible, open: this.open(), phase: this.phase,
      x: CX, z: CZ, doorOpen: +this.doorOpen.toFixed(2), track: this.phase === 'idle' ? TRACKS[this.ambient].name : TRACKS[this.chosen].name,
      served: this.served, need: this.phase === 'idle' ? 0 : TRACKS[this.chosen].need, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      earned: this.earned, meals: this.meals, people: this.people.length,
      playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  busy() { return this.phase !== 'idle'; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 23; }
  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }

  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.8));
    this.cols.push(c);
    return c;
  }

  private build() {
    const k = new DressKit(256);
    const X = (u: number) => CX + u, Z = (v: number) => CZ + v;
    k.box(CX, FY - 0.12, CZ, W + 0.4, 0.12, D + 0.4, 0x8a8a86);
    for (let i = 0; i < 20; i++) for (let j = 0; j < 15; j++) {
      k.box(X(-W / 2 + 0.3 + i * 0.6), FY, Z(-D / 2 + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? 0x1a1a1c : 0xf0ece4, 0, 0, 4);
    }
    // shell: back + side walls, front wall with a 1.8 m door gap at u=0
    k.box(CX, FY, Z(-D / 2), W, H, 0.15, CREAM);
    for (const s of [-1, 1]) {
      k.box(X(s * W / 2), FY, CZ, 0.15, H, D, CREAM);
      k.box(X(s * (W / 2 - 0.02)), FY + 0.9, CZ, 0.02, 0.06, D, RED, 0, 1.2);
    }
    for (const s of [-1, 1]) k.box(X(s * 3.4), FY, Z(D / 2), 4.2, H, 0.15, CREAM);
    k.box(CX, FY + 2.5, Z(D / 2), 2.6, H - 2.5, 0.15, CREAM);
    // chrome diner front: trim bands, sill + header
    for (const s of [-1, 1]) {
      k.box(X(s * 3.4), FY + 1.05, Z(D / 2 - 0.08), 4.2, 0.06, 0.1, CHROME);
      k.box(X(s * 3.4), FY + 2.45, Z(D / 2 - 0.08), 4.2, 0.06, 0.1, CHROME);
      k.box(X(s * 3.4), FY + 2.62, Z(D / 2 + 0.02), 4.2, 0.18, 0.06, CHROME);
    }
    k.box(CX, FY + 2.62, Z(D / 2 + 0.02), 2.6, 0.18, 0.06, CHROME);
    // roof + parapet
    k.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a3a40);
    for (const s of [-1, 1]) { k.box(X(s * (W / 2 + 0.05)), FY + H + 0.12, CZ, 0.2, 0.4, D + 0.3, RED); k.box(CX, FY + H + 0.12, Z(s * (D / 2 + 0.05)), W + 0.3, 0.4, 0.2, RED); }
    // glass front panes (one shared material) + mullions
    const glassMat = mats.std({ color: 0x9ab8c4, transparent: true, opacity: 0.28, roughness: 0.05, metalness: 0.6, depthWrite: false });
    for (const s of [-1, 1]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(4.2, 1.4, 0.03), glassMat);
      p.position.set(X(s * 3.4), FY + 1.75, Z(D / 2)); p.renderOrder = 2; this.group.add(p);
      for (let m = -1; m <= 1; m++) k.box(X(s * 3.4 + m * 1.4), FY + 1.05, Z(D / 2 - 0.03), 0.05, 1.4, 0.04, CHROME);
    }
    // checker awning over the glass front: alternating strips + hanging valance
    for (let i = 0; i < 12; i++) {
      const c = i % 2 ? CREAM : RED;
      k.box(X(-6 + 0.5 + i), FY + 2.85, Z(D / 2 + 0.85), 1.0, 0.08, 1.7, c);
      k.box(X(-6 + 0.5 + i), FY + 2.42, Z(D / 2 + 1.68), 1.0, 0.38, 0.06, c);
    }
    for (const s of [-1, 1]) k.prism(X(s * 5.5), FY, Z(D / 2 + 1.6), 0.04, 2.85, DARK, 6);
    // counter: red front, chrome ribs + bands, formica top, condiments
    const ctrZ = CZ - 1.2;
    k.box(CX, FY, ctrZ, 11, 1.0, 0.55, RED);
    for (let i = 0; i <= 18; i++) k.box(X(-5.5 + i * 0.61), FY + 0.12, ctrZ - 0.28, 0.03, 0.82, 0.02, CHROME);
    k.box(CX, FY + 0.94, ctrZ - 0.29, 11.02, 0.05, 0.03, CHROME);
    k.box(CX, FY + 1.0, ctrZ - 0.03, 11.3, 0.05, 0.75, 0xf2ead8);
    for (let i = 0; i < 6; i++) { const x = X(-5 + i * 2); k.prism(x + 0.14, FY + 1.05, ctrZ - 0.15, 0.028, 0.15, 0xc8262c, 6); k.prism(x + 0.21, FY + 1.05, ctrZ - 0.15, 0.028, 0.15, 0xf2c230, 6); k.box(x - 0.14, FY + 1.05, ctrZ - 0.15, 0.14, 0.12, 0.06, CHROME); }
    this.solid(CX, FY, ctrZ, 5.5, 0.5, 0.3);
    // 6 stools on the customer side
    for (let i = 0; i < 6; i++) {
      const x = X(-4.5 + i * 1.8), z = CZ - 0.35;
      k.prism(x, FY, z, 0.22, 0.03, CHROME, 10); k.prism(x, FY, z, 0.04, 0.68, CHROME, 6);
      k.prism(x, FY + 0.3, z, 0.17, 0.02, CHROME, 10); k.prism(x, FY + 0.66, z, 0.215, 0.05, CHROME, 12); k.prism(x, FY + 0.7, z, 0.205, 0.08, RED, 12);
      this.solid(x, FY, z, 0.2, 0.39, 0.2);
    }
    // back bar, coffee machines, pie case
    const bz = CZ + 3.9;
    k.box(CX, FY, bz, 11, 0.95, 0.55, 0xb8bec4); k.box(CX, FY + 0.95, bz, 11.1, 0.04, 0.58, 0x9aa0a4);
    for (let i = 0; i < 2; i++) { const mx = X(-3.5 + i * 7); k.box(mx, FY + 0.99, bz + 0.05, 0.62, 0.66, 0.42, 0xb8bec4); k.box(mx, FY + 1.41, bz - 0.17, 0.5, 0.18, 0.02, DARK); k.box(mx, FY + 1.65, bz, 0.3, 0.03, 0.3, 0xffe9a0, 0, 1.4); }
    const pcx = X(-1.2);
    k.box(pcx, FY + 1.0, ctrZ + 0.1, 1.6, 0.04, 0.5, CHROME);
    for (let p = 0; p < 3; p++) { k.prism(pcx - 0.5 + p * 0.5, FY + 1.04, ctrZ + 0.1, 0.19, 0.05, 0xc88a3a, 12); k.prism(pcx - 0.5 + p * 0.5, FY + 1.09, ctrZ + 0.1, 0.16, 0.012, [0x9a1a2a, 0xf2e0a0, 0x5a3a8a][p], 12); }
    k.box(pcx, FY + 1.56, ctrZ + 0.1, 1.62, 0.04, 0.52, CHROME);
    // kitchen pass along the back wall
    k.box(X(3.6), FY, Z(-D / 2 + 0.35), 4.2, 1.05, 0.5, 0x6a6a6e);
    k.box(X(3.6), FY + 1.05, Z(-D / 2 + 0.35), 4.3, 0.04, 0.55, 0xf2ead8);
    for (let i = 0; i < 3; i++) k.box(X(2.3 + i * 1.3), FY + 1.09, Z(-D / 2 + 0.35), 0.5, 0.12, 0.35, 0xd8d8d8);
    this.solid(X(3.6), FY, Z(-D / 2 + 0.35), 2.1, 0.53, 0.3);
    // 4 booths against the back bar wall
    for (const u of [-4.5, -1.5, 1.5, 4.5]) {
      const x = X(u), z = Z(3.3);
      k.box(x, FY + 0.71, z - 0.4, 0.9, 0.04, 0.72, 0xf2ead8); k.prism(x, FY, z - 0.4, 0.05, 0.71, CHROME, 6);
      k.box(x, FY, z, 0.5, 0.3, 0.95, 0x7a1418); k.box(x, FY + 0.3, z, 0.48, 0.14, 0.93, RED);
      k.box(x, FY, z - 0.95, 0.5, 0.3, 0.95, 0x7a1418); k.box(x, FY + 0.3, z - 0.95, 0.48, 0.14, 0.93, RED);
      k.prism(x, FY + 0.74, z - 0.4, 0.2, 0.02, CHROME, 12);
      this.solid(x, FY, z - 0.47, 0.26, 0.45, 0.5);
      this.solid(x, FY, z, 0.26, 0.45, 0.5);
    }
    // lit jukebox bay on the west wall: chrome frame, arch and the ONE glow material
    const jx = X(-W / 2 + 0.45), jz = CZ;
    k.box(jx - 0.25, FY, jz, 0.15, 1.7, 1.3, CHROME);
    k.box(jx + 0.65, FY, jz, 0.15, 1.7, 1.3, CHROME);
    k.box(jx + 0.2, FY + 1.6, jz, 1.05, 0.15, 1.3, CHROME);
    k.lump(jx + 0.2, FY + 1.6, jz, 0.55, 0.3, 0.65, CHROME);
    k.box(jx + 0.2, FY, jz, 0.85, 1.15, 0.65, 0x6a2a1a);
    this.glowMat = mats.unique({ color: 0x2a1a10, emissive: TRACKS[0].color, emissiveIntensity: 1.4, roughness: 0.3 });
    const jukeGlow = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.85, 0.04), this.glowMat);
    jukeGlow.position.set(jx + 0.64, FY + 0.62, jz); this.group.add(jukeGlow);
    k.box(jx + 0.64, FY + 0.12, jz, 0.5, 0.3, 0.02, 0xff3a8a, 0, 1.2);
    this.solid(jx, FY, jz, 0.4, 0.6, 0.3);
    const passLamp = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.08, 0.2), this.glowMat);
    passLamp.position.set(X(3.6), FY + 1.22, Z(-D / 2 + 0.35)); this.group.add(passLamp);
    const doorLamp = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.08, 0.12), this.glowMat);
    doorLamp.position.set(X(0), FY + 2.52, Z(D / 2 + 0.06)); this.group.add(doorLamp);
    // menu board on the east wall
    k.box(X(W / 2 - 0.06), FY + 1.9, CZ, 0.04, 1.3, 2.4, 0x2a1a14);
    k.box(X(W / 2 - 0.1), FY + 2.35, CZ, 0.02, 0.06, 2.2, 0xffd9a0, 0, 1.4);
    // pendant lamps over the counter: shades in DressKit, bulbs in the glow material
    for (const [u, v] of [[-4, -1.2], [-1.3, -1.2], [1.3, -1.2], [4, -1.2], [-3, 2.6], [3, 2.6]] as [number, number][]) {
      k.box(X(u), FY + H - 0.35, Z(v), 0.015, 0.35, 0.015, 0x1a1a1c);
      k.prism(X(u), FY + H - 0.55, Z(v), 0.2, 0.22, 0xc0262c, 10);
      if (Math.abs(v + 1.2) < 0.1) {
        const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.1, 0.14), this.glowMat);
        bulb.position.set(X(u), FY + H - 0.68, Z(v)); this.group.add(bulb);
      } else k.lump(X(u), FY + H - 0.68, Z(v), 0.08, 0.08, 0.08, 0xfff0d0, 0, 1.8);
    }
    // shell colliders
    this.solid(CX, FY, Z(-D / 2), W / 2, H / 2, 0.08);
    for (const s of [-1, 1]) this.solid(X(s * W / 2), FY, CZ, 0.08, H / 2, D / 2);
    for (const s of [-1, 1]) this.solid(X(s * 3.4), FY, Z(D / 2), 2.1, H / 2, 0.08);
    this.solid(CX, FY + 2.5, Z(D / 2), 1.3, (H - 2.5) / 2, 0.08);
    // swing door leaf on the front, hinged at u=-1.3
    const dg = new THREE.BoxGeometry(2.6, 2.48, 0.05).translate(1.3, 1.24, 0);
    this.doorPivot.add(new THREE.Mesh(dg, mats.std({ color: 0xb8bec4, roughness: 0.4, metalness: 0.4 })));
    this.doorPivot.position.set(X(-1.3), FY, Z(D / 2));
    this.group.add(this.doorPivot);
    this.doorCol = this.solid(X(0), FY, Z(D / 2), 1.3, 1.25, 0.06);
    k.flush(this.group, 'diner', sharedDressMaterial(), 420, true);
    // at most 6 PropKit props: CORNER DINER sign, two lamps, floodlight, host desk, kerb cones
    props.add(this.group, 'sign', { x: CX, y: FY + 3.85, z: Z(D / 2) + 0.35, text: 'CORNER DINER', color: 0xff3a5a });
    props.add(this.group, 'lamp', { x: X(-7), z: Z(D / 2 + 2.5), color: 0xffd9a0 });
    props.add(this.group, 'lamp', { x: X(7), z: Z(D / 2 + 2.5), color: 0xffd9a0 });
    props.add(this.group, 'floodlight', { x: X(-6.5), z: Z(D / 2 + 1.6), color: 0xffe9c4 });
    props.add(this.group, 'desk', { x: X(-2.2), z: Z(D / 2 + 1.8), rotY: 0.1, text: 'HOST', color: 0xb0202a });
    props.add(this.group, 'cones', { x: X(-4.5), z: Z(9.2), rotY: Math.PI / 2, color: 0xf0621c });
  }

  private person(def: typeof MODELS.man, look: Look, x: number, y: number, z: number, yaw: number, clip: 'idle' | 'sit' | 'walk') {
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
    const cookLook = randomLook('worker', false, () => 0.37); cookLook.hat = 'chef'; cookLook.hatColor = 0xf0ece0;
    this.person(MODELS.man, cookLook, this.X(3.6), FY, this.Z(-D / 2 + 1.15), 0, 'idle');
    const wLook = randomLook('casual', true, () => 0.61); wLook.top = 0xff5a6a;
    this.waitress = this.person(MODELS.woman, wLook, this.wPos.x, FY, this.wPos.z, Math.PI / 2, 'walk');
    for (let i = 0; i < 4; i++) {
      const u = [-4.5, -1.5, 1.5, 4.5][i];
      this.person(MODELS[i % 2 ? 'woman' : 'man'], randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13), this.X(u), FY, this.Z(3.3), Math.PI, 'sit');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(file: string) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private startShift() {
    if (this.phase !== 'idle' || !this.open()) return;
    this.phase = 'pick';
    this.served = 0; this.earned = 0; this.timeLeft = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'diner-track-shift', text: 'Pick a track, then serve its orders' });
    this.game.hud.toast('TRACK SHIFT', 'Pick a track at the counter - its price sets every order');
    this.sound('confirmation_001');
  }

  private pickTrack(i: number) {
    if (this.phase !== 'pick') return;
    this.chosen = i;
    this.phase = 'serving';
    this.timeLeft = SHIFT_TIME;
    this.served = 0; this.earned = 0;
    this.available = [true, true, true];
    this.glowMat.emissive.setHex(TRACKS[i].color);
    this.game.hud.toast('ON AIR', `${TRACKS[i].name} - ${TRACKS[i].need} orders, ${TRACKS[i].price} dollars each`);
    this.sound('confirmation_001');
  }

  private serveOrder(i: number) {
    if (this.phase !== 'serving' || !this.available[i]) return;
    const t = TRACKS[this.chosen];
    if (i !== this.chosen) { // wrong track: the dish needs its own song
      this.available[i] = false;
      this.timeLeft -= WRONG_COST;
      this.flashT = 0.5;
      this.glowMat.emissive.setHex(0xff2222);
      this.game.hud.toast('WRONG TRACK', `${TRACKS[i].dish} needs ${TRACKS[i].name} - minus 10 seconds`);
      this.sound('error_004');
      if (this.timeLeft <= 0) this.endShift(false);
      return;
    }
    this.available = [true, true, true];
    this.served++;
    this.earned += t.price;
    this.game.bus.emit('cash', { amount: t.price, reason: `diner track shift - ${t.dish}` });
    this.game.hud.toast('ORDER BANKED', `${t.dish} - ${this.served} of ${t.need} - +${t.price} dollars`);
    this.sound('confirmation_001');
    if (this.served >= t.need) this.endShift(true);
  }

  private endShift(won: boolean) {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    if (won) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'diner-track-shift' });
      this.game.hud.toast('SHIFT BANKED', `${TRACKS[this.chosen].name} - ${this.earned} dollars in all`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'diner-track-shift' });
      if (this.served > 0) this.game.hud.toast('SHIFT OVER', `${this.served} orders banked - ${this.earned} dollars kept`);
      else this.game.hud.toast('SHIFT OVER', 'The jukebox moved on');
    }
    this.setHud('');
  }

  private buyMeal() {
    if (this.mealCd > 0 || !this.open()) return;
    if (this.game.player.cash < MEAL_PRICE) { this.game.bus.emit('toast', { big: 'THE COUNTER', small: `A meal is ${MEAL_PRICE} dollars` }); return; }
    this.mealCd = 3; this.meals++;
    charge(this.game, MEAL_PRICE, 'diner meal');
    this.game.player.health = 100;
    this.game.bus.emit('toast', { big: 'MEAL UP', small: 'Pie, coffee, full health. The counter thanks you.' });
    this.sound('confirmation_001');
  }

  private updateCar(distSq: number) {
    if (distSq < 200 * 200 && !this.car) {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX, 0.9, CZ + 10.8), Math.PI / 2, 0xe8dcc0);
      this.car.input.handbrake = true;
    } else if (distSq > FAR * FAR && this.car && this.game.player.vehicle !== this.car) {
      this.game.removeVehicle(this.car);
      this.car = null;
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const distSq = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    if (distSq > FAR * FAR) {
      if (this.visible) { this.visible = false; this.group.visible = false; this.setHud(''); }
      this.updateCar(distSq);
      return;
    }
    if (!this.visible) { this.visible = true; this.group.visible = true; }
    this.updateCar(distSq);
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.light.intensity = 0.3 + this.game.gfx.night * 2.4;
    const dDoor = Math.hypot(p.x - CX, p.z - this.Z(D / 2));
    this.doorTarget = dDoor < 2.2 && Math.abs(p.y - FY) < 2.5 ? 1 : 0;
    if (this.doorTarget === 1 && this.doorCol.isEnabled()) this.doorCol.setEnabled(false);
    const was = this.doorOpen;
    this.doorOpen = THREE.MathUtils.clamp(this.doorOpen + (this.doorTarget ? 1 : -1) * dt / 0.4, 0, 1);
    if (this.doorOpen === 0 && this.doorTarget === 0 && !this.doorCol.isEnabled()) this.doorCol.setEnabled(true);
    if (this.doorOpen !== was) this.doorPivot.rotation.y = -this.doorOpen * this.doorOpen * (3 - 2 * this.doorOpen) * 1.9;
    // glow: ambient cycle when idle, chosen track while a shift runs
    if (this.phase === 'idle') {
      this.ambientT += dt;
      if (this.ambientT >= 12) { this.ambientT = 0; this.ambient = (this.ambient + 1) % TRACKS.length; }
    }
    this.flashT = Math.max(0, this.flashT - dt);
    if (this.flashT <= 0) this.glowMat.emissive.setHex(this.phase === 'idle' ? TRACKS[this.ambient].color : TRACKS[this.chosen].color);
    const tempo = this.phase === 'idle' ? TRACKS[this.ambient].tempo : TRACKS[this.chosen].tempo;
    this.glowMat.emissiveIntensity = 1.15 + Math.sin(this.game.time * tempo) * 0.35;
    if (distSq < 150 * 150) {
      const t = this.game.time;
      for (let i = 0; i < this.people.length; i++) { this.people[i].object.visible = true; this.people[i].update(dt); }
      const cook = this.people[0];
      if (cook) cook.object.rotation.y = Math.sin(t * 0.5) * 0.18;
      const dx = this.wTo.x - this.wPos.x, dz = this.wTo.z - this.wPos.z, dist = Math.hypot(dx, dz);
      if (dist < 0.15) {
        this.wDir *= -1;
        this.wTo.set(this.wDir > 0 ? CX + 3.5 : CX - 4, FY, this.wDir > 0 ? CZ + 2.2 : CZ - 0.2);
        this.waitress.locomote(0);
      } else {
        const step = Math.min(1.15 * dt, dist);
        this.wPos.x += (dx / dist) * step; this.wPos.z += (dz / dist) * step;
        this.waitress.object.position.copy(this.wPos);
        this.waitress.object.rotation.y = Math.atan2(dx, dz);
        this.waitress.locomote(1.15);
      }
    }
    if (this.phase === 'serving') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) this.endShift(false);
    }
    this.mealCd = Math.max(0, this.mealCd - dt);
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearDiner = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 12 * 12;
    if (onFoot && nearDiner && this.open()) {
      const it = (this.game as any).interact;
      if (this.phase === 'serving') {
        const t = TRACKS[this.chosen];
        for (let i = 0; i < 3; i++) {
          if (!this.available[i]) continue;
          it?.offer({ id: `diner-order-${i}`, x: this.X(-4.2 + i * 4.2), y: 1, z: this.Z(-0.35), r: 1.8, priority: 5, label: `Serve ${TRACKS[i].dish} (${TRACKS[i].tag} track)`, act: () => this.serveOrder(i) });
        }
        this.setHud(`${t.name.toUpperCase()} ${this.served}/${t.need} - ${Math.max(0, Math.ceil(this.timeLeft))}s - ${t.price} each`);
      } else if (this.phase === 'pick') {
        for (let i = 0; i < 3; i++) {
          it?.offer({ id: `diner-pick-${i}`, x: this.X(-4.2 + i * 4.2), y: 1, z: this.Z(-0.35), r: 1.8, priority: 5, label: `${TRACKS[i].tag}: ${TRACKS[i].name} - ${TRACKS[i].need} orders, ${TRACKS[i].price} each`, act: () => this.pickTrack(i) });
        }
        this.setHud('Pick your track - its price sets every order');
      } else {
        it?.offer({ id: 'diner-meal', x: this.X(-4.8), y: 1, z: this.Z(-0.35), r: 2.4, priority: 3, label: `Meal - ${MEAL_PRICE} dollars, heals to full`, act: () => this.buyMeal() });
        it?.offer({ id: 'diner-shift', x: this.X(-5.4), y: 1, z: CZ, r: 2.4, priority: 4, label: 'Start Track Shift - pick a track, 120 seconds', act: () => this.startShift() });
        this.setHud(`Jukebox: ${TRACKS[this.ambient].name} - start a Track Shift`);
      }
    } else if (this.phase !== 'idle') {
      this.setHud(this.phase === 'pick' ? 'Pick your track at the counter' : `${TRACKS[this.chosen].name.toUpperCase()} ${this.served}/${TRACKS[this.chosen].need} - ${Math.max(0, Math.ceil(this.timeLeft))}s`);
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    if (this.car && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    for (const c of this.cols) this.game.world.removeCollider(c, false);
    this.cols.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.glowMat?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).diner;
  }
}
