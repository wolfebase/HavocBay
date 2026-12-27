/**
 * S266 - The Bayline Public Baths: 24 x 14 m walk-in baths at block centre
 * (-41, -205), door on the -z wall facing -z. Room/INTERIORS pattern (id
 * 'bayline-public-baths'). Three steaming hot pools, a sauna room, four scrub
 * stations, changing cubicles, a towel desk and a mosaic floor; 1 attendant
 * and 8 bathers.
 * DO: E at a pool buys a 10 dollar soak (+25 HP, 30 s cooldown); E at the
 * towel desk runs a 4-minute scrub shift visiting 6 marked bathers in order
 * (hold E 2 s each, a bather scrubbed twice resets) paying 120-250 dollars;
 * E at the sauna buys a 5 dollar steam session (+10 HP flag for 10 min).
 * Open 07:00-22:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -41, CZ = -205;
const W = 24, D = 14, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const MOSAIC = 0x3f7a86, MOSAIC_D = 0x356b78, TILE = 0x8fb8bd, TILE_D = 0x6f9aa2;
const WOOD = 0x8a6a42, WOOD_D = 0x5e4630, STEEL = 0x9aa4b0, STONE = 0x9a938a;
const WATER = 0x2ec8d8, WATER_D = 0x1a9ab0, SAUNA = 0xb07a42, SOAP = 0xf2e8c8;
const SCRUB_TIME = 240, HOLD = 2, SOAK_PRICE = 10, STEAM_PRICE = 5;

interface Person { model: CharacterModel; phase: number; kind: 'attendant' | 'bather' | 'walker'; s: number }
interface Target { x: number; z: number; done: boolean; mesh: THREE.Mesh }

export class RoomBaths implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private waterMat!: THREE.MeshStandardMaterial;
  private people: Person[] = [];
  private bathers: CharacterModel[] = [];
  private targets: Target[] = [];
  private markerMat!: THREE.MeshStandardMaterial;
  private steam!: THREE.Points;
  private steamPos!: Float32Array;
  private steamSeed: Float32Array = new Float32Array(0);
  private pools = [
    { x: CX - 7, z: CZ - 3.2 }, { x: CX, z: CZ - 3.2 }, { x: CX + 7, z: CZ - 3.2 },
  ];
  private deskPos = { x: CX - 8.5, z: CZ + 4.6 };
  private saunaPos = { x: CX + 8.6, z: CZ + 4.4 };
  private scrubOn = false;
  private scrubLeft = SCRUB_TIME;
  private scrubNext = 0;
  private scrubHold = 0;
  private soakCdUntil = 0;
  private saunaUntil = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).baths = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8f0f8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:430px;background:rgba(10,40,52,.92);border:1px solid #5fd8e8;border-radius:10px;padding:12px 16px;color:#d8f4f8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(95,216,232,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#8fe8f4;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#2ec8d8,#8fe8f4)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#0c2c38;border:1px solid #5fd8e8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      bathers: this.bathers.length, scrubbing: this.scrubOn, scrubNext: this.scrubNext,
      sauna: this.game.time < this.saunaUntil,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }

  private build() {
    const root = new THREE.Group(); root.name = 'baths-root'; this.game.gfx.scene.add(root);
    const r = new Room('Bayline Public Baths', this.game.world, root, 0xd8f4f8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 29; i++) for (let j = 0; j < 16; j++)
      k.box(this.X(-HW + 0.4 + i * 0.82), FY, this.Z(-HD + 0.45 + j * 0.85), 0.82, 0.02, 0.85, (i + j) % 4 === 0 ? MOSAIC_D : MOSAIC, 0, 0, (i + j) % 7 === 0 ? 0.5 : 0);
    k.box(this.X(-6), FY, this.Z(-HD), 10, H, 0.15, TILE);
    k.box(this.X(6), FY, this.Z(-HD), 10, H, 0.15, TILE_D);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, TILE);
    r.solid(this.X(-6), FY, this.Z(-HD), 5, H / 2, 0.08);
    r.solid(this.X(6), FY, this.Z(-HD), 5, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6), FY, this.Z(-HD), 2.4, 1.1, 0.15, TILE_D);
      k.box(this.X(s * 6), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, TILE_D);
      pane(r.ext, this.X(s * 6), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'baths-glass');
      r.window(this.X(s * 6), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 6), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0x5fd8e8, 'baths-impostor'));
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, TILE_D);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, TILE);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    k.box(CX, FY + H, CZ, W + 0.2, 0.12, D + 0.2, STONE);
    for (const [u, v] of [[-9, 0], [-3, 0], [3, 0], [9, 0], [0, 3.4]] as [number, number][]) r.lamp(this.X(u), FY + H - 0.25, this.Z(v), 4.6);
    this.buildPools(r);
    this.buildScrubStations(r);
    this.buildSauna(r);
    this.buildCubicles(r);
    this.buildDesk(r);
    this.buildSteam(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0x5fd8e8);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.deskPos.x + 1.4, y: FY, z: this.deskPos.z, yaw: Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Bayline Public Baths@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, STONE);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, WATER); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, WATER); }
    roomShell(r, ex, 0x8fb8bd, false, 3);
    ex.flush(r.ext, 'baths-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#0c2c38'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#5fd8e8'; g.shadowBlur = 16; g.fillStyle = '#d8f4f8'; g.fillText('BAYLINE PUBLIC BATHS', 380, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.39), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'baths-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildPools(r: Room) {
    const k = r.kit;
    this.waterMat = mats.unique({ color: WATER, emissive: 0x18a8bc, emissiveIntensity: 0.9, roughness: 0.15, metalness: 0.2 });
    for (const p of this.pools) {
      k.box(p.x, FY, p.z, 6.4, 0.7, 3.4, TILE_D);
      k.box(p.x, FY + 0.62, p.z, 6.0, 0.08, 3.0, MOSAIC_D);
      r.solid(p.x, FY, p.z, 3.2, 0.35, 1.7);
      r.lamp(p.x, FY + 2.0, p.z, 4.2);
      const surf = new THREE.Mesh(new THREE.PlaneGeometry(5.9, 2.9), this.waterMat);
      surf.rotation.x = -Math.PI / 2; surf.position.set(p.x, FY + 0.7, p.z); surf.name = 'baths-pool-water'; r.group.add(surf);
      for (const s of [-1, 1]) {
        k.box(p.x + s * 3.4, FY, p.z, 0.25, 0.7, 0.5, STEEL);
        k.lump(p.x + s * 3.4, FY + 0.9, p.z, 0.09, 0.35, 0.09, STEEL);
      }
    }
  }

  private buildScrubStations(r: Room) {
    const k = r.kit;
    this.markerMat = mats.std({ color: WATER, emissive: 0x5fd8e8, emissiveIntensity: 1.8, roughness: 0.4 });
    const spots: [number, number][] = [[-9.5, 1.6], [-7.5, 1.6], [-5.5, 1.6], [-3.5, 1.6], [-9.5, 3.4], [-7.5, 3.4], [-5.5, 3.4], [-3.5, 3.4]];
    for (let i = 0; i < 4; i++) {
      const x = this.X(-9.5 + i * 2);
      k.box(x, FY, this.Z(1.6), 1.5, 0.85, 0.9, WOOD);
      k.lump(x, FY + 1.05, this.Z(1.6), 0.3, 0.14, 0.18, SOAP, 0, 0.9);
      r.solid(x, FY, this.Z(1.6), 0.75, 0.42, 0.45);
    }
    for (let i = 0; i < 6; i++) {
      const [u, v] = spots[i * 1 + (i % 2)];
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.5, 0.14), this.markerMat);
      m.position.set(this.X(u), FY + 1.6, this.Z(v)); m.name = `baths-bather-marker-${i}`;
      r.group.add(m);
      this.targets.push({ x: this.X(u), z: this.Z(v), done: false, mesh: m });
    }
    void this.col; void this.dummy;
  }

  private buildSauna(r: Room) {
    const k = r.kit;
    const x = this.saunaPos.x, z = this.saunaPos.z;
    k.box(x, FY, z - 1.9, 5.6, 2.4, 0.12, SAUNA);
    k.box(x - 2.75, FY, z, 0.12, 2.4, 3.8, SAUNA);
    k.box(x + 2.75, FY, z, 0.12, 2.4, 3.8, SAUNA);
    k.box(x, FY + 2.4, z, 5.7, 0.1, 3.9, SAUNA);
    k.box(x, FY, z + 1.9, 5.6, 2.4, 0.12, SAUNA);
    for (const s of [-1, 1]) {
      k.box(x + s * 1.9, FY, z + 1.9, 0.9, 2.4, 0.12, SAUNA);
      k.box(x + s * 1.9, FY + 1.9, z + 1.9, 0.9, 0.5, 0.12, SAUNA);
    }
    k.box(x, FY, z + 0.6, 4.6, 0.35, 1.6, WOOD_D);
    k.box(x - 1.2, FY, z - 0.8, 1.2, 0.7, 1.0, WOOD_D);
    k.lump(x - 1.2, FY + 0.85, z - 0.8, 0.22, 0.12, 0.22, 0xff8a3a, 0, 1.6);
    r.solid(x, FY, z, 2.8, 1.2, 1.9);
    r.lamp(x, FY + 1.9, z, 3.2);
  }

  private buildCubicles(r: Room) {
    const k = r.kit;
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-5.2 + i * 1.6);
      k.box(this.X(HW - 0.35), FY, z, 0.08, 1.9, 1.5, WOOD);
      k.box(this.X(HW - 1.05), FY, z, 1.4, 0.5, 1.4, WOOD_D);
      k.lump(this.X(HW - 1.05), FY + 0.62, z, 0.28, 0.12, 0.16, SOAP, 0, 0.7);
    }
  }

  private buildDesk(r: Room) {
    const k = r.kit;
    k.box(this.deskPos.x, FY, this.deskPos.z, 3.2, 0.9, 1.2, WOOD);
    k.box(this.deskPos.x, FY + 0.92, this.deskPos.z, 3.3, 0.06, 1.3, SOAP);
    for (let i = 0; i < 5; i++) k.lump(this.deskPos.x - 1.3 + i * 0.65, FY + 1.12, this.deskPos.z, 0.2, 0.14, 0.14, TILE, 0, 0.6);
    r.solid(this.deskPos.x, FY, this.deskPos.z, 1.6, 0.45, 0.6);
    r.lamp(this.deskPos.x, FY + 2.2, this.deskPos.z, 3.4);
  }

  private buildSteam(r: Room) {
    const N = 240;
    this.steamPos = new Float32Array(N * 3);
    this.steamSeed = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const p = this.pools[i % 3];
      this.steamSeed[i] = Math.random();
      this.steamPos[i * 3] = p.x + (Math.random() - 0.5) * 5.4;
      this.steamPos[i * 3 + 1] = FY + 0.8 + Math.random() * 1.6;
      this.steamPos[i * 3 + 2] = p.z + (Math.random() - 0.5) * 2.6;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.steamPos, 3));
    this.steam = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xe8f8ff, size: 0.55, transparent: true, opacity: 0.4, depthWrite: false }));
    this.steam.name = 'baths-steam'; r.group.add(this.steam);
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind'], s = 0): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.17));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, s });
    return m;
  }

  private buildPeople() {
    this.person(false, this.deskPos.x + 1.4, this.deskPos.z, Math.PI / 2, 'idle', 'attendant');
    for (let i = 0; i < 6; i++) this.bathers.push(this.person(i % 2 === 1, this.targets[i].x, this.targets[i].z, Math.PI, 'idle', 'bather', i));
    this.person(true, 0, 0, 0, 'walk', 'walker', 2.1);
    this.person(false, 0, 0, 0, 'walk', 'walker', 9.4);
  }

  private pathPos(s: number, out: { x: number; z: number; yaw: number }) {
    const x0 = -4, x1 = 4, z0 = -0.6, z1 = 2.2;
    const L1 = x1 - x0, L2 = z1 - z0, per = 2 * L1 + 2 * L2;
    s = ((s % per) + per) % per;
    if (s < L1) { out.x = x0 + s; out.z = z0; out.yaw = Math.PI / 2; }
    else if (s < L1 + L2) { out.x = x1; out.z = z0 + (s - L1); out.yaw = 0; }
    else if (s < 2 * L1 + L2) { out.x = x1 - (s - L1 - L2); out.z = z1; out.yaw = -Math.PI / 2; }
    else { out.x = x0; out.z = z1 - (s - 2 * L1 - L2); out.yaw = Math.PI; }
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const out = { x: 0, z: 0, yaw: 0 };
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'attendant') p.model.object.rotation.y = Math.PI / 2 + Math.sin(t * 0.7 + p.phase) * 0.15;
      else if (p.kind === 'bather') p.model.object.rotation.y = Math.PI + Math.sin(t * 0.9 + p.phase) * 0.25;
      else {
        p.s += dt * 0.8;
        this.pathPos(p.s, out);
        p.model.object.position.set(this.X(out.x), FY, this.Z(out.z));
        p.model.object.rotation.y = out.yaw;
      }
    }
    if (this.waterMat) this.waterMat.emissiveIntensity = 0.75 + Math.sin(t * 1.4) * 0.15;
    for (let i = 0; i < this.targets.length; i++) {
      const m = this.targets[i].mesh;
      m.visible = this.scrubOn && i === this.scrubNext;
      if (m.visible) m.scale.setScalar(1.25 + Math.sin(t * 6) * 0.2); else m.scale.setScalar(1);
    }
    if (this.steam) {
      this.steam.visible = open;
      if (open) {
        const a = this.steamPos;
        for (let i = 0; i < this.steamSeed.length; i++) {
          a[i * 3 + 1] += dt * (0.35 + this.steamSeed[i] * 0.3);
          a[i * 3] += Math.sin(t * 0.8 + this.steamSeed[i] * 9) * dt * 0.25;
          if (a[i * 3 + 1] > FY + 2.8) a[i * 3 + 1] = FY + 0.8;
        }
        (this.steam.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      }
    }
  }

  private startScrub() {
    this.scrubOn = true; this.scrubLeft = SCRUB_TIME; this.scrubNext = 0; this.scrubHold = 0;
    for (const tg of this.targets) tg.done = false;
    this.pTitle.textContent = 'SCRUB SHIFT'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SCRUB SHIFT', small: 'Scrub 6 marked bathers in order - hold E for 2 s at each' });
  }

  private endScrub(pay: boolean) {
    const done = this.targets.filter((tg) => tg.done).length;
    this.scrubOn = false; this.scrubHold = 0; this.panel.style.display = 'none';
    if (pay && done > 0) {
      const amount = Math.min(250, 120 + 20 * done);
      this.game.bus.emit('cash', { amount, reason: 'baths scrub shift' });
      this.game.bus.emit('toast', { big: 'SCRUB DONE', small: `${done}/6 bathers scrubbed: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'No bathers scrubbed - no pay' });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The bathers keep scrubbing on their own' });
  }

  private updateScrub(dt: number) {
    this.scrubLeft -= dt;
    if (this.scrubLeft <= 0) { this.endScrub(true); return; }
    const tg = this.targets[this.scrubNext];
    if (!tg) { this.endScrub(true); return; }
    for (let i = 0; i < this.targets.length; i++) {
      const d = this.targets[i];
      if (!d.done || i === this.scrubNext) continue;
      if (this.dist(d.x, d.z) < 2.2 && this.game.input.down('KeyE')) {
        d.done = false; this.scrubHold = 0;
        this.scrubNext = this.targets.findIndex((x) => !x.done);
        this.game.bus.emit('toast', { big: 'RE-SCRUB', small: 'A bather scrubbed twice needs doing again' });
        return;
      }
    }
    if (this.dist(tg.x, tg.z) < 2.4 && this.game.input.down('KeyE')) {
      this.scrubHold += dt;
      this.pFill.style.width = `${(this.scrubHold / HOLD * 100).toFixed(0)}%`;
      if (this.scrubHold >= HOLD) {
        tg.done = true; this.scrubHold = 0;
        this.scrubNext = this.targets.findIndex((x) => !x.done);
        if (this.scrubNext < 0) this.endScrub(true);
      }
    } else {
      this.scrubHold = Math.max(0, this.scrubHold - dt * 2);
      this.pFill.style.width = `${(this.scrubHold / HOLD * 100).toFixed(0)}%`;
    }
    const label = `BATHER ${Math.min(this.scrubNext + 1, 6)}/6 - go to the pulsing marker, hold E ${(this.scrubHold / HOLD * 100).toFixed(0)}% - ${Math.ceil(this.scrubLeft)} s left`;
    if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const near = Math.hypot(p.x - CX, p.z - CZ);
    if (near < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#5fd8e8' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.scrubOn) {
      if (near > 600 || this.game.player.vehicle || !this.open()) { this.endScrub(false); return; }
      this.updateScrub(dt); this.hint.style.opacity = '0'; return;
    }
    if (near > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE BAYLINE PUBLIC BATHS - CLOSED (07:00-22:00)';
      this.hint.style.opacity = near < 60 ? '1' : '0';
      return;
    }
    const nearPool = this.pools.some((pl) => this.dist(pl.x, pl.z) < 3.2);
    const nearDesk = this.dist(this.deskPos.x, this.deskPos.z) < 2.6;
    const nearSauna = this.dist(this.saunaPos.x, this.saunaPos.z) < 3.0;
    this.hint.textContent = nearPool ? `E - Soak - ${SOAK_PRICE} dollars - +25 HP` : nearDesk ? 'E - Scrub shift (4 min, 6 bathers)' : nearSauna ? `E - Steam session - ${STEAM_PRICE} dollars` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearPool) {
      if (this.game.time < this.soakCdUntil) { this.game.bus.emit('toast', { big: 'HOT POOL', small: 'The water is still steaming - give it a moment' }); return; }
      if (this.game.player.cash < SOAK_PRICE) this.game.bus.emit('toast', { big: 'HOT POOL', small: `A soak is ${SOAK_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -SOAK_PRICE, reason: 'baths soak' });
        this.heal(25); this.soakCdUntil = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'SOAKING', small: '+25 HP - the steam does wonders' });
      }
    } else if (nearDesk) this.startScrub();
    else if (nearSauna) {
      if (this.game.player.cash < STEAM_PRICE) this.game.bus.emit('toast', { big: 'SAUNA', small: `A steam session is ${STEAM_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -STEAM_PRICE, reason: 'baths steam session' });
        this.heal(10); this.saunaUntil = this.game.time + 600;
        this.game.bus.emit('toast', { big: 'STEAM SESSION', small: '+10 HP flag for 10 min - breathe it in' });
      }
    }
  }
}
