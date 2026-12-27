/**
 * S147 — Firehall No. 7: a 24 x 14 m walk-in fire station at block centre
 * (-287, 205) in Rust Docks, north door at (-287, 197) facing -z. Built on the
 * Room / INTERIORS pattern (id 'firehall'), so InteriorLife opens the door and
 * portal-culls the room. Inside: an apparatus bay with 2 engines, a brass pole
 * slide from the watch-room platform, 4 hose reels, an SCBA wall, a kitchen
 * and a bunk room; 1 chief and 8 firefighters on routines (station work
 * 07:00-19:00, night watch 19:00-07:00, hose practice at midday). Real play:
 * a ground fire breaks out every 4-7 real minutes at a blipped prop within
 * 200 m — E at a hose reel takes the hose, hold E to spray and A/D to aim
 * the cone (fire HP falls 3/s inside the cone within 12 m; extinguish in
 * 90 s for 150-350 dollars). E at the pole slides down in 2 s; E at the
 * kitchen buys a 5 dollar coffee (+10 HP). Open 24 hours. debug() for the show.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Player } from '../entities/Player';

const CX = -287, CZ = 205;
const W = 24, D = 14, FY = 0.18, H = 4.2;
const RED = 0xc02028, DARKRED = 0x8a141c, STEEL = 0x8a9096, DARK = 0x22262c;
const CREAM = 0xd8d2c4, BRICK = 0x8a5a48, BRASS = 0xc9a23a, TAN = 0xc8b48a;
const COFFEE_PRICE = 5, FIRE_TIME = 90, FIRE_RANGE = 12;

interface Person { model: CharacterModel; phase: number; kind: 'chief' | 'crew' | 'practice'; }

const FIRE_SPOTS: [number, number][] = [
  [-287, 115], [-340, 160], [-235, 160], [-287, 295], [-350, 255],
  [-225, 255], [-380, 205], [-195, 205], [-330, 115], [-245, 295],
];

export class RoomFirehall implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private people: Person[] = [];
  private reels: { x: number; z: number }[] = [];
  private kitchenPos = { x: CX - 6.5, z: CZ + 5.2 };
  private polePos = { x: CX + 7.5, z: CZ - 4.5 };
  private fireGroup = new THREE.Group();
  private fireLight = new THREE.PointLight(0xff7a2a, 0, 22, 1.6);
  private spray = new THREE.Group();
  private fireActive = false;
  private fireHp = 30;
  private fireLeft = 0;
  private fireX = 0;
  private fireZ = 0;
  private nextFire = 150;
  private hose = false;
  private spraying = false;
  private sprayYaw = 0;
  private sliding = 0;
  private slideFromY = 0;
  private slides = 0;
  private visible = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).firehall = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd0c0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(28,10,8,.92);border:1px solid #ff5a3a;border-radius:10px;padding:12px 16px;color:#ffe2d4;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,90,58,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffb36a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#ff5a3a,#ffd23f)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1610;border:1px solid #ff5a3a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
    // fire visual lives in the world so it shows outside the portal-culled room
    const prop = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.1, 1.1), mats.std({ color: 0x3a4a3a, roughness: 0.8 }));
    prop.position.y = 0.55; prop.name = 'firehall-fire-prop'; this.fireGroup.add(prop);
    for (let i = 0; i < 3; i++) {
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.55 + i * 0.28, 2.2 + i * 0.8, 10),
        mats.basic({ color: i === 1 ? 0xffd23f : 0xff6a1a, transparent: true, opacity: 0.85, depthWrite: false }));
      flame.position.set((i - 1) * 0.45, 1.8 + i * 0.25, 0); flame.name = `firehall-flame-${i}`;
      this.fireGroup.add(flame);
    }
    this.fireLight.position.y = 2.2; this.fireGroup.add(this.fireLight);
    this.fireGroup.visible = false; this.game.gfx.scene.add(this.fireGroup);
    // water cone: additive cylinder laid along +Z from the group origin
    const coneGeo = new THREE.CylinderGeometry(0.35, 1.15, 12, 12, 1, true);
    coneGeo.rotateX(Math.PI / 2); coneGeo.translate(0, 0, 6);
    const cone = new THREE.Mesh(coneGeo, mats.basic({ color: 0x9ad8ff, transparent: true, opacity: 0.4, side: THREE.DoubleSide, depthWrite: false }));
    cone.name = 'firehall-spray'; this.spray.add(cone);
    this.spray.visible = false; this.game.gfx.scene.add(this.spray);
  }

  debug() {
    return {
      active: true, visible: this.visible, x: CX, z: CZ, crew: this.people.length,
      fighting: this.fireActive, fireHp: this.fireActive ? Math.round(this.fireHp) : 0,
      fireLeft: this.fireActive ? Math.round(this.fireLeft) : 0, hose: this.hose,
      slides: this.slides, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private night() { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 7; }
  private groundY(x: number, z: number) { try { return (this.game.city as any).heightAt?.(x, z) ?? 0; } catch { return 0; } }

  private build() {
    const root = new THREE.Group(); root.name = 'firehall-root'; this.game.gfx.scene.add(root);
    const r = new Room('Firehall', this.game.world, root, 0xffe0b0);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // polished-concrete floor tiles
    for (let i = 0; i < 40; i++) for (let j = 0; j < 23; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? 0x9a958c : 0x8f8a80, 0, 0, 4);
    // south wall (kitchen west, bunks east), side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, BRICK);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, BRICK);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      for (const v of [-4.5, 0, 4.5]) { // bay windows
        k.box(this.X(s * HW), FY, this.Z(v), 0.16, 1.05, 3.2, 0x6a4038);
        k.box(this.X(s * HW), FY + 2.9, this.Z(v), 0.16, H - 2.9, 3.2, 0x6a4038);
        k.box(this.X(s * (HW + 0.05)), FY + 1.05, this.Z(v), 0.06, 0.05, 3.2, RED, 0, 1.2);
        r.window(this.X(s * HW), FY + 1.8, this.Z(v), s, 0, 1.6);
        pane(r.ext, this.X(s * (HW + 0.05)), FY + 1.05, this.Z(v), 0.04, 1.5, 3.2, 'firehall-glass');
        r.impostor(glowPanel(this.X(s * (HW + 0.25)), FY + 1.05, this.Z(v), 0.04, 1.5, 3.2, 0xff8a5a, 'firehall-impostor'));
      }
    }
    // north wall with door gap at u=0, raised bay doors either side
    for (const s of [-1, 1]) {
      for (const u of [s * 6.5, s * 10.5]) {
        k.box(this.X(u), FY, this.Z(-HD), 3.6, H, 0.15, BRICK);
        r.solid(this.X(u), FY, this.Z(-HD), 1.8, H / 2, 0.08);
        k.box(this.X(u), FY, this.Z(-HD - 0.1), 3.2, 2.9, 0.1, 0xb8bcc0, 0, 0.8); // raised roll-up door
        for (let row = 0; row < 4; row++) k.box(this.X(u), FY + 0.5 + row * 0.7, this.Z(-HD - 0.16), 3.2, 0.08, 0.02, DARK);
      }
    }
    k.box(CX, FY + 3.0, this.Z(-HD), 2.4, H - 3.0, 0.15, BRICK);
    r.solid(CX, FY + 3.0, this.Z(-HD), 1.2, (H - 3.0) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xd8d2c8, true);
    for (const u of [-9, -4, 1, 6, 10]) for (const v of [-4.5, 4.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.8, 4.6);
    for (const [u, v] of [[-8, 0], [0, -3], [5, 2]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.6, DARK, 3.6);
    // ---- 2 fire engines along the west wall ----
    for (let e = 0; e < 2; e++) {
      const x = this.X(-10.3), z = this.Z(e === 0 ? -3.2 : 3.2);
      k.box(x, FY + 0.5, z, 2.1, 1.5, 5.4, RED);
      k.box(x, FY + 1.6, z - 2.2, 2.0, 0.9, 1.6, DARKRED); // cab
      k.box(x, FY + 1.15, z - 2.95, 1.9, 0.7, 0.08, 0x9ad8e8, 0, 1.3); // windshield
      k.box(x, FY + 1.5, z, 2.2, 0.12, 4.6, 0xffffff, 0, 0.9); // stripe
      k.box(x, FY + 2.2, z + 1.2, 0.5, 0.5, 2.4, STEEL); // ladder
      for (const dz of [-1.8, 1.8]) for (const s of [-1, 1]) k.prism(x + s * 1.05, FY + 0.42, z + dz, 0.42, 0.3, DARK, 12);
      r.solid(x, FY, z, 1.1, 0.8, 2.7);
      r.look(x + 1.5, FY, z, Math.PI / 2);
    }
    // ---- 4 hose reels + SCBA wall on the east wall ----
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.5 + i * 3);
      this.reels.push({ x: this.X(10.4), z });
      k.box(this.X(10.9), FY, z, 0.7, 1.2, 1.4, STEEL);
      k.box(this.X(10.9), FY + 1.2, z, 0.8, 0.08, 1.5, DARK);
      k.prism(this.X(10.55), FY + 0.85, z, 0.48, 0.14, RED, 12);
      k.box(this.X(10.4), FY + 0.85, z, 0.3, 0.5, 0.9, 0x3a6a8a);
      r.solid(this.X(10.9), FY, z, 0.4, 0.6, 0.7);
      r.look(this.X(10.3), FY, z, -Math.PI / 2);
    }
    for (let i = 0; i < 5; i++) {
      const x = this.X(3 + i * 1.3);
      k.box(x, FY, this.Z(-6.4), 0.6, 2.1, 0.3, 0x6a7068); // SCBA cylinders
      k.lump(x, FY + 2.1, this.Z(-6.4), 0.16, 0.25, 0.16, STEEL, 0, 0.4);
    }
    // ---- brass pole + watch-room platform ----
    const px = this.polePos.x, pz = this.polePos.z;
    k.box(px, FY + 2.6, pz, 2.6, 0.15, 2.6, TAN);
    for (const [dx, dz] of [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2], [1.2, 1.2]] as [number, number][]) k.box(px + dx, FY + 2.6, pz + dz, 0.1, 0.8, 0.1, BRASS);
    k.box(px, FY, pz - 1.6, 2.6, 0.12, 0.12, BRASS); // ladder hint at the foot
    r.solid(px, FY, pz, 1.3, 0.08, 1.3);
    r.look(px, FY, pz + 1.6, 0);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, H - 0.4, 12), mats.std({ color: BRASS, roughness: 0.25, metalness: 0.9 }));
    pole.position.set(px, FY + (H - 0.4) / 2, pz); pole.name = 'firehall-pole'; r.group.add(pole);
    // ---- chief desk + bunk room (south-east) ----
    k.box(this.X(-6), FY, this.Z(-5.4), 3.4, 0.85, 0.9, 0x9a6a42);
    k.box(this.X(-6), FY + 0.85, this.Z(-5.4), 3.6, 0.06, 1.0, TAN, 0, 0.4);
    k.lump(this.X(-6.9), FY + 0.91, this.Z(-5.4), 0.3, 0.18, 0.25, 0x9ad8ff, 0, 1.6);
    r.solid(this.X(-6), FY, this.Z(-5.4), 1.7, 0.45, 0.45);
    for (let i = 0; i < 3; i++) {
      const x = this.X(4.5 + i * 2.1);
      k.box(x, FY, this.Z(5.9), 1.8, 0.4, 0.8, STEEL);
      k.box(x, FY + 0.4, this.Z(5.9), 1.8, 0.12, 0.8, 0x7a4a3a);
      k.box(x, FY + 1.3, this.Z(5.9), 1.8, 0.08, 0.8, TAN);
      r.solid(x, FY, this.Z(5.9), 0.95, 0.2, 0.45);
    }
    // ---- kitchen along the south wall (west) ----
    const kx = this.kitchenPos.x, kz = this.kitchenPos.z;
    k.box(kx, FY, kz, 5.4, 1.0, 0.9, 0x9a9488);
    k.box(kx, FY + 1.0, kz, 5.6, 0.06, 1.0, 0xd8c8a8);
    k.box(kx - 1.6, FY + 1.06, kz, 1.0, 0.6, 0.7, DARK);
    k.lump(kx - 1.6, FY + 1.06, kz, 0.22, 0.22, 0.22, 0xff7a3a, 0, 1.2);
    k.box(kx + 1.4, FY + 1.06, kz, 0.7, 0.45, 0.5, STEEL);
    k.lump(kx + 1.4, FY + 1.3, kz, 0.14, 0.2, 0.14, 0x7fe8ff, 0, 1.6);
    r.solid(kx, FY, kz, 2.7, 0.5, 0.45);
    r.look(kx, FY, kz - 1.3, Math.PI);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 3.0, doorMaterial(), RED);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-6), y: FY, z: this.Z(-4.4), yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    // exterior shell + sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a352c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, RED); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, RED); }
    roomShell(r, ex, 0x8a5a48);
    ex.flush(r.ext, 'firehall-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#2a0608'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff3a2a'; g.shadowBlur = 18; g.fillStyle = '#ffe2d4'; g.fillText('FIREHALL NO. 7', 384, 50);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.14); sign.name = 'firehall-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }
  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('worker', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.X(-6), this.Z(-4.4), 0, 'idle', 'chief');
    const spots: [number, number, number, Person['kind']][] = [
      [-9.2, -3.2, Math.PI / 2, 'crew'], [-9.2, 3.2, Math.PI / 2, 'crew'],
      [10.2, -3.2, -Math.PI / 2, 'practice'], [10.2, 0, -Math.PI / 2, 'practice'],
      [0, -4.5, 0.3, 'crew'], [2.5, 3.5, -0.4, 'crew'], [-3, 3.5, 0.5, 'crew'],
      [4.5, 5.2, Math.PI, 'crew'], [7.5, 5.2, Math.PI, 'crew'],
    ];
    spots.forEach(([u, v, yaw, kind], i) => this.person(i % 2 ? MODELS.woman : MODELS.man, i % 2 === 1, this.X(u), this.Z(v), yaw, i % 3 ? 'idle' : 'walk', kind));
  }

  private tickRoom(t: number, dt: number) {
    const h = this.game.gfx.timeOfDay;
    const midday = h >= 11 && h < 14;
    for (let i = 0; i < this.people.length; i++) {
      const p = this.people[i];
      // night watch: chief + two crew only
      const onDuty = !this.night() || i < 3;
      p.model.object.visible = onDuty;
      if (!onDuty) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'practice' && midday) o.position.y = FY + Math.abs(Math.sin(t * 4.5 + p.phase)) * 0.09;
      else if (p.kind === 'chief') o.rotation.y = Math.sin(t * 0.4 + p.phase) * 0.3;
      else o.rotation.y += Math.sin(t * 0.25 + p.phase) * 0.002;
    }
  }

  private startFire() {
    const s = FIRE_SPOTS[(Math.random() * FIRE_SPOTS.length) | 0];
    this.fireX = s[0]; this.fireZ = s[1];
    this.fireActive = true; this.fireHp = 30; this.fireLeft = FIRE_TIME;
    this.fireGroup.position.set(this.fireX, this.groundY(this.fireX, this.fireZ), this.fireZ);
    this.fireGroup.visible = true;
    this.game.bus.emit('toast', { big: 'FIRE!', small: `Prop burning at ${this.fireX}, ${this.fireZ} — grab a hose reel, extinguish in ${FIRE_TIME} s` });
    this.nextFire = 240 + Math.random() * 180;
  }

  private endFire(pay: boolean) {
    this.fireActive = false; this.fireGroup.visible = false; this.fireLight.intensity = 0;
    if (pay) {
      const gain = 150 + Math.round(Math.random() * 200);
      this.game.bus.emit('cash', { amount: gain, reason: 'fire extinguished' });
      this.game.bus.emit('toast', { big: 'FIRE OUT!', small: `Prop saved — +${gain} dollars` });
    } else this.game.bus.emit('toast', { big: 'BURNED OUT', small: 'The prop burned out on its own' });
  }

  private updateSlide(dt: number) {
    this.sliding -= dt;
    const k = Math.max(0, Math.min(1, 1 - this.sliding / 2));
    const y = this.slideFromY + (FY - this.slideFromY) * k * k;
    this.game.player.body.setTranslation({ x: this.polePos.x, y: y + Player.HALF_H + Player.RADIUS, z: this.polePos.z }, true);
    this.game.player.position.set(this.polePos.x, y, this.polePos.z);
    this.game.player.velocity.set(0, 0, 0);
    this.spray.visible = false;
    if (this.sliding <= 0) {
      this.game.player.frozen = false;
      this.game.shake += 0.15;
      this.game.bus.emit('toast', { big: 'POLE SLIDE!', small: 'Watch-room to bay in two seconds flat' });
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff5a3a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    if (this.sliding > 0) { this.updateSlide(dt); return; }
    // fire lifecycle
    if (this.fireActive) {
      this.fireLeft -= dt;
      this.game.frameBlips.push({ x: this.fireX, z: this.fireZ, color: '#ff3a2a' });
      const f = 0.9 + Math.sin(this.game.time * 13) * 0.12;
      this.fireGroup.scale.set(f, 1 + Math.sin(this.game.time * 9) * 0.15, f);
      this.fireLight.intensity = 40 + Math.sin(this.game.time * 11) * 14;
      if (this.fireLeft <= 0) { if (this.hose) this.hose = false; this.endFire(false); }
    } else {
      this.nextFire -= dt;
      if (this.nextFire <= 0) this.startFire();
    }
    // hose spraying
    this.spraying = false;
    if (this.hose && this.fireActive && !this.game.player.vehicle) {
      this.sprayYaw += this.game.input.axis('KeyA', 'KeyD') * 2.2 * dt;
      if (this.game.input.down('KeyE')) {
        this.spraying = true;
        this.spray.position.set(p.x, p.y + 1.15, p.z);
        this.spray.rotation.y = this.sprayYaw;
        this.spray.visible = true;
        const dx = this.fireX - p.x, dz = this.fireZ - p.z, d = Math.hypot(dx, dz);
        if (d < FIRE_RANGE) {
          const dot = (Math.sin(this.sprayYaw) * dx + Math.cos(this.sprayYaw) * dz) / Math.max(0.1, d);
          if (dot > 0.75) {
            this.fireHp -= 3 * dt;
            if (this.fireHp <= 0) { this.hose = false; this.endFire(true); }
          }
        }
      } else this.spray.visible = false;
      if (this.hose && this.fireActive) {
        const body = `AIM A/D · HOLD E to spray — fire HP ${Math.max(0, Math.ceil(this.fireHp))} · ${Math.max(0, Math.ceil(this.fireLeft))} s left`;
        if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
        this.pTitle.textContent = 'HOSE DOWN';
        this.panel.style.display = 'block';
        this.pFill.style.width = `${(Math.max(0, this.fireHp) / 30 * 100).toFixed(1)}%`;
      } else { this.panel.style.display = 'none'; this.lastBody = ''; }
    } else this.spray.visible = false;
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    let nearReel = false;
    for (const r of this.reels) if (this.dist(r.x, r.z) < 2.4) { nearReel = true; break; }
    const nearPole = this.dist(this.polePos.x, this.polePos.z) < 2.6;
    const nearKitchen = this.dist(this.kitchenPos.x, this.kitchenPos.z - 1.3) < 2.5;
    this.hint.textContent = this.hose ? 'F — drop the hose' :
      nearReel ? (this.fireActive ? 'E — take the hose, hold E to spray' : 'Hose reel — no fire right now') :
      nearPole ? 'E — slide the brass pole' :
      nearKitchen ? `E — Coffee · ${COFFEE_PRICE} dollars · +10 HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (this.hose && this.game.input.pressed('KeyF')) { this.hose = false; this.game.bus.emit('toast', { big: 'HOSE DOWN', small: 'Reel it back in' }); return; }
    if (!this.game.input.pressed('KeyE')) return;
    if (nearReel && !this.hose) {
      this.hose = true;
      // aim at the fire if there is one, else face the door
      if (this.fireActive) this.sprayYaw = Math.atan2(this.fireX - p.x, this.fireZ - p.z);
      else this.sprayYaw = Math.PI;
      this.game.bus.emit('toast', { big: 'HOSE UP!', small: 'Hold E to spray · A/D to aim' });
    } else if (nearPole) {
      this.sliding = 2; this.slideFromY = FY + 2.6; this.slides++;
      this.game.player.frozen = true;
      this.game.player.teleport(new THREE.Vector3(this.polePos.x, this.slideFromY, this.polePos.z));
    } else if (nearKitchen) {
      if (this.game.player.cash < COFFEE_PRICE) this.game.bus.emit('toast', { big: 'KITCHEN', small: `Coffee is ${COFFEE_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -COFFEE_PRICE, reason: 'firehall coffee' });
        const maxHp = (this.game.player as any).maxHealth ?? 100;
        this.game.player.health = Math.min(maxHp, this.game.player.health + 10);
        this.game.bus.emit('toast', { big: 'COFFEE UP!', small: '+10 HP — back on watch' });
      }
    }
  }
}
