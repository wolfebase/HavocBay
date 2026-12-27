import * as THREE from 'three';
import type { Part, Plan } from './BlockPlan';
import { STYLE } from './Facade';
import { hook, baseHook, addChunked, mat4 } from './Materials';
import { mats } from '../render/Mats';

/**
 * What a district looks like against the sky: sunburst crowns and light fins on the Neon Strip, steel lanterns and sails on Crown Heights towers,
 * stepped gables on Midline brick, nested deco fins on Sunset Shore. All of it is one box, instanced (one shared geometry and material, a few hundred
 * to about two thousand instances), standing on the parapet line or a pitched roof, so flat roofs stay free. No colliders. ?roofline=0 = off. Uses the building's own
 * seed, never the city's random sequence, so the seeded layout is unchanged.
 */
const PINK = 0xff2288, CYAN = 0x18d8ff, VIOLET = 0x9a48ff, WARM = 0xffb060, CORAL = 0xff6a55, TURQ = 0x2adccf;
const f1 = (seed: number, k: number) => { const v = Math.sin(seed * 91.7 + k * 12.989) * 43758.5453; return v - Math.floor(v); };

function finMaterial(): THREE.MeshStandardMaterial {
  return hook(mats.unique({ color: 0xffffff, roughness: 0.55, metalness: 0.25 }), 'roofline-v1', baseHook, (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 aGl; varying vec4 vGl; varying vec2 vFu;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGl = aGl; vFu = vec2(uv.x, position.y);');
    // a light tube down the middle of the broad and narrow faces; light runs up it. Widens to a pixel, dims by the same factor.
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec4 vGl; varying vec2 vFu;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (vGl.w > 0.0 && abs(vHbN.y) < 0.8) {
          float w = fwidth(vFu.x) + 1e-4, d = abs(vFu.x - 0.5);
          float ln = clamp((0.2 + w * 0.5 - d) / w, 0.0, 1.0);
          float run = 0.45 + 0.55 * smoothstep(-0.3, 0.9, sin(vFu.y * 4.0 - uTime * 1.8 + vGl.w * 6.2832));
          totalEmissiveRadiance += vGl.rgb * (ln * run * 2.2 + 0.1) * (0.06 + 0.94 * uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, vGl.rgb, ln * 0.6);
        }`);
  });
}

export function buildDistrictRoofline(group: THREE.Group, plan: Plan) {
  const M: THREE.Matrix4[] = [], C: THREE.Color[] = [], G: number[] = [];
  const glow = new THREE.Color();
  const put = (m: THREE.Matrix4, body: THREE.Color, col?: number, phase = 0) => {
    M.push(m); C.push(body);
    if (col === undefined) G.push(0, 0, 0, 0); else { glow.setHex(col); G.push(glow.r, glow.g, glow.b, 0.01 + phase); }
  };
  const side = (p: Part, nx: number, nz: number, inset: number): [number, number, number] => [p.x + nx * (p.w / 2 - inset), p.z + nz * (p.d / 2 - inset), Math.atan2(nx, nz)];

  // ---- street fronts: crowns in the middle of the parapet ----
  for (const f of plan.frontages) {
    const p = plan.parts[f.part];
    if (p.round || p.roof || p.y0 > 1) continue;
    const top = p.y0 + p.h - 0.35, yaw = Math.atan2(f.nx, f.nz), tx = f.nz, tz = -f.nx;
    const x = f.x - f.nx * 0.45, z = f.z - f.nz * 0.45;
    if (f.dk === 'neon' && p.style === STYLE.CASINO) {
      const body = new THREE.Color(0x2a2238), a = f1(p.seed, 1) < 0.5 ? PINK : CYAN, b = a === PINK ? CYAN : f1(p.seed, 2) < 0.5 ? PINK : VIOLET;
      if (f1(p.seed, 3) < 0.55 && f.len > 13) {
        const n = 9, R = Math.min(8, f.len * 0.3);
        for (let i = 0; i < n; i++) {
          const k = i / (n - 1) * 2 - 1, an = k * 1.12, L = R * (1 - 0.42 * k * k) * (i % 2 ? 0.78 : 1);
          put(mat4(x + tx * Math.sin(an) * 0.9, top, z + tz * Math.sin(an) * 0.9, yaw, 0.55, L, 0.3, 0, -an), body, i % 2 ? b : a, Math.abs(k) * 0.5);
        }
      } else {
        const n = Math.max(5, Math.floor((f.len - 3) / 1.7)), ph = f1(p.seed, 4) * 6;
        for (let i = 0; i < n; i++) {
          const t = (i - (n - 1) / 2) * 1.7, h = 1.3 + 3.2 * Math.abs(Math.sin(i * 0.55 + ph));
          put(mat4(x + tx * t, top, z + tz * t, yaw, 0.6, h, 0.3), body, i % 3 ? a : b, (i * 0.11) % 1);
        }
      }
    } else if (f.dk === 'midtown' && p.style === STYLE.BRICK && p.top && f.len > 9 && f1(p.seed, 5) < 0.7) {
      const stone = new THREE.Color(p.color).lerp(new THREE.Color(0xcfc4b2), 0.45), W = Math.min(11, f.len * 0.6);
      [[1, 0.95], [0.66, 1.75], [0.32, 2.5]].forEach(([w, h], i) => put(mat4(x - f.nx * i * 0.04, top, z - f.nz * i * 0.04, yaw, W * w, h + 0.3, 0.5 - i * 0.06), stone));
    } else if (f.dk === 'beach' && p.style === STYLE.DECO && p.top && f.len > 9) {
      const body = new THREE.Color(p.color).lerp(new THREE.Color(0x9a9184), 0.45), col = f1(p.seed, 6) < 0.5 ? CORAL : TURQ, H = 3.6 + 2.6 * f1(p.seed, 7);
      put(mat4(x + f.nx * 0.3, top, z + f.nz * 0.3, yaw, 0.7, H, 0.9), body, col);
      for (const s of [-1, 1]) for (let i = 1; i < 4; i++) put(mat4(x + tx * s * i * 0.85, top, z + tz * s * i * 0.85, yaw, 0.7, H * (1 - i * 0.22), 0.7 - i * 0.1), body);
    }
  }

  // ---- towers ----
  const N: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const brick = new THREE.Color(0x6e3a2a), soot = new THREE.Color(0x24211f), sheet = new THREE.Color(0x6b6a63);
  for (const p of plan.parts) {
    if (p.style === STYLE.HOUSE && p.roof && f1(p.seed, 12) < 0.7) { // chimney on the ridge side of a house
      const sx = f1(p.seed, 13) < 0.5 ? 1 : -1, x = p.x + sx * p.w * 0.27, z = p.z + p.d * 0.12, H = p.roofH + 0.9, y = p.y0 + p.h - 0.1;
      put(mat4(x, y, z, 0, 0.85, H, 0.7), brick); put(mat4(x, y + H, z, 0, 1.0, 0.14, 0.85), soot);
    }
    if (p.dk === 'docks' && p.y0 < 1 && !p.round) { // works chimney at a back corner; ventilator boxes along the ridge or the parapet
      const y = p.y0 + p.h - 0.5, sx = f1(p.seed, 14) < 0.5 ? 1 : -1, sz = f1(p.seed, 15) < 0.5 ? 1 : -1;
      if (f1(p.seed, 16) < 0.45) {
        const H = 9 + 8 * f1(p.seed, 17), x = p.x + sx * (p.w / 2 - 1.3), z = p.z + sz * (p.d / 2 - 1.3);
        put(mat4(x, y, z, 0, 1.7, H * 0.55, 1.7), brick); put(mat4(x, y + H * 0.55, z, 0, 1.3, H * 0.45, 1.3), brick);
        put(mat4(x, y + H, z, 0, 1.6, 0.5, 1.6), soot); put(mat4(x, y + H + 0.5, z, 0, 0.3, 0.35, 0.3), soot, CORAL, 0.4);
      }
      if (p.roof) { const lx = p.w >= p.d, n = 3 + Math.floor(f1(p.seed, 18) * 3); for (let i = 0; i < n; i++) { const t = ((i + 0.5) / n - 0.5) * (lx ? p.w : p.d) * 0.85; put(mat4(p.x + (lx ? t : 0), p.y0 + p.h + p.roofH - 0.35, p.z + (lx ? 0 : t), 0, 1.3, 1.25, 1.3), sheet); } }
    }
    if (!p.top || p.round || p.roof) continue;
    const top = p.y0 + p.h - 0.35;
    if (p.dk === 'neon' && p.style !== STYLE.CASINO && p.h + p.y0 > 17) {
      const body = new THREE.Color(0x2c2a3a), a = [PINK, CYAN, VIOLET, WARM][Math.floor(f1(p.seed, 8) * 4)], H = 3.5 + Math.min(7, (p.y0 + p.h) * 0.09);
      for (const [sx, sz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) put(mat4(p.x + sx * (p.w / 2 - 0.4), top, p.z + sz * (p.d / 2 - 0.4), 0, 0.6, H, 0.6), body, a, (sx + sz + 2) / 4);
    } else if (p.dk === 'downtown' && (p.style === STYLE.GLASS || p.style === STYLE.OFFICE) && p.h + p.y0 > 40) {
      const steel = new THREE.Color(p.color).lerp(new THREE.Color(0xaab2ba), 0.55);
      if (f1(p.seed, 9) < 0.6) { // lantern: open steel cage, amber from inside
        const H = 4 + 4 * f1(p.seed, 10);
        for (const [nx, nz] of N) {
          const [x, z, yaw] = side(p, nx, nz, 0.5), len = nx ? p.d : p.w, n = Math.max(3, Math.round(len / 3.6)), rx = nz, rz = -nx;
          for (let i = 0; i < n; i++) { const t = (i + 0.5) / n * len - len / 2; put(mat4(x + rx * t, top, z + rz * t, yaw, 0.4, H, 0.4), steel, WARM, 0.2); }
          put(mat4(x, top + H, z, yaw, len - 0.6, 0.45, 0.6), steel);
        }
      } else { // two sails on opposite sides, one higher
        const nx = f1(p.seed, 11) < 0.5 ? 1 : 0, nz = 1 - nx, len = nx ? p.d : p.w, H = Math.min(16, 6 + (p.y0 + p.h) * 0.06);
        for (const s of [1, -1]) {
          const [x, z, yaw] = side(p, nx * s, nz * s, 0.45), h = s > 0 ? H : H * 0.55;
          put(mat4(x, top, z, yaw, len * 0.82, h, 0.35), steel);
          for (const e of [-1, 1]) put(mat4(x + nz * e * len * 0.41, top, z + nx * e * len * 0.41, yaw, 0.35, h + 0.8, 0.6), steel, WARM, 0.1);
        }
      }
    }
  }
  if (!M.length) return;
  const g = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  g.setAttribute('aGl', new THREE.InstancedBufferAttribute(new Float32Array(G), 4));
  addChunked(group, 'district-roofline', g, finMaterial(), M, C, 'both');
}
