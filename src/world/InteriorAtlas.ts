/**
 * One shared procedural canvas atlas (1024 x 1024, 8 x 8 cells of 128 px) for every walk-in interior: product labels in
 * HAVOC BAY's original brands, menu boards, logos / neon, register, cooler doors, marble, elevator doors, monitors, pie
 * case, key rack, gun rack. AtlasKit merges textured quads + small goods (box / can / bottle / bag) into one mesh.
 */
import * as THREE from 'three';
import { canvasTex } from './Materials';

const C = 128;
/** [col, row, wCells, hCells] in canvas space (row 0 = top). */
const CELLS = {
  menuPantry: [0, 2, 4, 2], menuDiner: [4, 2, 4, 2], logoPantry: [0, 4, 4, 1], neonStarlite: [4, 4, 4, 1],
  brassFortuna: [0, 5, 4, 1], register: [4, 5, 2, 1], rack: [6, 5, 1, 1], cooler: [7, 5, 1, 1],
  marble: [0, 6, 1, 1], elevator: [1, 6, 1, 1], monitor: [2, 6, 1, 1], pieCase: [3, 6, 1, 1], mat: [4, 6, 1, 1],
  keyRack: [5, 6, 1, 1], neonOpen: [6, 6, 1, 1], gunRack: [7, 6, 1, 1],
  logoBrass: [0, 7, 4, 1], neonMarea: [4, 7, 2, 1], logoThread: [6, 7, 2, 1],
} as const;
export type Slot = keyof typeof CELLS | number; // number = product label 0..15
export const LABELS = 16;
type Rect = [number, number, number, number];
export function slotUV(s: Slot): Rect {
  const [c, r, w, h] = typeof s === 'number' ? [s % 8, (s >> 3) & 1, 1, 1] : CELLS[s];
  const px = 1.5 / 1024; // inset against bleeding
  return [c * C / 1024 + px, 1 - (r + h) * C / 1024 + px, (c + w) * C / 1024 - px, 1 - r * C / 1024 - px];
}

const BRANDS: [string, string, string, string][] = [ // name, bg, fg, accent
  ['FIZZ BAY', '#1aa89a', '#ffffff', '#f2c230'], ['KRAKEN KOLA', '#c8262c', '#ffffff', '#1a1a1a'], ['VOLT RUSH', '#141414', '#e8ff2a', '#2a8ad8'],
  ['AQUA BAY', '#bfe6f8', '#1a5a9a', '#ffffff'], ['SALT TIDE', '#1f5fb8', '#ffffff', '#f2e04a'], ['KRAKL', '#f07a1a', '#3a1a0a', '#ffd24a'],
  ['SUNNY LOOPS', '#f6c42a', '#c8262c', '#2a8ad8'], ['BAY BARS', '#6a3a1e', '#ffe8b0', '#c8262c'], ['CHOCO REEF', '#5a2a7a', '#ffd8f0', '#f2c230'],
  ['HARBOR ROAST', '#2a1a12', '#e8c890', '#9a2a1a'], ['GULL MILK', '#f4f6f8', '#1f4fa0', '#7ac0f0'], ['TORQUE 5W', '#1a1a1a', '#ff8a1a', '#c0c0c0'],
  ['PANTRY PICK', '#0d3a5a', '#ffe8a8', '#e8603a'], ['LUCKY GULL', '#1a7a3a', '#ffd84a', '#ffffff'], ['B&B 9MM', '#4a5030', '#d8b048', '#1a1a1a'],
  ['TIDE TAFFY', '#f27ab0', '#ffffff', '#5ad8c8'],
];

function fitText(g: CanvasRenderingContext2D, t: string, x: number, y: number, maxW: number, px: number, font = 'Arial Black, Arial, sans-serif') {
  let s = px; g.font = `bold ${s}px ${font}`;
  const m = g.measureText ? g.measureText(t) : null;
  if (m && m.width > maxW) { s = Math.max(8, Math.floor(px * maxW / m.width)); g.font = `bold ${s}px ${font}`; }
  g.fillText(t, x, y);
}

function draw(g: CanvasRenderingContext2D) {
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const cell = (s: keyof typeof CELLS) => { const [c, r, w, h] = CELLS[s]; return [c * C, r * C, w * C, h * C]; };
  // product labels
  BRANDS.forEach(([name, bg, fg, ac], i) => {
    const x = (i % 8) * C, y = (i >> 3) * C;
    g.fillStyle = bg; g.fillRect(x, y, C, C);
    g.fillStyle = ac; g.fillRect(x, y, C, 16); g.fillRect(x, y + C - 12, C, 12);
    g.beginPath(); g.arc(x + 64, y + 82, 22, 0, Math.PI * 2); g.fill();
    g.fillStyle = fg; fitText(g, name, x + 64, y + 46, 118, 26);
    g.fillStyle = bg; g.font = 'bold 16px Arial'; g.fillText(i === 14 ? '50 RDS' : i === 13 ? '$2' : '\u2605', x + 64, y + 83);
  });
  // menu boards
  const menu = (s: keyof typeof CELLS, bg: string, head: string, hc: string, fg: string, title: string, items: [string, string][]) => {
    const [x, y, w, h] = cell(s);
    g.fillStyle = bg; g.fillRect(x, y, w, h); g.fillStyle = head; g.fillRect(x, y, w, 52);
    g.fillStyle = hc; fitText(g, title, x + w / 2, y + 27, w - 20, 34);
    g.font = 'bold 20px Arial'; g.fillStyle = fg;
    items.forEach(([a, b], j) => {
      const cx = x + (j < 4 ? 16 : w / 2 + 16), cy = y + 76 + (j % 4) * 46;
      g.textAlign = 'left'; g.fillText(a, cx, cy); g.textAlign = 'right'; g.fillText(b, cx + w / 2 - 36, cy);
    });
    g.textAlign = 'center';
  };
  menu('menuPantry', '#173226', '#0d3a5a', '#ffe8a8', '#f4f0e0', 'PELICAN PANTRY  HOT FOOD', [['HOT DOG', '2.49'], ['NACHOS', '3.49'], ['PIZZA SLICE', '2.99'], ['SANDWICH', '4.99'], ['HARBOR ROAST', '1.29'], ['FIZZ BAY', '0.99'], ['SLUSH 32oz', '1.79'], ['LUCKY GULL', '2.00']]);
  menu('menuDiner', '#f4ecd8', '#c0262c', '#ffffff', '#2a1a14', 'STARLITE DINER', [['STARLITE STACK', '6.95'], ['PATTY MELT', '8.50'], ['BLUE PLATE', '9.95'], ['EGGS ANY STYLE', '5.95'], ['CHILI FRIES', '4.25'], ['MILKSHAKE', '4.50'], ['CHERRY PIE', '3.75'], ['BOTTOMLESS JOE', '1.50']]);
  // logos / neon
  let [x, y, w, h] = cell('logoPantry');
  g.fillStyle = '#0d3a5a'; g.fillRect(x, y, w, h); g.fillStyle = '#ffe8a8'; g.beginPath(); g.arc(x + 64, y + 64, 44, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#0d3a5a'; g.beginPath(); g.ellipse(x + 58, y + 70, 22, 16, 0, 0, Math.PI * 2); g.fill(); g.fillStyle = '#e8603a'; g.beginPath(); g.moveTo(x + 66, y + 58); g.lineTo(x + 100, y + 66); g.lineTo(x + 66, y + 72); g.fill();
  g.fillStyle = '#ffe8a8'; fitText(g, 'PELICAN PANTRY', x + 300, y + 60, 360, 44);
  const neon = (s: keyof typeof CELLS, t: string, col: string, font: string, px: number) => {
    [x, y, w, h] = cell(s); g.fillStyle = '#0a0a0e'; g.fillRect(x, y, w, h);
    g.save(); g.shadowColor = col; g.shadowBlur = 18; g.fillStyle = col; fitText(g, t, x + w / 2, y + h / 2 + 4, w - 24, px, font); g.restore();
    g.fillStyle = '#ffffff'; g.globalAlpha = 0.7; fitText(g, t, x + w / 2, y + h / 2 + 4, w - 24, px, font); g.globalAlpha = 1;
  };
  neon('neonStarlite', '\u2605 Starlite \u2605', '#ff3a8a', 'Georgia, serif', 76);
  neon('neonOpen', 'OPEN', '#ff3030', 'Arial Black, Arial', 40);
  neon('neonMarea', 'CLUB MAREA', '#36d8ff', 'Arial Black, Arial', 48);
  [x, y, w, h] = cell('brassFortuna');
  g.clearRect(x, y, w, h); g.fillStyle = '#d8b048'; fitText(g, 'HOTEL FORTUNA', x + w / 2, y + 64, w - 16, 62, 'Georgia, serif');
  [x, y, w, h] = cell('logoBrass');
  g.fillStyle = '#2a1e16'; g.fillRect(x, y, w, h); g.fillStyle = '#d8b048'; fitText(g, 'BRASS & BARREL', x + w / 2, y + 52, w - 24, 56, 'Georgia, serif');
  g.font = 'bold 18px Arial'; g.fillText('FIREARMS \u00b7 AMMUNITION \u00b7 HAVOC BAY', x + w / 2, y + 102);
  [x, y, w, h] = cell('logoThread');
  g.fillStyle = '#111111'; g.fillRect(x, y, w, h); g.fillStyle = '#f4f0e8'; fitText(g, 'THREAD & TIDE', x + w / 2, y + 56, w - 20, 34, 'Georgia, serif');
  g.font = '14px Arial'; g.fillText('CLOTHING \u00b7 DOWNTOWN', x + w / 2, y + 92);
  // register: screen + keypad
  [x, y, w, h] = cell('register');
  g.fillStyle = '#2a2c30'; g.fillRect(x, y, w, h); g.fillStyle = '#0a1a3a'; g.fillRect(x + 8, y + 10, 110, 70);
  g.fillStyle = '#5aff9a'; g.font = 'bold 16px monospace'; g.fillText('TOTAL', x + 63, y + 30); g.fillText('$ 12.47', x + 63, y + 58);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { g.fillStyle = i === 3 && j === 3 ? '#3ac060' : j === 3 ? '#e8a23a' : '#c8ccd0'; g.fillRect(x + 134 + i * 28, y + 12 + j * 28, 22, 22); }
  // cigarette / lottery rack (generic coloured packs, no brands)
  // rack: dark shelving with rows of packs (muted tones, white label strip, top shading, gaps), price rails
  [x, y] = cell('rack'); g.fillStyle = '#2a2a2c'; g.fillRect(x, y, C, C);
  const packs = ['#d8d2c4', '#8a3a34', '#3a4a6a', '#b8a070', '#4a5a4a', '#7a7a80', '#a89a88'];
  for (let r = 0; r < 4; r++) {
    const ry = y + 6 + r * 30; g.fillStyle = '#4a4a4e'; g.fillRect(x, ry + 24, C, 4); g.fillStyle = '#e8e4d8'; for (let t = 0; t < 6; t++) g.fillRect(x + 6 + t * 20, ry + 25, 8, 2);
    for (let c = 0; c < 9; c++) {
      if ((r * 5 + c * 3) % 11 === 0) continue;
      const px = x + 3 + c * 13.8, col = packs[(r * 3 + c) % 7];
      g.fillStyle = col; g.fillRect(px, ry + 2, 11, 21);
      g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(px + 8, ry + 2, 3, 21);
      g.fillStyle = 'rgba(255,255,255,0.85)'; g.fillRect(px + 1, ry + 12, 8, 4);
      g.fillStyle = 'rgba(0,0,0,0.35)'; g.fillRect(px, ry + 2, 11, 3);
    }
  }
  // cooler door: frame, glass, shelves of bottles, handle
  [x, y] = cell('cooler'); g.fillStyle = '#2a2c30'; g.fillRect(x, y, C, C); g.fillStyle = '#d8eef8'; g.fillRect(x + 8, y + 8, C - 16, C - 16);
  const bc = ['#c8262c', '#1aa89a', '#f2c230', '#2a8ad8', '#e8e0d0', '#141414'];
  for (let s = 0; s < 4; s++) { g.fillStyle = '#9aa6ae'; g.fillRect(x + 8, y + 36 + s * 26, C - 16, 3); for (let b = 0; b < 7; b++) { g.fillStyle = bc[(b + s * 2) % 6]; g.fillRect(x + 13 + b * 15, y + 16 + s * 26, 9, 20); } }
  g.fillStyle = '#b8bec4'; g.fillRect(x + 104, y + 30, 6, 68);
  // marble
  [x, y] = cell('marble'); g.fillStyle = '#f2eee8'; g.fillRect(x, y, C, C);
  for (let i = 0; i < 9; i++) {
    g.strokeStyle = i % 3 ? 'rgba(150,140,130,0.35)' : 'rgba(120,110,100,0.55)'; g.lineWidth = 1 + (i % 3);
    g.beginPath(); const sy = y + ((i * 37) % C); g.moveTo(x, sy);
    g.bezierCurveTo(x + 40, sy + ((i * 23) % 50) - 25, x + 80, sy - ((i * 41) % 60) + 30, x + C, sy + ((i * 17) % 40) - 20); g.stroke();
  }
  // elevator doors with indicator
  [x, y] = cell('elevator'); g.fillStyle = '#9aa2aa'; g.fillRect(x, y, C, C); g.fillStyle = '#b8c0c8'; g.fillRect(x + 6, y + 22, 56, 104); g.fillRect(x + 66, y + 22, 56, 104);
  g.fillStyle = '#1a1a1c'; g.fillRect(x + 30, y + 3, 68, 16); g.fillStyle = '#ffb030'; g.font = 'bold 13px monospace'; g.fillText('\u25B2 L', x + 64, y + 12);
  // monitor
  [x, y] = cell('monitor'); g.fillStyle = '#111214'; g.fillRect(x, y, C, C); g.fillStyle = '#1f4fa0'; g.fillRect(x + 8, y + 8, C - 16, C - 30);
  g.fillStyle = '#e8f0ff'; for (let i = 0; i < 6; i++) g.fillRect(x + 16, y + 20 + i * 12, 40 + ((i * 29) % 50), 5);
  // pie case: pies under glass on two shelves
  [x, y] = cell('pieCase'); g.fillStyle = '#e8eef0'; g.fillRect(x, y, C, C);
  for (let s = 0; s < 2; s++) for (let p = 0; p < 3; p++) { const px = x + 22 + p * 42, py = y + 44 + s * 54; g.fillStyle = '#c88a3a'; g.beginPath(); g.ellipse(px, py, 18, 9, 0, 0, Math.PI * 2); g.fill(); g.fillStyle = ['#9a1a2a', '#f2e0a0', '#5a3a8a'][(p + s) % 3]; g.beginPath(); g.ellipse(px, py - 3, 14, 5, 0, 0, Math.PI * 2); g.fill(); }
  g.fillStyle = '#b8bec4'; g.fillRect(x, y + 60, C, 4);
  // welcome mat
  [x, y] = cell('mat'); g.fillStyle = '#2a2c30'; g.fillRect(x, y, C, C); g.strokeStyle = '#ffe8a8'; g.lineWidth = 4; g.strokeRect(x + 8, y + 8, C - 16, C - 16);
  g.fillStyle = '#ffe8a8'; fitText(g, 'WELCOME', x + 64, y + 64, 100, 24);
  // key rack: pigeonholes + brass keys
  [x, y] = cell('keyRack'); g.fillStyle = '#5a3a24'; g.fillRect(x, y, C, C);
  for (let r = 0; r < 5; r++) for (let c = 0; c < 6; c++) { g.fillStyle = '#2a1a10'; g.fillRect(x + 6 + c * 20, y + 6 + r * 24, 16, 20); if ((r * 7 + c * 3) % 4) { g.fillStyle = '#d8b048'; g.fillRect(x + 12 + c * 20, y + 14 + r * 24, 4, 10); } }
  // gun rack: pegboard + original long-gun / pistol silhouettes
  [x, y] = cell('gunRack'); g.fillStyle = '#6a6e72'; g.fillRect(x, y, C, C); g.fillStyle = '#585c60';
  for (let i = 0; i < 16; i++) for (let j = 0; j < 16; j++) g.fillRect(x + 4 + i * 8, y + 4 + j * 8, 2, 2);
  g.fillStyle = '#1a1a1c';
  for (let r = 0; r < 3; r++) { const yy = y + 14 + r * 30; g.fillRect(x + 10, yy, 92, 6); g.fillRect(x + 92, yy - 2, 26, 12); g.fillRect(x + 54, yy + 6, 8, 10); }
  for (let p = 0; p < 3; p++) { g.fillRect(x + 12 + p * 38, y + 106, 22, 7); g.fillRect(x + 12 + p * 38, y + 106, 7, 16); }
}

let _tex: THREE.CanvasTexture | null = null;
export function interiorAtlas(): THREE.CanvasTexture {
  if (_tex) return _tex;
  _tex = canvasTex(1024, 1024, draw);
  _tex.anisotropy = 4;
  return _tex;
}

// ------------------------------------------------------------------ geometry
type Tpl = { p: Float32Array; n: Float32Array; uv: Float32Array; i: ArrayLike<number> };
const tpl = (g: THREE.BufferGeometry, capUV = false): Tpl => {
  const p = g.getAttribute('position').array as Float32Array, n = g.getAttribute('normal').array as Float32Array;
  const uv = (g.getAttribute('uv').array as Float32Array).slice();
  if (capUV) for (let k = 0; k < uv.length / 2; k++) if (Math.abs(n[k * 3 + 1]) > 0.7) { uv[k * 2] = 0.04; uv[k * 2 + 1] = 0.96; }
  return { p, n, uv, i: g.getIndex()!.array };
};
let TPL: Record<'box' | 'can' | 'bottle' | 'bag', Tpl> | null = null;
function templates() {
  if (TPL) return TPL;
  const bag = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const bp = bag.getAttribute('position');
  for (let k = 0; k < bp.count; k++) if (bp.getY(k) > 0.9) bp.setZ(k, bp.getZ(k) * 0.25);
  bag.computeVertexNormals();
  const lathe = new THREE.LatheGeometry([new THREE.Vector2(0.001, 0), new THREE.Vector2(0.5, 0), new THREE.Vector2(0.5, 0.6), new THREE.Vector2(0.18, 0.82), new THREE.Vector2(0.17, 1)], 5);
  TPL = {
    box: tpl(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), true),
    can: tpl(new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 1).translate(0, 0.5, 0), true),
    bottle: tpl(lathe),
    bag: tpl(bag, true),
  };
  return TPL;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _s = new THREE.Vector3(), _nm = new THREE.Matrix3();

/** Textured, merged room dressing (quads + goods), one draw. */
export class AtlasKit {
  p: number[] = []; n: number[] = []; uv: number[] = []; c: number[] = []; g: number[] = []; i: number[] = []; tris = 0;
  private push(t: Tpl, m: THREE.Matrix4, r: Rect, sub: Rect, color: number, glow: number) {
    const base = this.p.length / 3; _nm.getNormalMatrix(m);
    const col = new THREE.Color(color);
    for (let k = 0; k < t.p.length / 3; k++) {
      _v.set(t.p[k * 3], t.p[k * 3 + 1], t.p[k * 3 + 2]).applyMatrix4(m); this.p.push(_v.x, _v.y, _v.z);
      _v.set(t.n[k * 3], t.n[k * 3 + 1], t.n[k * 3 + 2]).applyMatrix3(_nm).normalize(); this.n.push(_v.x, _v.y, _v.z);
      const u = sub[0] + t.uv[k * 2] * (sub[2] - sub[0]), v = sub[1] + t.uv[k * 2 + 1] * (sub[3] - sub[1]);
      this.uv.push(r[0] + u * (r[2] - r[0]), r[1] + v * (r[3] - r[1]));
      this.c.push(col.r, col.g, col.b); this.g.push(glow);
    }
    for (let k = 0; k < t.i.length; k++) this.i.push(base + t.i[k]);
    this.tris += t.i.length / 3;
  }
  private static Q: Tpl = { p: new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), n: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), uv: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), i: [0, 1, 2, 0, 2, 3] };
  /** Quad centred at (x,y,z), w x h, facing (sin yaw, cos yaw) tilted by pitch (-PI/2 = facing up). `sub` = sub-rect of the slot. */
  quad(slot: Slot, x: number, y: number, z: number, w: number, h: number, yaw = 0, glow = 0, color = 0xffffff, pitch = 0, sub: Rect = [0, 0, 1, 1]) {
    _m.compose(_v.set(x, y, z), _q.setFromEuler(_e.set(pitch, yaw, 0, 'YXZ')), _s.set(w, h, 1));
    this.push(AtlasKit.Q, _m.clone(), slotUV(slot), sub, color, glow);
  }
  /** Small product: base centred at (x,y,z), size sx,sy,sz, label slot. */
  item(shape: 'box' | 'can' | 'bottle' | 'bag', slot: Slot, x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw = 0, color = 0xffffff, glow = 0) {
    _m.compose(_v.set(x, y, z), _q.setFromEuler(_e.set(0, yaw, 0)), _s.set(sx, sy, sz));
    this.push(templates()[shape], _m.clone(), slotUV(slot), [0, 0, 1, 1], color, glow);
  }
  flush(group: THREE.Group, name: string, mat: THREE.Material) {
    if (!this.i.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aGlow', new THREE.Float32BufferAttribute(this.g, 1));
    g.setIndex(this.p.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.i, 1) : new THREE.Uint16BufferAttribute(this.i, 1));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, mat); m.name = name; m.castShadow = false; m.receiveShadow = true;
    group.add(m);
  }
}
