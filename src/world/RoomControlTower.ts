/**
 * S193 — The Fortuna Airfield control tower. A 12 m walk-in tower on the
 * Fortuna Airstrip (STRIP centre -450, 1982, yaw pi/2, 600 x 30 m, surface
 * y 4, verified in IslandLayout.ts / AIRSTRIPS): spiral stair around a central
 * pole to a glass cab facing the runway. Radar screen (canvas, blips every 2 s),
 * 3 radio consoles, a windsock gauge, a flight log desk and a coffee cart;
 * 1 controller + 4 ground crew on 06:00-23:00 routines.
 * DO: press E at a console for a 5-minute ATC shift — 6 aircraft arrive in
 * order, A/D picks the runway (EAST / WEST / HOLD), hold E for 2 s to clear
 * each, a wrong runway resets that aircraft, landing all 6 pays 200-450
 * dollars. Press E at the log desk for a 5-dollar weather report (+10 HP,
 * 30 s cooldown); press E at the coffee cart for an 8-dollar coffee (+20 HP).
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { STRIP } from './IslandLayout';

const CX = STRIP.x, CZ = STRIP.z; // -450, 1982
const CAB = 5.6; // cab square side
const WOOD = 0x8a6a42, WOOD_D = 0x5a4022, STEEL = 0x8a9096, IRON = 0x2a2e34;
const WALLC = 0xd8d2c0, WALL2 = 0xb8b0a0, DARK = 0x1c1f26, CREAM = 0xf0e8d8;
const ORANGE = 0xd8601a, TEAL = 0x1f8a8a, AMBER = 0xffc95a, GREEN = 0x3ad06a;
const RUNWAYS = ['EAST', 'WEST', 'HOLD'] as const;

interface Person { model: CharacterModel; spot: [number, number, number]; phase: number; }

export class RoomControlTower implements System {
  private room!: Room;
  private gy = STRIP.y; // runway surface, 4 m
  private deckY = 0; // cab floor
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div');
  private pBody = document.createElement('div');
  private pFill = document.createElement('div');
  private signMat!: THREE.MeshStandardMaterial;
  private radarCanvas!: HTMLCanvasElement;
  private radarCtx!: CanvasRenderingContext2D;
  private radarTex!: THREE.CanvasTexture;
  private windsock!: THREE.Group;
  private people: Person[] = [];
  private consoles: { x: number; z: number }[] = [];
  private logDesk = { x: CX - 2.0, z: CZ - 1.8 };
  private coffee = { x: CX - 2.1, z: CZ + 2.0 };
  private visible = false;
  private shiftLeft = 0;
  private aircraft: (typeof RUNWAYS)[number][] = [];
  private cleared = 0;
  private sel = 0;
  private hold = 0;
  private wrongCd = 0;
  private weatherCd = 0;
  private coffeeCd = 0;
  private radarTimer = 0;
  private blipSeed: number[] = [];
  private lastBody = '';
  private shiftStartX = 0;
  private shiftStartZ = 0;

  constructor(private game: Game) {
    (game as any).controlTower = this;
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* STRIP.y fallback */ }
    this.deckY = this.gy + 12;
    for (let i = 0; i < 8; i++) this.blipSeed.push(Math.random() * Math.PI * 2);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bfe8ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(8,22,34,.94);border:1px solid #3a9ac0;border-radius:10px;padding:12px 16px;color:#d8f2ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(58,154,192,.35)';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#8ad8f8;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#1f7ab8,#8ad8f8)';
    const bar = document.createElement('div');
    bar.style.cssText = 'height:14px;margin-top:10px;background:#102a3a;border:1px solid #3a9ac0;border-radius:7px;overflow:hidden';
    bar.appendChild(this.pFill); this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.shiftLeft > 0, visible: this.visible, aircraft: this.cleared, onDuty: this.open(), shift: this.shiftLeft > 0, x: CX, z: CZ, deckY: +this.deckY.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private atCab(x: number, z: number) { return this.dist(x, z) < 2.2 && Math.abs(this.game.player.position.y - this.deckY) < 1.8; }
  private solidRot(x: number, y: number, z: number, hx: number, hy: number, hz: number, yaw: number) {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz)
      .setTranslation(x, y, z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(0.9));
  }

  private build() {
    const root = new THREE.Group(); root.name = 'control-tower-root'; this.game.gfx.scene.add(root);
    const r = new Room('Fortuna Control Tower', this.game.world, root, 0xbfe8ff);
    this.room = r;
    const k = r.kit;
    const y0 = this.gy + 0.12; // shaft floor top
    const top = this.deckY;
    // Shaft: ground disc, central pole, wall lining (north gap = entry).
    k.prism(CX, this.gy, CZ, 2.55, 0.12, 0x9a968c, 16);
    k.prism(CX, y0, CZ, 0.32, top - y0, IRON, 10);
    r.solid(CX, y0, CZ, 0.32, (top - y0) / 2, 0.32);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
      if (i === 0) continue; // north doorway passage
      const rr = 2.3;
      k.boxC(CX + Math.cos(a) * rr, (y0 + top) / 2, CZ + Math.sin(a) * rr, (2 * Math.PI * rr / 12) + 0.06, top - y0, 0.08, i % 2 ? WALLC : WALL2, Math.PI / 2 - a);
      if (i % 3 === 0) k.boxC(CX + Math.cos(a) * (rr - 0.05), y0 + 2.4, CZ + Math.sin(a) * (rr - 0.05), 0.55, 0.8, 0.03, 0xfff0c8, Math.PI / 2 - a, 0, 0, 1.5);
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
      if (i === 0) continue;
      this.solidRot(CX + Math.cos(a) * 2.15, (y0 + top) / 2, CZ + Math.sin(a) * 2.15, 1.15, (top - y0) / 2 + 0.6, 0.08, Math.PI / 2 - a);
    }
    // Spiral stair: 0.22 m risers around the pole, 10 steps per turn.
    const n = Math.max(8, Math.ceil((top - y0) / 0.22));
    const rise = (top - y0) / n, stepAngle = (Math.PI * 2) / 10;
    for (let s = 0; s < n; s++) {
      const a = -Math.PI / 2 - s * stepAngle;
      const x = CX + Math.cos(a) * 1.35, z = CZ + Math.sin(a) * 1.35, y = y0 + rise * (s + 1);
      k.boxC(x, y - 0.045, z, 0.95, 0.09, 0.95, s % 2 ? WOOD : WOOD_D, Math.PI / 2 - a);
      this.solidRot(x, y - 0.03, z, 0.48, 0.06, 0.48, Math.PI / 2 - a);
      if (s % 10 === 0) { const px = CX + Math.cos(a) * 1.82, pz = CZ + Math.sin(a) * 1.82; k.prism(px, y, pz, 0.045, 0.9, IRON, 6); }
    }
    r.lamp(CX, y0 + 2.2, CZ, 3.2); r.lamp(CX, top - 4, CZ, 3.0); r.lamp(CX, top + 2.4, CZ, 4.2);
    // Cab: deck, solid north + west walls, glass east + south facing the runway.
    k.box(CX, top - 0.12, CZ, CAB, 0.12, CAB, 0x6a7078);
    k.box(CX, top, CZ - CAB / 2, CAB, 3.2, 0.14, WALLC);
    k.box(CX - CAB / 2, top, CZ, 0.14, 3.2, CAB, WALL2);
    r.solid(CX, top, CZ - CAB / 2, CAB / 2, 1.6, 0.08); r.solid(CX - CAB / 2, top, CZ, 0.08, 1.6, CAB / 2);
    pane(r.ext, CX + CAB / 2, top, CZ, 0.03, 3.0, CAB - 0.3, 'control-tower-glass-east');
    pane(r.ext, CX, top, CZ + CAB / 2, CAB - 0.3, 3.0, 0.03, 'control-tower-glass-south');
    r.window(CX + CAB / 2, top + 1.6, CZ, 1, 0, CAB / 2);
    r.window(CX, top + 1.6, CZ + CAB / 2, 0, 1, CAB / 2);
    r.impostor(glowPanel(CX, top + 0.4, CZ + CAB / 2 + 0.25, CAB - 0.6, 2.6, 0.02, 0x9ad8f8, 'control-tower-impostor'));
    k.box(CX, top + 3.2, CZ, CAB + 0.4, 0.14, CAB + 0.4, IRON);
    // 3 radio consoles along the east glass (one InstancedMesh of screens).
    const screenGeo = new THREE.BoxGeometry(0.62, 0.42, 0.05);
    const screenMat = mats.std({ color: 0x0c2a3a, emissive: TEAL, emissiveIntensity: 1.4, roughness: 0.3 });
    const screens = new THREE.InstancedMesh(screenGeo, screenMat, 3);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < 3; i++) {
      const z = CZ - 1.6 + i * 1.6;
      k.box(CX + 2.1, top, z, 1.1, 0.95, 1.4, WOOD_D);
      k.box(CX + 2.1, top + 0.95, z, 1.2, 0.06, 1.5, WOOD);
      k.lump(CX + 2.1, top + 1.05, z - 0.4, 0.05, 0.12, 0.05, AMBER, 0, 1.6);
      r.solid(CX + 2.1, top, z, 0.55, 0.5, 0.7);
      m4.makeRotationY(-Math.PI / 2); m4.setPosition(CX + 2.0, top + 1.45, z); screens.setMatrixAt(i, m4);
      this.consoles.push({ x: CX + 1.5, z });
    }
    screens.instanceMatrix.needsUpdate = true; screens.name = 'control-tower-screens'; r.group.add(screens);
    r.look(CX + 1.4, top, CZ, -Math.PI / 2);
    // Radar screen (canvas) on the north wall.
    this.radarCanvas = document.createElement('canvas'); this.radarCanvas.width = 256; this.radarCanvas.height = 256;
    this.radarCtx = this.radarCanvas.getContext('2d')!;
    this.radarTex = new THREE.CanvasTexture(this.radarCanvas);
    const radar = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.7),
      new THREE.MeshStandardMaterial({ map: this.radarTex, emissive: 0xffffff, emissiveMap: this.radarTex, emissiveIntensity: 1.1, roughness: 0.4 }));
    radar.position.set(CX - 1.6, top + 1.9, CZ - CAB / 2 + 0.1); radar.name = 'control-tower-radar'; r.group.add(radar);
    k.box(CX - 1.6, top, CZ - CAB / 2 + 0.16, 1.9, 1.0, 0.3, DARK); r.solid(CX - 1.6, top, CZ - CAB / 2 + 0.16, 0.95, 0.5, 0.16);
    this.drawRadar(0);
    // Flight log desk + coffee cart.
    k.box(this.logDesk.x, top, this.logDesk.z, 1.6, 1.0, 0.8, WOOD_D); k.box(this.logDesk.x, top + 1.0, this.logDesk.z, 1.7, 0.06, 0.9, WOOD);
    k.box(this.logDesk.x - 0.3, top + 1.06, this.logDesk.z, 0.6, 0.22, 0.45, CREAM, 0, 0.4);
    k.lump(this.logDesk.x + 0.5, top + 1.06, this.logDesk.z, 0.08, 0.1, 0.08, 0x7dff9a, 0, 1.6);
    r.solid(this.logDesk.x, top, this.logDesk.z, 0.8, 0.5, 0.4);
    k.box(this.coffee.x, top, this.coffee.z, 1.3, 0.9, 0.8, TEAL); k.prism(this.coffee.x - 0.3, top + 0.9, this.coffee.z, 0.1, 0.22, STEEL, 10);
    k.lump(this.coffee.x + 0.35, top + 0.95, this.coffee.z, 0.12, 0.14, 0.12, CREAM, 0, 0.8);
    r.solid(this.coffee.x, top, this.coffee.z, 0.65, 0.45, 0.4);
    // Windsocks gauge on the west wall + ground-floor dressing.
    k.prism(CX - CAB / 2 + 0.12, top, CZ + 1.2, 0.04, 1.4, IRON, 6);
    k.lump(CX - CAB / 2 + 0.12, top + 1.45, CZ + 1.2, 0.16, 0.1, 0.16, 0x7dff9a, 0, 1.6);
    k.prism(CX + 1.5, y0, CZ + 1.2, 0.38, 0.85, 0x6a4a2a, 10);
    k.box(CX - 1.5, y0, CZ + 1.3, 0.7, 0.7, 0.7, WOOD_D);
    r.solid(CX + 1.5, y0, CZ + 1.2, 0.38, 0.43, 0.38); r.solid(CX - 1.5, y0, CZ + 1.3, 0.35, 0.35, 0.35);
    r.door('swing', CX, this.gy, CZ - 2.55, 0, -1, 1.4, 2.4, doorMaterial(), 0x8a5a34);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - CAB / 2 - 0.2, this.gy, CZ - CAB / 2 - 0.2),
      new THREE.Vector3(CX + CAB / 2 + 0.2, top + 3.4, CZ + CAB / 2 + 0.2),
      { x: this.logDesk.x, y: top, z: this.logDesk.z, yaw: 0 },
      { x: CX, z: CZ - CAB / 2, nx: 0, nz: -1, dist: 35 });
    // Exterior: shaft bands, cab frame, antenna, windsock pole + sign.
    const ex = new DressKit(256);
    for (let b = 0; b < 3; b++) ex.prism(CX, this.gy + b * 4, CZ, 2.55 - b * 0.12, 4.02, b % 2 ? 0xe8e2d2 : ORANGE, 16);
    ex.box(CX + CAB / 2, top, CZ, 0.18, 3.4, CAB + 0.2, IRON);
    ex.box(CX, top, CZ + CAB / 2, CAB + 0.2, 3.4, 0.18, IRON);
    ex.box(CX, top + 3.4, CZ, CAB + 0.4, 0.14, CAB + 0.4, IRON);
    ex.prism(CX - 2.2, top + 3.4, CZ - 2.2, 0.05, 2.6, STEEL, 6);
    ex.prism(CX - 2.2, this.gy, CZ - 3.2, 0.06, 1.6, STEEL, 6);
    ex.flush(r.ext, 'control-tower-ext', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 72, (g) => {
      g.fillStyle = '#0a2436'; g.fillRect(0, 0, 640, 72);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#3a9ac0'; g.shadowBlur = 14; g.fillStyle = '#d8f2ff'; g.fillText('FORTUNA AIRFIELD', 320, 38);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.0, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 0.59), this.signMat);
    sign.position.set(CX, this.gy + 3.6, CZ - 2.72); sign.rotation.y = Math.PI; sign.name = 'control-tower-sign'; r.ext.add(sign);
    this.windsock = new THREE.Group(); this.windsock.position.set(CX - 2.2, this.gy + 1.6, CZ - 3.2); this.windsock.name = 'control-tower-windsock';
    const sock = new THREE.Mesh(new THREE.ConeGeometry(0.22, 1.1, 8), mats.std({ color: ORANGE, roughness: 0.6 }));
    sock.rotation.z = Math.PI / 2; sock.position.x = 0.55; this.windsock.add(sock); r.ext.add(this.windsock);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number): Person {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('worker', female, () => 0.13 + this.people.length * 0.11));
    m.object.position.set(x, this.deckY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    const p: Person = { model: m, spot: [x, this.deckY, z], phase: this.people.length * 1.41 };
    this.people.push(p); return p;
  }

  private buildPeople() {
    this.person(MODELS.man, false, CX - 1.6, CZ - 1.5, Math.PI); // controller at the radar
    this.person(MODELS.woman, true, CX + 1.4, CZ - 1.6, -Math.PI / 2);
    this.person(MODELS.man, false, CX + 1.4, CZ, -Math.PI / 2);
    this.person(MODELS.woman, true, CX + 1.9, CZ + 1.9, -Math.PI / 2); // cab window
    this.person(MODELS.man, false, this.logDesk.x - 0.6, this.logDesk.z + 0.9, 0);
  }

  private drawRadar(t: number) {
    const g = this.radarCtx; if (!g) return;
    g.fillStyle = '#04180f'; g.fillRect(0, 0, 256, 256);
    g.strokeStyle = 'rgba(80,255,140,.7)'; g.lineWidth = 1;
    for (const rr of [30, 60, 90, 118]) { g.beginPath(); g.arc(128, 128, rr, 0, Math.PI * 2); g.stroke(); }
    g.beginPath(); g.moveTo(128, 0); g.lineTo(128, 256); g.moveTo(0, 128); g.lineTo(256, 128); g.stroke();
    const sw = (t % 6) / 6 * Math.PI * 2;
    g.strokeStyle = '#8dffb0'; g.lineWidth = 2; g.beginPath(); g.moveTo(128, 128);
    g.lineTo(128 + Math.cos(sw) * 118, 128 + Math.sin(sw) * 118); g.stroke();
    for (let i = 0; i < 6; i++) {
      const a = this.blipSeed[i] + t * (0.05 + (i % 3) * 0.03), rr = 45 + ((i * 23 + Math.floor(t * 2)) % 60);
      g.fillStyle = '#ff5a5a'; g.beginPath(); g.arc(128 + Math.cos(a) * rr, 128 + Math.sin(a) * rr, 3, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = '#8dffb0'; g.font = 'bold 11px monospace'; g.fillText('FORTUNA RADAR', 8, 16);
    this.radarTex.needsUpdate = true;
  }

  private tickRoom(t: number, dt: number) {
    if (this.windsock) this.windsock.rotation.y = Math.sin(t * 0.3) * 0.45 + Math.sin(t * 1.7) * 0.08;
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    const show = near && this.open();
    for (const pr of this.people) {
      pr.model.object.visible = show;
      if (show) { pr.model.object.position.set(pr.spot[0], pr.spot[1], pr.spot[2]); pr.model.object.rotation.y = Math.sin(t * 0.5 + pr.phase) * 0.15 + (pr.spot[0] > CX + 1 ? -Math.PI / 2 : Math.PI); pr.model.update(dt); }
    }
    if (show) { this.radarTimer += dt; if (this.radarTimer >= 2) { this.radarTimer = 0; this.drawRadar(t); } }
  }

  private endShift(ok: boolean) {
    if (ok && this.cleared >= this.aircraft.length) {
      const pay = 200 + Math.round(250 * Math.max(0, this.shiftLeft / 300));
      this.game.bus.emit('cash', { amount: pay, reason: 'ATC shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `All 6 aircraft landed — paid ${pay} dollars` });
    } else this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: `${this.cleared} of 6 aircraft cleared — no pay` });
    this.shiftLeft = 0; this.hold = 0; this.panel.style.display = 'none'; this.lastBody = '';
  }

  private updateShift(dt: number) {
    this.shiftLeft -= dt;
    if (this.wrongCd > 0) this.wrongCd -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 3;
    const want = this.aircraft[this.cleared];
    if (this.game.input.down('KeyE')) {
      if (RUNWAYS[this.sel] === want) {
        this.hold += dt;
        if (this.hold >= 2) {
          this.hold = 0; this.cleared++;
          this.game.bus.emit('toast', { big: `CLEARED ${want}`, small: `${this.cleared} of 6 aircraft landed` });
          if (this.cleared >= this.aircraft.length) { this.endShift(true); return; }
        }
      } else {
        this.hold = 0;
        if (this.wrongCd <= 0) { this.wrongCd = 1.2; this.game.bus.emit('toast', { big: 'WRONG RUNWAY', small: `That aircraft needs ${want} — hold is reset` }); }
      }
    } else this.hold = Math.max(0, this.hold - dt * 2);
    this.pFill.style.width = `${(this.hold / 2) * 100}%`;
    const body = `Aircraft ${this.cleared + 1}/6 needs ${want} — A/D pick [${RUNWAYS[this.sel]}] · hold E (${this.hold.toFixed(1)}/2 s) · ${Math.max(0, Math.ceil(this.shiftLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    if (this.shiftLeft <= 0 || Math.hypot(this.game.player.position.x - this.shiftStartX, this.game.player.position.z - this.shiftStartZ) > 9 || Math.abs(this.game.player.position.y - this.deckY) > 2.2) this.endShift(this.shiftLeft <= 0 && this.cleared >= this.aircraft.length);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (this.signMat) this.signMat.emissiveIntensity = 0.9 + this.game.gfx.night * 0.6;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#3a9ac0' });
    if (this.weatherCd > 0) this.weatherCd -= dt;
    if (this.coffeeCd > 0) this.coffeeCd -= dt;
    if (this.shiftLeft > 0) { this.updateShift(dt); this.hint.style.opacity = '0'; return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    const open = this.open();
    const atConsole = this.consoles.some((c) => this.atCab(c.x, c.z));
    const atLog = this.atCab(this.logDesk.x, this.logDesk.z);
    const atCoffee = this.atCab(this.coffee.x, this.coffee.z);
    const nearShaft = Math.hypot(p.x - CX, p.z - CZ) < 4 && Math.abs(p.y - this.gy) < 2;
    this.hint.textContent = atConsole ? (open ? 'E — Start the ATC shift (5 min): A/D pick runway, hold E to clear 6 aircraft' : 'TOWER CLOSED — 06:00-23:00')
      : atLog ? (open ? 'E — Weather report · 5 dollars · +10 HP' : 'TOWER CLOSED — 06:00-23:00')
      : atCoffee ? (this.coffeeCd > 0 ? 'Coffee cart resting...' : 'E — Coffee · 8 dollars · +20 HP')
      : nearShaft ? 'FORTUNA CONTROL TOWER — climb the spiral stair to the glass cab' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (atConsole && open) {
      this.aircraft = Array.from({ length: 6 }, () => RUNWAYS[Math.floor(Math.random() * 3)]);
      this.cleared = 0; this.sel = 0; this.hold = 0; this.shiftLeft = 300;
      this.shiftStartX = p.x; this.shiftStartZ = p.z; this.lastBody = '';
      this.pTitle.textContent = 'ATC SHIFT — CLEAR THE TRAFFIC'; this.panel.style.display = 'block';
      this.game.bus.emit('toast', { big: 'ATC SHIFT STARTED', small: 'Clear all 6 aircraft before the clock runs out' });
    } else if (atLog && open) {
      if (this.weatherCd > 0) this.game.bus.emit('toast', { big: 'LOG DESK', small: 'The controller is mid-report — wait a moment' });
      else if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'WEATHER REPORT', small: 'A report is 5 dollars' });
      else {
        this.game.bus.emit('cash', { amount: -5, reason: 'control tower weather report' });
        this.game.player.health = Math.min(100, this.game.player.health + 10);
        this.weatherCd = 30;
        this.game.bus.emit('toast', { big: 'WEATHER REPORT', small: 'Light winds over Fortuna, runway clear, visibility good' });
      }
    } else if (atCoffee && this.coffeeCd <= 0) {
      if (this.game.player.cash < 8) this.game.bus.emit('toast', { big: 'COFFEE CART', small: 'A coffee is 8 dollars' });
      else {
        this.game.bus.emit('cash', { amount: -8, reason: 'control tower coffee' });
        this.game.player.health = Math.min(100, this.game.player.health + 20);
        this.coffeeCd = 30;
        this.game.bus.emit('toast', { big: 'COFFEE', small: '+20 health' });
      }
    }
  }
}
