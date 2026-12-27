/**
 * S115 - Tidewater Hammam: a 20 x 13 m walk-in hammam at block centre (41, 287) on Sunset Shore,
 * north door at (41, 279) facing -z. Built on the Room / INTERIORS pattern (id 'hammam'), so
 * InteriorLife opens the door and portal-culls the room. West steam room with 4 heated marble
 * slabs and rising steam, a plunge pool, 2 scrubbing tables, a eucalyptus grove corner, a towel
 * shelf and a tea counter, with an attendant and 6 bathers. Real play: E at a slab for a 60 s
 * soak (+20 HP, 5 min chill flag), E at a scrub table for a 3-hit timing-bar scrub (+20 dollars),
 * E at the towel shelf for a 5-minute towel shift (deliver 8 towels in order, 120-250 dollars).
 * Open 08:00-23:00; steam lamps glow at night. debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 41, CZ = 287;
const W = 20, D = 13, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const MARBLE = 0xd9d4c8, MARBLE2 = 0xc4beb0, TEAL = 0x1f8a8a, TEAL_D = 0x17605f, WOOD = 0x7a5a38, WOOD_D = 0x5a4228;
const WATER = 0x2aa8b8, GOLD = 0xd8b36a, GREEN = 0x3f8a4a, WHITE = 0xf2f0e8;
const SOAK_TIME = 60, SCRUB_HITS = 3, SHIFT_TIME = 300;

interface Person { model: CharacterModel; phase: number; kind: 'attendant' | 'soak' | 'scrub' | 'tea'; }

export class RoomHammam implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private bathers: CharacterModel[] = [];
  private slabs: { x: number; z: number }[] = [];
  private scrubs: { x: number; z: number }[] = [];
  private towelSpots: { x: number; z: number }[] = [];
  private towelPos = { x: CX + 6.6, z: CZ + 5.1 };
  private steam!: THREE.Points;
  private steamPos!: Float32Array;
  private steamPhase: number[] = [];
  private poolMat!: THREE.MeshStandardMaterial;
  private mode: 'none' | 'soak' | 'scrub' | 'shift' = 'none';
  private mLeft = 0;
  private scrubHits = 0;
  private scrubPhase = 0;
  private shiftIdx = 0;
  private holdT = 0;
  private startX = 0;
  private startZ = 0;
  private chillUntil = 0;
  private visible = false;
  private dimmed = false;
  private doorRing: InstHandle | null = null;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).hammam = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8f4ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(8,20,22,.92);border:1px solid #2aa8b8;border-radius:10px;padding:12px 16px;color:#d8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(42,168,184,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#8ae8f0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1f8a8a,#8ae8f0)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#12303a;border:1px solid #2aa8b8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      bathers: this.bathers.length, soaking: this.mode === 'soak',
      mode: this.mode, scrubHits: this.scrubHits, shiftIdx: this.shiftIdx,
      chill: this.game.time < this.chillUntil, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'hammam-root'; this.game.gfx.scene.add(root);
    const r = new Room('Hammam', this.game.world, root, 0xbfe8f0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 25; i++) for (let j = 0; j < 16; j++)
      k.box(this.X(-HW + 0.4 + i * 0.8), FY, this.Z(-HD + 0.4 + j * 0.8), 0.8, 0.02, 0.8, (i + j) % 2 ? MARBLE : MARBLE2, 0, 0, 4);
    k.box(this.X(-6), FY + 0.02, this.Z(-2), 8, 0.04, 9.5, 0x9fc8c4, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x8a7d64);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x7d7058);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.6), FY, this.Z(-HD), 4.4, H, 0.15, 0x7d7058);
      r.solid(this.X(s * 5.6), FY, this.Z(-HD), 2.2, H / 2, 0.08);
      if (s < 0) { k.box(this.X(s * 5.6), FY + 1.05, this.Z(-HD), 4.4, 0.05, 0.05, TEAL, 0, 1.2); r.window(this.X(s * 5.6), FY + 1.8, this.Z(-HD), 0, -1, 2.2); }
    }
    k.box(CX, FY + 2.55, this.Z(-HD), 2.2, H - 2.55, 0.15, 0x7d7058);
    r.solid(CX, FY + 2.55, this.Z(-HD), 1.1, (H - 2.55) / 2, 0.08);
    k.box(this.X(10), FY + 1.6, this.Z(0), 0.05, 1.4, 3.0, 0x9fc8c4, 0, 0, 5);
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.5);
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 3.0, 'hammam-glass');
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 3.0, 0x8ae8f0, 'hammam-impostor'));
    k.box(this.X(-2), FY, this.Z(-1.8), 0.15, H, 4.7, 0x7d7058);
    r.solid(this.X(-2), FY, this.Z(-1.8), 0.08, H / 2, 2.35);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2e8, true);
    for (const u of [-6, -1, 4, 8]) for (const v of [-4, 2]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6, -1], [6, -4], [0, 4]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, TEAL_D, 3.4);
    for (let i = 0; i < 4; i++) {
      const x = this.X(-9.2), z = this.Z(-4.2 + i * 2.7);
      this.slabs.push({ x, z });
      k.box(x, FY, z, 1.5, 0.45, 1.3, MARBLE, 0, 0.5);
      k.box(x, FY + 0.45, z, 1.5, 0.05, 1.3, 0xe8e2d4, 0, 0.7);
      k.box(x + 0.5, FY, z + 0.75, 0.5, 0.35, 0.5, WOOD_D);
      r.solid(x, FY, z, 0.75, 0.23, 0.65);
      r.seat(x, FY + 0.45, z, Math.PI / 2);
      r.look(x + 1.2, FY, z, Math.PI / 2);
    }
    const px = this.X(1.2), pz = this.Z(2.6);
    k.box(px, FY, pz, 6.4, 0.35, 4.4, TEAL_D);
    k.box(px, FY + 0.35, pz, 5.8, 0.06, 3.8, WATER, 0, 0.4);
    k.box(px, FY + 0.38, pz, 5.8, 0.04, 3.8, 0x6ad8e8, 0, 0.9);
    for (const s of [-1, 1]) { k.box(px + s * 3.2, FY, pz, 0.3, 0.5, 4.4, MARBLE); k.box(px, FY, pz + s * 2.2, 6.4, 0.5, 0.3, MARBLE); }
    r.solid(px, FY, pz, 3.2, 0.25, 2.2);
    r.look(px, FY, pz - 2.8, 0);
    for (const v of [-3.5, 0.5]) {
      const x = this.X(8.2), z = this.Z(v);
      this.scrubs.push({ x, z });
      k.box(x, FY, z, 2.4, 0.2, 1.1, WOOD);
      for (const s of [-1, 1]) k.box(x + s * 1.05, FY, z, 0.1, 0.85, 1.0, WOOD_D);
      k.box(x, FY + 0.2, z, 1.6, 0.08, 0.6, 0xe8e2d4, 0, 0.6);
      k.lump(x - 0.5, FY + 0.24, z, 0.22, 0.12, 0.22, WHITE, 0, 0.3);
      k.box(x + 0.7, FY, z + 0.8, 0.5, 0.45, 0.5, TEAL_D);
      r.solid(x, FY, z, 1.2, 0.1, 0.55);
      r.seat(x, FY, z + 1.2, Math.PI);
      r.look(x, FY, z + 1.3, Math.PI);
    }
    for (let i = 0; i < 3; i++) {
      const x = this.X(-8.4 + i * 0.8), z = this.Z(5.3);
      k.box(x, FY, z, 0.6, 0.55, 0.6, 0x8a5a34);
      for (let b = 0; b < 5; b++) k.prism(x + (b % 3 - 1) * 0.25, FY + 0.6 + b * 0.35, z + ((b + 1) % 3 - 1) * 0.22, 0.02, 0.5, GREEN, 6);
      k.lump(x, FY + 1.1, z, 0.45, 0.4, 0.45, 0x4fa05a, 0, 0.2);
    }
    const tx = this.X(-5), tz = this.Z(6.0);
    k.box(tx, FY, tz, 4.4, 0.95, 0.8, TEAL_D);
    k.box(tx, FY + 0.95, tz, 4.6, 0.06, 0.95, MARBLE);
    for (let i = 0; i < 4; i++) k.lump(tx - 1.6 + i * 1.05, FY + 0.98, tz, 0.12, 0.22, 0.12, [0xff9a4a, 0xff5a8a, 0xffd76a, 0x7ae83a][i], 0, 1.3);
    k.box(tx + 1.7, FY + 0.98, tz, 0.45, 0.4, 0.4, GOLD, 0, 0.8);
    r.solid(tx, FY, tz, 2.2, 0.48, 0.4);
    r.seat(tx - 1.2, FY, tz - 1.1, 0);
    r.seat(tx + 0.8, FY, tz - 1.1, 0);
    r.look(tx, FY, tz - 1.2, 0);
    for (let i = 0; i < 4; i++) {
      const x = this.X(3.4 + i * 1.7), z = this.Z(6.25);
      k.box(x, FY + 0.6, z, 1.5, 0.06, 0.5, WOOD);
      k.box(x, FY + 1.15, z, 1.5, 0.06, 0.5, WOOD);
      for (let t = 0; t < 4; t++) k.box(x - 0.55 + (t % 2) * 0.55, FY + 0.66 + Math.floor(t / 2) * 0.55, z, 0.48, 0.22, 0.42, [WHITE, GOLD, TEAL, 0xff9ac8][t], 0, 0.4);
      r.solid(x, FY, z, 0.75, 0.6, 0.25);
    }
    for (let i = 0; i < 8; i++) this.towelSpots.push({ x: this.X(3.4 + (i % 4) * 1.7 + (i >= 4 ? 0.55 : -0.55)), z: this.Z(5.35) });
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0x2aa8b8);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: tx, y: FY, z: tz - 1.1, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Hammam@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const steamGeo = new THREE.BufferGeometry();
    this.steamPos = new Float32Array(90 * 3);
    for (let i = 0; i < 90; i++) {
      this.steamPos[i * 3] = this.X(-9.4 + Math.random() * 7);
      this.steamPos[i * 3 + 1] = FY + 0.4 + Math.random() * 2.6;
      this.steamPos[i * 3 + 2] = this.Z(-5 + Math.random() * 7);
      this.steamPhase.push(Math.random() * Math.PI * 2);
    }
    steamGeo.setAttribute('position', new THREE.BufferAttribute(this.steamPos, 3));
    this.steam = new THREE.Points(steamGeo, new THREE.PointsMaterial({ color: 0xdff4ff, size: 0.85, transparent: true, opacity: 0.28, depthWrite: false }));
    this.steam.name = 'hammam-steam'; this.steam.visible = false; // steam only while open (tickRoom)
    this.room.group.add(this.steam);
    this.poolMat = new THREE.MeshStandardMaterial({ color: 0x6ad8e8, emissive: 0x2aa8b8, emissiveIntensity: 0.35, roughness: 0.15, transparent: true, opacity: 0.9 });
    const poolTop = new THREE.Mesh(new THREE.BoxGeometry(5.8, 0.04, 3.8), this.poolMat);
    poolTop.position.set(px, FY + 0.41, pz); poolTop.name = 'hammam-pool'; this.room.group.add(poolTop);
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0x7d7058, false, 3);
    ex.flush(r.ext, 'hammam-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#06222a'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#2aa8b8'; g.shadowBlur = 16; g.fillStyle = '#c8f4ff'; g.fillText('HAMMAM', 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.12), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'hammam-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
    // At rest the front is only this sign and one 2.5 m ring 2 m clear of the door;
    // bathers and steam appear only while open (tickRoom).
    this.doorRing = inst.add('ring', { x: CX, y: 0.05, z: this.Z(-HD) - 2, scale: 2.5, color: 0x2aa8b8, owner: r.ext });
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'sit' | 'walk', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.woman, true, this.X(-5), this.Z(4.7), 0, 'idle', 'attendant');
    this.person(MODELS.man, false, this.X(-9.2), this.Z(-4.2), Math.PI / 2, 'sit', 'soak');
    this.person(MODELS.woman, true, this.X(-9.2), this.Z(-1.5), Math.PI / 2, 'sit', 'soak');
    this.person(MODELS.man, false, this.X(8.2), this.Z(-2.2), Math.PI, 'idle', 'scrub');
    this.person(MODELS.woman, true, this.X(8.2), this.Z(1.8), Math.PI, 'idle', 'scrub');
    this.person(MODELS.man, false, this.X(-6.2), this.Z(4.9), 0, 'sit', 'tea');
    this.person(MODELS.woman, true, this.X(-4.2), this.Z(4.9), 0, 'sit', 'tea');
    this.bathers = this.people.slice(1).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'soak') o.position.y = FY + 0.45 + Math.sin(t * 0.8 + p.phase) * 0.015;
      else if (p.kind === 'scrub') o.rotation.y = Math.PI + Math.sin(t * 2.2 + p.phase) * 0.3;
      else if (p.kind === 'tea') o.position.y = FY + Math.sin(t * 0.6 + p.phase) * 0.01;
      else o.rotation.y = Math.sin(t * 0.4 + p.phase) * 0.35;
    }
    if (this.steamPos) {
      const pos = this.steam.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < this.steamPhase.length; i++) {
        let y = this.steamPos[i * 3 + 1] + Math.sin(t * 0.5 + this.steamPhase[i]) * 0.4 + ((t * 0.12 + this.steamPhase[i] * 0.3) % 1) * 1.6;
        if (y > FY + 3.3) y = FY + 0.4;
        pos.setXYZ(i, this.steamPos[i * 3] + Math.sin(t * 0.7 + this.steamPhase[i]) * 0.25, y, this.steamPos[i * 3 + 2]);
      }
      pos.needsUpdate = true;
      this.steam.visible = open;
    }
    if (this.poolMat) this.poolMat.emissiveIntensity = 0.3 + Math.sin(t * 1.4) * 0.12 + this.game.gfx.night * 0.25;
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }
  private endMode(pay: boolean) {
    if (this.mode === 'soak' && pay) {
      this.game.player.health = Math.min(100, this.game.player.health + 20);
      this.chillUntil = this.game.time + 300;
      this.game.bus.emit('toast', { big: 'STEAMED', small: '+20 HP and warmed for 5 min' });
    }
    if (this.mode === 'scrub' && pay) {
      this.game.bus.emit('cash', { amount: 20, reason: 'hammam scrub' });
      this.game.bus.emit('toast', { big: 'SCRUBBED CLEAN', small: '3 clean hits - +20 dollars' });
    }
    if (this.mode === 'shift' && pay) {
      const gain = 120 + Math.round(130 * (this.mLeft / SHIFT_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'hammam towel shift' });
      this.game.bus.emit('toast', { big: 'TOWELS DELIVERED', small: `All 8 towels in ${Math.round(SHIFT_TIME - this.mLeft)} s - +${gain} dollars` });
    }
    this.mode = 'none'; this.lastBody = ''; this.panel.style.display = 'none';
  }

  private updateSoak(dt: number) {
    this.mLeft -= dt;
    const body = `SOAKING - steam, salt and stillness... ${Math.max(0, Math.ceil(this.mLeft))} s left (E to leave early)`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(1 - this.mLeft / SOAK_TIME * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endMode(true);
  }

  private updateScrub(dt: number) {
    this.scrubPhase += dt * 1.3;
    const frac = this.scrubPhase % 1;
    this.pMark.style.left = `${(frac * 100).toFixed(1)}%`;
    const body = `SCRUB - press E in the green zone (${'●'.repeat(this.scrubHits)}${'○'.repeat(SCRUB_HITS - this.scrubHits)})`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.scrubHits / SCRUB_HITS * 100).toFixed(1)}%`;
    if (this.game.input.pressed('KeyE') && frac > 0.38 && frac < 0.62) {
      this.scrubHits++;
      if (this.scrubHits >= SCRUB_HITS) this.endMode(true);
    }
  }

  private updateShift(dt: number) {
    this.mLeft -= dt;
    const spot = this.towelSpots[this.shiftIdx];
    const near = this.dist(spot.x, spot.z) < 2.2;
    if (near && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.holdT = 0; this.shiftIdx++;
        if (this.shiftIdx >= this.towelSpots.length) this.endMode(true);
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 2);
    const body = `TOWEL ${this.shiftIdx + 1}/8 - hold E at the glowing shelf spot (${Math.round(this.holdT * 50)}%) - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.shiftIdx / 8 * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.holdT / 2 * 100).toFixed(1)}%`;
    if (this.mLeft <= 0 && this.mode === 'shift') this.endMode(false);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#2aa8b8' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1);
    }
    if (this.mode !== 'none') {
      if (!this.open() || (this.mode !== 'shift' && Math.hypot(p.x - this.startX, p.z - this.startZ) > 7)) { this.endMode(false); return; }
      if (this.mode === 'soak' && this.game.input.pressed('KeyE')) { this.endMode(false); return; }
      if (this.mode === 'soak') this.updateSoak(dt); else if (this.mode === 'scrub') this.updateScrub(dt); else this.updateShift(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'TIDEWATER HAMMAM - CLOSED (08:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearSlab = this.slabs.some((s) => this.dist(s.x + 1.2, s.z) < 2.4);
    const nearScrub = this.scrubs.some((s) => this.dist(s.x, s.z + 1.3) < 2.4);
    const nearTowel = this.dist(this.towelPos.x, this.towelPos.z) < 2.6;
    this.hint.textContent = nearSlab ? 'E - 60 s soak: +20 HP, warmed for 5 min' : nearScrub ? 'E - Scrub: 3 timing hits = 20 dollars' : nearTowel ? 'E - Towel shift: 8 deliveries, 120-250 dollars' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearSlab) {
      this.mode = 'soak'; this.mLeft = SOAK_TIME; this.startX = p.x; this.startZ = p.z;
      this.show('STEAM ROOM SOAK', false); this.pBody.textContent = 'Soaking...';
    } else if (nearScrub) {
      this.mode = 'scrub'; this.scrubHits = 0; this.scrubPhase = 0; this.startX = p.x; this.startZ = p.z;
      this.show('SCRUBBING TABLE', true); this.pBody.textContent = 'Press E in the green zone';
    } else if (nearTowel) {
      this.mode = 'shift'; this.mLeft = SHIFT_TIME; this.shiftIdx = 0; this.holdT = 0; this.startX = p.x; this.startZ = p.z;
      this.show('TOWEL SHIFT', true); this.pBody.textContent = 'Deliver 8 towels in order';
    }
  }
}
