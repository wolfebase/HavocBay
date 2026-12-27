/**
 * S98 — The Velvet Moth boutique: 20 x 12 m walk-in at block centre (205, 41),
 * north door at (205, 33) facing -z. Room / INTERIORS pattern (id 'boutique').
 * 4 clothing racks (one InstancedMesh), 2 mannequins, full-length mirror,
 * 2 changing rooms, a till and a display table; 1 shopkeeper + 5 shoppers.
 * DO: E at a rack to try on street / smart / neon — preview on the player via
 * the Outfits hook, buy for 40-90 dollars, persisted in 'havocbay-boutique';
 * E at the display table for a 30 s shoplift timing run (hold E in the green
 * 3 times, 120-250 dollars, +1 star if the shopkeeper is watching); E at the
 * till for a 5 dollar fitting-room pass (+10 HP, once a day). Open 10:00-22:00.
 * Procedural only. <= 3 draw calls for the room kit, racks one InstancedMesh.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Outfits } from '../entities/Outfits';

const CX = 205, CZ = 41;
const W = 20, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const MOTH = 0xb84a9a, MOTH_D = 0x6a2458, GOLD = 0xd8a838, WOOD = 0x8a5a34, WOOD_D = 0x5e3a20;
const STEEL = 0xb8c0c8, CREAM = 0xf0e6e0, TEAL = 0x1fb8c8, PINK = 0xff6ab0, NEON = 0x39e6ff;

interface OutfitDef { key: string; name: string; outfit: string; price: number; blurb: string; }
const OUTFITS: OutfitDef[] = [
  { key: 'street', name: 'STREET', outfit: 'track', price: 40, blurb: 'cobalt tracksuit, white trainers' },
  { key: 'smart', name: 'SMART', outfit: 'suit', price: 70, blurb: 'charcoal two-piece, tie' },
  { key: 'neon', name: 'NEON', outfit: 'hivis', price: 90, blurb: 'hi-vis shell, reflective bands' },
];
const RACK_COLS = [MOTH, TEAL, GOLD, PINK];
const GARMENT_COLS = [0xff6ab0, 0x39e6ff, 0xd8a838, 0x8a4ad8, 0xff8a3a, 0x3ad88a, 0xf2ead8, 0x23262d];

interface Person { model: CharacterModel; phase: number; kind: 'keeper' | 'shopper'; home: { x: number; z: number; yaw: number }; alt?: { x: number; z: number }; walkT: number; }
interface RackSpot { x: number; z: number; yaw: number; }

export class RoomBoutique implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private racks: RackSpot[] = [];
  private tillPos = { x: CX, z: CZ + 4.6 };
  private tablePos = { x: CX, z: CZ + 0.4 };
  private menu: { sel: number; prev: ReturnType<typeof Outfits.load> } | null = null;
  private lift: { hits: number; marker: number; dir: number; hold: number; left: number } | null = null;
  private lifted = 0;
  private outfit = (() => { try { return localStorage.getItem('havocbay-boutique') ?? ''; } catch { return ''; } })();
  private passDay = -1;
  private lastTod = 0;
  private visible = false;
  private dimmed = false;

  constructor(private game: Game) {
    (game as any).boutique = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd8f2;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(28,10,26,.94);border:1px solid #b84a9a;border-radius:10px;padding:12px 16px;color:#ffe4f6;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(184,74,154,.4)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ff9ad2;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#b84a9a,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1622;border:1px solid #b84a9a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, shoppers: this.people.length - 1, outfit: this.outfit, racks: this.racks.length, lifted: this.lifted, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }

  private build() {
    const root = new THREE.Group(); root.name = 'boutique-root'; this.game.gfx.scene.add(root);
    const r = new Room('Boutique', this.game.world, root, 0xffc8ec);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0xe8d8e4 : 0xdcc8d4, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-6.2), FY, this.Z(-HD), 7.6, H, 0.15, CREAM);
    k.box(this.X(6.2), FY, this.Z(-HD), 7.6, H, 0.15, CREAM);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, CREAM);
    r.solid(this.X(-6.2), FY, this.Z(-HD), 3.8, H / 2, 0.08); r.solid(this.X(6.2), FY, this.Z(-HD), 3.8, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.4, 1.1, 0.15, CREAM);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, CREAM);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'boutique-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffc8ec, 'boutique-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf8f2f0, true);
    for (const u of [-6, 0, 6]) for (const v of [-3, 3]) r.panel(this.X(u), FY + H, this.Z(v), 1.5, 0.7, 4.2);
    // ---- 4 clothing racks: one InstancedMesh (pole + bar), garments as kit lumps ----
    const spots: RackSpot[] = [
      { x: this.X(-7.4), z: this.Z(-3.6), yaw: 0 }, { x: this.X(7.4), z: this.Z(-3.6), yaw: 0 },
      { x: this.X(-7.4), z: this.Z(2.2), yaw: Math.PI / 2 }, { x: this.X(7.4), z: this.Z(2.2), yaw: Math.PI / 2 },
    ];
    this.racks = spots;
    const rackMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.09, 1.8, 0.09), new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.7 }), spots.length * 2);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    spots.forEach((s, i) => {
      const sx = Math.sin(s.yaw), cz = Math.cos(s.yaw);
      for (let e = 0; e < 2; e++) {
        const ox = (e ? 1 : -1) * 1.2 * cz, oz = (e ? 1 : -1) * 1.2 * sx;
        dummy.position.set(s.x + ox, FY + 0.9, s.z + oz); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
        rackMesh.setMatrixAt(i * 2 + e, dummy.matrix); rackMesh.setColorAt(i * 2 + e, col.setHex(RACK_COLS[i]));
      }
      k.boxC(s.x, FY + 1.82, s.z, 2.5, 0.06, 0.06, RACK_COLS[i], s.yaw, 0, 0, 0.5, 8);
      for (let g = 0; g < 6; g++) {
        const gx = s.x + (g - 2.5) * 0.42 * cz, gz = s.z + (g - 2.5) * 0.42 * sx;
        k.box(gx, FY + 1.55, gz, 0.34, 0.85, 0.12, GARMENT_COLS[(i * 3 + g) % GARMENT_COLS.length], s.yaw, 0.15);
      }
      r.solid(s.x, FY, s.z, 1.3, 0.9, 1.3);
      r.look(s.x, FY, s.z + 1.1, s.yaw + Math.PI);
    });
    rackMesh.name = 'boutique-racks'; rackMesh.instanceMatrix.needsUpdate = true;
    if (rackMesh.instanceColor) rackMesh.instanceColor.needsUpdate = true;
    r.group.add(rackMesh);
    // ---- 2 mannequins ----
    for (const [u, v] of [[-4.5, -3.6], [4.5, -3.6]] as [number, number][]) {
      const x = this.X(u), z = this.Z(v);
      k.prism(x, FY, z, 0.07, 0.9, STEEL, 6);
      k.box(x, FY + 1.15, z, 0.42, 0.7, 0.22, MOTH, 0, 0.3);
      k.box(x, FY + 1.72, z, 0.3, 0.28, 0.26, 0xe8c8a8);
      k.prism(x, FY + 2.0, z, 0.16, 0.12, 0x2a1b12, 8);
      r.solid(x, FY, z, 0.3, 0.5, 0.3);
    }
    // ---- full-length mirror on the south wall ----
    const mx = this.X(-5.5), mz = this.Z(HD - 0.12);
    k.box(mx, FY + 1.05, mz, 1.4, 2.1, 0.08, GOLD);
    pane(r.ext, mx, FY + 0.15, mz - 0.06, 1.2, 1.9, 0.03, 'boutique-mirror');
    r.solid(mx, FY, mz, 0.7, 1.1, 0.1);
    // ---- 2 changing rooms: curtained alcoves on the side walls ----
    for (const s of [-1, 1]) {
      const cx = this.X(s * (HW - 1.1)), cz = this.Z(4.2);
      k.box(cx, FY, cz - 1.2, 1.9, H, 0.1, WOOD_D);
      k.box(cx + s * 1.0, FY, cz, 0.1, H, 2.4, WOOD_D);
      k.box(cx - s * 1.0, FY, cz, 0.1, H, 2.4, WOOD_D);
      k.box(cx, FY, cz + 1.25, 1.9, H, 0.1, WOOD_D);
      k.box(cx, FY + 1.05, cz + 0.55, 1.8, 2.1, 0.05, MOTH, 0, 0, 0.4); // curtain
      r.solid(cx, FY, cz - 1.2, 1.0, H / 2, 0.06); r.solid(cx + s * 1.0, FY, cz, 0.06, H / 2, 1.2); r.solid(cx - s * 1.0, FY, cz, 0.06, H / 2, 1.2);
      r.extra[s < 0 ? 'changing' : 'changing2'] = [cx, FY, cz, s > 0 ? -Math.PI / 2 : Math.PI / 2];
    }
    // ---- display table (shoplift) + till ----
    k.box(this.tablePos.x, FY, this.tablePos.z, 3.6, 0.95, 1.4, WOOD);
    k.box(this.tablePos.x, FY + 0.95, this.tablePos.z, 3.7, 0.05, 1.5, MOTH_D);
    for (let i = 0; i < 5; i++) k.box(this.tablePos.x - 1.4 + i * 0.7, FY + 1.05, this.tablePos.z, 0.45, 0.18, 0.35, GARMENT_COLS[i], 0, 0, 0.5);
    r.solid(this.tablePos.x, FY, this.tablePos.z, 1.8, 0.48, 0.7);
    r.lamp(this.tablePos.x, FY + 2.2, this.tablePos.z, 3.4);
    k.box(this.tillPos.x, FY, this.tillPos.z, 3.4, 1.02, 0.9, WOOD_D);
    k.box(this.tillPos.x, FY + 1.02, this.tillPos.z, 3.5, 0.05, 1.0, GOLD);
    k.box(this.tillPos.x - 0.9, FY + 1.15, this.tillPos.z, 0.5, 0.3, 0.4, STEEL);
    k.lump(this.tillPos.x + 0.9, FY + 1.1, this.tillPos.z, 0.12, 0.12, 0.12, 0xffe9a8, 0, 1.5);
    r.solid(this.tillPos.x, FY, this.tillPos.z, 1.7, 0.51, 0.45);
    // neon moth sign panel on the north wall
    k.box(CX, FY + 2.6, this.Z(-HD + 0.1), 3.4, 0.7, 0.06, NEON, 0, 0, 1.4);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), MOTH);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.tillPos.x, y: FY, z: this.tillPos.z - 1.0, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Boutique')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a2430);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, MOTH); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, MOTH); }
    roomShell(r, ex, 0xf0e6e0, false, 3);
    ex.flush(r.ext, 'boutique-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#1a0816'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff6ab0'; g.shadowBlur = 16; g.fillStyle = '#ffd8f2'; g.fillText('VELVET MOTH BOUTIQUE', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'boutique-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(female: boolean, x: number, z: number, yaw: number, kind: Person['kind'], alt?: { x: number; z: number }): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.17));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, home: { x, z, yaw }, alt, walkT: 0 });
    return m;
  }

  private buildPeople() {
    this.person(false, this.tillPos.x, this.tillPos.z - 1.1, Math.PI, 'keeper');
    this.person(true, this.X(-5.5), this.Z(-1.2), Math.PI, 'shopper', { x: this.X(-4.5), z: this.Z(1.2) });
    this.person(false, this.X(5.5), this.Z(-1.2), Math.PI, 'shopper', { x: this.X(4.5), z: this.Z(1.2) });
    this.person(true, this.X(-2), this.Z(1.6), Math.PI, 'shopper');
    this.person(false, this.X(2), this.Z(1.6), Math.PI, 'shopper');
    this.person(true, this.X(0), this.Z(-2.4), 0, 'shopper');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open || !near) continue;
      p.model.update(dt);
      if (p.kind === 'keeper') { p.model.object.rotation.y = p.home.yaw + Math.sin(t * 0.4 + p.phase) * 0.08; continue; }
      if (p.alt) {
        p.walkT += dt * 0.12;
        const s = 0.5 + 0.5 * Math.sin(p.walkT + p.phase);
        p.model.object.position.x = p.home.x + (p.alt.x - p.home.x) * s;
        p.model.object.position.z = p.home.z + (p.alt.z - p.home.z) * s;
        p.model.object.rotation.y = Math.cos(p.walkT + p.phase) > 0 ? Math.atan2(p.alt.x - p.home.x, p.alt.z - p.home.z) : Math.atan2(p.home.x - p.alt.x, p.home.z - p.alt.z);
      } else {
        p.model.object.rotation.y = p.home.yaw + Math.sin(t * 0.35 + p.phase) * 0.25;
        p.model.object.position.x = p.home.x + Math.sin(t * 0.2 + p.phase) * 0.25;
      }
    }
  }

  private endMenu(buy: boolean) {
    const m = this.menu; if (!m) return;
    this.menu = null; this.panel.style.display = 'none';
    if (!buy) { this.game.player.applyLook(Outfits.look(m.prev)); return; }
    const d = OUTFITS[m.sel];
    if (this.game.player.cash < d.price) {
      this.game.player.applyLook(Outfits.look(m.prev));
      this.game.bus.emit('toast', { big: 'VELVET MOTH', small: `${d.name} is ${d.price} dollars` }); return;
    }
    this.game.bus.emit('cash', { amount: -d.price, reason: `boutique ${d.key.toLowerCase()} outfit` });
    this.game.player.setOutfit(d.outfit);
    try { localStorage.setItem('havocbay-boutique', d.key); } catch { /* ignore */ }
    this.outfit = d.key;
    this.game.bus.emit('toast', { big: 'TRYING ON', small: `${d.name} - ${d.blurb} - ${d.price} dollars` });
  }

  private endLift(ok: boolean) {
    const l = this.lift; if (!l) return;
    this.lift = null; this.panel.style.display = 'none';
    if (!ok) { this.game.bus.emit('toast', { big: 'CAUGHT', small: 'The alarm shrieked - the garment stayed on the table' }); return; }
    this.lifted++;
    const pay = 120 + Math.floor(Math.random() * 131);
    this.game.bus.emit('cash', { amount: pay, reason: 'boutique garment lifted' });
    const keeper = this.people[0];
    const watched = keeper && this.dist(keeper.home.x, keeper.home.z) < 8;
    if (watched) {
      this.game.bus.emit('crime', { kind: 'boutique-shoplift', heat: 100, position: this.game.player.position.clone() });
      this.game.bus.emit('toast', { big: 'LIFTED', small: `Garment gone - ${pay} dollars. The shopkeeper saw you - +1 star` });
    } else {
      this.game.bus.emit('toast', { big: 'LIFTED', small: `Garment gone - ${pay} dollars. Nobody saw` });
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff6ab0' });
    const tod = this.game.gfx.timeOfDay;
    if (this.passDay < 0) this.passDay = 0;
    if (this.lastTod > tod + 12) this.passDay++;
    this.lastTod = tod;
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.menu) {
      const m = this.menu;
      if (Math.hypot(p.x - CX, p.z - CZ) > 12) { this.endMenu(false); this.hint.style.opacity = '0'; return; }
      if (this.game.input.pressed('KeyA')) m.sel = (m.sel + OUTFITS.length - 1) % OUTFITS.length;
      if (this.game.input.pressed('KeyD')) m.sel = (m.sel + 1) % OUTFITS.length;
      const d = OUTFITS[m.sel];
      const cur = Outfits.load(); cur.outfit = d.outfit;
      this.game.player.applyLook(Outfits.look(cur));
      if (this.game.input.pressed('KeyE')) { this.endMenu(true); this.hint.style.opacity = '0'; return; }
      if (this.game.input.pressed('KeyQ')) { this.endMenu(false); this.hint.style.opacity = '0'; return; }
      this.pTitle.textContent = `TRY ON: ${d.name} - ${d.price} DOLLARS`;
      this.pBody.textContent = `${d.blurb} - A/D to browse, E to buy, Q to put it back`;
      this.panel.style.display = 'block'; this.pFill.style.width = '100%';
      return;
    }
    if (this.lift) {
      const l = this.lift;
      l.left -= dt;
      if (l.left <= 0) { this.endLift(false); this.hint.style.opacity = '0'; return; }
      l.marker += l.dir * dt * 1.3;
      if (l.marker > 1) { l.marker = 1; l.dir = -1; }
      if (l.marker < 0) { l.marker = 0; l.dir = 1; }
      const inGreen = l.marker >= 0.42 && l.marker <= 0.58;
      const near = this.dist(this.tablePos.x, this.tablePos.z) < 2.6;
      if (near && inGreen && this.game.input.down('KeyE')) {
        l.hold += dt;
        if (l.hold >= 1) {
          l.hold = 0; l.hits++;
          this.game.bus.emit('toast', { big: `SLIPPED IT ${l.hits}/3`, small: l.hits >= 3 ? 'Got away with it' : 'One more quiet pocket' });
          if (l.hits >= 3) { this.endLift(true); this.hint.style.opacity = '0'; return; }
        }
      } else {
        l.hold = Math.max(0, l.hold - dt * 2);
        if (!near) { this.endLift(false); this.hint.style.opacity = '0'; return; }
      }
      this.pTitle.textContent = 'SHOPLIFT';
      this.pBody.textContent = `Garment ${l.hits}/3 - marker ${Math.round(l.marker * 100)}%, green 42-58% - HOLD E in the green - ${Math.ceil(l.left)} s left`;
      this.panel.style.display = 'block';
      this.pFill.style.width = `${Math.min(100, l.hold * 100)}%`;
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'VELVET MOTH - CLOSED (10:00-22:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearTill = this.dist(this.tillPos.x, this.tillPos.z) < 2.6;
    const nearTable = this.dist(this.tablePos.x, this.tablePos.z) < 2.6;
    let nearRack = -1;
    this.racks.forEach((r, i) => { if (this.dist(r.x, r.z) < 2.6) nearRack = i; });
    if (nearTill) {
      if (this.game.input.pressed('KeyE')) {
        if (localStorage.getItem('havocbay-boutique-pass') === String(this.passDay)) {
          this.game.bus.emit('toast', { big: 'VELVET MOTH', small: 'Fitting pass already used today' });
        } else if (this.game.player.cash < 5) {
          this.game.bus.emit('toast', { big: 'VELVET MOTH', small: 'A fitting-room pass is 5 dollars' });
        } else {
          try { localStorage.setItem('havocbay-boutique-pass', String(this.passDay)); } catch { /* ignore */ }
          this.game.bus.emit('cash', { amount: -5, reason: 'fitting-room pass' });
          this.heal(10);
          this.game.bus.emit('toast', { big: 'FITTING ROOM', small: 'Pass granted - +10 HP' });
        }
      }
      this.hint.textContent = 'E - Fitting-room pass (5 dollars, +10 HP, once a day)';
      this.hint.style.opacity = '1';
    } else if (nearTable) {
      if (this.game.input.pressed('KeyE')) {
        this.lift = { hits: 0, marker: 0, dir: 1, hold: 0, left: 30 };
        this.game.bus.emit('toast', { big: 'SHOPlIFT', small: 'Hold E in the green, 3 times, stay quiet' });
      }
      this.hint.textContent = 'E - Pocket a garment (120-250 dollars, risky)';
      this.hint.style.opacity = '1';
    } else if (nearRack >= 0) {
      if (this.game.input.pressed('KeyE')) {
        this.menu = { sel: Math.max(0, OUTFITS.findIndex((o) => o.key === this.outfit)), prev: Outfits.load() };
        this.game.bus.emit('toast', { big: 'VELVET MOTH', small: 'Try it on - A/D, E buys, Q puts it back' });
      }
      this.hint.textContent = 'E - Try on an outfit (street 40, smart 70, neon 90)';
      this.hint.style.opacity = '1';
    } else {
      this.hint.style.opacity = '0';
    }
  }
}
