/**
 * S62 — The Sunset Drive-In: an outdoor lot at block centre (287, 287) with a
 * 30 x 12 m screen at (287, 258) facing south, a ticket booth at (287, 316),
 * 8 marked bays in two rows (z 285 / 305), a snack bar and a projection booth
 * between the two bay rows at (287, 295). Drive in under 10 km/h into a bay and press E for a
 * 15 dollar ticket: one of 3 original 90 s shorts plays live on a 1024 x 512
 * canvas texture at 12 Hz. Drive out and the film pauses; E in a bay resumes.
 * Popcorn at the snack bar heals 20 HP. 19:00-23:30 only. debug() for the show.
 * Perf (S3468): all standing parts (pad, bays, speaker posts, towers, booths,
 * snack bar, string lights, parked ambience cars) merge into ONE DressKit mesh
 * with ONE shared vertex-colour material. Only 4 materials exist in this file:
 * that shared one, the unlit film screen, the unlit sign and the beam glow.
 * The film canvas redraws only while a car is in a bay.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';

const CX = 287, CZ = 287, GY = 0.18;
const SCREEN_Z = 258, SCREEN_Y = GY + 6.3;
const BOOTH = { x: CX, z: 316 };
const SNACK = { x: 264, z: 315.5 };
const BAYS: { x: number; z: number }[] = [];
for (const z of [285, 305]) for (const dx of [-13.5, -4.5, 4.5, 13.5]) BAYS.push({ x: CX + dx, z });
const FILMS = ['BAY CHASE', 'ROBOT CAT', 'SUNSET HEIST'];
const TICKET = 15, POP_PRICE = 8, POP_HEAL = 20, FILM_LEN = 90, DRAW_DT = 1 / 12;

export class DriveIn implements System {
  private root = new THREE.Group();
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private blip = { x: CX, z: 300, color: '#ff9a3a' };
  private lastHint = '\0';
  private lastHintOpacity = '';
  private lastFlood = -1;
  private lastBeamOpacity = -1;
  private lastPanelText = '';
  private lastFillPct = -1;
  private filmCanvas = document.createElement('canvas');
  private filmCtx: CanvasRenderingContext2D;
  private filmTex: THREE.CanvasTexture;
  private beamMat!: THREE.MeshBasicMaterial;
  private beam: THREE.Mesh;
  private flood!: THREE.PointLight;
  private film = -1;
  private filmT = 0;
  private paused = false;
  private nextFilm = 0;
  private drawAcc = 0;
  private lastPop = -999;
  private wasOpen = false;
  private visible = false;
  private cars = 0;

  constructor(private game: Game) {
    (game as any).driveIn = this;
    this.root.name = 'drivein-root';
    this.root.visible = false; // matches this.visible = false; update() shows it only on change
    this.game.gfx.scene.add(this.root);
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center;white-space:nowrap';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(20,8,14,.92);border:1px solid #ff9a3a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,154,58,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#c94a2a,#ffd23f)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#2a1a12;border:1px solid #ff9a3a;border-radius:6px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.filmCanvas.width = 1024; this.filmCanvas.height = 512;
    this.filmCtx = this.filmCanvas.getContext('2d')!;
    this.filmTex = new THREE.CanvasTexture(this.filmCanvas);
    this.filmTex.colorSpace = THREE.SRGBColorSpace;
    this.beamMat = mats.uniqueBasic({ color: 0xfff2c8, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.beam = new THREE.Mesh(new THREE.ConeGeometry(1.6, 7, 12, 1, true), this.beamMat);
    this.beam.position.set(CX, 2.6, 289.9);
    this.beam.rotation.x = Math.PI / 2;
    this.beam.name = 'drivein-beam';
    this.beam.matrixAutoUpdate = false; this.beam.updateMatrix();
    this.root.add(this.beam);
    this.flood = new THREE.PointLight(0xfff0c8, 0, 90, 1.6);
    this.flood.position.set(CX, 9, 272);
    this.flood.matrixAutoUpdate = false; this.flood.updateMatrix();
    this.root.add(this.flood);
    this.build();
    this.drawAttract();
  }

  debug() {
    return { active: this.open() || this.film >= 0, visible: this.visible, cars: this.cars, film: this.film,
      paused: this.paused, nextFilm: FILMS[this.nextFilm], tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 23.5; }
  private bayAt(x: number, z: number): number {
    for (let i = 0; i < BAYS.length; i++) if (Math.abs(x - BAYS[i].x) < 3.2 && Math.abs(z - BAYS[i].z) < 4.2) return i;
    return -1;
  }

  private build() {
    // 512 m cell: the whole lot (x 255..319, z 258..318) falls in one chunk,
    // so flush() emits exactly one standing-parts mesh with one material.
    const k = new DressKit(512);
    k.box(CX, 0, CZ, 64, GY, 64, 0x6b6259); // gravel pad
    // bay markings + speaker posts
    BAYS.forEach((b, i) => {
      const c = i % 2 ? 0xffd23f : 0xf2ead8;
      k.box(b.x - 3, GY, b.z - 4, 0.14, 0.03, 8, c, 0, 1.2);
      k.box(b.x + 3, GY, b.z - 4, 0.14, 0.03, 8, c, 0, 1.2);
      k.box(b.x, GY, b.z + 3.9, 6.14, 0.03, 0.14, c, 0, 1.2);
      k.box(b.x, GY, b.z - 3.9, 6.14, 0.03, 0.14, c, 0, 1.2);
      k.box(b.x - 2.7, GY, b.z - 3.4, 0.12, 1.5, 0.12, 0x3a3a42);
      k.box(b.x - 2.7, GY + 1.5, b.z - 3.4, 0.4, 0.5, 0.28, 0x1c1e26, 0, 0.8);
    });
    // entry arrows on the pad
    for (const dx of [-10, 10]) {
      k.box(CX + dx, GY, 313, 0.5, 0.03, 4, 0xffd23f, 0, 1.0);
      k.box(CX + dx - 0.6, GY, 310.5, 1.6, 0.03, 0.5, 0xffd23f, 0, 1.0);
      k.box(CX + dx + 0.6, GY, 310.5, 1.6, 0.03, 0.5, 0xffd23f, 0, 1.0);
    }
    // screen towers + top beam + backing
    for (const s of [-1, 1]) {
      k.box(CX + s * 15.6, GY, SCREEN_Z, 1.2, 14, 1.2, 0x8a5a33);
      k.box(CX + s * 15.6, GY + 13.2, SCREEN_Z, 1.6, 0.8, 1.6, 0xd9a83a, 0, 1.0);
    }
    k.box(CX, GY + 13.3, SCREEN_Z, 32.6, 1.2, 1.2, 0x8a5a33);
    k.box(CX, GY, SCREEN_Z, 30, 12.6, 0.35, 0x2a2521);
    k.box(CX, GY, SCREEN_Z - 0.6, 30, 0.4, 1.4, 0xd9a83a, 0, 0.8);
    // floodlight poles
    for (const [px, pz] of [[CX - 18, 272], [CX + 18, 272], [CX - 18, 318], [CX + 18, 318]] as const) {
      k.prism(px, GY, pz, 0.14, 9, 0x3a3a42, 7);
      k.boxC(px, GY + 9.3, pz, 1.1, 0.5, 0.7, 0xfff2c8, 0, pz < CZ ? 0.7 : -0.7, 0, 1.4);
    }
    // projection booth between the two bay rows
    k.box(CX, GY, 295, 5, 3.2, 3, 0x5a4632);
    k.box(CX, GY + 3.2, 295, 5.6, 0.3, 3.6, 0x8a5a33);
    k.box(CX, GY + 1.6, 293.45, 3.4, 1.2, 0.1, 0xffe9a0, 0, 1.8);
    // ticket booth
    k.box(BOOTH.x, GY, BOOTH.z, 3, 2.6, 3, 0x8a2f3a);
    k.box(BOOTH.x, GY + 2.6, BOOTH.z, 3.5, 0.25, 3.5, 0xffd23f, 0, 1.0);
    k.box(BOOTH.x, GY + 1.5, BOOTH.z + 1.55, 2, 0.9, 0.1, 0x9be8ff, 0, 1.2);
    // snack bar: counter, canopy on posts, menu board
    k.box(SNACK.x, GY, SNACK.z, 8, 1.1, 1.2, 0x7a5230);
    k.box(SNACK.x, GY + 1.1, SNACK.z, 8.4, 0.12, 1.5, 0xd9a83a, 0, 1.0);
    for (let i = 0; i < 5; i++) k.lump(SNACK.x - 3.2 + i * 1.6, GY + 1.2, SNACK.z, 0.22, 0.2, 0.22, 0xffe9b8, 0, 0.8);
    for (const dx of [-3.8, 3.8]) { k.box(SNACK.x + dx, GY, SNACK.z + 1.2, 0.14, 3.4, 0.14, 0x3a3a42); k.box(SNACK.x + dx, GY, SNACK.z - 1.2, 0.14, 3.4, 0.14, 0x3a3a42); }
    for (let i = 0; i < 5; i++) k.box(SNACK.x - 4 + i * 2, GY + 3.4, SNACK.z, 1.95, 0.7, 2.6, i % 2 ? 0x8a1f2e : 0xf2ead8, 0, 0.4);
    k.box(SNACK.x, GY + 1.8, SNACK.z - 1.35, 2.6, 1.1, 0.12, 0x1c1e26, 0, 1.0);
    k.box(SNACK.x, GY + 1.8, SNACK.z - 1.32, 2.2, 0.7, 0.06, 0xffd23f, 0, 1.4);
    // string lights along the south edge + booth front
    for (let i = 0; i <= 14; i++) k.lump(255 + i * 4.5, GY + 4.2 - Math.sin(i * 0.7) * 0.35, 318.4, 0.16, 0.16, 0.16, 0xffd9a0, 0, 1.6);
    for (let i = 0; i <= 4; i++) k.lump(BOOTH.x - 3 + i * 1.5, GY + 3.4, BOOTH.z + 1.9, 0.13, 0.13, 0.13, 0xffd9a0, 0, 1.6);
    // two parked ambience cars in quiet bays (visual only)
    for (const [bx, bz, col] of [[BAYS[1].x, BAYS[1].z, 0xe8323c], [BAYS[6].x, BAYS[6].z, 0x2ec4ff]] as const) {
      k.box(bx, GY, bz, 1.9, 0.6, 4.4, col);
      k.box(bx, GY + 0.55, bz - 0.3, 1.7, 0.55, 2.2, 0x1c2733, 0, 0.5);
      for (const dx of [-0.95, 0.95]) for (const dz of [-1.5, 1.5]) k.box(bx + dx, GY, bz + dz, 0.3, 0.6, 0.6, 0x14161c);
    }
    // sign pole
    k.prism(CX, GY, 318.4, 0.16, 7, 0x3a3a42, 7);
    k.flush(this.root, 'drivein-kit', sharedDressMaterial(), 520, true);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(29.4, 11.6), mats.basic({ map: this.filmTex }));
    screen.position.set(CX, SCREEN_Y, SCREEN_Z + 0.22);
    screen.name = 'drivein-screen';
    screen.matrixAutoUpdate = false; screen.updateMatrix();
    this.root.add(screen);
    const signTex = canvasTex(1024, 128, (g) => {
      g.fillStyle = '#1a0e2a'; g.fillRect(0, 0, 1024, 128);
      g.font = 'bold 72px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff9a3a'; g.shadowBlur = 24; g.fillStyle = '#ffe9a8';
      g.fillText('★ SUNSET DRIVE-IN ★', 512, 52);
      g.shadowBlur = 0; g.fillStyle = '#9be8ff'; g.font = 'bold 30px Rajdhani, sans-serif';
      g.fillText('19:00 - 23:30  ·  TICKETS IN THE BAYS', 512, 106);
    });
    // Unlit like the screen: bright at dusk, no per-frame emissive writes.
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), mats.basic({ map: signTex }));
    sign.position.set(CX, GY + 7.7, 318.56);
    sign.name = 'drivein-sign';
    sign.matrixAutoUpdate = false; sign.updateMatrix();
    this.root.add(sign);
    this.collider(CX, SCREEN_Z, 15, 6.3, 0.2);
    this.collider(BOOTH.x, BOOTH.z, 1.5, 1.3, 1.5);
    this.collider(SNACK.x, SNACK.z, 4, 0.55, 0.6);
    this.collider(CX, 295, 2.5, 1.6, 1.5);
    this.collider(CX, 318.4, 0.2, 3.5, 0.2);
  }

  private collider(x: number, z: number, hx: number, hy: number, hz: number) {
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, GY + hy, z).setFriction(0.9));
  }

  private drawAttract() {
    const g = this.filmCtx, Wd = 1024, Ht = 512;
    const sky = g.createLinearGradient(0, 0, 0, Ht); sky.addColorStop(0, '#2a1a4a'); sky.addColorStop(0.6, '#c94a2a'); sky.addColorStop(1, '#ff9a3a');
    g.fillStyle = sky; g.fillRect(0, 0, Wd, Ht);
    g.fillStyle = '#ffe9a8'; g.beginPath(); g.arc(790, 150, 58, 0, 7); g.fill();
    g.fillStyle = '#1c1420'; g.fillRect(0, 380, Wd, 132);
    g.fillStyle = '#ffd23f'; g.font = 'bold 96px Rajdhani, sans-serif'; g.textAlign = 'center';
    g.fillText('SUNSET DRIVE-IN', Wd / 2, 210);
    g.fillStyle = '#ffffff'; g.font = 'bold 44px Rajdhani, sans-serif';
    g.fillText('BAY CHASE · ROBOT CAT · SUNSET HEIST', Wd / 2, 300);
    g.fillStyle = '#ffd23f'; g.font = 'bold 36px Rajdhani, sans-serif';
    g.fillText('DRIVE IN SLOW · TICKETS 15 DOLLARS', Wd / 2, 450);
    this.filmTex.needsUpdate = true;
  }

  private drawFilm(t: number, idx: number) {
    const g = this.filmCtx, Wd = 1024, Ht = 512;
    if (idx === 0) {
      const sky = g.createLinearGradient(0, 0, 0, 360); sky.addColorStop(0, '#79c8e8'); sky.addColorStop(1, '#d8f2ff');
      g.fillStyle = sky; g.fillRect(0, 0, Wd, 360);
      g.fillStyle = '#1a7aa8'; g.fillRect(0, 360, Wd, 152);
      g.fillStyle = '#ffe9a8'; g.beginPath(); g.arc(180, 120, 60, 0, 7); g.fill();
      const carX = ((t * 110) % 1240) - 80;
      g.fillStyle = '#e8323c'; g.fillRect(carX, 380, 180, 52); g.fillRect(carX + 28, 344, 104, 44);
      g.fillStyle = '#b8e8ff'; g.fillRect(carX + 36, 352, 88, 28);
      g.fillStyle = '#222'; g.beginPath(); g.arc(carX + 40, 432, 22, 0, 7); g.arc(carX + 140, 432, 22, 0, 7); g.fill();
      g.strokeStyle = 'rgba(255,255,255,.8)'; g.lineWidth = 6;
      for (let i = 0; i < 4; i++) { const y = 392 + i * 28; g.beginPath(); g.moveTo(carX - 52 - ((t * 180 + i * 44) % 80), y); g.lineTo(carX - 12, y); g.stroke(); }
      g.fillStyle = '#fff'; g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'left'; g.fillText('BAY CHASE', 48, 80);
    } else if (idx === 1) {
      g.fillStyle = '#141428'; g.fillRect(0, 0, Wd, Ht);
      g.strokeStyle = 'rgba(120,200,255,.35)'; g.lineWidth = 2;
      for (let x = 0; x < Wd; x += 64) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, Ht); g.stroke(); }
      for (let y = 0; y < Ht; y += 64) { g.beginPath(); g.moveTo(0, y); g.lineTo(Wd, y); g.stroke(); }
      const cx = 300 + Math.sin(t * 1.3) * 240, cy = 300 + Math.cos(t * 2.1) * 60;
      g.fillStyle = '#c9d4e0'; g.fillRect(cx - 68, cy - 36, 136, 88);
      g.fillStyle = '#8a9ab0'; g.beginPath(); g.moveTo(cx - 60, cy - 36); g.lineTo(cx - 28, cy - 96); g.lineTo(cx - 12, cy - 36); g.fill();
      g.beginPath(); g.moveTo(cx + 60, cy - 36); g.lineTo(cx + 28, cy - 96); g.lineTo(cx + 12, cy - 36); g.fill();
      g.fillStyle = '#ffd23f'; g.beginPath(); g.arc(cx - 24, cy - 4, 12, 0, 7); g.arc(cx + 24, cy - 4, 12, 0, 7); g.fill();
      g.fillStyle = '#2a2f3a'; g.fillRect(cx - 44, cy + 16, 88, 12);
      g.strokeStyle = '#ffd23f'; g.lineWidth = 8;
      g.beginPath(); g.moveTo(cx - 68, cy + 52); g.lineTo(cx - 68 - Math.sin(t * 6) * 16, cy + 104); g.moveTo(cx + 68, cy + 52); g.lineTo(cx + 68 + Math.sin(t * 6) * 16, cy + 104); g.stroke();
      g.fillStyle = '#fff'; g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'left'; g.fillText('ROBOT CAT', 48, 80);
    } else {
      const sky = g.createLinearGradient(0, 0, 0, Ht); sky.addColorStop(0, '#3a1a4a'); sky.addColorStop(0.55, '#c94a2a'); sky.addColorStop(1, '#ff9a3a');
      g.fillStyle = sky; g.fillRect(0, 0, Wd, Ht);
      g.fillStyle = '#ffe9a8'; g.beginPath(); g.arc(772, 220, 68, 0, 7); g.fill();
      g.fillStyle = '#2a1c14'; g.fillRect(0, 460, Wd, 52);
      g.fillStyle = '#c9d4e0'; g.fillRect(160, 300, 180, 160); g.fillStyle = '#8a9ab0'; g.fillRect(208, 352, 84, 56);
      const fx = 400 + ((t * 36) % 520);
      g.fillStyle = '#14161c'; g.beginPath(); g.arc(fx, 336, 26, 0, 7); g.fill(); g.fillRect(fx - 16, 362, 32, 96);
      g.fillStyle = '#ffd23f'; g.fillRect(fx - 140, 432, 112, 32);
      g.fillStyle = '#fff'; g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'left'; g.fillText('SUNSET HEIST', 48, 80);
    }
    if (t < 3) {
      g.fillStyle = 'rgba(0,0,0,.75)'; g.fillRect(0, 0, Wd, Ht);
      g.fillStyle = '#ffd23f'; g.font = 'bold 88px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('NOW SHOWING', Wd / 2, 260); g.fillText(FILMS[idx], Wd / 2, 370);
      g.textAlign = 'left';
    }
    this.filmTex.needsUpdate = true;
  }

  private setHint(text: string) {
    if (text !== this.lastHint) { this.lastHint = text; this.hint.textContent = text; }
    const op = text ? '1' : '0';
    if (op !== this.lastHintOpacity) { this.lastHintOpacity = op; this.hint.style.opacity = op; }
  }

  private startFilm() {
    this.film = this.nextFilm; this.nextFilm = (this.nextFilm + 1) % 3;
    this.filmT = 0; this.paused = false; this.drawAcc = 0;
    this.lastPanelText = ''; this.lastFillPct = -1;
    this.game.bus.emit('cash', { amount: -TICKET, reason: 'drive-in ticket' });
    this.pTitle.textContent = `NOW SHOWING - ${FILMS[this.film]}`;
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: FILMS[this.film], small: `15 dollars - drive out to pause, E in a bay to resume` });
  }

  private endFilm(quiet = false) {
    if (this.film < 0) return;
    this.film = -1; this.paused = false; this.panel.style.display = 'none';
    this.lastPanelText = ''; this.lastFillPct = -1;
    this.drawAttract();
    if (!quiet) this.game.bus.emit('toast', { big: 'INTERMISSION', small: 'Next film is ready at the bays' });
  }

  private buyPopcorn() {
    if (this.game.time - this.lastPop < 30) { this.game.bus.emit('toast', { big: 'POPCORN', small: 'One serving per 30 seconds' }); return; }
    if (this.game.player.cash < POP_PRICE) { this.game.bus.emit('toast', { big: 'POPCORN', small: `${POP_PRICE} dollars a bucket` }); return; }
    this.game.bus.emit('cash', { amount: -POP_PRICE, reason: 'drive-in popcorn' });
    this.lastPop = this.game.time;
    this.game.player.health = Math.min(100, this.game.player.health + POP_HEAL);
    this.game.bus.emit('toast', { big: 'POPCORN!', small: `+${POP_HEAL} HP - buttered and salty` });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    const veh = this.game.player.vehicle;
    const ax = veh ? veh.position.x : this.game.player.position.x;
    const az = veh ? veh.position.z : this.game.player.position.z;
    const distLot = Math.hypot(ax - CX, az - CZ);
    // First line of every loop below: far camera and the player ride well away
    // means no occupancy scan, no film work, no DOM writes. The player ride
    // within 60 m (or the camera within 60 m, covered by camDist <= 200)
    // always falls through to the full update, so nothing near is hidden.
    if (camDist > 200 && distLot > 60) {
      if (this.visible) { this.visible = false; this.root.visible = false; }
      this.setHint('');
      return;
    }
    const isOpen = this.open();
    if (isOpen !== this.wasOpen) { this.wasOpen = isOpen; if (!isOpen) this.endFilm(true); else if (this.film < 0) this.drawAttract(); }
    const show = isOpen || this.film >= 0 || distLot < 600 || camDist < 600;
    if (show !== this.visible) { this.visible = show; this.root.visible = show; }
    if (!this.visible) { this.setHint(''); return; }
    const floodTarget = this.film >= 0 ? 60 : (isOpen ? 18 : 0);
    if (floodTarget !== this.lastFlood) { this.lastFlood = floodTarget; this.flood.intensity = floodTarget; }
    const beamTarget = this.film >= 0 && !this.paused ? 0.16 + Math.sin(this.game.time * 7) * 0.04 : 0;
    if (Math.abs(beamTarget - this.lastBeamOpacity) > 0.005) { this.lastBeamOpacity = beamTarget; this.beamMat.opacity = beamTarget; }
    if (distLot < 150) this.game.frameBlips.push(this.blip);
    if (distLot > 600) { this.setHint(''); return; }
    // occupancy: unique bays holding any vehicle + the player's bay
    const used = new Set<number>();
    for (const v of this.game.vehicles) {
      if (v.destroyed) continue;
      const bi = this.bayAt(v.position.x, v.position.z);
      if (bi >= 0) used.add(bi);
    }
    this.cars = used.size;
    const playerBay = veh ? this.bayAt(ax, az) : -1;
    const nearSnack = Math.hypot(ax - SNACK.x, az - SNACK.z) < 3.6;
    const nearBooth = Math.hypot(ax - BOOTH.x, az - BOOTH.z) < 3.6;
    if (this.film >= 0) {
      if (playerBay < 0 && !this.paused) { this.paused = true; this.game.bus.emit('toast', { big: 'FILM PAUSED', small: 'Drive into a bay and press E to resume' }); }
      // Film advances / redraws only while a car is in a bay (the player in a
      // bay counts, as does any other vehicle); with no car the frame freezes.
      if (!this.paused && this.cars > 0) {
        this.filmT += dt; this.drawAcc += dt;
        if (this.drawAcc >= DRAW_DT) { this.drawAcc = 0; this.drawFilm(this.filmT, this.film); }
        if (this.filmT >= FILM_LEN) { this.endFilm(); return; }
      }
      const panelText = this.paused ? `${FILMS[this.film]} - PAUSED - E in a bay to resume` :
        `${FILMS[this.film]} - ${Math.ceil(FILM_LEN - this.filmT)} s left - drive out to pause`;
      if (panelText !== this.lastPanelText) { this.lastPanelText = panelText; this.pBody.textContent = panelText; }
      const pct = Math.round((this.filmT / FILM_LEN) * 100);
      if (pct !== this.lastFillPct) { this.lastFillPct = pct; this.pFill.style.width = `${pct}%`; }
    }
    let hintText = '';
    if (this.film >= 0 && this.paused && playerBay >= 0) hintText = 'E - Resume the film';
    else if (this.film >= 0 && !this.paused) hintText = 'Film playing - drive out to pause';
    else if (playerBay >= 0 && isOpen && veh) hintText = Math.abs(veh.speed) < 2.8
      ? `E - Ticket · ${TICKET} dollars · ${FILMS[this.nextFilm]}` : 'Slow under 10 km/h in a bay, then E';
    else if (playerBay >= 0 && !isOpen) hintText = 'SUNSET DRIVE-IN - CLOSED (19:00-23:30)';
    else if (nearSnack && isOpen) hintText = `E - Popcorn · ${POP_PRICE} dollars · +${POP_HEAL} HP`;
    else if (nearBooth && isOpen) hintText = 'Tickets are sold in the bays - drive in slow';
    else if (!isOpen && distLot < 60) hintText = 'SUNSET DRIVE-IN - CLOSED (19:00-23:30)';
    this.setHint(hintText);
    if (!this.game.input.pressed('KeyE')) return;
    if (this.film >= 0 && this.paused && playerBay >= 0) {
      this.paused = false;
      this.game.bus.emit('toast', { big: 'BACK TO THE FILM', small: FILMS[this.film] });
    } else if (this.film < 0 && playerBay >= 0 && isOpen && veh && Math.abs(veh.speed) < 2.8) {
      if (this.game.player.cash < TICKET) this.game.bus.emit('toast', { big: 'TICKET', small: `${TICKET} dollars at the bay` });
      else this.startFilm();
    } else if (this.film < 0 && nearSnack && isOpen) this.buyPopcorn();
  }
}
