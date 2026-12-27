import * as THREE from 'three';
import { clip } from './BuildClip';
import { hook, baseHook, cullByDistance, canvasTex } from './Materials';
import { rng } from './Layout';

/**
 * Alley decals: procedural ORIGINAL graffiti (bubble tags, throw-ups, glyph stickers, scribbles - made-up words, no
 * real crews / marks) + rain puddles, all in one 1024² atlas and ONE shared alpha-tested material ('alley-decal-v1').
 * Graffiti cells: 2 x 6 of 512 x 160 px (rows from the top). Puddle cells: 8 of 128 x 64 px in the bottom strip; their
 * alpha holds a soft distance field, cut at a threshold that drops with uWet (puddles grow when it rains), shaded as a
 * near-black mirror (roughness 0.03). Quads merge per 256 m chunk (one draw per visible chunk, no shadows, 170 m).
 */
export const GRAFFITI_CELLS = 12, PUDDLE_CELLS = 8;
const SYL = ['ZE', 'KO', 'RA', 'VI', 'MO', 'XU', 'TA', 'NE', 'DU', 'SKY', 'BO', 'LU', 'KRI', 'FE', 'JA', 'OX', 'PEX', 'Q'];
const PAL = [['#ff3d7f', '#ffd23f'], ['#3df2ff', '#2a5bff'], ['#9dff3d', '#1a9a4a'], ['#ff8a1f', '#ff2a2a'], ['#c77dff', '#5a189a'], ['#ffffff', '#9aa0a6'], ['#ffe14d', '#ff6a00'], ['#4dffc3', '#0a7a6a']];

let atlas: THREE.CanvasTexture | null = null;
function decalAtlas(): THREE.CanvasTexture {
  if (atlas) return atlas;
  atlas = canvasTex(1024, 1024, (g) => {
    g.clearRect(0, 0, 1024, 1024);
    for (let i = 0; i < GRAFFITI_CELLS; i++) piece(g, (i % 2) * 512, Math.floor(i / 2) * 160, i);
    for (let i = 0; i < PUDDLE_CELLS; i++) puddle(g, i * 128, 960, i);
  });
  atlas.wrapS = atlas.wrapT = THREE.ClampToEdgeWrapping;
  return atlas;
}

function word(R: () => number) { let w = ''; const n = 2 + Math.floor(R() * 2); for (let i = 0; i < n; i++) w += SYL[Math.floor(R() * SYL.length)]; return w.slice(0, 6); }

/** one graffiti piece in a 512 x 160 cell */
function piece(g: CanvasRenderingContext2D, x0: number, y0: number, i: number) {
  const R = rng(0x9aff + i * 7919);
  const [c1, c2] = PAL[Math.floor(R() * PAL.length)];
  const kind = i % 4;
  g.save(); g.beginPath(); g.rect(x0 + 2, y0 + 2, 508, 156); g.clip();
  g.lineJoin = 'round'; g.lineCap = 'round';
  if (kind === 3) {
    // scribble tags: thin marker strokes, a few overlapping
    for (let k = 0; k < 3; k++) {
      g.strokeStyle = ['#111', '#e8e8e8', c1][k]; g.lineWidth = 5 - k;
      g.beginPath();
      let x = x0 + 30 + R() * 60, y = y0 + 50 + R() * 60;
      g.moveTo(x, y);
      for (let s = 0; s < 14; s++) { const nx = x + 18 + R() * 22, ny = y0 + 30 + R() * 100; g.quadraticCurveTo(x + R() * 30, y0 + 20 + R() * 120, nx, ny); x = nx; y = ny; }
      g.stroke();
    }
    g.restore(); return;
  }
  const text = word(R);
  const fs = kind === 1 ? 118 : 104;
  g.font = `900 ${fs}px "Arial Black", Impact, sans-serif`;
  g.textBaseline = 'middle';
  const w = g.measureText(text).width || fs * 0.7 * text.length;
  const sc = Math.min(1, 470 / w), cx = x0 + 256 - (w * sc) / 2, cy = y0 + 82;
  const grad = g.createLinearGradient(0, y0 + 20, 0, y0 + 140);
  grad.addColorStop(0, c1); grad.addColorStop(1, c2);
  // letters one by one with jitter (bubble / throw-up look)
  let x = cx;
  for (const ch of text) {
    const cw = (g.measureText(ch).width || fs * 0.7) * sc, rot = (R() - 0.5) * 0.35, dy = (R() - 0.5) * 14;
    g.save(); g.translate(x + cw / 2, cy + dy); g.rotate(rot); g.scale(sc, sc);
    g.lineWidth = kind === 1 ? 22 : 16; g.strokeStyle = '#121214'; g.strokeText(ch, -cw / 2 / sc, 0);
    g.lineWidth = kind === 1 ? 10 : 7; g.strokeStyle = kind === 2 ? c2 : '#f4f4f0'; g.strokeText(ch, -cw / 2 / sc, 0);
    g.fillStyle = kind === 2 ? '#f4f4f0' : grad; g.fillText(ch, -cw / 2 / sc, 0);
    g.restore();
    x += cw * 0.92;
  }
  // drips + sparkle highlights + an arrow / star
  g.fillStyle = c2;
  for (let k = 0; k < 5; k++) { const dx = cx + R() * (x - cx), len = 12 + R() * 26; g.fillRect(dx, cy + 38, 4, len); g.beginPath(); g.arc(dx + 2, cy + 38 + len, 3.5, 0, Math.PI * 2); g.fill(); }
  g.fillStyle = '#ffffff';
  for (let k = 0; k < 3; k++) { const sx = cx + R() * (x - cx), sy = cy - 40 + R() * 20; g.beginPath(); for (let a = 0; a < 8; a++) { const r = a % 2 ? 3 : 11; g.lineTo(sx + Math.cos(a * Math.PI / 4) * r, sy + Math.sin(a * Math.PI / 4) * r); } g.fill(); }
  if (kind === 0) { g.strokeStyle = c1; g.lineWidth = 9; g.beginPath(); g.moveTo(x - 10, cy + 50); g.quadraticCurveTo(x + 20, cy + 70, Math.min(x0 + 500, x + 40), cy + 20); g.stroke(); }
  g.restore();
}

/** puddle distance field in alpha (a = 1 centre ... 0 rim) */
function puddle(g: CanvasRenderingContext2D, x0: number, y0: number, i: number) {
  const R = rng(0x77d + i * 131);
  const lobes = Array.from({ length: 4 }, () => [(R() - 0.5) * 50, (R() - 0.5) * 18, 18 + R() * 22, 10 + R() * 8]);
  for (let r = 22; r >= 1; r--) {
    const a = 1 - r / 22;
    g.fillStyle = `rgba(20,22,24,${a.toFixed(3)})`;
    for (const [lx, ly, rx, ry] of lobes) { g.beginPath(); g.ellipse(x0 + 64 + lx, y0 + 32 + ly, Math.max(1, rx * (r / 22) + 6), Math.max(1, ry * (r / 22) + 3), 0, 0, Math.PI * 2); g.fill(); }
  }
}

let mat: THREE.MeshStandardMaterial | null = null;
export function decalMaterial(): THREE.MeshStandardMaterial {
  if (mat) return mat;
  mat = hook(new THREE.MeshStandardMaterial({ map: decalAtlas(), alphaTest: 0.5, roughness: 0.82, metalness: 0, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }), 'alley-decal-v1', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        float hbPud = step(vMapUv.y, 0.0625);
        if (hbPud > 0.5) { diffuseColor.a = step(0.72 - 0.45 * uWet, diffuseColor.a); diffuseColor.rgb = vec3(0.035, 0.04, 0.045); }
        else diffuseColor.rgb *= 0.88 + 0.12 * hbN2(vHbW.xy * 3.0 + vHbW.zy * 3.0);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.03, hbPud);`);
  });
  return mat;
}

interface QB { p: number[]; n: number[]; u: number[]; i: number[] }
/** Quad writer (chunked like DressKit). */
export class DecalKit {
  private bufs = new Map<string, QB>();
  count = 0;
  private buf(x: number, z: number): QB {
    const k = `${Math.floor(x / 256)},${Math.floor(z / 256)}`;
    let b = this.bufs.get(k); if (!b) this.bufs.set(k, (b = { p: [], n: [], u: [], i: [] })); return b;
  }
  private quad(b: QB, P: number[][], N: number[], uv: number[]) {
    const base = b.p.length / 3;
    for (let k = 0; k < 4; k++) { b.p.push(...P[k]); b.n.push(...N); b.u.push(uv[k * 2], uv[k * 2 + 1]); }
    b.i.push(base, base + 1, base + 2, base, base + 2, base + 3);
    this.count++;
  }
  /** graffiti on a vertical wall: centre (x, y, z), outward normal (nx, nz), width w, height h */
  graffiti(cell: number, x: number, y: number, z: number, nx: number, nz: number, w: number, h: number) {
    if (clip.hidden?.(x, y, z)) return;
    const c = cell % GRAFFITI_CELLS, u0 = (c % 2) * 0.5, v1 = 1 - Math.floor(c / 2) * (160 / 1024), v0 = v1 - 160 / 1024;
    const tx = nz, tz = -nx; // viewer's right when facing the wall (u grows left -> right)
    const P = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [x + tx * a * w / 2 + nx * 0.025, y + b * h / 2, z + tz * a * w / 2 + nz * 0.025]);
    this.quad(this.buf(x, z), P, [nx, 0, nz], [u0 + 0.002, v0 + 0.002, u0 + 0.498, v0 + 0.002, u0 + 0.498, v1 - 0.002, u0 + 0.002, v1 - 0.002]);
  }
  /** flat puddle on the ground at y */
  puddle(cell: number, x: number, y: number, z: number, w: number, d: number, yaw: number) {
    if (clip.hidden?.(x, y, z)) return;
    const c = cell % PUDDLE_CELLS, u0 = c / 8, u1 = u0 + 1 / 8, cs = Math.cos(yaw), sn = Math.sin(yaw);
    const P = [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([a, b]) => { const lx = a * w / 2, lz = b * d / 2; return [x + lx * cs + lz * sn, y, z - lx * sn + lz * cs]; });
    this.quad(this.buf(x, z), P, [0, 1, 0], [u0, 0, u1, 0, u1, 0.0625, u0, 0.0625]);
  }
  flush(group: THREE.Group, name: string, view = 170) {
    for (const [k, b] of this.bufs) {
      if (!b.i.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(b.n, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(b.u, 2));
      g.setIndex(b.i);
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, decalMaterial());
      m.name = `${name}@${k}`; m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false;
      group.add(m);
      cullByDistance(m, g.boundingSphere!, view);
    }
    this.bufs.clear();
  }
}
