/**
 * S240 — Floating Night Market. 10 moored barges (18x8 m) in two rows off the
 * pier (x 432..590, z 748 / 784), each with a stall: 4 food, 3 trinkets,
 * 2 ring-toss games and 1 lantern seller. 300 instanced paper lanterns hang on
 * string lines between the barges, plank walkways link them, and 40 instanced
 * peds stroll the decks. Press E at a food / trinket stall to haggle (3 rounds,
 * DOM panel), at a games barge for ring toss (5 dollars, 3 throws, 25 dollar
 * prize), or at the lantern seller for a 10 dollar sky lantern (pool of 12,
 * rises and fades over 60 s). Open 18:00-02:00. One merged kit mesh, one
 * InstancedMesh for lanterns, one for peds: 3 draw calls. Procedural only;
 * CC0 GLB / texture loads would only swap materials, so nothing can fail.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const MAX_DIST = 600;
const CX = 511, CZ = 766; // clear of the tug, the tours and the casino boat
const ROWS = [748, 784];
const BARGES: { x: number; z: number; kind: number; deck: number }[] = [];
const KINDS = [0, 0, 0, 0, 1, 1, 1, 2, 2, 3];
const KIND_LABEL = ['FOOD', 'TRINKETS', 'RING TOSS', 'LANTERNS'];
const KIND_ITEM = ['grilled skewer box', 'lucky charm set', 'prize ring', 'sky lantern'];
const PALETTES = [0xd81f2b, 0xff8c1a, 0xffd23e, 0x35e08a, 0x2ec4ff, 0xb45cff, 0xff4d8a, 0xffe9c8];
const SKY_N = 12;
const SPAN_LANTERNS = 30;
const SPANS: { x0: number; z0: number; x1: number; z1: number; y: number }[] = [];
const STRING_N = 300; // 8 row spans + 2 cross spans, 30 each

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}
function lanternGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  part(parts, new THREE.SphereGeometry(0.32, 10, 8), 0xfff2d0, 0, 0, 0);
  part(parts, new THREE.CylinderGeometry(0.14, 0.18, 0.07, 8), 0x9a4a1a, 0, 0.42, 0);
  part(parts, new THREE.CylinderGeometry(0.16, 0.13, 0.07, 8), 0x9a4a1a, 0, -0.42, 0);
  return mergeGeometries(parts, false)!;
}
function pedGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  part(parts, new THREE.BoxGeometry(0.42, 0.85, 0.26), 0x2b2f42, 0, 0.43, 0);
  part(parts, new THREE.BoxGeometry(0.52, 0.75, 0.3), 0xd81f2b, 0, 1.22, 0);
  part(parts, new THREE.SphereGeometry(0.19, 9, 7), 0xe8b88a, 0, 1.82, 0);
  part(parts, new THREE.BoxGeometry(0.4, 0.12, 0.4), 0x3a2a1a, 0, 1.98, 0);
  for (const s of [-1, 1]) part(parts, new THREE.BoxGeometry(0.12, 0.7, 0.12), 0xd81f2b, s * 0.33, 1.22, 0);
  return mergeGeometries(parts, false)!;
}

export class FloatingMarket implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  readonly position = new THREE.Vector3(CX, 1, CZ);
  private group = new THREE.Group();
  private kit!: THREE.Mesh;
  private lanterns!: THREE.InstancedMesh;
  private peds!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBtns: HTMLDivElement;
  private visible = false;
  private announced = false;
  private mode: 'none' | 'haggle' = 'none';
  private hBarge = 0; private hRound = 0; private hAsk = 40; private hFloor = 28;
  private tossBarge = -1; private tossThrows = 0;
  private px = new Float32Array(40); private pz = new Float32Array(40);
  private pDir = new Float32Array(40); private pSpeed = new Float32Array(40);
  private pPause = new Float32Array(40); private pPhase = new Float32Array(40);
  private pRow = new Uint8Array(40);
  private skyX = new Float32Array(SKY_N); private skyY = new Float32Array(SKY_N); private skyZ = new Float32Array(SKY_N);
  private skyLife = new Float32Array(SKY_N);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).floatingMarket = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:430px;max-height:82vh;overflow:auto;background:rgba(30,14,34,.96);border:1px solid #ffb347;border-radius:10px;padding:16px 18px;color:#fff3d8;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(255,140,26,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:6px;color:#ffcf6a';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;line-height:1.5;text-align:center;min-height:52px';
    this.pBtns = document.createElement('div');
    this.pBtns.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:12px';
    const close = document.createElement('button');
    close.textContent = 'WALK AWAY';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#5a2a10;color:#fff3d8;border:1px solid #ffb347;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => this.closePanel());
    this.panel.append(this.pTitle, this.pBody, this.pBtns, close);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);

    for (let r = 0; r < 2; r++) for (let i = 0; i < 5; i++) {
      const x = 432 + i * 39.5, z = ROWS[r];
      let wy = -0.6;
      try { const v = game.city.waterLevel(x, z); if (v !== null && Number.isFinite(v)) wy = v; } catch { /* sea fallback */ }
      BARGES.push({ x, z, kind: KINDS[r * 5 + i], deck: wy + 0.85 });
    }
    for (const r of ROWS) for (let i = 0; i < 4; i++) {
      const a = BARGES[ROWS.indexOf(r) * 5 + i], b = BARGES[ROWS.indexOf(r) * 5 + i + 1];
      SPANS.push({ x0: a.x + 8.6, z0: r, x1: b.x - 8.6, z1: r, y: (a.deck + b.deck) / 2 + 5.2 });
    }
    for (const x of [471.5, 550.5]) {
      const a = BARGES.find((b) => b.x === x && b.z === ROWS[0])!, b = BARGES.find((bb) => bb.x === x && bb.z === ROWS[1])!;
      SPANS.push({ x0: x, z0: ROWS[0] + 3.6, x1: x, z1: ROWS[1] - 3.6, y: (a.deck + b.deck) / 2 + 5.2 });
    }
    this.group.name = 'floating-market';
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildLanterns();
    this.buildPeds();
    for (let i = 0; i < 40; i++) {
      this.pRow[i] = i % 2; this.px[i] = 430 + ((i * 53) % 165); this.pz[i] = ROWS[this.pRow[i]] - 3.1;
      this.pDir[i] = i % 2 ? 1 : -1; this.pSpeed[i] = 0.7 + ((i * 37) % 10) / 18;
      this.pPause[i] = (i % 4) * 0.7; this.pPhase[i] = i * 1.37;
      this.tmpCol.setHSL((i * 0.6180339887) % 1, 0.65, 0.55);
      this.peds.setColorAt(i, this.tmpCol);
    }
    if (this.peds.instanceColor) this.peds.instanceColor.needsUpdate = true;
  }

  debug() {
    let flying = 0;
    for (let i = 0; i < SKY_N; i++) if (this.skyLife[i] > 0) flying++;
    return {
      active: this.isOpen(), visible: this.visible, stalls: BARGES.length,
      lanterns: flying, skyLanterns: flying, stringLanterns: STRING_N, peds: 40,
      mode: this.mode, toss: this.tossBarge >= 0 ? this.tossThrows : -1,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 2; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const b of BARGES) {
      const pal = PALETTES[b.kind], pal2 = PALETTES[(b.kind + 3) % PALETTES.length];
      const hullCol = [0x2a6f5a, 0xc83a4a, 0x2a5aa8, 0xe8a03a][b.kind];
      part(parts, new THREE.BoxGeometry(18, 1.2, 8), hullCol, b.x, b.deck - 0.55, b.z);
      part(parts, new THREE.BoxGeometry(17.6, 0.16, 7.6), 0xc8a878, b.x, b.deck, b.z);
      for (const s of [-1, 1]) part(parts, new THREE.BoxGeometry(17.6, 0.5, 0.12), 0x6a4a2a, b.x, b.deck + 0.3, b.z + s * 3.7);
      // stall counter + striped awning on the pier-facing side
      part(parts, new THREE.BoxGeometry(8, 1.0, 1.1), 0x6a4a2a, b.x, b.deck + 0.5, b.z - 2.4);
      for (const dx of [-4.2, 4.2]) for (const dz of [-3.2, -1.6])
        part(parts, new THREE.CylinderGeometry(0.06, 0.06, 2.1, 6), 0x3a3a42, b.x + dx, b.deck + 1.9, b.z + dz);
      part(parts, new THREE.BoxGeometry(9.2, 0.1, 2.6), pal, b.x, b.deck + 3.0, b.z - 2.4, -0.1);
      for (let k = 0; k < 5; k++) part(parts, new THREE.BoxGeometry(1.85, 0.06, 2.65), k % 2 ? 0xfff3d8 : pal2, b.x - 3.7 + k * 1.85, b.deck + 2.94, b.z - 2.4, -0.1);
      // vendor behind the counter
      part(parts, new THREE.BoxGeometry(0.55, 0.95, 0.45), pal2, b.x + 1.2, b.deck + 1.55, b.z - 2.7);
      part(parts, new THREE.SphereGeometry(0.21, 8, 6), 0xe8b88a, b.x + 1.2, b.deck + 2.28, b.z - 2.7);
      part(parts, new THREE.BoxGeometry(0.46, 0.14, 0.46), pal, b.x + 1.2, b.deck + 2.52, b.z - 2.7);
      const gy = b.deck + 1.12;
      if (b.kind === 0) { // food: skewers, fruit boxes, cups
        for (let k = 0; k < 6; k++) part(parts, new THREE.BoxGeometry(0.5, 0.28, 0.45), PALETTES[(k * 2 + 1) % PALETTES.length], b.x - 3.5 + k * 1.3, gy, b.z - 2.4);
        for (let k = 0; k < 4; k++) part(parts, new THREE.CylinderGeometry(0.09, 0.07, 0.3, 8), 0xfff3d8, b.x - 2.6 + k * 0.5, gy + 0.15, b.z - 1.8);
      } else if (b.kind === 1) { // trinkets: charm balls + gift boxes
        for (let k = 0; k < 8; k++) part(parts, new THREE.SphereGeometry(0.14, 8, 6), PALETTES[(k * 3) % PALETTES.length], b.x - 3.6 + k * 1.0, gy + 0.14, b.z - 2.4);
        for (let k = 0; k < 3; k++) part(parts, new THREE.BoxGeometry(0.45, 0.35, 0.4), PALETTES[(k + 4) % PALETTES.length], b.x - 2 + k * 1.4, gy + 0.18, b.z - 1.9);
      } else if (b.kind === 2) { // games: ring-toss target + rings
        part(parts, new THREE.CylinderGeometry(0.55, 0.55, 0.16, 14), 0xfff3d8, b.x - 2.6, gy + 0.08, b.z - 2.4, Math.PI / 2);
        part(parts, new THREE.CylinderGeometry(0.28, 0.28, 0.18, 12), 0xd81f2b, b.x - 2.6, gy + 0.09, b.z - 2.4, Math.PI / 2);
        for (let k = 0; k < 4; k++) part(parts, new THREE.TorusGeometry(0.16, 0.035, 6, 12), 0xffd23e, b.x - 1.2 + k * 0.35, gy + 0.05, b.z - 2.0);
      } else { // lantern seller: stacked lanterns + release basket
        for (let k = 0; k < 5; k++) part(parts, new THREE.SphereGeometry(0.26, 9, 7), PALETTES[k % PALETTES.length], b.x - 3.2 + k * 1.5, gy + 0.26, b.z - 2.4);
        part(parts, new THREE.CylinderGeometry(0.55, 0.4, 0.35, 10), 0x8a6a3a, b.x + 2.8, gy + 0.18, b.z - 2.4);
      }
      // lantern poles at both ends (string-line anchors)
      for (const dx of [-8.6, 8.6]) {
        part(parts, new THREE.CylinderGeometry(0.09, 0.12, 5.4, 7), 0x4a3220, b.x + dx, b.deck + 2.7, b.z);
        part(parts, new THREE.SphereGeometry(0.13, 8, 6), 0xffe9a0, b.x + dx, b.deck + 5.45, b.z);
      }
      // mooring posts
      for (const dx of [-7, 7]) part(parts, new THREE.CylinderGeometry(0.18, 0.22, 1.1, 8), 0x3a2a1a, b.x + dx, b.deck - 0.3, b.z + 3.6);
    }
    // plank walkways between barges in each row
    for (const r of ROWS) for (let i = 0; i < 4; i++) {
      const a = BARGES[ROWS.indexOf(r) * 5 + i], b = BARGES[ROWS.indexOf(r) * 5 + i + 1];
      const mx = (a.x + b.x) / 2, len = (b.x - 9) - (a.x + 9), y = (a.deck + b.deck) / 2 + 0.05;
      part(parts, new THREE.BoxGeometry(len, 0.14, 1.8), 0x8a6a3a, mx, y, r);
      for (const s of [-1, 1]) part(parts, new THREE.BoxGeometry(len, 0.4, 0.08), 0x6a4a2a, mx, y + 0.25, r + s * 0.85);
    }
    // cross walkways between the rows
    for (const x of [471.5, 550.5]) {
      const a = BARGES.find((b) => b.x === x && b.z === ROWS[0])!, b = BARGES.find((bb) => bb.x === x && bb.z === ROWS[1])!;
      const len = (b.z - 4) - (a.z + 4), y = (a.deck + b.deck) / 2 + 0.05;
      part(parts, new THREE.BoxGeometry(1.8, 0.14, len), 0x8a6a3a, x, y, (a.z + b.z) / 2);
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!,
      mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    this.kit.name = 'floating-market-kit'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.group.add(this.kit);
  }

  private buildLanterns() {
    this.lanterns = new THREE.InstancedMesh(lanternGeometry(), mats.basic({ toneMapped: false }), STRING_N + SKY_N);
    this.lanterns.name = 'floating-market-lanterns';
    this.lanterns.frustumCulled = false; this.lanterns.visible = false;
    this.lanterns.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < STRING_N; i++) {
      this.tmpCol.setHSL((i * 0.37) % 1, 0.85, 0.62);
      this.lanterns.setColorAt(i, this.tmpCol);
      this.mat.compose(this.pos.set(0, -50, 0), this.quat.identity(), this.scl.set(0, 0, 0));
      this.lanterns.setMatrixAt(i, this.mat);
    }
    for (let i = 0; i < SKY_N; i++) {
      this.tmpCol.setHSL((i * 0.37) % 1, 0.85, 0.65);
      this.lanterns.setColorAt(STRING_N + i, this.tmpCol);
      this.mat.compose(this.pos.set(0, -50, 0), this.quat.identity(), this.scl.set(0, 0, 0));
      this.lanterns.setMatrixAt(STRING_N + i, this.mat);
    }
    if (this.lanterns.instanceColor) this.lanterns.instanceColor.needsUpdate = true;
    this.group.add(this.lanterns);
  }

  private buildPeds() {
    this.peds = new THREE.InstancedMesh(pedGeometry(),
      mats.std({ vertexColors: true, roughness: 0.8 }), 40);
    this.peds.name = 'floating-market-peds';
    this.peds.frustumCulled = false; this.peds.visible = false;
    this.peds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.peds);
    this.folk = dressPeople(this.peds, 'casual', { trial: true, owner: this.peds });
  }

  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pBtns.innerHTML = ''; this.panel.style.display = 'block';
  }
  private closePanel() { this.mode = 'none'; this.panel.style.display = 'none'; }
  private btn(label: string, fn: () => void) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'padding:8px 16px;background:#5a2a10;color:#fff3d8;border:1px solid #ffb347;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    b.addEventListener('click', fn);
    this.pBtns.appendChild(b);
  }
  private cash(n: number, reason: string) { this.game.bus.emit('cash', { amount: n, reason }); }
  private heal(n: number) { const p = this.game.player; p.health = Math.min((p as any).maxHealth ?? 100, p.health + n); }

  private openHaggle(i: number) {
    this.mode = 'haggle'; this.hBarge = i; this.hRound = 0;
    this.hAsk = Math.round((35 + Math.random() * 40) / 5) * 5; // 35-75, offers land at 20-60
    this.hFloor = Math.round((this.hAsk * 0.6) / 5) * 5;
    this.renderHaggle(`Round 1 of 3 — asking ${this.hAsk} dollars for a ${KIND_ITEM[BARGES[i].kind]}. Offer 5-20 under asking.`);
  }
  private renderHaggle(body: string) {
    this.showPanel(`${KIND_LABEL[BARGES[this.hBarge].kind]} BARGE — HAGGLE`, body);
    for (const d of [20, 15, 10, 5]) {
      const offer = this.hAsk - d;
      if (offer >= 20) this.btn(`Offer ${offer}`, () => this.haggleOffer(offer));
    }
  }
  private haggleOffer(offer: number) {
    this.hRound++;
    if (offer >= this.hFloor) {
      if (this.game.player.cash < offer) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `The offer needs ${offer} dollars` }); this.closePanel(); return; }
      this.cash(-offer, 'floating market stall');
      if (BARGES[this.hBarge].kind === 0) this.heal(10);
      this.game.bus.emit('toast', { big: 'DEAL!', small: `${KIND_ITEM[BARGES[this.hBarge].kind]} for ${offer} dollars` });
      this.closePanel();
      return;
    }
    if (this.hRound >= 3) { this.game.bus.emit('toast', { big: 'VENDOR WALKS AWAY', small: 'Three rejections — try another barge' }); this.closePanel(); return; }
    this.hAsk = Math.max(this.hFloor, Math.round(this.hAsk * (1 - (0.10 + Math.random() * 0.20)) / 5) * 5);
    this.renderHaggle(`Rejected. Round ${this.hRound + 1} of 3 — the vendor counters at ${this.hAsk} dollars.`);
  }

  private startToss(i: number) {
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'RING TOSS', small: 'A game costs 5 dollars' }); return; }
    this.cash(-5, 'ring toss');
    this.tossBarge = i; this.tossThrows = 3;
    this.game.bus.emit('toast', { big: 'RING TOSS', small: 'Press E when the marker is in the green — 3 throws, win 25 dollars' });
  }
  private throwRing() {
    this.tossThrows--;
    if (Math.abs(Math.sin(this.game.time * 2.6)) < 0.28) {
      this.cash(25, 'ring toss prize');
      this.game.bus.emit('toast', { big: 'RING HOME!', small: 'Prize won — 25 dollars' });
      this.tossBarge = -1;
      return;
    }
    if (this.tossThrows <= 0) {
      this.game.bus.emit('toast', { big: 'NO PRIZE', small: 'The rings bounced off — try another games barge' });
      this.tossBarge = -1;
    }
  }

  private releaseLantern(b: { x: number; z: number; deck: number }) {
    if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'SKY LANTERN', small: 'Release costs 10 dollars' }); return; }
    let slot = -1;
    for (let i = 0; i < SKY_N; i++) if (this.skyLife[i] <= 0) { slot = i; break; }
    if (slot < 0) { this.game.bus.emit('toast', { big: 'ALL LANTERNS UP', small: 'Wait for one to fade before releasing another' }); return; }
    this.cash(-10, 'sky lantern');
    this.skyX[slot] = b.x; this.skyY[slot] = b.deck + 3.2; this.skyZ[slot] = b.z;
    this.skyLife[slot] = 60;
    this.game.bus.emit('toast', { big: 'LANTERN AWAY', small: 'It rises and fades over the bay — make a wish' });
  }

  private nearestBarge() {
    const p = this.game.player.position;
    let bi = -1, bd = 9;
    for (let i = 0; i < BARGES.length; i++) {
      const d = Math.hypot(p.x - BARGES[i].x, p.z - BARGES[i].z);
      if (d < bd) { bd = d; bi = i; }
    }
    return bi;
  }

  private updateLanterns(dt: number, t: number) {
    let idx = 0;
    for (const s of SPANS) {
      for (let k = 0; k < SPAN_LANTERNS; k++, idx++) {
        const f = (k + 0.5) / SPAN_LANTERNS, sag = Math.sin(Math.PI * f) * 0.9;
        const sway = Math.sin(t * 1.3 + idx * 0.7) * 0.12;
        this.mat.compose(
          this.pos.set(s.x0 + (s.x1 - s.x0) * f + sway, s.y - sag - 0.3, s.z0 + (s.z1 - s.z0) * f + Math.cos(t + idx) * 0.08),
          this.quat.identity(), this.scl.set(1, 1, 1));
        this.lanterns.setMatrixAt(idx, this.mat);
      }
    }
    for (let i = 0; i < SKY_N; i++) {
      if (this.skyLife[i] <= 0) continue;
      this.skyY[i] += 1.5 * dt; this.skyX[i] += 1.1 * dt; this.skyZ[i] -= 0.3 * dt;
      this.skyLife[i] -= dt;
      const s = this.skyLife[i] < 20 ? Math.max(0.05, this.skyLife[i] / 20) : 1;
      this.mat.compose(this.pos.set(this.skyX[i], this.skyY[i], this.skyZ[i]), this.quat.identity(), this.scl.set(s, s, s));
      this.lanterns.setMatrixAt(STRING_N + i, this.mat);
      if (this.skyLife[i] <= 0) this.mat.compose(this.pos.set(0, -50, 0), this.quat.identity(), this.scl.set(0, 0, 0));
    }
    this.lanterns.instanceMatrix.needsUpdate = true;
  }

  private updatePeds(dt: number, t: number) {
    for (let i = 0; i < 40; i++) {
      const b = BARGES[this.pRow[i] * 5 + Math.min(4, Math.max(0, Math.floor((this.px[i] - 432) / 39.5)))];
      if (this.pPause[i] > 0) {
        this.pPause[i] -= dt;
        this.euler.set(0, this.pDir[i] > 0 ? Math.PI / 2 : -Math.PI / 2, 0);
        this.quat.setFromEuler(this.euler);
        this.mat.compose(this.pos.set(this.px[i], b.deck + Math.sin(t * 2 + this.pPhase[i]) * 0.015, this.pz[i]), this.quat, this.scl.set(1, 1, 1));
        this.peds.setMatrixAt(i, this.mat);
        if (this.pPause[i] <= 0) this.pDir[i] *= -1;
        continue;
      }
      this.px[i] += this.pDir[i] * this.pSpeed[i] * dt;
      if (this.px[i] > 596) this.px[i] = 596;
      if (this.px[i] < 256) this.px[i] = 256;
      if (Math.random() < dt * 0.12) { this.pPause[i] = 2 + Math.random() * 5; this.pz[i] = ROWS[this.pRow[i]] - 3.1; }
      const bob = Math.abs(Math.sin(t * 6 + this.pPhase[i])) * 0.05;
      this.euler.set(Math.abs(Math.sin(t * 6 + this.pPhase[i])) * 0.07, this.pDir[i] > 0 ? Math.PI / 2 : -Math.PI / 2, 0);
      this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(this.px[i], b.deck + bob, this.pz[i]), this.quat, this.scl.set(1, 1, 1));
      this.peds.setMatrixAt(i, this.mat);
    }
    this.peds.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const open = this.isOpen();
    const p = this.game.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) < MAX_DIST;
    this.visible = open && near;
    this.kit.visible = this.lanterns.visible = this.peds.visible = this.visible;
    this.position.set(CX, BARGES[2].deck + 2, CZ);
    if (!this.visible) {
      if (!open) this.closePanel();
      this.hint.style.opacity = '0'; this.tossBarge = -1;
      return;
    }
    if (!this.announced) {
      this.announced = true;
      this.game.bus.emit('toast', { big: 'FLOATING NIGHT MARKET', small: 'Haggle on the barges, ring-toss for prizes, release a sky lantern' });
    }
    this.updateLanterns(dt, this.game.time);
    this.updatePeds(dt, this.game.time);

    let text = '';
    if (this.mode === 'haggle') {
      text = 'Haggling…';
      if (this.game.input.pressed('Escape')) this.closePanel();
    } else if (this.tossBarge >= 0) {
      const zone = Math.abs(Math.sin(this.game.time * 2.6));
      const blocks = Math.round(zone * 12);
      text = `RING TOSS — throws left ${this.tossThrows} · E to throw · ${'▓'.repeat(blocks)}${'░'.repeat(12 - blocks)}${zone < 0.28 ? ' GREEN!' : ''}`;
      if (this.game.input.pressed('KeyE')) this.throwRing();
    } else {
      const bi = this.game.player.vehicle ? -1 : this.nearestBarge();
      if (bi >= 0) {
        const k = BARGES[bi].kind;
        text = k === 2 ? 'E — Ring toss · 5 dollars, 3 throws, win 25'
          : k === 3 ? 'E — Release a sky lantern · 10 dollars'
          : `E — Haggle at the ${KIND_LABEL[k]} barge`;
        if (this.game.input.pressed('KeyE')) {
          if (k === 2) this.startToss(bi);
          else if (k === 3) this.releaseLantern(BARGES[bi]);
          else this.openHaggle(bi);
        }
      }
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
}
