/**
 * S35 — Tidewater Fish Market: a 24 x 14 m walk-in market hall at block centre (-287, 41) in Rust Docks,
 * north door at (-287, 33) facing -z. Built on the Room / INTERIORS pattern (id 'fishmarket'), so
 * InteriorLife opens the door and portal-culls the room. Inside: 6 ice-bedded stalls with hanging catch,
 * 2 fishmongers and 8 shoppers, a live-auction podium, crate stacks, gutting tables, a wet stone floor
 * whose puddles grow with globalUniforms.uWet, hanging lamps and a hand-painted sign. Real play: E at a
 * stall hagdles a crate in 3 rounds (offers 5-20 dollars under asking, 3 rejections and the monger
 * walks away), deliver it to the diner counter at (41, 41) within 5 real minutes for 150-400 dollars
 * plus a fresh-fish bonus; E at the podium bids in the 10:00 / 18:00 auction (500-2000 dollars lot,
 * 10-minute cooldown). Open 05:00-22:00, shutters down at night. Fish are one InstancedMesh, the hall
 * one merged kit mesh. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { globalUniforms } from '../render/Gfx';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -287, CZ = 41;
const W = 24, D = 14, FY = 0.18, H = 3.8;
const DINER = { x: 41, z: 41 };
const TEAL = 0x1a6a6a, TEAL_D = 0x144a4e, WOOD = 0x8a6238, WOOD_D = 0x5e4426, ICE = 0xdff4f8, CREAM = 0xf2e6c8;
const FISH_COLS = [0xb8ccd4, 0xff9a6a, 0xffd76a, 0xe86a8a, 0x9ad8e8, 0xc9b184];

interface Stall { x: number; z: number; fx: number; fz: number; label: string; }
interface Person { model: CharacterModel; hx: number; hz: number; yaw: number; phase: number; kind: 'monger' | 'shopper'; }

function fishGeometry(): THREE.BufferGeometry {
  const body = new THREE.SphereGeometry(0.5, 10, 8);
  body.applyMatrix4(new THREE.Matrix4().makeScale(0.22, 0.34, 0.95));
  const tail = new THREE.BoxGeometry(0.03, 0.24, 0.16); tail.translate(0, 0, -0.52);
  const fin = new THREE.BoxGeometry(0.02, 0.15, 0.18); fin.translate(0, 0.2, 0.04);
  const g = mergeGeometries([body, tail, fin])!; g.computeBoundingSphere(); return g;
}

export class RoomFishMarket implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBtns: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private fish!: THREE.InstancedMesh;
  private fishBase = new Float32Array(48 * 3);
  private dummy = new THREE.Object3D();
  private people: Person[] = [];
  private stalls: Stall[] = [];
  private mode: 'none' | 'haggle' | 'auction' = 'none';
  private hAsk = 0; private hRound = 0; private hStall = 0;
  private aBid = 0; private aRival = 0; private aCeil = 0; private aReserve = 0; private aRound = 0;
  private auctionCdUntil = 0;
  private crate: { value: number; haggle: boolean; until: number } | null = null;
  private visible = false;
  private dimmed = false;

  constructor(private game: Game) {
    (game as any).fishmarket = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#cfeeff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:430px;max-height:82vh;overflow:auto;background:rgba(10,26,30,.96);border:1px solid #7fe8ff;border-radius:10px;padding:16px 18px;color:#e6fbff;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(127,232,255,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:6px;color:#9aeaff';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;line-height:1.5;text-align:center;min-height:52px';
    this.pBtns = document.createElement('div');
    this.pBtns.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:12px';
    const close = document.createElement('button');
    close.textContent = 'CLOSE';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#144a4e;color:#e6fbff;border:1px solid #7fe8ff;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => this.closePanel());
    this.panel.append(this.pTitle, this.pBody, this.pBtns, close);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, stalls: this.stalls.length,
      crate: this.crate ? { value: this.crate.value, haggle: this.crate.haggle, left: Math.max(0, Math.ceil(this.crate.until - this.game.time)) } : null,
      mode: this.mode, shoppers: this.people.length, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 5 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'fishmarket-root'; this.game.gfx.scene.add(root);
    const r = new Room('Fishmarket', this.game.world, root, 0xbfe8ff);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // wet stone floor: slate checker
    for (let i = 0; i < 40; i++) for (let j = 0; j < 23; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? 0x4a545c : 0x3e484f, 0, 0, 4);
    // puddle plane: grows with globalUniforms.uWet
    const pud = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.3, D - 0.3).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uWet: globalUniforms.uWet },
      vertexShader: 'varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: 'varying vec3 vW; uniform float uWet; void main(){ vec2 p = vW.xz * 0.42; float n = sin(p.x * 1.7 + 1.3) * cos(p.y * 2.1 - 0.6) + 0.5 * sin(p.x * 4.1 + p.y * 3.3); float pud = smoothstep(0.55, 0.95, n); float a = pud * (0.12 + 0.85 * uWet) * 0.6; if (a < 0.02) discard; gl_FragColor = vec4(vec3(0.62, 0.78, 0.86), a); }',
    }));
    pud.position.set(CX, FY + 0.04, CZ); pud.renderOrder = 1; pud.name = 'fishmarket-puddles'; r.group.add(pud);
    // walls: north (door gap u=0 + glass), sides, south
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.75), FY, this.Z(-HD), 6.5, 1.0, 0.15, TEAL);
      k.box(this.X(s * 6.75), FY + 2.6, this.Z(-HD), 6.5, H - 2.6, 0.15, TEAL);
      k.box(this.X(s * 6.75), FY + 1.0, this.Z(-HD - 0.05), 6.5, 0.05, 0.05, 0x9aeaff, 0, 1.4);
      r.window(this.X(s * 6.75), FY + 1.8, this.Z(-HD), 0, -1, 3.2);
      pane(r.ext, this.X(s * 6.75), FY + 1.0, this.Z(-HD), 6.5, 1.6, 0.03, 'fishmarket-glass');
      r.impostor(glowPanel(this.X(s * 6.75), FY + 1.0, this.Z(-HD - 0.25), 6.5, 1.6, 0.02, 0x2a9ac4, 'fishmarket-impostor'));
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, TEAL_D);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      r.solid(this.X(s * 6.75), FY, this.Z(-HD), 3.25, H / 2, 0.08);
    }
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, TEAL);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, TEAL_D);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8e2d0, true);
    for (const u of [-9, -4.5, 0, 4.5, 9]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-9, 0], [9, 0], [-2, 2.5], [2, 2.5]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, 0x2a2c30, 3.4);
    // ---- 6 stalls: 3 on the north wall, 3 on the south wall ----
    const defs: [number, number, number, string][] = [
      [-8, -5.8, 38.0, 'MACKEREL'], [3.9, -5.8, 38.0, 'COD'], [8, -5.8, 38.0, 'HERRING'],
      [-8, 5.8, 44.0, 'SHRIMPS'], [0, 5.8, 44.0, 'SOLE'], [8, 5.8, 44.0, 'CRAB'],
    ];
    let fi = 0;
    for (const [u, v, fz, label] of defs) {
      const x = this.X(u), z = this.Z(v), front = v < 0 ? 1 : -1;
      this.stalls.push({ x, z, fx: x, fz, label });
      k.box(x, FY, z, 3.4, 0.95, 1.0, WOOD);
      k.box(x, FY + 0.95, z, 3.5, 0.08, 1.1, ICE, 0, 0.5);
      k.box(x, FY + 1.03, z, 3.2, 0.04, 0.9, 0x9ad8e8, 0, 0.8);
      for (let d = 0; d < 3; d++) k.lump(x - 1.1 + d * 1.1, FY + 1.05, z, 0.22, 0.14, 0.12, FISH_COLS[(fi + d) % 6], 0, 0.6);
      // hanging catch on a rail over the counter
      k.box(x, FY + 2.35, z, 3.2, 0.05, 0.05, 0x222222);
      for (let d = 0; d < 5; d++) {
        k.box(x - 1.4 + d * 0.7, FY + 2.1, z, 0.05, 0.28, 0.05, 0x222222);
        k.lump(x - 1.4 + d * 0.7, FY + 1.85, z, 0.13, 0.24, 0.07, FISH_COLS[(fi + d + 2) % 6], 0, 0.5);
      }
      k.box(x, FY + 1.15, z + front * 0.65, 2.2, 0.5, 0.05, CREAM, 0, 0.3); // label board
      r.solid(x, FY, z, 1.7, 0.48, 0.5);
      r.look(x, FY, z + front * 1.6, front > 0 ? 0 : Math.PI);
      for (let d = 0; d < 6; d++) {
        const fx = x - 1.2 + d * 0.48, fz2 = z + (d % 2 ? 0.22 : -0.22);
        this.fishBase[fi * 3] = fx; this.fishBase[fi * 3 + 1] = FY + 1.12; this.fishBase[fi * 3 + 2] = fz2; fi++;
      }
    }
    // ---- auction podium ----
    k.box(CX, FY, CZ, 3.4, 0.5, 3.0, TEAL_D);
    k.box(CX, FY + 0.5, CZ, 3.6, 0.12, 3.2, CREAM, 0, 0.6);
    k.box(CX, FY + 0.62, CZ, 1.0, 0.7, 0.6, WOOD);
    k.box(CX, FY + 1.35, CZ, 1.1, 0.06, 0.7, 0xc9a227, 0, 1.2);
    k.box(CX, FY + 2.2, CZ - 1.6, 3.0, 0.8, 0.06, 0x144a4e, 0, 0.4);
    r.solid(CX, FY, CZ, 1.7, 0.25, 1.5);
    r.look(CX, FY, CZ + 2.2, Math.PI);
    // ---- gutting tables (east) + crate stacks ----
    for (const v of [-3.5, 3.5]) {
      const x = this.X(9.5), z = this.Z(v);
      k.box(x, FY, z, 2.6, 0.85, 1.0, WOOD_D);
      k.box(x, FY + 0.85, z, 2.7, 0.06, 1.1, WOOD);
      for (let d = 0; d < 3; d++) k.lump(x - 0.8 + d * 0.8, FY + 0.91, z, 0.2, 0.12, 0.1, FISH_COLS[d], 0, 0.6);
      k.box(x + 0.9, FY + 0.91, z, 0.4, 0.03, 0.08, 0xc8ccd0);
      r.solid(x, FY, z, 1.3, 0.43, 0.5);
    }
    const crateStacks: [number, number][] = [[-10.5, -4.5], [-10.5, 4.5], [10.5, -4.5], [10.5, 4.5], [-10.5, 0.5]];
    for (const [u, v] of crateStacks) {
      const x = this.X(u), z = this.Z(v);
      for (let s = 0; s < 3; s++) {
        k.box(x, FY + s * 0.42, z, 0.9, 0.4, 0.9, s % 2 ? WOOD : WOOD_D, s * 0.12);
        for (let d = 0; d < 2; d++) k.lump(x - 0.25 + d * 0.5, FY + s * 0.42 + 0.4, z, 0.14, 0.08, 0.1, FISH_COLS[(s + d) % 6], 0, 0.5);
      }
      r.solid(x, FY, z, 0.45, 0.63, 0.45);
    }
    // ---- fish: one InstancedMesh for stall fish + table fish ----
    this.fish = new THREE.InstancedMesh(fishGeometry(), new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.35 }), 48);
    this.fish.name = 'fishmarket-fish'; this.fish.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const col = new THREE.Color();
    for (let i = 0; i < 48; i++) {
      if (i >= 36) { const t = i - 36; this.fishBase[i * 3] = this.X(9.5) - 0.8 + (t % 3) * 0.8; this.fishBase[i * 3 + 1] = FY + 0.98; this.fishBase[i * 3 + 2] = this.Z(t < 6 ? -3.5 : 3.5); }
      this.fish.setColorAt(i, col.setHex(FISH_COLS[i % 6]));
    }
    if (this.fish.instanceColor) this.fish.instanceColor.needsUpdate = true;
    r.group.add(this.fish);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-8), y: FY, z: this.Z(-4.6), yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Fishmarket@')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    // exterior shell + hand-painted sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a352c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0x1a6a6a, false, 3);
    ex.flush(r.ext, 'fishmarket-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(1024, 128, (g) => {
      g.fillStyle = '#14524f'; g.fillRect(0, 0, 1024, 128);
      g.strokeStyle = '#f2e6c8'; g.lineWidth = 5; g.strokeRect(10, 10, 1004, 108);
      g.font = 'bold 62px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#f2e6c8'; g.fillText('TIDEWATER FISH MARKET', 512, 66);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.5 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.12); sign.name = 'fishmarket-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind']): Person {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    const p: Person = { model: m, hx: x, hz: z, yaw, phase: this.people.length * 1.37, kind };
    this.people.push(p);
    return p;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.X(-8), this.Z(-4.6), 0, 'idle', 'monger');
    this.person(MODELS.woman, true, this.X(8), this.Z(4.4), Math.PI, 'idle', 'monger');
    const spots: [number, number, number][] = [[-5, 0, 1.5], [-2, 2.5, -0.6], [2, -2, 2.4], [5, 2, 0.4], [-3.5, -1, 2.8], [3.5, 1, -2.2], [-6, -3, 0.9], [6.5, -1, 1.1]];
    spots.forEach(([u, v, yaw], i) => this.person(i % 2 ? MODELS.woman : MODELS.man, i % 2 === 1, this.X(u), this.Z(v), yaw, 'walk', 'shopper'));
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'monger') o.rotation.y = p.yaw + Math.sin(t * 0.6 + p.phase) * 0.3;
      else { o.position.x = p.hx + Math.sin(t * 0.22 + p.phase) * 2.0; o.position.z = p.hz + Math.cos(t * 0.17 + p.phase) * 1.2; o.rotation.y = p.yaw + Math.sin(t * 0.22 + p.phase) * 0.5; }
    }
    for (let i = 0; i < 48; i++) {
      this.dummy.position.set(this.fishBase[i * 3], this.fishBase[i * 3 + 1] + Math.abs(Math.sin(t * 2 + i * 0.9)) * 0.02, this.fishBase[i * 3 + 2]);
      this.dummy.rotation.set(0, (i % 5) * 0.35 + Math.sin(t + i) * 0.1, 0);
      this.dummy.updateMatrix();
      this.fish.setMatrixAt(i, this.dummy.matrix);
    }
    this.fish.instanceMatrix.needsUpdate = true;
  }

  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pBtns.innerHTML = '';
    this.panel.style.display = 'block';
  }
  private closePanel() { this.mode = 'none'; this.panel.style.display = 'none'; }
  private btn(label: string, fn: () => void) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'padding:8px 18px;background:#144a4e;color:#e6fbff;border:1px solid #7fe8ff;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    b.addEventListener('click', fn);
    this.pBtns.appendChild(b);
  }

  private openHaggle(si: number) {
    if (this.crate) { this.game.bus.emit('toast', { big: 'HANDS FULL', small: 'Deliver this crate to the diner at 41, 41 first' }); return; }
    this.mode = 'haggle'; this.hStall = si; this.hRound = 0;
    this.hAsk = Math.round((55 + Math.random() * 55) / 5) * 5;
    this.renderHaggle(`Round 1 of 3 — asking ${this.hAsk} dollars for a crate of ${this.stalls[si].label.toLowerCase()}. Offer 5-20 under asking.`);
  }
  private renderHaggle(body: string) {
    this.showPanel(`${this.stalls[this.hStall].label} STALL — HAGGLE`, body);
    for (const d of [20, 15, 10, 5]) this.btn(`Offer ${this.hAsk - d}`, () => this.haggleOffer(d));
  }
  private haggleOffer(d: number) {
    this.hRound++;
    const offer = this.hAsk - d;
    if (offer >= Math.round(this.hAsk * 0.85)) {
      if (this.game.player.cash < offer) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `The offer needs ${offer} dollars` }); this.closePanel(); return; }
      this.game.bus.emit('cash', { amount: -offer, reason: 'fish market crate' });
      this.crate = { value: 150 + Math.round(Math.random() * 10) * 25, haggle: true, until: this.game.time + 300 };
      this.game.bus.emit('toast', { big: 'CRATE BOUGHT', small: `-${offer} dollars — deliver to the diner at 41, 41 within 5 minutes` });
      this.closePanel();
      return;
    }
    if (this.hRound >= 3) {
      this.game.bus.emit('toast', { big: 'MONGER WALKS AWAY', small: 'Three rejections — try another stall' });
      this.closePanel();
      return;
    }
    this.hAsk = Math.max(25, Math.round(this.hAsk * (1 - (0.10 + Math.random() * 0.20)) / 5) * 5);
    this.renderHaggle(`Rejected. Round ${this.hRound + 1} of 3 — the monger counters at ${this.hAsk} dollars.`);
  }

  private openAuction() {
    const h = this.game.gfx.timeOfDay;
    if (!((h >= 10 && h < 10.5) || (h >= 18 && h < 18.5))) { this.game.bus.emit('toast', { big: 'AUCTION', small: 'Live auctions run at 10:00 and 18:00' }); return; }
    if (this.game.time < this.auctionCdUntil) { this.game.bus.emit('toast', { big: 'AUCTION', small: 'The last lot sold minutes ago — try the next auction' }); return; }
    this.mode = 'auction';
    this.aBid = 400; this.aRival = 400; this.aRound = 0;
    this.aCeil = Math.round((500 + Math.random() * 1500) / 50) * 50;
    this.aReserve = this.aCeil + 200 + Math.round(Math.random() * 8) * 50;
    this.renderAuction('A prime lot of river shrimp and oysters. Outbid the rival — or walk away.');
  }
  private renderAuction(body: string) {
    this.showPanel('LIVE AUCTION', `${body} Your bid: ${this.aBid} dollars · Rival: ${this.aRival} dollars · Round ${Math.min(3, this.aRound + 1)} of 3`);
    this.btn('Bid +100', () => this.bidAuction(100));
    this.btn('Bid +250', () => this.bidAuction(250));
    this.btn('Stop bidding', () => { this.auctionCdUntil = this.game.time + 600; this.game.bus.emit('toast', { big: 'LOT LOST', small: 'The rival takes the lot' }); this.closePanel(); });
  }
  private bidAuction(inc: number) {
    const next = this.aBid + inc;
    if (this.game.player.cash < next) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `That bid needs ${next} dollars` }); return; }
    this.aBid = next; this.aRound++;
    if (this.aBid >= this.aCeil) {
      this.game.bus.emit('cash', { amount: -this.aBid, reason: 'auction lot' });
      this.game.bus.emit('cash', { amount: this.aReserve, reason: 'auction lot resale' });
      this.game.bus.emit('toast', { big: 'AUCTION WON', small: `Lot worth ${this.aReserve} dollars — you paid ${this.aBid}` });
      this.auctionCdUntil = this.game.time + 600;
      this.closePanel();
      return;
    }
    this.aRival = this.aBid + 50 + Math.round(Math.random() * 100);
    if (this.aRound >= 3) {
      this.game.bus.emit('toast', { big: 'OUTBID', small: `The rival closes at ${this.aRival} dollars` });
      this.auctionCdUntil = this.game.time + 600;
      this.closePanel();
      return;
    }
    this.renderAuction('The rival raises. Raise again — or stop.');
  }

  update(dt: number) {
    if (this.crate && this.game.time > this.crate.until) {
      this.crate = null;
      this.game.bus.emit('toast', { big: 'CRATE SPOILED', small: 'Too slow — the fish went bad' });
    }
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7fe8ff' });
    if (this.crate && Math.hypot(p.x - DINER.x, p.z - DINER.z) < 150) this.game.frameBlips.push({ x: DINER.x, z: DINER.z, color: '#ffd25a', size: 2 });
    this.signMat.emissiveIntensity = 0.7 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.mode !== 'none') return;
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'TIDEWATER FISH MARKET — SHUTTERS DOWN (05:00-22:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearDiner = this.crate && Math.hypot(p.x - DINER.x, p.z - DINER.z) < 3.5;
    let nearStall = -1;
    for (let i = 0; i < this.stalls.length; i++) if (this.dist(this.stalls[i].fx, this.stalls[i].fz) < 2.4) { nearStall = i; break; }
    const nearPodium = this.dist(CX, CZ + 2.2) < 2.4;
    this.hint.textContent = nearDiner ? `E — Deliver crate: ${this.crate!.value} dollars${this.crate!.haggle ? ' + fresh-fish bonus' : ''}` : nearStall >= 0 ? `E — Haggle at the ${this.stalls[nearStall].label} stall` : nearPodium ? 'E — Bid at the live auction podium' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearDiner) {
      const bonus = this.crate!.haggle ? 40 : 0;
      this.game.bus.emit('cash', { amount: this.crate!.value + bonus, reason: 'fish delivery' });
      this.game.bus.emit('toast', { big: 'DELIVERED', small: `+${this.crate!.value + bonus} dollars${bonus ? ' (fresh-fish bonus included)' : ''}` });
      this.crate = null;
    } else if (nearStall >= 0) this.openHaggle(nearStall);
    else if (nearPodium) this.openAuction();
  }
}
