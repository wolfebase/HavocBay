/**
 * S46 — Lantern Festival night market. 18:00-02:00 along the avenue z=0
 * (x -164..164): 14 stalls in ONE merged mesh (food / trinkets / clothes /
 * games), 300 paper lanterns in ONE InstancedMesh strung between poles with
 * festoon bulbs in the stall mesh, 40 instanced shoppers browsing and
 * queuing. Press E to haggle at a stall (3 rounds, DOM panel), ring-toss at
 * games stalls (5 dollars, 3 timed throws, 25 dollar prize), or release a
 * sky lantern (10 dollars, pool of 12, rises and fades over 60 s). Everything
 * hides outside the window or beyond 600 m. debug() for the on-air test.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const MAX_DIST = 600;
const Y0 = 0.18; // sidewalk top
const STALL_N = 14;
const KINDS = ['food', 'trinkets', 'clothes', 'games'] as const;
const KIND_LABEL = ['FOOD', 'TRINKETS', 'CLOTHES', 'RING TOSS'];
const KIND_ITEM = ['grilled skewer box', 'lucky charm set', 'festival shirt', 'prize ring'];
const PALETTES = [0xd81f2b, 0xff8c1a, 0xffd23e, 0x35e08a, 0x2ec4ff, 0xb45cff, 0xff4d8a, 0xffe9c8];
const RELEASE = [{ x: -106, z: 12.5 }, { x: 95, z: 12.5 }]; // on the pavement; x = -82 and 82 are the middle of the side streets
const SKY_N = 12;
const POLE_X0 = -164, POLE_SPAN = 328 / 15, POLES_PER_SIDE = 16; // 15 spans x 2 sides x 10 lanterns = 300
const LANTERN_PER_SPAN = 10;
/** x of something this wide (half) beside the avenue: moved off the side streets (every 82 m, 18 m wide), they stay drivable */
const offRoad = (x: number, half: number) => { const r = Math.round(x / 82) * 82, d = x - r, lim = 10.2 + half; return Math.abs(d) >= lim ? x : r + (d > 0 || (d === 0 && x < 0) ? lim : -lim); };
const poleX = (i: number) => offRoad(POLE_X0 + i * POLE_SPAN, 0.2);
const STRING_LANTERNS = 15 * 2 * LANTERN_PER_SPAN; // 300

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  if (sx !== 1 || sy !== 1 || sz !== 1) g.scale(sx, sy, sz);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

interface Stall { x: number; z: number; side: number; kind: number; }

export class NightMarket implements System {
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  readonly position = new THREE.Vector3(0, 3, 0);
  private stalls: Stall[] = [];
  private stallsMesh!: THREE.Mesh;
  private lanterns!: THREE.InstancedMesh;
  private shoppers!: THREE.InstancedMesh;
  private vendors: CharacterModel[] = [];
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBtns: HTMLDivElement;
  private visible = false;
  private announced = false;
  private mode: 'none' | 'haggle' = 'none';
  private hStall = 0; private hRound = 0; private hAsk = 40; private hFloor = 28;
  private tossStall = -1; private tossThrows = 0;
  private sX = new Float32Array(40); private sZ = new Float32Array(40);
  private sDir = new Float32Array(40); private sSpeed = new Float32Array(40);
  private sWait = new Float32Array(40); private sPause = new Float32Array(40);
  private sPhase = new Float32Array(40); private sSide = new Float32Array(40);
  private skyX = new Float32Array(SKY_N); private skyY = new Float32Array(SKY_N); private skyZ = new Float32Array(SKY_N);
  private skyLife = new Float32Array(SKY_N); // 0 = docked
  private skyCol = new Float32Array(SKY_N * 3);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmpCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).nightMarket = this;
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

    for (let i = 0; i < STALL_N; i++) {
      const side = i % 2 ? 1 : -1;
      this.stalls.push({ x: offRoad(-164 + i * (328 / (STALL_N - 1)), 2), z: side * 11.8, side, kind: i % 4 });
    }
    this.buildStalls();
    this.buildVendors();
    this.buildLanterns();
    this.buildShoppers();
    for (let i = 0; i < 40; i++) {
      this.sX[i] = -185 + i * 9.3 + (i % 3);
      this.sSide[i] = i % 2 ? 1 : -1;
      this.sZ[i] = this.sSide[i] * (10.6 + (i % 4) * 0.5);
      this.sDir[i] = i % 2 ? 1 : -1;
      this.sSpeed[i] = 0.7 + ((i * 37) % 10) / 18;
      this.sPhase[i] = i * 1.37;
      this.sWait[i] = 1 + (i % 5);
      this.sPause[i] = 2 + ((i * 53) % 40) / 10;
      this.tmpCol.setHSL((i * 0.6180339887) % 1, 0.65, 0.55);
      this.shoppers.setColorAt(i, this.tmpCol);
    }
    if (this.shoppers.instanceColor) this.shoppers.instanceColor.needsUpdate = true;
  }

  debug() {
    let flying = 0;
    for (let i = 0; i < SKY_N; i++) if (this.skyLife[i] > 0) flying++;
    return {
      active: this.isOpen(), visible: this.visible, stalls: STALL_N,
      lanterns: flying, skyLanterns: flying, shoppers: 40, stringLanterns: STRING_LANTERNS,
      mode: this.mode, toss: this.tossStall >= 0 ? this.tossThrows : -1,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private buildVendors() {
    for (let i = 0; i < 12; i++) {
      const st = this.stalls[i];
      let seed = (i + 1) * 7919;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      const look = randomLook('casual', i % 2 === 1, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
      look.top = PALETTES[(st.kind + 3) % PALETTES.length]; look.jacket = null;
      m.applyLook(look);
      m.object.position.set(st.x + 0.8, Y0, st.z + st.side * 0.35);
      m.object.rotation.y = st.side > 0 ? Math.PI : 0; // face the street (z = 0)
      m.object.visible = false;
      this.game.gfx.scene.add(m.object);
      this.vendors.push(m);
    }
  }

  private solids: RAPIER.Collider[] = [];
  private solid(d: RAPIER.ColliderDesc) { const c = this.game.world.createCollider(d); c.setEnabled(false); this.solids.push(c); }
  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 2; }
  private groundY() { return Y0; }

  private buildStalls() {
    const parts: THREE.BufferGeometry[] = [];
    for (const st of this.stalls) {
      const pal = PALETTES[st.kind], pal2 = PALETTES[(st.kind + 3) % PALETTES.length];
      const gy = this.groundY();
      part(parts, new THREE.BoxGeometry(3.8, 1.0, 1.1), 0x6a4a2a, st.x, gy + 0.5, st.z);
      part(parts, new THREE.BoxGeometry(4.0, 0.08, 1.3), 0x9a7a4a, st.x, gy + 1.04, st.z);
      for (const dx of [-2.05, 2.05]) for (const dz of [-1.0, 1.0])
        part(parts, new THREE.CylinderGeometry(0.05, 0.05, 1.7, 6), 0x3a3a42, st.x + dx, gy + 1.85, st.z + dz);
      part(parts, new THREE.BoxGeometry(4.5, 0.1, 2.5), pal, st.x, gy + 2.72, st.z, st.side * 0.1);
      for (let k = 0; k < 5; k++)
        part(parts, new THREE.BoxGeometry(0.9, 0.06, 2.55), k % 2 ? 0xfff3d8 : pal2, st.x - 1.8 + k * 0.9, gy + 2.66, st.z, st.side * 0.1);
      part(parts, new THREE.BoxGeometry(2.6, 0.65, 0.08), 0xffd23e, st.x, gy + 3.35, st.z - st.side * 1.1);
      // vendor behind the counter: real CharacterModel, added in buildVendors()
      const gy2 = gy + 1.12;
      if (st.kind === 0) { // food: fruit boxes + drink cups
        for (let k = 0; k < 5; k++) part(parts, new THREE.BoxGeometry(0.5, 0.28, 0.45), PALETTES[(k * 2 + 1) % PALETTES.length], st.x - 1.4 + k * 0.7, gy2, st.z);
        for (let k = 0; k < 3; k++) part(parts, new THREE.CylinderGeometry(0.09, 0.07, 0.3, 8), 0xfff3d8, st.x - 1.1 + k * 0.45, gy2 + 0.15, st.z + 0.35);
      } else if (st.kind === 1) { // trinkets: charm balls + gift boxes
        for (let k = 0; k < 6; k++) part(parts, new THREE.SphereGeometry(0.14, 8, 6), PALETTES[(k * 3) % PALETTES.length], st.x - 1.5 + k * 0.6, gy2 + 0.14, st.z + (k % 2 ? 0.25 : -0.25));
        for (let k = 0; k < 3; k++) part(parts, new THREE.BoxGeometry(0.45, 0.35, 0.4), PALETTES[(k + 4) % PALETTES.length], st.x - 1 + k * 0.9, gy2 + 0.18, st.z);
      } else if (st.kind === 2) { // clothes: hanging shirts + folded stacks
        for (let k = 0; k < 4; k++) part(parts, new THREE.BoxGeometry(0.55, 0.8, 0.08), PALETTES[(k * 2 + 2) % PALETTES.length], st.x - 1.4 + k * 0.7, gy + 1.9, st.z + st.side * 0.6);
        part(parts, new THREE.CylinderGeometry(0.04, 0.04, 3.4, 6), 0x8a8f99, st.x, gy + 2.32, st.z + st.side * 0.6, 0, 0, Math.PI / 2);
        for (let k = 0; k < 3; k++) part(parts, new THREE.BoxGeometry(0.55, 0.18, 0.45), PALETTES[(k + 1) % PALETTES.length], st.x - 1.2 + k * 0.8, gy2 + 0.09, st.z - st.side * 0.25);
      } else { // games: ring-toss target + rings
        part(parts, new THREE.CylinderGeometry(0.55, 0.55, 0.16, 14), 0xfff3d8, st.x - 1.1, gy2 + 0.08, st.z, Math.PI / 2);
        part(parts, new THREE.CylinderGeometry(0.28, 0.28, 0.18, 12), 0xd81f2b, st.x - 1.1, gy2 + 0.09, st.z, Math.PI / 2);
        for (let k = 0; k < 4; k++) part(parts, new THREE.TorusGeometry(0.16, 0.035, 6, 12), 0xffd23e, st.x - 0.3 + k * 0.35, gy2 + 0.05, st.z + 0.3);
        part(parts, new THREE.BoxGeometry(0.5, 0.35, 0.4), 0x35e08a, st.x + 1.1, gy2 + 0.18, st.z);
      }
      this.solid(RAPIER.ColliderDesc.cuboid(2.0, 0.6, 0.65).setTranslation(st.x, gy + 0.6, st.z).setFriction(0.9));
    }
    // lantern poles + festoon bulbs along both string rows
    for (const side of [-1, 1]) {
      for (let pi = 0; pi < POLES_PER_SIDE; pi++) {
        const px = poleX(pi);
        part(parts, new THREE.CylinderGeometry(0.09, 0.12, 4.3, 7), 0x4a3220, px, this.groundY() + 2.15, side * 13.2);
        part(parts, new THREE.SphereGeometry(0.13, 8, 6), 0xffe9a0, px, this.groundY() + 4.35, side * 13.2);
        this.solid(RAPIER.ColliderDesc.cuboid(0.12, 2.15, 0.12).setTranslation(px, this.groundY() + 2.15, side * 13.2));
      }
      for (let pi = 0; pi < 15; pi++) {
        const x0 = poleX(pi), span = poleX(pi + 1) - x0;
        for (let k = 0; k < 6; k++) {
          const t = (k + 0.5) / 6, sag = Math.sin(Math.PI * t) * 0.9;
          part(parts, new THREE.SphereGeometry(0.055, 6, 5), PALETTES[(k + pi) % PALETTES.length],
            x0 + t * span, this.groundY() + 4.2 - sag - 0.12, side * 13.2);
        }
      }
    }
    // release points: brazier pole + basket
    for (const r of RELEASE) {
      part(parts, new THREE.CylinderGeometry(0.08, 0.1, 2.6, 7), 0x3a2a1a, r.x, this.groundY() + 1.3, r.z);
      part(parts, new THREE.CylinderGeometry(0.55, 0.4, 0.35, 10), 0x8a6a3a, r.x, this.groundY() + 2.75, r.z);
      part(parts, new THREE.SphereGeometry(0.12, 8, 6), 0xffa030, r.x, this.groundY() + 3.0, r.z);
      part(parts, new THREE.BoxGeometry(1.6, 0.5, 0.08), 0xff8c1a, r.x, this.groundY() + 2.1, r.z - 0.6);
    }
    this.stallsMesh = new THREE.Mesh(mergeGeometries(parts, false)!,
      mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    this.stallsMesh.name = 'night-market-stalls';
    this.stallsMesh.frustumCulled = false;
    this.stallsMesh.visible = false;
    this.game.gfx.scene.add(this.stallsMesh);
  }

  private buildLanterns() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.SphereGeometry(0.32, 10, 8), 0xfff2d0, 0, 0, 0, 0, 0, 0, 1, 1.28, 1);
    part(parts, new THREE.CylinderGeometry(0.14, 0.18, 0.07, 8), 0x9a4a1a, 0, 0.42, 0);
    part(parts, new THREE.CylinderGeometry(0.16, 0.13, 0.07, 8), 0x9a4a1a, 0, -0.42, 0);
    const geo = mergeGeometries(parts, false)!;
    this.lanterns = new THREE.InstancedMesh(geo, mats.basic({ toneMapped: false }), STRING_LANTERNS + SKY_N);
    this.lanterns.name = 'night-market-lanterns';
    this.lanterns.frustumCulled = false;
    this.lanterns.visible = false;
    this.lanterns.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    let idx = 0;
    for (const side of [-1, 1]) for (let pi = 0; pi < 15; pi++) {
      const x0 = poleX(pi), span = poleX(pi + 1) - x0;
      for (let k = 0; k < LANTERN_PER_SPAN; k++, idx++) {
        const t = (k + 0.5) / LANTERN_PER_SPAN, sag = Math.sin(Math.PI * t) * 0.9;
        this.pos.set(x0 + t * span, this.groundY() + 4.2 - sag - 0.3, side * 13.2 + ((k % 3) - 1) * 0.12);
        this.tmpCol.setHSL(((idx * 0.37) % 1), 0.85, 0.62);
        this.lanterns.setColorAt(idx, this.tmpCol);
        this.mat.compose(this.pos, this.quat.identity(), this.scl.set(1, 1, 1));
        this.lanterns.setMatrixAt(idx, this.mat);
      }
    }
    for (let i = 0; i < SKY_N; i++) {
      this.tmpCol.setHSL((i * 0.37) % 1, 0.85, 0.65);
      this.skyCol[i * 3] = this.tmpCol.r; this.skyCol[i * 3 + 1] = this.tmpCol.g; this.skyCol[i * 3 + 2] = this.tmpCol.b;
      this.lanterns.setColorAt(STRING_LANTERNS + i, this.tmpCol);
      this.mat.compose(this.pos.set(0, -50, 0), this.quat.identity(), this.scl.set(0, 0, 0));
      this.lanterns.setMatrixAt(STRING_LANTERNS + i, this.mat);
    }
    if (this.lanterns.instanceColor) this.lanterns.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.lanterns);
  }

  private buildShoppers() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(0.42, 0.85, 0.26), 0x2b2f42, 0, 0.43, 0);
    part(parts, new THREE.BoxGeometry(0.52, 0.75, 0.3), 0xd81f2b, 0, 1.22, 0);
    part(parts, new THREE.SphereGeometry(0.19, 9, 7), 0xe8b88a, 0, 1.82, 0);
    part(parts, new THREE.BoxGeometry(0.4, 0.12, 0.4), 0x3a2a1a, 0, 1.98, 0);
    for (const s of [-1, 1]) part(parts, new THREE.BoxGeometry(0.12, 0.7, 0.12), 0xd81f2b, s * 0.33, 1.22, 0);
    const geo = mergeGeometries(parts, false)!;
    this.shoppers = new THREE.InstancedMesh(geo,
      mats.std({ vertexColors: true, roughness: 0.8 }), 40);
    this.shoppers.name = 'night-market-shoppers';
    this.shoppers.frustumCulled = false;
    this.shoppers.visible = false;
    this.shoppers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.game.gfx.scene.add(this.shoppers);
    this.folk = dressPeople(this.shoppers, 'casual', { owner: this.shoppers });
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
    b.style.cssText = 'padding:8px 16px;background:#5a2a10;color:#fff3d8;border:1px solid #ffb347;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    b.addEventListener('click', fn);
    this.pBtns.appendChild(b);
  }

  private openHaggle(i: number) {
    const st = this.stalls[i];
    this.mode = 'haggle'; this.hStall = i; this.hRound = 0;
    this.hAsk = Math.round((20 + Math.random() * 40) / 5) * 5;
    this.hFloor = Math.round((this.hAsk * 0.7) / 5) * 5;
    this.renderHaggle(`Round 1 of 3 — asking ${this.hAsk} dollars for a ${KIND_ITEM[st.kind]}. Offer 5-20 under asking.`);
  }
  private renderHaggle(body: string) {
    this.showPanel(`${KIND_LABEL[this.stalls[this.hStall].kind]} STALL — HAGGLE`, body);
    for (const d of [20, 15, 10, 5]) {
      const offer = this.hAsk - d;
      if (offer >= 5) this.btn(`Offer ${offer}`, () => this.haggleOffer(offer));
    }
  }
  private haggleOffer(offer: number) {
    this.hRound++;
    if (offer >= this.hFloor) {
      if (this.game.player.cash < offer) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `The offer needs ${offer} dollars` }); this.closePanel(); return; }
      this.game.bus.emit('cash', { amount: -offer, reason: 'night market stall' });
      this.game.bus.emit('toast', { big: 'DEAL!', small: `${KIND_ITEM[this.stalls[this.hStall].kind]} for ${offer} dollars` });
      this.closePanel();
      return;
    }
    if (this.hRound >= 3) {
      this.game.bus.emit('toast', { big: 'VENDOR WALKS AWAY', small: 'Three rejections — try another stall' });
      this.closePanel();
      return;
    }
    this.hAsk = Math.max(this.hFloor, Math.round(this.hAsk * (1 - (0.10 + Math.random() * 0.20)) / 5) * 5);
    this.renderHaggle(`Rejected. Round ${this.hRound + 1} of 3 — the vendor counters at ${this.hAsk} dollars.`);
  }

  private startToss(i: number) {
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'RING TOSS', small: 'A game costs 5 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -5, reason: 'ring toss' });
    this.tossStall = i; this.tossThrows = 3;
    this.game.bus.emit('toast', { big: 'RING TOSS', small: 'Press E when the marker is in the green — 3 throws, win 25 dollars' });
  }
  private throwRing() {
    const zone = Math.abs(Math.sin(this.game.time * 2.6));
    this.tossThrows--;
    if (zone < 0.28) {
      this.game.bus.emit('cash', { amount: 25, reason: 'ring toss prize' });
      this.game.bus.emit('toast', { big: 'RING HOME!', small: 'Prize won — 25 dollars' });
      this.tossStall = -1;
      return;
    }
    if (this.tossThrows <= 0) {
      this.game.bus.emit('toast', { big: 'NO PRIZE', small: 'The rings bounced off — try again at the next games stall' });
      this.tossStall = -1;
    }
  }

  private releaseLantern(r: { x: number; z: number }) {
    if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'SKY LANTERN', small: 'Release costs 10 dollars' }); return; }
    let slot = -1;
    for (let i = 0; i < SKY_N; i++) if (this.skyLife[i] <= 0) { slot = i; break; }
    if (slot < 0) { this.game.bus.emit('toast', { big: 'ALL LANTERNS UP', small: 'Wait for one to fade before releasing another' }); return; }
    this.game.bus.emit('cash', { amount: -10, reason: 'sky lantern' });
    this.skyX[slot] = r.x; this.skyY[slot] = this.groundY() + 3.2; this.skyZ[slot] = r.z;
    this.skyLife[slot] = 60;
    this.game.bus.emit('toast', { big: 'LANTERN AWAY', small: 'It rises and fades over the avenue — make a wish' });
  }

  private nearest() {
    const p = this.game.player.position;
    let kind = '', si = -1, ri = -1, bd = 3.5;
    if (this.game.player.vehicle) return { kind, si, ri };
    for (let i = 0; i < STALL_N; i++) {
      const d = Math.hypot(p.x - this.stalls[i].x, p.z - this.stalls[i].z);
      if (d < bd) { bd = d; si = i; kind = this.stalls[i].kind === 3 ? 'toss' : 'stall'; }
    }
    for (let i = 0; i < RELEASE.length; i++) {
      const d = Math.hypot(p.x - RELEASE[i].x, p.z - RELEASE[i].z);
      if (d < bd) { bd = d; ri = i; kind = 'release'; }
    }
    return { kind, si, ri };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const open = this.isOpen();
    const p = this.game.player.position;
    const near = open && Math.hypot(p.x, p.z) < MAX_DIST;
    if (near !== this.visible) for (const c of this.solids) c.setEnabled(near); // a closed market is not an invisible wall
    this.visible = near;
    this.stallsMesh.visible = this.lanterns.visible = this.shoppers.visible = near;
    for (const v of this.vendors) v.object.visible = near;
    if (!open) { this.closePanel(); this.tossStall = -1; this.hint.style.opacity = '0'; return; }
    if (!near) { this.hint.style.opacity = '0'; this.tossStall = -1; return; }
    if (!this.announced) {
      this.announced = true;
      this.game.bus.emit('toast', { big: 'LANTERN FESTIVAL', small: 'Haggle at the stalls, ring-toss for prizes, release a sky lantern' });
    }
    this.position.set(p.x, 3, p.z);

    // shoppers: walk the sidewalks, pause to browse at stalls
    for (let i = 0; i < 40; i++) {
      if (this.sPause[i] > 0) {
        this.sPause[i] -= dt;
        this.euler.set(0, -this.sSide[i] * Math.PI / 2, 0, 'YXZ');
        this.quat.setFromEuler(this.euler);
        const bob = Math.sin(this.game.time * 2 + this.sPhase[i]) * 0.015;
        this.mat.compose(this.pos.set(this.sX[i], this.groundY() + bob, this.sZ[i]), this.quat, this.scl.set(1, 1, 1));
        this.shoppers.setMatrixAt(i, this.mat);
        if (this.sPause[i] <= 0) { this.sDir[i] *= -1; }
        continue;
      }
      this.sX[i] += this.sDir[i] * this.sSpeed[i] * dt;
      if (this.sX[i] > 188) { this.sX[i] = -188; }
      if (this.sX[i] < -188) { this.sX[i] = 188; }
      this.sWait[i] -= dt;
      if (this.sWait[i] <= 0) {
        this.sPause[i] = 2 + Math.random() * 5;
        this.sZ[i] = this.sSide[i] * (10.6 + (i % 4) * 0.5);
        this.sWait[i] = 4 + Math.random() * 8;
      }
      this.euler.set(Math.abs(Math.sin(this.game.time * 6 + this.sPhase[i])) * 0.07, this.sDir[i] > 0 ? Math.PI / 2 : -Math.PI / 2, 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(this.sX[i], this.groundY() + Math.abs(Math.sin(this.game.time * 6 + this.sPhase[i])) * 0.05, this.sZ[i]), this.quat, this.scl.set(1, 1, 1));
      this.shoppers.setMatrixAt(i, this.mat);
    }
    this.shoppers.instanceMatrix.needsUpdate = true;

    // sky lanterns rise and fade
    for (let i = 0; i < SKY_N; i++) {
      if (this.skyLife[i] <= 0) continue;
      this.skyLife[i] -= dt;
      this.skyY[i] += 1.5 * dt;
      this.skyX[i] += 1.1 * dt;
      this.skyZ[i] -= 0.3 * dt;
      const s = this.skyLife[i] < 20 ? Math.max(0.05, this.skyLife[i] / 20) : 1;
      this.mat.compose(this.pos.set(this.skyX[i], this.skyY[i], this.skyZ[i]), this.quat.identity(), this.scl.set(s, s, s));
      this.lanterns.setMatrixAt(STRING_LANTERNS + i, this.mat);
      if (this.skyLife[i] <= 0) {
        this.mat.compose(this.pos.set(0, -50, 0), this.quat.identity(), this.scl.set(0, 0, 0));
        this.lanterns.setMatrixAt(STRING_LANTERNS + i, this.mat);
      }
    }
    if (SKY_N > 0) this.lanterns.instanceMatrix.needsUpdate = true;

    // vendors idle behind their counters
    const cam = this.game.gfx.camera.position;
    for (const v of this.vendors) {
      const p = v.object.position;
      if ((cam.x - p.x) ** 2 + (cam.z - p.z) ** 2 < 14400) { v.locomote(0); v.update(dt); }
    }
    // interactions
    let text = '';
    if (this.mode === 'haggle') {
      text = 'Haggling…';
      if (this.game.input.pressed('Escape')) this.closePanel();
    } else if (this.tossStall >= 0) {
      const zone = Math.abs(Math.sin(this.game.time * 2.6));
      const blocks = Math.round(zone * 12);
      text = `RING TOSS — throws left ${this.tossThrows} · E to throw · ${'▓'.repeat(blocks)}${'░'.repeat(12 - blocks)}${zone < 0.28 ? ' GREEN!' : ''}`;
      if (this.game.input.pressed('KeyE')) this.throwRing();
    } else {
      const n = this.nearest();
      if (n.kind === 'stall') text = `E — Haggle at the ${KIND_LABEL[this.stalls[n.si].kind]} stall`;
      else if (n.kind === 'toss') text = 'E — Ring toss · 5 dollars, 3 throws, win 25';
      else if (n.kind === 'release') text = 'E — Release a sky lantern · 10 dollars';
      if (this.game.input.pressed('KeyE')) {
        if (n.kind === 'stall') this.openHaggle(n.si);
        else if (n.kind === 'toss') this.startToss(n.si);
        else if (n.kind === 'release') this.releaseLantern(RELEASE[n.ri]);
      }
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
}
