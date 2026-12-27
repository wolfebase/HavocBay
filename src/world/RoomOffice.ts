/**
 * S25 — "Meridian Tower": a freestanding office tower at (41, 41) with a walk-in
 * lobby (security desk + pacing guard), a working elevator to an open-plan
 * office floor at 3.7 m (20 desks, typing workers 09:00-18:00, meeting room,
 * kitchenette), a server closet with a 3-step timing hack minigame, and
 * night-shift cleaners. One DressKit mesh + live elevator car / server door /
 * hack terminal; hidden beyond 600 m. debug() for on-air.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook, type Look } from '../entities/CharacterModel';

const CX = 41, CZ = 41;
const W = 20, D = 16, FY = 0.18, LH = 3.4;
const OFY = FY + LH + 0.12; // office floor top
const OH = 3.2, OTOP = OFY + OH;
const EX = CX - 8, EZ = CZ - 6; // elevator shaft centre
const EW = 2.4, ED = 2.8;
const RIDE = 4;
const HACK_PAY = 900, HACK_CD = 120;
const TEAL = 0x1f6b6a, NAVY = 0x24344a, WOOD = 0x8a5a34, DARK = 0x23252a, GOLD = 0xc9a227, CREAM = 0xe8e2d2, GREY = 0x9aa4ac;

export class RoomOffice implements System {
  private group = new THREE.Group();
  private hint: HTMLDivElement;
  private hackBar = document.createElement('div');
  private hackNeedle = document.createElement('div');
  private car = new THREE.Group();
  private lobbyLight = new THREE.PointLight(0xffd9a0, 0, 18, 1.6);
  private officeLight = new THREE.PointLight(0xffe2b8, 0, 20, 1.6);
  private lobbyBlocker!: RAPIER.Collider;
  private officeBlocker!: RAPIER.Collider;
  private doorPivot = new THREE.Group();
  private doorCol!: RAPIER.Collider;
  private doorOpen = 0;
  private serverPivot = new THREE.Group();
  private serverCol!: RAPIER.Collider;
  private serverOpen = 0;
  private termMat = mats.unique({ color: 0x101418, emissive: 0x36d8ff, emissiveIntensity: 1.2, roughness: 0.3 });
  private people: CharacterModel[] = [];
  private workers: CharacterModel[] = [];
  private cleaners: CharacterModel[] = [];
  private guard!: CharacterModel;
  private gPos = new THREE.Vector3(CX + 5, FY, CZ + 5);
  private gTo = new THREE.Vector3(CX + 5, FY, CZ - 4);
  private gDir = 1;
  private cPos = new THREE.Vector3(CX - 6, OFY, CZ - 3);
  private cTo = new THREE.Vector3(CX + 6, OFY, CZ + 3);
  private visible = false;
  private carFloor = 0;
  private riding = false;
  private rideT = 0;
  private fromFloor = 0;
  private rides = 0;
  private hacks = 0;
  private hackStep = -1; // -1 idle, 0..2 steps
  private hackT = 0;
  private hackZone = [42, 58] as [number, number];
  private hackCd = 0;
  private coffees = 0;

  constructor(private game: Game) {
    (game as any).office = this;
    this.hint = document.createElement('div');
    this.hint.id = 'office-hint';
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.hackBar = document.createElement('div');
    this.hackBar.style.cssText = 'position:fixed;left:50%;bottom:140px;transform:translateX(-50%);width:340px;height:16px;background:rgba(10,20,30,.85);border:2px solid #36d8ff;border-radius:8px;pointer-events:none;opacity:0;z-index:31;overflow:hidden';
    const zone = document.createElement('div');
    zone.id = 'office-hack-zone';
    zone.style.cssText = 'position:absolute;top:0;bottom:0;background:rgba(60,255,120,.55)';
    this.hackBar.appendChild(zone);
    this.hackNeedle = document.createElement('div');
    this.hackNeedle.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#ffd76a;box-shadow:0 0 8px #ffd76a';
    this.hackBar.appendChild(this.hackNeedle);
    (document.getElementById('ui') ?? document.body).appendChild(this.hackBar);
    this.build();
    this.buildPeople();
    this.lobbyLight.position.set(CX, FY + LH - 0.4, CZ);
    this.officeLight.position.set(CX, OTOP - 0.4, CZ);
    this.group.add(this.lobbyLight, this.officeLight);
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.visible, visible: this.visible, x: CX, z: CZ,
      carFloor: this.carFloor, riding: this.riding, rideT: +this.rideT.toFixed(2), carY: +this.car.position.y.toFixed(2),
      rides: this.rides, hacks: this.hacks, hackStep: this.hackStep, hackCd: +this.hackCd.toFixed(1),
      doorOpen: +this.doorOpen.toFixed(2), serverOpen: +this.serverOpen.toFixed(2),
      workers: this.workers.length, cleaners: this.cleaners.length,
      dayShift: this.game.gfx.timeOfDay >= 9 && this.game.gfx.timeOfDay < 18,
      playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    return this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.8));
  }

  private person(def: typeof MODELS.man, look: Look, x: number, y: number, z: number, yaw: number, clip: 'idle' | 'walk' | 'sit') {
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

  private build() {
    const k = new DressKit(256);
    // base + lobby floor tiles
    k.box(CX, FY - 0.12, CZ, W + 0.6, 0.12, D + 0.6, 0x8a8a86);
    for (let i = 0; i < 20; i++) for (let j = 0; j < 16; j++) k.box(this.X(-W / 2 + 0.5 + i), FY, this.Z(-D / 2 + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0xb8bec4 : 0x9aa0a6, 0, 0, 2);
    // lobby shell: sides, back, front with 3.2 m door gap
    for (const s of [-1, 1]) k.box(this.X(s * W / 2), FY, CZ, 0.15, LH, D, GREY);
    k.box(CX, FY, this.Z(-D / 2), W, LH, 0.15, GREY);
    for (const s of [-1, 1]) k.box(this.X(s * 4.9), FY, this.Z(D / 2), 4.9, LH, 0.15, GREY);
    k.box(CX, FY + 2.6, this.Z(D / 2), 3.2, LH - 2.6, 0.15, GREY);
    // front glass + sign
    const glassMat = mats.std({ color: 0x9ab8c4, transparent: true, opacity: 0.25, roughness: 0.05, metalness: 0.6, depthWrite: false });
    for (const s of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(4.4, 1.5, 0.03), glassMat); p.position.set(this.X(s * 4.9), FY + 1.75, this.Z(D / 2)); p.renderOrder = 2; this.group.add(p); }
    const signTex = canvasTex(720, 84, (g) => {
      g.fillStyle = '#0e2430'; g.fillRect(0, 0, 720, 84);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#36d8ff'; g.shadowBlur = 16; g.fillStyle = '#d8f4ff'; g.fillText('MERIDIAN TOWER', 360, 44);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.05), new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.15, roughness: 0.4 }));
    sign.position.set(CX, FY + LH + 0.55, this.Z(D / 2) + 0.12); this.group.add(sign);
    // security desk (east), turnstile + planters + sofa
    k.box(this.X(6.2), FY, this.Z(4.2), 4.4, 1.05, 0.8, NAVY); k.box(this.X(6.2), FY + 1.05, this.Z(4.2), 4.5, 0.05, 0.9, GOLD);
    k.box(this.X(6.2), FY + 1.1, this.Z(4.2), 0.5, 0.5, 0.4, DARK); // monitor
    for (const v of [-3.4, -1.4]) { k.box(this.X(7.8), FY, this.Z(v), 0.3, 1.0, 0.3, DARK); k.box(this.X(7.8), FY + 1.0, this.Z(v), 0.6, 0.05, 0.5, TEAL); }
    k.box(this.X(-3.5), FY, this.Z(2.5), 2.6, 0.45, 0.9, TEAL); k.box(this.X(-3.5), FY + 0.45, this.Z(2.5), 2.6, 0.4, 0.9, 0x2f8a80);
    for (const [u, v] of [[-8, 5], [8, -5], [-8, -5]] as [number, number][]) { k.prism(this.X(u), FY, this.Z(v), 0.18, 0.7, 0x5a3a22, 6); k.lump(this.X(u), FY + 0.7, this.Z(v), 0.45, 0.5, 0.45, 0x3a7a34, 0, 0); }
    for (let i = 0; i < 4; i++) k.box(this.X(-1 + i * 2.2), FY + LH - 0.35, this.Z(0), 1.4, 0.05, 0.7, 0xf4f8ff, 0, 0.9); // ceiling panels
    // elevator shaft enclosure (south gap = entrance), full tower height
    k.box(EX, FY, EZ - ED / 2, EW, OTOP + 20, 0.12, GREY);
    for (const s of [-1, 1]) k.box(EX + s * EW / 2, FY, EZ, 0.12, OTOP + 20, ED, GREY);
    for (const s of [-1, 1]) k.box(EX + s * 0.9, FY, EZ + ED / 2, 0.7, OTOP + 20, 0.12, GREY);
    k.box(EX, FY + 1.4, EZ + ED / 2 + 0.05, 0.4, 0.3, 0.03, 0xffd76a, 0, 1.8); // call panel
    k.box(EX, OFY + 1.4, EZ + ED / 2 + 0.05, 0.4, 0.3, 0.03, 0xffd76a, 0, 1.8);
    this.solid(EX, FY, EZ - ED / 2, EW / 2, (OTOP + 20) / 2, 0.07);
    for (const s of [-1, 1]) this.solid(EX + s * EW / 2, FY, EZ, 0.07, (OTOP + 20) / 2, ED / 2);
    for (const s of [-1, 1]) this.solid(EX + s * 0.9, FY, EZ + ED / 2, 0.36, (OTOP + 20) / 2, 0.07);
    this.lobbyBlocker = this.solid(EX, FY, EZ + ED / 2, 0.9, 1.3, 0.06);
    this.officeBlocker = this.solid(EX, OFY, EZ + ED / 2, 0.9, 1.3, 0.06);
    this.lobbyBlocker.setEnabled(false); // car starts at lobby
    // lobby colliders + door leaf
    this.solid(CX, FY, this.Z(-D / 2), W / 2, LH / 2, 0.08);
    for (const s of [-1, 1]) this.solid(this.X(s * W / 2), FY, CZ, 0.08, LH / 2, D / 2);
    for (const s of [-1, 1]) this.solid(this.X(s * 4.9), FY, this.Z(D / 2), 2.45, LH / 2, 0.08);
    this.solid(CX, FY + 2.6, this.Z(D / 2), 1.6, (LH - 2.6) / 2, 0.08);
    this.solid(this.X(6.2), FY, this.Z(4.2), 2.2, 0.53, 0.4);
    const dg = new THREE.BoxGeometry(3.2, 2.58, 0.05).translate(1.6, 1.29, 0);
    this.doorPivot.add(new THREE.Mesh(dg, mats.std({ color: 0x1f6b6a, roughness: 0.35, metalness: 0.5 })));
    this.doorPivot.position.set(this.X(-1.6), FY, this.Z(D / 2));
    this.group.add(this.doorPivot);
    this.doorCol = this.solid(CX, FY, this.Z(D / 2), 1.6, 1.3, 0.06);
    // ===== office floor =====
    k.box(CX, OFY - 0.25, CZ, W, 0.25, D, 0x6a6a6e); // floor slab
    for (let i = 0; i < 20; i++) for (let j = 0; j < 16; j++) k.box(this.X(-W / 2 + 0.5 + i), OFY, this.Z(-D / 2 + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0xd8d2c4 : 0xc8c2b4, 0, 0, 2);
    // perimeter walls, south wall with window band
    for (const s of [-1, 1]) k.box(this.X(s * W / 2), OFY, CZ, 0.15, OH, D, CREAM);
    k.box(CX, OFY, this.Z(-D / 2), W, OH, 0.15, CREAM);
    k.box(CX, OFY, this.Z(D / 2), W, 0.9, 0.15, CREAM); k.box(CX, OFY + 2.4, this.Z(D / 2), W, OH - 2.4, 0.15, CREAM);
    for (let i = 0; i < 8; i++) { const x = this.X(-8.75 + i * 2.5); k.box(x, OFY + 0.9, this.Z(D / 2), 0.4, 1.5, 0.16, CREAM); k.box(x, OFY + 0.9, this.Z(D / 2 - 0.05), 2.1, 1.5, 0.04, 0xffe6b0, 0, i % 2 ? 1.4 : 0.2); }
    k.box(CX, OTOP, CZ, W + 0.3, 0.12, D + 0.3, 0x3a3a40); // ceiling
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) { const x = this.X(-7.5 + i * 5), z = this.Z(-5.5 + j * 5.5); k.box(x, OTOP - 0.06, z, 1.6, 0.04, 0.7, 0xf4f8ff, 0, 0.9); k.box(x, OTOP - 0.08, z, 0.015, 0.05, 0.015, DARK); }
    // 20 desks: 5 cols x 4 rows in the open plan (north of the elevator zone)
    for (let r = 0; r < 4; r++) for (let c = 0; c < 5; c++) {
      const u = -6.5 + c * 2.9, v = -6.2 + r * 2.4;
      k.box(this.X(u), OFY, this.Z(v), 1.7, 0.72, 0.9, WOOD); k.box(this.X(u), OFY + 0.72, this.Z(v), 1.75, 0.04, 0.95, 0xd8c9a8);
      k.box(this.X(u), OFY + 0.76, this.Z(v - 0.3), 0.55, 0.36, 0.03, 0x101418, 0, 1.1); // monitor (glowing)
      k.box(this.X(u - 0.5), OFY + 0.76, this.Z(v + 0.15), 0.4, 0.02, 0.16, 0x2a2a2c); // keyboard
      k.box(this.X(u + 0.6), OFY + 0.76, this.Z(v + 0.2), 0.22, 0.06, 0.16, 0x8a2a2a); // mug
      k.prism(this.X(u), OFY, this.Z(v + 0.65), 0.24, 0.45, DARK, 8); // chair back
      k.box(this.X(u), OFY + 0.45, this.Z(v + 0.75), 0.5, 0.05, 0.45, DARK); // chair seat
      if ((r + c) % 4 === 0) k.box(this.X(u + 0.75), OFY + 0.76, this.Z(v - 0.35), 0.25, 0.18, 0.2, 0xf2ead8); // papers
      this.solid(this.X(u), OFY, this.Z(v), 0.85, 0.38, 0.45);
    }
    // low partition walls between desk rows
    for (const v of [-4.6, -2.2, 0.2]) { k.box(this.X(0.5), OFY, this.Z(v), 12.6, 1.05, 0.06, 0xb8c4cc); k.box(this.X(0.5), OFY + 1.05, this.Z(v), 12.6, 0.05, 0.08, TEAL); }
    // meeting room (north-east): glass partition south, table, whiteboard
    const mg = new THREE.Mesh(new THREE.BoxGeometry(9.4, 2.4, 0.04), glassMat);
    mg.position.set(this.X(6.4), OFY + 1.2, this.Z(3.6)); mg.renderOrder = 2; this.group.add(mg);
    k.box(this.X(6.4), OFY, this.Z(3.6), 0.12, 2.4, 0.04, TEAL); k.box(this.X(6.4), OFY + 2.4, this.Z(3.6), 9.4, 0.08, 0.06, TEAL);
    for (const s of [-1, 1]) k.box(this.X(s * 0.5 + 6.4 - 4.7 + (s > 0 ? 9.4 : 0)), OFY, this.Z(3.6), 0.12, 2.4, 0.04, TEAL);
    k.box(this.X(6.4), OFY, this.Z(5.6), 4.4, 0.74, 1.2, WOOD); k.box(this.X(6.4), OFY + 0.74, this.Z(5.6), 4.5, 0.04, 1.3, 0xd8c9a8);
    for (const dx of [-1.8, -0.6, 0.6, 1.8]) for (const dz of [-0.95, 0.95]) { k.prism(this.X(6.4 + dx), OFY, this.Z(5.6 + dz), 0.22, 0.45, DARK, 8); k.box(this.X(6.4 + dx), OFY + 0.45, this.Z(5.6 + dz), 0.5, 0.05, 0.45, DARK); }
    k.box(this.X(6.4), OFY + 1.6, this.Z(7.7), 4.2, 1.2, 0.05, 0xf4f8ff); k.box(this.X(6.4), OFY + 1.55, this.Z(7.7), 3.9, 0.9, 0.02, 0xe8f0f4, 0, 0.4); // whiteboard
    this.solid(this.X(6.4), OFY, this.Z(5.6), 2.2, 0.4, 0.6);
    // server closet (north-west): walls with 1.1 m door gap on the south face
    for (const s of [-1, 1]) k.box(this.X(s * 1.6 - 8), OFY, this.Z(6.4), 0.12, OH, 3.2, 0x5a6a72);
    k.box(this.X(-8), OFY, this.Z(4.6), 1.9, OH, 0.12, 0x5a6a72); k.box(this.X(-6.5), OFY, this.Z(4.6), 2.6, OH, 0.12, 0x5a6a72);
    k.box(this.X(-8), OFY + 2.5, this.Z(4.6), 1.2, OH - 2.5, 0.12, 0x5a6a72);
    for (let i = 0; i < 3; i++) { const x = this.X(-9 + i * 1.15); k.box(x, OFY, this.Z(7.1), 1.0, 2.2, 0.6, DARK); for (let l = 0; l < 6; l++) k.box(x, OFY + 0.25 + l * 0.34, this.Z(7.1), 0.9, 0.1, 0.04, l % 2 ? 0x22ff66 : 0xffd76a, 0, 1.2); }
    k.box(this.X(-7.2), OFY, this.Z(5.4), 0.5, 1.2, 0.4, 0x2a3a4a); // terminal cabinet
    const term = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.34, 0.04), this.termMat);
    term.position.set(this.X(-7.2), OFY + 1.35, this.Z(5.4)); term.rotation.y = Math.PI; this.group.add(term);
    // kitchenette (west)
    k.box(this.X(-8.6), OFY, this.Z(-0.5), 1.6, 0.9, 4.6, 0x8a8e92); k.box(this.X(-8.6), OFY + 0.9, this.Z(-0.5), 1.7, 0.04, 4.7, 0xd8d8d8);
    k.box(this.X(-9.4), OFY, this.Z(-2.2), 0.8, 1.9, 0.8, 0x9aa4ac); // fridge
    k.box(this.X(-8.6), OFY + 0.94, this.Z(-0.5), 0.35, 0.3, 0.35, 0x2a2a2c); // coffee machine
    for (let i = 0; i < 3; i++) k.box(this.X(-8.6), OFY + 0.94, this.Z(-1.6 + i * 0.6), 0.18, 0.12, 0.18, [0x8a2a2a, 0x2a5a4a, 0x24344a][i]);
    this.solid(this.X(-8.6), OFY, this.Z(-0.5), 0.8, 0.45, 2.3);
    // office perimeter + slab colliders
    this.solid(CX, OFY - 0.25, CZ, W / 2, 0.13, D / 2);
    for (const s of [-1, 1]) this.solid(this.X(s * W / 2), OFY, CZ, 0.08, OH / 2, D / 2);
    this.solid(CX, OFY, this.Z(-D / 2), W / 2, OH / 2, 0.08);
    this.solid(CX, OFY, this.Z(D / 2), W / 2, OH / 2, 0.08);
    // server closet walls (door gap at u=-7.5, south face)
    for (const s of [-1, 1]) this.solid(this.X(s * 1.6 - 8), OFY, this.Z(6.4), 0.07, OH / 2, 1.6);
    this.solid(this.X(-8), OFY, this.Z(4.6), 0.95, OH / 2, 0.07);
    this.solid(this.X(-6.5), OFY, this.Z(4.6), 1.3, OH / 2, 0.07);
    this.solid(this.X(-7.5), OFY + 2.5, this.Z(4.6), 0.6, (OH - 2.5) / 2, 0.07);
    // server door leaf
    const sg = new THREE.BoxGeometry(1.1, 2.4, 0.05).translate(0.55, 1.2, 0);
    this.serverPivot.add(new THREE.Mesh(sg, mats.std({ color: 0x5a6a72, roughness: 0.4, metalness: 0.6 })));
    this.serverPivot.position.set(this.X(-8.05), OFY, this.Z(4.6));
    this.group.add(this.serverPivot);
    this.serverCol = this.solid(this.X(-7.5), OFY, this.Z(4.6), 0.55, 1.2, 0.06);
    // tower above the office floor: 6 visual storeys + roof
    for (let f = 0; f < 6; f++) {
      const y = OTOP + f * 3.3;
      for (const s of [-1, 1]) { k.box(this.X(s * W / 2), y, CZ, 0.12, 3.3, D, f % 2 ? 0x5a5e66 : 0x646a73); k.box(CX, y, this.Z(s * D / 2), W, 3.3, 0.12, f % 2 ? 0x5a5e66 : 0x646a73); }
      for (let i = 0; i < 8; i++) { const x = this.X(-8.75 + i * 2.5); k.box(x, y + 1.2, this.Z(D / 2 - 0.06), 1.6, 1.4, 0.03, i % 2 ? 0xffd9a0 : 0x24303a, 0, i % 3 === 0 ? 1.4 : 0); k.box(x, y + 1.2, this.Z(-D / 2 + 0.06), 1.6, 1.4, 0.03, 0x24303a); }
    }
    k.box(CX, OTOP + 19.9, CZ, W + 0.5, 0.2, D + 0.5, 0x3a3a40);
    for (const s of [-1, 1]) { k.box(this.X(s * (W / 2 + 0.06)), OTOP + 19.9, CZ, 0.2, 0.5, D + 0.5, DARK); k.box(CX, OTOP + 19.9, this.Z(s * (D / 2 + 0.06)), W + 0.5, 0.5, 0.2, DARK); }
    // elevator car (live mesh)
    const carMat = mats.std({ color: 0xb8bec4, roughness: 0.35, metalness: 0.6 });
    const carBody = new THREE.Mesh(new THREE.BoxGeometry(EW - 0.16, 2.3, ED - 0.16), carMat);
    carBody.position.y = 1.15; this.car.add(carBody);
    const doors = new THREE.Mesh(new THREE.BoxGeometry(1.6, 2.1, 0.06), mats.std({ color: 0xd8dde2, roughness: 0.3, metalness: 0.7 }));
    doors.position.set(0, 1.08, ED / 2 - 0.08); this.car.add(doors);
    const ceil = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.05, 1.9), mats.std({ color: 0xfff4d0, emissive: 0xffd9a0, emissiveIntensity: 1.4 }));
    ceil.position.y = 2.32; this.car.add(ceil);
    this.car.position.set(EX, FY, EZ);
    this.group.add(this.car);
    k.flush(this.group, 'office', sharedDressMaterial(), 420, true);
  }

  private buildPeople() {
    const gLook = randomLook('worker', false, () => 0.47); gLook.top = 0x1f6b6a; gLook.jacket = 0x1f6b6a;
    this.guard = this.person(MODELS.man, gLook, this.gPos.x, FY, this.gPos.z, Math.PI, 'walk');
    const conc = randomLook('casual', false, () => 0.41); conc.top = 0x24344a;
    this.person(MODELS.man, conc, this.X(6.2), FY, this.Z(3.3), Math.PI, 'idle'); // security behind desk
    // 8 workers seated at desks (day shift only)
    const desks: [number, number][] = [[-6.5, -6.2], [-3.6, -6.2], [-0.7, -6.2], [2.2, -6.2], [-6.5, -3.8], [-0.7, -3.8], [2.2, -1.4], [-3.6, 1.0]];
    for (let i = 0; i < desks.length; i++) {
      const look = randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.11);
      this.workers.push(this.person(i % 2 ? MODELS.woman : MODELS.man, look, this.X(desks[i][0]), OFY, this.Z(desks[i][1] + 0.65), Math.PI, 'sit'));
    }
    // 2 meeting-room occupants (day shift only)
    this.person(MODELS.man, randomLook('worker', false, () => 0.63), this.X(5.6), OFY, this.Z(5.6), Math.PI, 'sit');
    this.person(MODELS.woman, randomLook('casual', true, () => 0.83), this.X(7.2), OFY, this.Z(5.6), Math.PI, 'sit');
    // 2 night cleaners
    const cl1 = randomLook('worker', false, () => 0.19); cl1.top = 0x8a8e92;
    this.cleaners.push(this.person(MODELS.man, cl1, this.cPos.x, OFY, this.cPos.z, 0, 'walk'));
    const cl2 = randomLook('worker', true, () => 0.57); cl2.top = 0x8a8e92;
    this.cleaners.push(this.person(MODELS.woman, cl2, this.X(0), OFY, this.Z(0), 0, 'walk'));
  }

  private startRide(target: number) {
    if (this.riding || this.carFloor === target) return;
    this.fromFloor = this.carFloor;
    this.carFloor = target;
    this.riding = true; this.rideT = 0; this.rides++;
    this.game.player.frozen = true;
    this.game.bus.emit('toast', { big: 'ELEVATOR', small: `Riding to ${target === 1 ? 'OFFICE FLOOR' : 'LOBBY'} - ${RIDE} seconds` });
  }

  private endRide() {
    this.riding = false;
    const y = this.carFloor === 1 ? OFY : FY;
    this.game.player.teleport(new THREE.Vector3(EX + 1.9, y, EZ + 1.7));
    this.game.player.frozen = false;
    this.game.bus.emit('toast', { big: this.carFloor === 1 ? 'OFFICE FLOOR' : 'LOBBY', small: this.carFloor === 1 ? 'Welcome to Meridian & Co. Mind the desks.' : 'Elevator doors open.' });
  }

  private startHack() {
    this.hackStep = 0; this.hackT = 0;
    this.hackZone = [42, 58];
    this.termMat.emissive.setHex(0xffaa00);
    this.game.bus.emit('toast', { big: 'HACKING SERVERS', small: 'Press E when the needle is in the green. 3 steps.' });
  }

  private hackSuccess() {
    this.hackStep++;
    this.termMat.emissive.setHex(0x22ff66);
    if (this.hackStep >= 3) {
      this.hackStep = -1; this.hackCd = HACK_CD; this.hacks++;
      this.hackBar.style.opacity = '0';
      this.game.bus.emit('cash', { amount: HACK_PAY, reason: 'server hack' });
      this.game.bus.emit('crime', { kind: 'server-hack', heat: 100, position: new THREE.Vector3(this.X(-7.2), OFY + 1.3, this.Z(5.4)) });
      this.game.bus.emit('toast', { big: 'SERVERS CRACKED', small: `${HACK_PAY} dollars. The alarm noticed. Cooldown 120 s.` });
      (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(this.X(-7.2), OFY + 1.3, this.Z(5.4)), { count: 20, intensity: 1.2, color: 0x36d8ff });
      this.termMat.emissive.setHex(0x36d8ff);
    } else {
      this.hackT = 0;
      this.hackZone = [30 + this.hackStep * 12, 46 + this.hackStep * 12];
      this.termMat.emissive.setHex(0xffaa00);
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < 600;
    if (!near) { if (this.visible) { this.visible = false; this.group.visible = false; this.hint.style.opacity = '0'; this.hackBar.style.opacity = '0'; } return; }
    if (!this.visible) { this.visible = true; this.group.visible = true; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#36d8ff' });
    const tod = this.game.gfx.timeOfDay;
    const day = tod >= 9 && tod < 18;
    const night = tod >= 19 || tod < 7;
    this.hackCd = Math.max(0, this.hackCd - dt);
    this.lobbyLight.intensity = 0.3 + this.game.gfx.night * 2.4;
    this.officeLight.intensity = 0.3 + this.game.gfx.night * 2.4;
    // elevator car
    if (this.riding) {
      this.rideT += dt;
      const e = THREE.MathUtils.clamp(this.rideT / RIDE, 0, 1);
      const s = e * e * (3 - 2 * e);
      const y = FY + (OFY - FY) * (this.fromFloor === 0 ? s : 1 - s);
      this.car.position.y = y;
      this.game.player.teleport(new THREE.Vector3(EX, y, EZ));
      if (e >= 1) this.endRide();
    } else this.car.position.y = this.carFloor === 1 ? OFY : FY;
    // entrance door (auto)
    const dDoor = Math.hypot(p.x - CX, p.z - this.Z(D / 2));
    this.doorOpen = THREE.MathUtils.clamp(this.doorOpen + ((dDoor < 2.4 && Math.abs(p.y - FY) < 2.5 ? 1 : -1)) * dt / 0.4, 0, 1);
    if (this.doorOpen > 0 && this.doorCol.isEnabled()) this.doorCol.setEnabled(false);
    if (this.doorOpen === 0 && !this.doorCol.isEnabled()) this.doorCol.setEnabled(true);
    this.doorPivot.rotation.y = -this.doorOpen * this.doorOpen * (3 - 2 * this.doorOpen) * 1.9;
    // server closet door: opens for the player inside the office floor
    const dServ = Math.hypot(p.x - this.X(-7.5), p.z - this.Z(4.6));
    const servTarget = Math.abs(p.y - OFY) < 2.5 && dServ < 2.4 ? 1 : 0;
    this.serverOpen = THREE.MathUtils.clamp(this.serverOpen + (servTarget ? 1 : -1) * dt / 0.4, 0, 1);
    if (this.serverOpen > 0.05 && this.serverCol.isEnabled()) this.serverCol.setEnabled(false);
    if (this.serverOpen === 0 && !this.serverCol.isEnabled()) this.serverCol.setEnabled(true);
    this.serverPivot.rotation.y = -this.serverOpen * this.serverOpen * (3 - 2 * this.serverOpen) * 1.85;
    // blockers: the car opening is shut when the car is on the other floor
    if (this.lobbyBlocker.isEnabled() !== (this.carFloor !== 0)) this.lobbyBlocker.setEnabled(this.carFloor !== 0);
    if (this.officeBlocker.isEnabled() !== (this.carFloor !== 1)) this.officeBlocker.setEnabled(this.carFloor !== 1);
    // people: workers + meeting occupants only in the day shift, cleaners at night
    for (const m of this.people) m.object.visible = true;
    for (const m of this.workers) m.object.visible = day;
    for (const m of this.cleaners) m.object.visible = night;
    for (const m of this.people) if (m.object.visible) m.update(dt);
    // guard paces the lobby
    const ddx = this.gTo.x - this.gPos.x, ddz = this.gTo.z - this.gPos.z, gd = Math.hypot(ddx, ddz);
    if (gd < 0.2) { this.gDir *= -1; this.gTo.set(this.gPos.x, FY, this.gDir > 0 ? this.Z(5) : this.Z(-4)); }
    else { const step = Math.min(1.1 * dt, gd); this.gPos.x += (ddx / gd) * step; this.gPos.z += (ddz / gd) * step; this.guard.object.position.copy(this.gPos); this.guard.object.rotation.y = Math.atan2(ddx, ddz); }
    // cleaners sweep a loop on the office floor
    if (night) {
      const cdx = this.cTo.x - this.cPos.x, cdz = this.cTo.z - this.cPos.z, cd = Math.hypot(cdx, cdz);
      if (cd < 0.2) this.cTo.set(this.cPos.x, OFY, this.cTo.z > CZ ? this.Z(-3) : this.Z(3));
      else { const step = Math.min(1.0 * dt, cd); this.cPos.x += (cdx / cd) * step; this.cPos.z += (cdz / cd) * step; this.cleaners[0].object.position.copy(this.cPos); this.cleaners[0].object.rotation.y = Math.atan2(cdx, cdz); }
      this.cleaners[1].object.position.set(this.cPos.x + 1.2, OFY, this.cPos.z - 1.0); this.cleaners[1].object.rotation.y = Math.atan2(-cdx, -cdz);
    }
    // interactions (on foot only)
    const onFoot = !this.game.player.vehicle && !this.riding;
    const atLobby = Math.abs(p.y - FY) < 2.5;
    const atOffice = Math.abs(p.y - OFY) < 2.5;
    const dElev = onFoot ? Math.hypot(p.x - (EX + 1.6), p.z - (EZ + ED / 2 + 0.9)) : 99;
    const dTerm = onFoot && atOffice ? Math.hypot(p.x - this.X(-7.2), p.z - this.Z(5.0)) : 99;
    const dCoffee = onFoot && atOffice ? Math.hypot(p.x - this.X(-7.9), p.z - this.Z(-0.5)) : 99;
    let text = '';
    if (this.riding) text = `ELEVATOR - ${this.fromFloor === 0 ? 'LOBBY -> OFFICE FLOOR' : 'OFFICE FLOOR -> LOBBY'} · ${Math.ceil(RIDE - this.rideT)}s`;
    else if (this.hackStep >= 0) text = `HACK STEP ${this.hackStep + 1} of 3 - press E in the green zone!`;
    else if (dElev < 2.2) text = `E - Ride elevator to ${this.carFloor === 0 ? 'office floor' : 'lobby'}`;
    else if (dTerm < 2.2) text = this.hackCd > 0 ? `Servers locked - ${Math.ceil(this.hackCd)}s cooldown` : 'E - Hack the servers: 3 timing steps, 900 dollars';
    else if (dCoffee < 2.2) text = 'E - Coffee (+15 health)';
    else if (atLobby && this.game.gfx.night > 0.5) text = 'Security desk: "Tower office closes at 18:00. Cleaners stay overnight."';
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
    // hack needle sweeps back and forth; E judged against the green zone
    if (this.hackStep >= 0) {
      this.hackT += dt / 1.6;
      const pos = this.hackT % 2 < 1 ? (this.hackT % 2) * 100 : 200 - (this.hackT % 2) * 100;
      const zone = this.hackBar.querySelector('#office-hack-zone') as HTMLDivElement | null;
      if (zone) { zone.style.left = `${this.hackZone[0]}%`; zone.style.width = `${this.hackZone[1] - this.hackZone[0]}%`; }
      this.hackNeedle.style.left = `${pos}%`;
      this.hackBar.style.opacity = '1';
      if (onFoot && this.game.input.pressed('KeyE')) {
        if (pos >= this.hackZone[0] && pos <= this.hackZone[1]) this.hackSuccess();
        else { this.hackStep = 0; this.hackT = 0; this.hackZone = [42, 58]; this.termMat.emissive.setHex(0xff2233); this.game.bus.emit('toast', { big: 'HACK MISSED', small: 'Needle missed the green. Step 1 again.' }); }
      }
      if (this.hackStep < 0) this.hackBar.style.opacity = '0';
      return;
    }
    this.hackBar.style.opacity = '0';
    if (!onFoot || !this.game.input.pressed('KeyE')) return;
    if (dElev < 2.2) this.startRide(this.carFloor === 0 ? 1 : 0);
    else if (dTerm < 2.2 && this.hackCd <= 0 && this.serverOpen > 0.5) this.startHack();
    else if (dCoffee < 2.2) { this.coffees++; this.game.player.health = Math.min(100, this.game.player.health + 15); this.game.bus.emit('toast', { big: 'COFFEE', small: 'Strong. +15 health. The workers approve.' }); }
  }
}
