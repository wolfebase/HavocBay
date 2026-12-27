import * as THREE from 'three';
import { mats } from '../render/Mats';
import { rng, type Rng } from './Layout';
import type { Plan } from './BlockPlan';
import { STYLE } from './Facade';
import { DSTYLE } from './DistrictStyle';
import { SHOP_ART, foldedAwning } from './ShopArt';
import { hook, baseHook, addChunked, chunked, mergeGeos, tint, mat4, canvasTex } from './Materials';

/** Original fictional names only. */
export const SIGN_NAMES = [
  'LUCKY ORBIT', 'VELVET COMET', 'CORAL CROWN', 'NIGHT ORCHID', 'PINK PELICAN', 'ZEPHYR CLUB', 'JADE TIGER', 'DIAMOND DUNE',
  'ROYAL WAVE', 'GOLDEN GULL', 'THE LOOP', 'BAYLIGHT', 'HIGH TIDE', 'MOON MOTEL', 'CASINO', 'LIVE MUSIC',
  'OPEN 24H', 'COCKTAILS', 'KARAOKE', 'NOODLE BAR', 'PAWN', 'LIQUOR', 'TATTOO', 'DINER',
  'HOTEL AURELIA', 'HOTEL CASSIA', 'THE ALCOVE', 'SEA BREEZE', 'VACANCY', 'BAR', 'PIZZA', 'ARCADE',
];
const NEON_COLS = [0xff2a8a, 0x2af0ff, 0xb44dff, 0xffd23a, 0x3aff7a, 0xff5a2a, 0xff7ad8, 0x6ab0ff];
const PASTEL_COLS = [0xff8ac8, 0x8af0e8, 0xb8ffd0, 0xffd8a0, 0xc8b0ff];

/** 4 x 8 atlas of names: white neon tubes with a soft halo on black (red channel = tube, green = halo). */
function nameAtlas(): THREE.CanvasTexture {
  const W = 512, H = 128;
  return canvasTex(W * 4, H * 8, (g) => {
    g.fillStyle = '#000'; g.fillRect(0, 0, W * 4, H * 8);
    SIGN_NAMES.forEach((name, i) => {
      const x = (i % 4) * W, y = Math.floor(i / 4) * H;
      g.save(); g.beginPath(); g.rect(x, y, W, H); g.clip();
      g.textAlign = 'center'; g.textBaseline = 'middle';
      let size = 96; g.font = `bold ${size}px "Arial Rounded MT Bold", "Trebuchet MS", Arial, sans-serif`;
      while (g.measureText(name).width > W * 0.88 && size > 30) { size -= 4; g.font = `bold ${size}px "Arial Rounded MT Bold", "Trebuchet MS", Arial, sans-serif`; }
      // halo in green
      g.shadowColor = 'rgb(0,255,0)'; g.shadowBlur = 22; g.strokeStyle = 'rgb(0,200,0)'; g.lineWidth = 10;
      g.strokeText(name, x + W / 2, y + H / 2 + 4);
      // tube in red (+ keeps halo)
      g.shadowBlur = 0; g.strokeStyle = 'rgb(255,255,0)'; g.lineWidth = 5;
      g.strokeText(name, x + W / 2, y + H / 2 + 4);
      // frame tube
      g.strokeStyle = 'rgb(255,160,0)'; g.lineWidth = 4;
      g.strokeRect(x + 8, y + 8, W - 16, H - 16);
      g.restore();
    });
  }, false);
}

const SIGN_GLSL = /* glsl */ `
uniform sampler2D tNames; varying vec3 vSg; varying vec2 vSuv;
`;

/** Neon sign material: dark backing panel + glowing tubes from the atlas; modes 0 steady, 1 flicker, 2 chase, 3 pulse. */
function neonMaterial(atlas: THREE.Texture): THREE.MeshStandardMaterial {
  const mat = mats.unique({ color: 0xffffff, roughness: 0.5, metalness: 0.3 });
  return hook(mat, 'neon-v1', baseHook, (s) => {
    s.uniforms.tNames = { value: atlas };
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aSg; varying vec3 vSg; varying vec2 vSuv;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSg = aSg; vSuv = uv;');
    s.fragmentShader = s.fragmentShader
      .replace('void main() {', `${SIGN_GLSL}\nvoid main() {`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 hbNeon = diffuseColor.rgb;
        vec2 auv = (vSuv + vec2(mod(vSg.x, 4.0), 7.0 - floor(vSg.x / 4.0))) / vec2(4.0, 8.0);
        vec3 tx = texture2D(tNames, auv).rgb;
        diffuseColor.rgb = mix(vec3(0.03, 0.03, 0.04), hbNeon * 0.5, tx.r);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float mode = vSg.y, seed = vSg.z, on = 1.0;
          if (mode < 0.5) on = 1.0;
          else if (mode < 1.5) on = step(0.12, hbH1(vec2(floor(uTime * 9.0), seed))) * (0.85 + 0.15 * sin(uTime * 60.0 + seed));
          else if (mode < 2.5) on = step(vSuv.x, fract(uTime * 0.35 + seed)) + step(0.85, fract(uTime * 0.35 + seed));
          else on = 0.55 + 0.45 * sin(uTime * 2.2 + seed * 6.0);
          float lit = 0.18 + 0.82 * uNight;
          totalEmissiveRadiance += hbNeon * (tx.r * 3.2 + tx.g * 0.5) * clamp(on, 0.0, 1.0) * lit;
        }`);
  });
}

/** Marquee chase-light strip: bulbs every 0.45 m running along local X. */
function marqueeMaterial(): THREE.MeshStandardMaterial {
  return hook(mats.unique({ color: 0x8a6a30, roughness: 0.4, metalness: 0.7 }), 'marquee-v1', baseHook, (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aLen; varying vec2 vMq;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMq = vec2(uv.x * aLen, uv.y);');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vMq;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float u = vMq.x / 0.45; vec2 c = vec2(fract(u) - 0.5, fract(vMq.y * 2.0) - 0.5);
          float bulb = smoothstep(0.32, 0.18, length(c * vec2(1.0, 1.0)));
          float idx = floor(u) + floor(vMq.y * 2.0) * 2.0;
          float chase = step(0.66, fract(idx / 3.0 - uTime * 2.5));
          totalEmissiveRadiance += vec3(1.0, 0.82, 0.45) * bulb * (0.25 + chase * 2.4) * (0.3 + 0.7 * uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.9, 0.7), bulb);
        }`);
  });
}

/** One chunk of neon-sign instances: per-instance aSg (cell, mode, seed) plus world x/z, for the 1 Hz flicker pass. */
interface SignFlickerEntry {
  attr: THREE.InstancedBufferAttribute;
  data: Float32Array;
  orig: Float32Array;
  frozen: Uint8Array;
  xs: Float32Array;
  zs: Float32Array;
  animated: number;
}

const FREEZE_M = 250, RESUME_M = 200, NEAR_M = 60;
const FREEZE_D2 = FREEZE_M * FREEZE_M, RESUME_D2 = RESUME_M * RESUME_M, NEAR_D2 = NEAR_M * NEAR_M;

/**
 * 1 Hz flicker pass over the neon tubes built by buildSigns(): freeze a tube to steady
 * (aSg mode 0) beyond 250 m from the camera, resume its built mode inside 200 m.
 * Nothing within 60 m of the camera or the player's ride is ever frozen, and frozen
 * signs stay visible - steady, never hidden - so no visibility or matrix write is
 * ever needed here. Attribute writes happen only when a mode actually changes.
 */
export class SignFlickerPass {
  private acc = 0;
  private frozenCount = 0;
  private animatedCount = 0;
  private cx = 0;
  private cz = 0;
  private radius = 0;

  constructor(private entries: SignFlickerEntry[]) {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const e of entries) {
      this.animatedCount += e.animated;
      for (let i = 0; i < e.xs.length; i++) {
        if (e.xs[i] < minX) minX = e.xs[i];
        if (e.xs[i] > maxX) maxX = e.xs[i];
        if (e.zs[i] < minZ) minZ = e.zs[i];
        if (e.zs[i] > maxZ) maxZ = e.zs[i];
      }
    }
    if (this.animatedCount) {
      this.cx = (minX + maxX) / 2;
      this.cz = (minZ + maxZ) / 2;
      this.radius = Math.max(maxX - minX, maxZ - minZ) / 2 + 1;
    }
  }

  private protectedNear(x: number, z: number, cam: { x: number; z: number }, ride: { x: number; z: number } | null): boolean {
    const dx = x - cam.x, dz = z - cam.z;
    if (dx * dx + dz * dz <= NEAR_D2) return true;
    if (!ride) return false;
    const rx = x - ride.x, rz = z - ride.z;
    return rx * rx + rz * rz <= NEAR_D2;
  }

  update(dt: number, cam: { x: number; z: number } | null, ride: { x: number; z: number } | null) {
    this.acc += dt;
    if (this.acc < 1 || !cam) return; // 1 Hz only
    this.acc = 0;
    const dcx = cam.x - this.cx, dcz = cam.z - this.cz;
    if (this.animatedCount && this.frozenCount === this.animatedCount && dcx * dcx + dcz * dcz > (this.radius + FREEZE_M) ** 2) return; // far and already steady: first-line return
    for (const e of this.entries) {
      let dirty = false;
      for (let i = 0; i < e.frozen.length; i++) {
        const dx = e.xs[i] - cam.x, dz = e.zs[i] - cam.z;
        const d2 = dx * dx + dz * dz;
        if (e.frozen[i]) {
          if (d2 <= RESUME_D2 || this.protectedNear(e.xs[i], e.zs[i], cam, ride)) {
            e.frozen[i] = 0;
            this.frozenCount--;
            if (e.data[i * 3 + 1] !== e.orig[i * 3 + 1]) { e.data[i * 3 + 1] = e.orig[i * 3 + 1]; dirty = true; }
          }
        } else if (e.orig[i * 3 + 1] > 0.5 && d2 > FREEZE_D2 && !this.protectedNear(e.xs[i], e.zs[i], cam, ride)) {
          e.frozen[i] = 1;
          this.frozenCount++;
          if (e.data[i * 3 + 1] !== 0) { e.data[i * 3 + 1] = 0; dirty = true; }
        }
      }
      if (dirty) e.attr.needsUpdate = true;
    }
  }
}

/** Drive a SignFlickerPass from the render loop, reading the live camera / ride (window.game, as Carpark does). */
function startSignFlickerTick(pass: SignFlickerPass) {
  let prevMs = 0;
  const tick = () => {
    requestAnimationFrame(tick);
    const now = performance.now();
    const dt = prevMs ? Math.min(0.1, (now - prevMs) / 1000) : 0;
    prevMs = now;
    const g: any = (window as any).game;
    if (!g?.gfx?.camera) return;
    const ride = g.player?.vehicle ?? g.flying ?? null;
    const rp = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
    pass.update(dt, g.gfx.camera.position, rp ?? null);
  };
  requestAnimationFrame(tick);
}

/** Awning: sloped canopy (1 x 1 footprint, projecting along -Z from the wall at z=0) + front valance. */
function awningGeo(): THREE.BufferGeometry {
  const pos = [
    -0.5, 0, 0, 0.5, 0, 0, 0.5, -0.45, -1, -0.5, 0, 0, 0.5, -0.45, -1, -0.5, -0.45, -1,
    -0.5, -0.45, -1, 0.5, -0.45, -1, 0.5, -0.75, -1, -0.5, -0.45, -1, 0.5, -0.75, -1, -0.5, -0.75, -1,
  ];
  const uv = [0, 1, 1, 1, 1, 0.3, 0, 1, 1, 0.3, 0, 0.3, 0, 0.3, 1, 0.3, 1, 0, 0, 0.3, 1, 0, 0, 0];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

export function buildSigns(group: THREE.Group, R: Rng, plan: Plan) {
  const atlas = nameAtlas();
  const signM: THREE.Matrix4[] = [], signC: THREE.Color[] = [], signA: number[] = [];
  const mqM: THREE.Matrix4[] = [], mqL: number[] = [];
  const awM: THREE.Matrix4[] = [], awC: THREE.Color[] = [];
  const pickCol = (arr: number[]) => new THREE.Color(arr[Math.floor(R() * arr.length)]);
  const R2 = rng(0x5165); // street-level additions (keeps the main sequence unchanged)
  const sign = (x: number, y: number, z: number, yaw: number, w: number, h: number, cell: number, col: THREE.Color, roll = 0, rr: Rng = R) => {
    const r = rr(), mode = r < 0.55 ? 0 : r < 0.72 ? 1 : r < 0.88 ? 2 : 3, seed = rr() * 10;
    // blade signs (roll != 0) get a second face pointing the other way
    const faces = roll ? [0, Math.PI] : [0];
    for (const f of faces) {
      const off = roll ? 0.1 : 0, Y = yaw + f;
      signM.push(mat4(x + Math.sin(Y) * off, y, z + Math.cos(Y) * off, Y, w, h, 1, 0, f ? -roll : roll)); signC.push(col);
      signA.push(cell, mode, seed);
    }
  };
  for (const f of plan.frontages) {
    const part = plan.parts[f.part];
    const yaw = Math.atan2(f.nx, f.nz); // local +Z = outward
    const tx = -f.nz, tz = f.nx; // along the facade
    const out = (d: number) => [f.x + f.nx * d, f.z + f.nz * d];
    if (f.dk === 'neon') {
      const casino = part.style === STYLE.CASINO;
      // big wall sign above the storefront / casino entrance
      if (R() < 0.8) {
        const w = Math.min(f.len * 0.75, casino ? 22 : 12), h = w / 4;
        const y = Math.min(part.h - h / 2 - 0.5, (casino ? 7 : 6) + h / 2);
        const [x, z] = out(0.12);
        sign(x, part.y0 + y, z, yaw, w, h, Math.floor(R() * 16), pickCol(NEON_COLS));
      }
      // vertical blade sign near a corner
      if (part.h > 12 && R() < 0.6) {
        const bh = Math.min(part.h * 0.6, 14), bw = bh / 4;
        const t = (f.len / 2 - 2.5) * (R() < 0.5 ? 1 : -1);
        const [x, z] = out(1.3);
        sign(x + tx * t, part.y0 + 5 + bh / 2, z + tz * t, yaw + Math.PI / 2, bh, bw, Math.floor(R() * 32), pickCol(NEON_COLS), Math.PI / 2);
      }
      if (casino) {
        const [x, z] = out(0.4);
        mqM.push(mat4(x, part.y0 + 4.9, z, yaw, f.len - 2, 1, 1)); mqL.push(f.len - 2);
        mqM.push(mat4(x, part.y0 + part.h - 1.2, z, yaw, f.len - 2, 1, 1)); mqL.push(f.len - 2);
      }
    } else if (f.dk === 'beach' && part.style === STYLE.DECO && part.h > 12 && R() < 0.55) {
      // art-deco hotel: tall vertical pastel name sign
      const bh = Math.min(part.h * 0.55, 16), bw = bh / 4.5;
      const t = (f.len / 2 - 1.5) * (R() < 0.5 ? 1 : -1);
      const [x, z] = out(0.9);
      sign(x + tx * t, part.y0 + part.h - bh / 2 - 1.5, z + tz * t, yaw + Math.PI / 2, bh, bw, 24 + Math.floor(R() * 4), pickCol(PASTEL_COLS), Math.PI / 2);
    } else if ((f.dk === 'midtown' || f.dk === 'docks') && R() < 0.18 && part.h > 8) {
      const [x, z] = out(1.0);
      const t = (f.len / 2 - 2) * (R() < 0.5 ? 1 : -1);
      sign(x + tx * t, part.y0 + 5.5, z + tz * t, yaw + Math.PI / 2, 5, 1.25, 16 + Math.floor(R() * 16), pickCol(NEON_COLS), Math.PI / 2);
    }
    // awnings over shop bays
    if (part.shop && (f.dk === 'midtown' || f.dk === 'beach' || f.dk === 'neon')) {
      const nb = Math.max(1, Math.floor(f.len / 5)), bw = f.len / nb;
      const col = pickCol(DSTYLE[f.dk].awnings), adep = DSTYLE[f.dk].awningDepth; // district palette + depth (DistrictStyle.ts)
      for (let b = 0; b < nb; b++) {
        if (R() > 0.45) continue;
        const t = -f.len / 2 + bw * (b + 0.5);
        awM.push(mat4(f.x + tx * t + f.nx * 0.05, part.y0 + 3.55, f.z + tz * t + f.nz * 0.05, yaw + Math.PI, bw - 0.8, f.dk === 'neon' ? 0.8 : 1, adep));
        awC.push(col);
      }
    }
    // downtown: darker canvas awnings over some bays + small double-sided blade signs at the piers
    if (part.shop && f.dk === 'downtown' && !part.round) {
      const nb = Math.max(1, Math.floor(f.len / 5 + 0.02)), bw = f.len / nb;
      const col = new THREE.Color([0x1c1d20, 0x1f2d4a, 0x5a1a22, 0x1f4a32, 0x6a6a66, 0x8a2a1a][Math.floor(R2() * 6)]);
      const p = R2() < 0.45 ? 0.6 : 0;
      for (let b = 0; b < nb; b++) {
        if (R2() > p) continue;
        const t = -f.len / 2 + bw * (b + 0.5);
        awM.push(mat4(f.x + tx * t + f.nx * 0.05, part.y0 + 3.55, f.z + tz * t + f.nz * 0.05, yaw + Math.PI, bw - 0.9, 1, 1.4));
        awC.push(col);
      }
    }
    if (part.shop && !part.round && (f.dk === 'downtown' || f.dk === 'midtown' || f.dk === 'beach') && R2() < 0.45) {
      const nb = Math.max(1, Math.floor(f.len / 5 + 0.02)), bw = f.len / nb;
      const i = 1 + Math.floor(R2() * Math.max(1, nb - 1)), t = Math.min(f.len / 2 - 0.3, -f.len / 2 + i * bw);
      const [x, z] = out(0.95);
      sign(x + tx * t, part.y0 + 4.1, z + tz * t, yaw + Math.PI / 2, 0.95, 0.55, 16 + Math.floor(R2() * 16), new THREE.Color(NEON_COLS.concat(PASTEL_COLS)[Math.floor(R2() * 13)]), 1e-4, R2);
    }
  }
  const plane = new THREE.PlaneGeometry(1, 1);
  if (signM.length) {
    const g = plane.clone();
    g.setAttribute('aSg', new THREE.InstancedBufferAttribute(new Float32Array(signA), 3));
    const signs = chunked('neon-signs', g, neonMaterial(atlas), signM, signC, 'none');
    group.add(signs.group);
    // Cache per-chunk positions + built modes for the 1 Hz flicker pass (no per-frame work).
    const flicker: SignFlickerEntry[] = [];
    const _m = new THREE.Matrix4();
    for (const mesh of signs.meshes) {
      const attr = mesh.geometry.getAttribute('aSg') as THREE.InstancedBufferAttribute | undefined;
      if (!attr || attr.itemSize !== 3) continue;
      const n = mesh.count, xs = new Float32Array(n), zs = new Float32Array(n);
      let animated = 0;
      for (let i = 0; i < n; i++) {
        mesh.getMatrixAt(i, _m);
        xs[i] = _m.elements[12]; zs[i] = _m.elements[14];
        if ((attr.array as Float32Array)[i * 3 + 1] > 0.5) animated++;
      }
      flicker.push({
        attr, data: attr.array as Float32Array,
        orig: new Float32Array((attr.array as Float32Array).subarray(0, n * 3)),
        frozen: new Uint8Array(n), xs, zs, animated,
      });
    }
    if (flicker.length) {
      const pass = new SignFlickerPass(flicker);
      group.userData.signFlicker = pass;
      startSignFlickerTick(pass);
    }
  }
  if (mqM.length) {
    const g = new THREE.PlaneGeometry(1, 0.9);
    g.setAttribute('aLen', new THREE.InstancedBufferAttribute(new Float32Array(mqL), 1));
    addChunked(group, 'marquees', g, marqueeMaterial(), mqM, undefined, 'none');
  }
  // Standing parts (sign backs + awnings) merge into ONE mesh on ONE shared
  // vertex-colour material: backs tinted dark, awnings tinted per bay with the
  // cream stripe baked into the vertex colours (patchy, as the old shader).
  const standing: THREE.BufferGeometry[] = [];
  if (signM.length) {
    const back = new THREE.BoxGeometry(1.04, 1.08, 0.18); back.translate(0, 0, -0.1);
    for (const m of signM) {
      const g = back.clone();
      g.applyMatrix4(m);
      standing.push(tint(g, 0x15161a));
    }
    back.dispose();
  }
  if (awM.length) {
    const base = SHOP_ART ? foldedAwning() : awningGeo();
    for (let i = 0; i < awM.length; i++) {
      const g = base.clone();
      g.applyMatrix4(awM[i]);
      const col = new THREE.Color(awC[i]);
      const n = g.attributes.position.count;
      const arr = new Float32Array(n * 3);
      const uv = g.attributes.uv;
      for (let v = 0; v < n; v++) {
        const stripe = uv && Math.abs(uv.getX(v) * 7 % 1) >= 0.5 &&
          Math.abs(Math.sin(g.attributes.position.getX(v) * 12.9898 + g.attributes.position.getZ(v) * 78.233) * 43758.5453 % 1) >= 0.5;
        const k = stripe ? 0.55 : 1;
        arr[v * 3] = col.r * k + (stripe ? 0.95 * 0.45 : 0);
        arr[v * 3 + 1] = col.g * k + (stripe ? 0.93 * 0.45 : 0);
        arr[v * 3 + 2] = col.b * k + (stripe ? 0.88 * 0.45 : 0);
      }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      standing.push(g);
    }
    base.dispose();
  }
  if (standing.length) {
    const merged = mergeGeos(standing, true);
    standing.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }));
      mesh.name = 'sign-standing';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
    }
  }
}
