/**
 * S364 - The Havoc Bay Street Fair. 10:00-16:00 daily along the avenue
 * z=164 (x -246..246): 24 stalls in 4 kinds (food / crafts / clothes /
 * games) in three merged meshes (standing, glow, sign) with bunting,
 * a stage and two end barriers, plus 200 instanced crowd peds in 6 browsing groups. Press E at a stall
 * to haggle (3 rounds, DOM panel), at a games stall for ring toss
 * (5 dollars, 3 throws, 25 dollar prize), or at the wheelbarrow hut
 * for a 5 dollar gate race: run the 3 gates x 3 loops under 45 s for
 * 50-100 dollars. Hides outside the window or beyond 300 m of camera.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { mats } from '../render/Mats';

const MAX_DIST = 600;
const GY = 0.18;
const STALL_N = 24;
const CROWD_N = 200;
const KINDS = ['food', 'crafts', 'clothes', 'games'] as const;
const KIND_LABEL = ['FOOD', 'CRAFTS', 'CLOTHES', 'RING TOSS'];
const KIND_ITEM = ['grilled skewer box', 'hand-painted charm', 'festival shirt', 'prize ring'];
const PALETTES = [0xd81f2b, 0xff8c1a, 0xffd23e, 0x35e08a, 0x2ec4ff, 0xb45cff, 0xff4d8a, 0xffe9c8];
const RACE_START = { x: -100, z: 164 };
const RACE_GATES: { x: number; z: number }[] = [
  { x: -100, z: 152 }, { x: -82, z: 176 }, { x: -64, z: 164 },
];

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
function partTo(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  if (sx !== 1 || sy !== 1 || sz !== 1) g.scale(sx, sy, sz);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  partTo(parts, g, hex, x, y, z, rx, ry, rz, sx, sy, sz);
}

interface Stall { x: number; z: number; side: number; kind: number; }

export class StreetFair implements System {
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  readonly position = new THREE.Vector3(0, 3, 164);
  private stalls: Stall[] = [];
  private fairMesh: THREE.Mesh | null = null;
  private glowMesh: THREE.Mesh | null = null;
  private signMesh: THREE.Mesh | null = null;
  private crowd: THREE.InstancedMesh | null = null;
  private signMat = mats.uniqueBasic({ vertexColors: true });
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
  private raceTime = 0; private raceGate = 0; private raceLaps = 0; private racing = false;
  private cX = new Float32Array(CROWD_N); private cZ = new Float32Array(CROWD_N);
  private cHome = new Uint8Array(CROWD_N); private cPhase = new Float32Array(CROWD_N);
  private cSpeed = new Float32Array(CROWD_N); private cPause = new Float32Array(CROWD_N);
  private cLastX = new Float32Array(CROWD_N).fill(NaN); private cLastZ = new Float32Array(CROWD_N).fill(NaN);
  private cLastY = new Float32Array(CROWD_N).fill(NaN); private cLastYaw = new Float32Array(CROWD_N).fill(NaN);
  private cLastRoll = new Float32Array(CROWD_N).fill(NaN);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmpCol = new THREE.Color();
  private lastHint = '\n'; private disposed = false;

  constructor(private game: Game) {
    (game as any).streetFair = this;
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
      this.stalls.push({ x: -236 + i * (472 / (STALL_N - 1)), z: 164 + side * 11.8, side, kind: i % 4 });
    }
    this.buildFair();
    this.buildCrowd();
    for (let i = 0; i < CROWD_N; i++) {
      this.cHome[i] = (i * 7) % STALL_N;
      this.cX[i] = this.stalls[this.cHome[i]].x + ((i * 13) % 7) - 3;
      this.cZ[i] = this.stalls[this.cHome[i]].z - this.stalls[this.cHome[i]].side * (2.2 + (i % 4) * 0.6);
      this.cPhase[i] = i * 1.37;
      this.cSpeed[i] = 0.5 + ((i * 37) % 10) / 16;
      this.cPause[i] = (i % 5) * 1.1;
      this.tmpCol.setHSL((i * 0.6180339887) % 1, 0.65, 0.55);
      this.crowd?.setColorAt(i, this.tmpCol);
    }
    if (this.crowd?.instanceColor) this.crowd.instanceColor.needsUpdate = true;
  }

  debug() {
    return {
      active: this.isOpen(), visible: this.visible, stalls: STALL_N,
      crowd: CROWD_N, groups: 6, mode: this.mode,
      race: this.racing ? { gate: this.raceGate, laps: this.raceLaps, time: +this.raceTime.toFixed(1) } : null,
      toss: this.tossStall >= 0 ? this.tossThrows : -1,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 16; }

  private merged(parts: THREE.BufferGeometry[], material: THREE.Material, name: string): THREE.Mesh | null {
    if (!parts.length) return null;
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = name; mesh.frustumCulled = false; mesh.visible = false;
    this.game.gfx.scene.add(mesh);
    return mesh;
  }

  private buildFair() {
    const parts: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const signParts: THREE.BufferGeometry[] = [];
    for (const st of this.stalls) {
      const pal = PALETTES[st.kind], pal2 = PALETTES[(st.kind + 3) % PALETTES.length];
      part(parts, new THREE.BoxGeometry(3.8, 1.0, 1.1), 0x6a4a2a, st.x, GY + 0.5, st.z);
      part(parts, new THREE.BoxGeometry(4.0, 0.08, 1.3), 0x9a7a4a, st.x, GY + 1.04, st.z);
      for (const dx of [-2.05, 2.05]) for (const dz of [-1.0, 1.0])
        part(parts, new THREE.CylinderGeometry(0.05, 0.05, 1.7, 6), 0x3a3a42, st.x + dx, GY + 1.85, st.z + dz);
      part(parts, new THREE.BoxGeometry(4.5, 0.1, 2.5), pal, st.x, GY + 2.72, st.z, st.side * 0.1);
      for (let k = 0; k < 5; k++)
        part(parts, new THREE.BoxGeometry(0.9, 0.06, 2.55), k % 2 ? 0xfff3d8 : pal2, st.x - 1.8 + k * 0.9, GY + 2.66, st.z, st.side * 0.1);
      partTo(signParts, new THREE.BoxGeometry(2.6, 0.65, 0.08), 0xffd23e, st.x, GY + 3.35, st.z - st.side * 1.1);
      part(parts, new THREE.BoxGeometry(0.55, 0.95, 0.45), pal2, st.x + 0.8, GY + 1.55, st.z + st.side * 0.35);
      part(parts, new THREE.SphereGeometry(0.21, 8, 6), 0xe8b88a, st.x + 0.8, GY + 2.28, st.z + st.side * 0.35);
      part(parts, new THREE.BoxGeometry(0.46, 0.14, 0.46), pal, st.x + 0.8, GY + 2.52, st.z + st.side * 0.35);
      const gy2 = GY + 1.12;
      if (st.kind === 0) {
        for (let k = 0; k < 5; k++) part(parts, new THREE.BoxGeometry(0.5, 0.28, 0.45), PALETTES[(k * 2 + 1) % PALETTES.length], st.x - 1.4 + k * 0.7, gy2, st.z);
      } else if (st.kind === 1) {
        for (let k = 0; k < 6; k++) part(parts, new THREE.SphereGeometry(0.14, 8, 6), PALETTES[(k * 3) % PALETTES.length], st.x - 1.5 + k * 0.6, gy2 + 0.14, st.z + (k % 2 ? 0.25 : -0.25));
      } else if (st.kind === 2) {
        for (let k = 0; k < 4; k++) part(parts, new THREE.BoxGeometry(0.55, 0.8, 0.08), PALETTES[(k * 2 + 2) % PALETTES.length], st.x - 1.4 + k * 0.7, GY + 1.9, st.z + st.side * 0.6);
      } else {
        part(parts, new THREE.CylinderGeometry(0.55, 0.55, 0.16, 14), 0xfff3d8, st.x - 1.1, gy2 + 0.08, st.z, Math.PI / 2);
        part(parts, new THREE.CylinderGeometry(0.28, 0.28, 0.18, 12), 0xd81f2b, st.x - 1.1, gy2 + 0.09, st.z, Math.PI / 2);
        for (let k = 0; k < 4; k++) partTo(glowParts, new THREE.TorusGeometry(0.16, 0.035, 6, 12), 0xffd23e, st.x - 0.3 + k * 0.35, gy2 + 0.05, st.z + 0.3);
      }
    }
    // Bunting: poles + sagging flag strings across both rows.
    for (const side of [-1, 1]) {
      for (let pi = 0; pi <= 12; pi++) {
        const px = -236 + pi * (472 / 12);
        part(parts, new THREE.CylinderGeometry(0.09, 0.12, 4.3, 7), 0x4a3220, px, GY + 2.15, 164 + side * 13.2);
        partTo(glowParts, new THREE.SphereGeometry(0.13, 8, 6), 0xffe9a0, px, GY + 4.35, 164 + side * 13.2);
      }
      for (let pi = 0; pi < 12; pi++) {
        const x0 = -236 + pi * (472 / 12);
        for (let k = 0; k < 7; k++) {
          const t = (k + 0.5) / 7, sag = Math.sin(Math.PI * t) * 0.9;
          part(parts, new THREE.ConeGeometry(0.32, 0.55, 4), PALETTES[(k + pi * 2) % PALETTES.length],
            x0 + t * (472 / 12), GY + 4.25 - sag - 0.3, 164 + side * 13.2, Math.PI, 0, Math.PI / 4);
        }
      }
    }
    // Stage on the north side with two performer figures.
    part(parts, new THREE.BoxGeometry(14, 0.6, 6), 0x5a3a22, 0, GY + 0.3, 150);
    part(parts, new THREE.BoxGeometry(15, 0.15, 7), 0x9a7a4a, 0, GY + 0.65, 150);
    for (const dx of [-7, 7]) part(parts, new THREE.CylinderGeometry(0.09, 0.1, 3.6, 7), 0x3a3a42, dx, GY + 2.4, 147.5);
    part(parts, new THREE.BoxGeometry(14.5, 0.12, 6.5), 0xd81f2b, 0, GY + 4.25, 150);
    for (const fx of [-3, 3]) {
      part(parts, new THREE.BoxGeometry(0.45, 0.9, 0.3), 0x23262e, fx, GY + 1.15, 150.5);
      part(parts, new THREE.BoxGeometry(0.55, 0.8, 0.32), fx < 0 ? 0xffd23e : 0x2ec4ff, fx, GY + 2.0, 150.5);
      part(parts, new THREE.SphereGeometry(0.19, 8, 6), 0xe8b88a, fx, GY + 2.72, 150.5);
      part(parts, new THREE.BoxGeometry(0.42, 0.5, 0.1), fx < 0 ? 0xffd23e : 0x2ec4ff, fx + 0.35, GY + 2.1, 150.5, 0, 0, 0.4);
    }
    // End barriers holding traffic, with a crew figure each.
    for (const bx of [-256, 256]) {
      part(parts, new THREE.BoxGeometry(2.4, 0.9, 0.3), 0xff8c1a, bx, GY + 0.45, 155);
      part(parts, new THREE.BoxGeometry(2.4, 0.9, 0.3), 0xff8c1a, bx, GY + 0.45, 173);
      part(parts, new THREE.BoxGeometry(0.45, 0.9, 0.3), 0x23262e, bx + 0.6, GY + 1.15, 164);
      part(parts, new THREE.BoxGeometry(0.55, 0.8, 0.32), 0xffd23e, bx + 0.6, GY + 2.0, 164);
      part(parts, new THREE.SphereGeometry(0.19, 8, 6), 0xe8b88a, bx + 0.6, GY + 2.72, 164);
    }
    // Wheelbarrow race hut at the start gate.
    part(parts, new THREE.BoxGeometry(3.2, 1.1, 2.2), 0x6a4a2a, RACE_START.x, GY + 0.55, 146);
    part(parts, new THREE.BoxGeometry(3.6, 0.1, 2.6), 0x35e08a, RACE_START.x, GY + 1.2, 146);
    partTo(signParts, new THREE.BoxGeometry(2.6, 0.6, 0.08), 0xffd23e, RACE_START.x, GY + 1.85, 146);
    part(parts, new THREE.CylinderGeometry(0.35, 0.45, 0.4, 10), 0xd81f2b, RACE_START.x + 1, GY + 0.25, 146.8);
    this.fairMesh = this.merged(parts, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }), 'street-fair');
    this.glowMesh = this.merged(glowParts, mats.basic({ vertexColors: true }), 'street-fair-glow');
    this.signMesh = this.merged(signParts, this.signMat, 'street-fair-sign');
  }

  private buildCrowd() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(0.42, 0.85, 0.26), 0x23262e, 0, 0.43, 0);
    part(parts, new THREE.BoxGeometry(0.52, 0.75, 0.3), 0xd81f2b, 0, 1.22, 0);
    part(parts, new THREE.SphereGeometry(0.19, 9, 7), 0xe8b88a, 0, 1.82, 0);
    part(parts, new THREE.BoxGeometry(0.4, 0.12, 0.4), 0x3a2a1a, 0, 1.98, 0);
    for (const s of [-1, 1]) part(parts, new THREE.BoxGeometry(0.12, 0.7, 0.12), 0xd81f2b, s * 0.33, 1.22, 0);
    part(parts, new THREE.BoxGeometry(0.42, 0.3, 0.3), 0x9a7a4a, 0.42, 0.95, 0); // basket
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    this.crowd = new THREE.InstancedMesh(geo,
      mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }), CROWD_N);
    this.crowd.name = 'street-fair-crowd';
    this.crowd.frustumCulled = false;
    this.crowd.visible = false;
    this.crowd.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.game.gfx.scene.add(this.crowd);
    this.folk = dressPeople(this.crowd, 'casual', { owner: this.crowd });
  }

  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pBtns.innerHTML = '';
    this.panel.style.display = 'block';
  }
  private setFairVisible(v: boolean) {
    if (v === this.visible) return;
    this.visible = v;
    if (this.fairMesh) this.fairMesh.visible = v;
    if (this.glowMesh) this.glowMesh.visible = v;
    if (this.signMesh) this.signMesh.visible = v;
    if (this.crowd) this.crowd.visible = v;
  }
  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
  private closePanel() {
    if (this.mode === 'none' && this.panel.style.display === 'none') return;
    this.mode = 'none'; this.panel.style.display = 'none';
  }
  private btn(label: string, fn: () => void) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'padding:8px 16px;background:#5a2a10;color:#fff3d8;border:1px solid #ffb347;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    b.addEventListener('click', fn);
    this.pBtns.appendChild(b);
  }

  private openHaggle(i: number) {
    this.mode = 'haggle'; this.hStall = i; this.hRound = 0;
    this.hAsk = Math.round((20 + Math.random() * 40) / 5) * 5;
    this.hFloor = Math.round((this.hAsk * 0.7) / 5) * 5;
    this.renderHaggle(`Round 1 of 3 - asking ${this.hAsk} dollars for a ${KIND_ITEM[this.stalls[i].kind]}. Offer 5-20 under asking.`);
  }
  private renderHaggle(body: string) {
    this.showPanel(`${KIND_LABEL[this.stalls[this.hStall].kind]} STALL - HAGGLE`, body);
    for (const d of [20, 15, 10, 5]) {
      const offer = this.hAsk - d;
      if (offer >= 5) this.btn(`Offer ${offer}`, () => this.haggleOffer(offer));
    }
  }
  private haggleOffer(offer: number) {
    this.hRound++;
    if (offer >= this.hFloor) {
      if (this.game.player.cash < offer) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `The offer needs ${offer} dollars` }); this.closePanel(); return; }
      this.game.bus.emit('cash', { amount: -offer, reason: 'street fair stall' });
      this.game.bus.emit('toast', { big: 'DEAL!', small: `${KIND_ITEM[this.stalls[this.hStall].kind]} for ${offer} dollars` });
      this.closePanel();
      return;
    }
    if (this.hRound >= 3) {
      this.game.bus.emit('toast', { big: 'VENDOR WALKS AWAY', small: 'Three rejections - try another stall' });
      this.closePanel();
      return;
    }
    this.hAsk = Math.max(this.hFloor, Math.round(this.hAsk * (1 - (0.10 + Math.random() * 0.20)) / 5) * 5);
    this.renderHaggle(`Rejected. Round ${this.hRound + 1} of 3 - the vendor counters at ${this.hAsk} dollars.`);
  }

  private startToss(i: number) {
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'RING TOSS', small: 'A game costs 5 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -5, reason: 'ring toss' });
    this.tossStall = i; this.tossThrows = 3;
    this.game.bus.emit('toast', { big: 'RING TOSS', small: 'Press E when the marker is in the green - 3 throws, win 25 dollars' });
  }
  private throwRing() {
    const zone = Math.abs(Math.sin(this.game.time * 2.6));
    this.tossThrows--;
    if (zone < 0.28) {
      this.game.bus.emit('cash', { amount: 25, reason: 'ring toss prize' });
      this.game.bus.emit('toast', { big: 'RING HOME!', small: 'Prize won - 25 dollars' });
      this.tossStall = -1;
      return;
    }
    if (this.tossThrows <= 0) {
      this.game.bus.emit('toast', { big: 'NO PRIZE', small: 'The rings bounced off - try another games stall' });
      this.tossStall = -1;
    }
  }

  private startRace() {
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'WHEELBARROW RACE', small: 'The race costs 5 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -5, reason: 'wheelbarrow race' });
    this.racing = true; this.raceTime = 0; this.raceGate = 0; this.raceLaps = 0;
    this.game.bus.emit('toast', { big: 'WHEELBARROW RACE', small: 'Run the 3 gates in order, 3 laps under 45 s - W to push, A/D to steer' });
  }

  private nearest() {
    const p = this.game.player.position;
    let kind = '', si = -1, bd = 3.5;
    if (this.game.player.vehicle) return { kind, si };
    for (let i = 0; i < STALL_N; i++) {
      const d = Math.hypot(p.x - this.stalls[i].x, p.z - this.stalls[i].z);
      if (d < bd) { bd = d; si = i; kind = this.stalls[i].kind === 3 ? 'toss' : 'stall'; }
    }
    if (Math.hypot(p.x - RACE_START.x, p.z - 146) < bd) { kind = 'race'; si = -1; }
    return { kind, si };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cx = cam.x < -260 ? -260 : cam.x > 260 ? 260 : cam.x;
    if (Math.hypot(cam.x - cx, cam.z - 164) > 300) { if (this.visible) this.setFairVisible(false); return; }
    if (dt <= 0) return;
    const open = this.isOpen();
    this.setFairVisible(open);
    const p = this.game.player.position;
    if (!open) { this.closePanel(); this.tossStall = -1; this.racing = false; this.setHint(''); return; }
    if (Math.hypot(p.x, p.z - 164) >= MAX_DIST) { this.setHint(''); this.tossStall = -1; this.racing = false; return; }
    if (!this.announced) {
      this.announced = true;
      this.game.bus.emit('toast', { big: 'STREET FAIR', small: '24 stalls on the avenue - haggle, ring-toss, race the wheelbarrows' });
    }
    // Crowd: 6 browsing groups drift around their home stall fronts. Matrix writes only on change.
    let crowdDirty = false;
    if (this.crowd) {
      for (let i = 0; i < CROWD_N; i++) {
        const st = this.stalls[this.cHome[i]];
        let yaw: number, roll: number;
        if (this.cPause[i] > 0) {
          this.cPause[i] -= dt;
          yaw = -st.side * Math.PI / 2; roll = 0;
        } else {
          this.cX[i] += Math.sin(this.game.time * this.cSpeed[i] + this.cPhase[i]) * 0.6 * dt;
          this.cZ[i] = st.z - st.side * (2.2 + (i % 4) * 0.6 + Math.sin(this.game.time * 0.4 + this.cPhase[i]) * 0.4);
          if (Math.random() < dt * 0.06) this.cPause[i] = 2 + Math.random() * 4;
          yaw = Math.cos(this.game.time * this.cSpeed[i] + this.cPhase[i]) > 0 ? Math.PI / 2 : -Math.PI / 2;
          roll = Math.abs(Math.sin(this.game.time * 5 + this.cPhase[i])) * 0.06;
        }
        const y = GY + Math.abs(Math.sin(this.game.time * 5 + this.cPhase[i])) * 0.04;
        if (Math.abs(this.cX[i] - this.cLastX[i]) < 1e-4 && Math.abs(this.cZ[i] - this.cLastZ[i]) < 1e-4 &&
            Math.abs(y - this.cLastY[i]) < 1e-4 && Math.abs(yaw - this.cLastYaw[i]) < 1e-4 && Math.abs(roll - this.cLastRoll[i]) < 1e-4) continue;
        this.cLastX[i] = this.cX[i]; this.cLastZ[i] = this.cZ[i]; this.cLastY[i] = y;
        this.cLastYaw[i] = yaw; this.cLastRoll[i] = roll;
        this.euler.set(roll, yaw, 0, 'YXZ');
        this.quat.setFromEuler(this.euler);
        this.mat.compose(this.pos.set(this.cX[i], y, this.cZ[i]), this.quat, this.scl.set(1, 1, 1));
        this.crowd.setMatrixAt(i, this.mat);
        crowdDirty = true;
      }
      if (crowdDirty) this.crowd.instanceMatrix.needsUpdate = true;
    }

    let text = '';
    if (this.racing) {
      this.raceTime += dt;
      const g = RACE_GATES[this.raceGate];
      if (Math.hypot(p.x - g.x, p.z - g.z) < 3.2) {
        this.raceGate++;
        this.game.shake += 0.06;
        if (this.raceGate >= RACE_GATES.length) {
          this.raceGate = 0; this.raceLaps++;
          if (this.raceLaps >= 3) {
            const pay = this.raceTime < 45 ? Math.round(50 + (45 - this.raceTime) * 2) : 0;
            this.racing = false;
            if (pay > 0) {
              this.game.bus.emit('cash', { amount: pay, reason: 'wheelbarrow race' });
              this.game.bus.emit('toast', { big: 'RACE WON!', small: `3 laps in ${this.raceTime.toFixed(1)} s - ${pay} dollars` });
            } else {
              this.game.bus.emit('toast', { big: 'TOO SLOW', small: `3 laps took ${this.raceTime.toFixed(1)} s - 45 s or less pays` });
            }
          } else {
            this.game.bus.emit('toast', { big: `LAP ${this.raceLaps}`, small: 'Round again - 3 gates, 3 laps' });
          }
        }
      }
      if (this.raceTime > 60) { this.racing = false; this.game.bus.emit('toast', { big: 'RACE OVER', small: '60 s up - back to the hut for another go' }); }
      if (this.racing) text = `WHEELBARROW RACE - lap ${this.raceLaps + 1} of 3, gate ${this.raceGate + 1} at ${RACE_GATES[this.raceGate].x},${RACE_GATES[this.raceGate].z} - ${this.raceTime.toFixed(1)} s`;
    } else if (this.mode === 'haggle') {
      text = 'Haggling...';
      if (this.game.input.pressed('Escape')) this.closePanel();
    } else if (this.tossStall >= 0) {
      const zone = Math.abs(Math.sin(this.game.time * 2.6));
      const blocks = Math.round(zone * 12);
      text = `RING TOSS - throws left ${this.tossThrows} - E to throw - ${'▓'.repeat(blocks)}${'░'.repeat(12 - blocks)}${zone < 0.28 ? ' GREEN!' : ''}`;
      if (this.game.input.pressed('KeyE')) this.throwRing();
    } else {
      const n = this.nearest();
      if (n.kind === 'stall') text = `E - Haggle at the ${KIND_LABEL[this.stalls[n.si].kind]} stall`;
      else if (n.kind === 'toss') text = 'E - Ring toss - 5 dollars, 3 throws, win 25';
      else if (n.kind === 'race') text = 'E - Wheelbarrow race - 5 dollars, 3 laps under 45 s';
      if (this.game.input.pressed('KeyE')) {
        if (n.kind === 'stall') this.openHaggle(n.si);
        else if (n.kind === 'toss') this.startToss(n.si);
        else if (n.kind === 'race') this.startRace();
      }
    }
    this.setHint(text);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.closePanel();
    this.folk?.dispose(); this.folk = null;
    for (const m of [this.fairMesh, this.glowMesh, this.signMesh]) {
      if (!m) continue;
      this.game.gfx.scene.remove(m);
      m.geometry.dispose();
    }
    if (this.crowd) {
      this.game.gfx.scene.remove(this.crowd);
      this.crowd.geometry.dispose();
      this.crowd.dispose();
      this.crowd = null;
    }
    this.signMat.dispose();
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).streetFair;
  }
}
