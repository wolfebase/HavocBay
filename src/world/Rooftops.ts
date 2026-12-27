import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { rng, type Rng } from './Layout';
import type { Part } from './BlockPlan';
import { STYLE } from './Facade';
import { hook, baseHook, weatherHook, instanced, addChunked, mat4, mergeGeos, tint, xf, canvasTex } from './Materials';
import { mats } from '../render/Mats';

const ADS: [string, string, string, string][] = [
  ['FIZZBOLT', 'TASTE THE STATIC', '#1a8cff', '#ffe23a'],
  ['HAVOC BAY FM', '101.3  ALL NIGHT', '#2a1040', '#ff3aa8'],
  ['SUNKISS SPF 90', 'BURN LESS. BAY MORE.', '#ffb03a', '#ffffff'],
  ['BAYSIDE AUTO', '0% DOWN  NO QUESTIONS', '#c81e28', '#ffffff'],
  ['LUCKY ORBIT', 'CASINO & RESORT', '#120a20', '#ffd23a'],
  ['DR. GRIN', 'SMILES FROM $99', '#36c2b4', '#ffffff'],
  ['GRAVITY', 'ENERGY  ZERO SUGAR', '#0a0a0a', '#7aff3a'],
  ['VOTE NO ON 9', 'KEEP THE PIER FREE', '#f2f2ea', '#1a3a8a'],
  ['PELICAN COLA', 'ICE COLD SINCE 1952', '#e8e0c8', '#c8102e'],
  ['QUIKLOAN', 'CASH TODAY. WORRY LATER.', '#ffd400', '#111111'],
  ['MAMA ROSA\'S', 'PIZZA  OPEN TIL 4AM', '#1e6b30', '#fff4d6'],
  ['TIDEWATER BANK', 'WE NEVER SINK', '#0b2a4a', '#9fd3ff'],
  ['SKYLARK AIR', 'ISLA FORTUNA  2 HRS', '#ffffff', '#ff5a1f'],
  ['NITRO WASH', 'CAR WASH  $5', '#0a1a3a', '#3affd8'],
  ['GOLDEN SANDS', 'CONDOS FROM $1.2M', '#2b1c10', '#e8b04a'],
  ['BRIGHTSIDE', 'INJURY LAWYERS  CALL NOW', '#3a0a5a', '#ffe23a'],
];

function adAtlas(): THREE.CanvasTexture {
  const W = 512, H = 192;
  return canvasTex(W * 4, H * 4, (g) => {
    ADS.forEach(([a, b, bg, fg], i) => {
      const x = (i % 4) * W, y = Math.floor(i / 4) * H;
      g.fillStyle = bg; g.fillRect(x, y, W, H);
      g.fillStyle = fg; g.globalAlpha = 0.18; g.beginPath(); g.arc(x + W * 0.85, y + H * 0.5, 120, 0, 7); g.fill(); g.globalAlpha = 1;
      g.textAlign = 'left'; g.textBaseline = 'alphabetic';
      g.font = 'bold 74px Impact, "Arial Black", Arial, sans-serif'; g.fillText(a, x + 26, y + 104, W - 52);
      g.font = 'bold 30px Arial, sans-serif'; g.fillText(b, x + 30, y + 152, W - 60);
    });
  });
}

function helipadTex(): THREE.CanvasTexture {
  return canvasTex(256, 256, (g) => {
    g.fillStyle = '#3a3d40'; g.fillRect(0, 0, 256, 256);
    g.strokeStyle = '#e8e8e0'; g.lineWidth = 10; g.beginPath(); g.arc(128, 128, 104, 0, 7); g.stroke();
    g.fillStyle = '#e8e8e0'; g.fillRect(84, 70, 22, 116); g.fillRect(150, 70, 22, 116); g.fillRect(84, 118, 88, 20);
    g.strokeStyle = '#e8c020'; g.lineWidth = 6; g.strokeRect(6, 6, 244, 244);
  });
}

export function buildRooftops(group: THREE.Group, world: RAPIER.World, R: Rng, parts: Part[]) {
  const boxM: THREE.Matrix4[] = [], boxC: THREE.Color[] = [];
  const tankM: THREE.Matrix4[] = [], antM: THREE.Matrix4[] = [], beaconM: THREE.Matrix4[] = [], beaconPh: number[] = [];
  const padM: THREE.Matrix4[] = [], bbM: THREE.Matrix4[] = [], bbA: number[] = [], bbFrameM: THREE.Matrix4[] = [];
  const c = new THREE.Color(), R2 = rng(0xb11b);
  for (const p of parts) {
    if (!p.top || p.roof || p.style === STYLE.HOUSE) continue;
    const roofY = p.y0 + p.h - Math.min(0.95, 0.3 * p.h);
    const top = p.y0 + p.h;
    const iw = p.w / 2 - 1.6, id = p.d / 2 - 1.6;
    if (iw < 1 || id < 1) continue;
    const rx = () => p.x + (R() * 2 - 1) * iw * (p.round ? 0.6 : 1), rz = () => p.z + (R() * 2 - 1) * id * (p.round ? 0.6 : 1);
    const tall = top > 90;
    // helipad on the tallest flat towers
    let pad = false;
    if (top > 105 && !p.round && p.w > 22 && p.d > 22 && R() < 0.5) {
      pad = true;
      padM.push(mat4(p.x, top + 0.35, p.z, 0, Math.min(p.w, p.d) - 3, 1, Math.min(p.w, p.d) - 3));
      world.createCollider(RAPIER.ColliderDesc.cuboid(p.w / 2 - 1, 0.2, p.d / 2 - 1).setTranslation(p.x, top + 0.15, p.z));
      for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { beaconM.push(mat4(p.x + sx * (p.w / 2 - 2), top + 0.6, p.z + sz * (p.d / 2 - 2), 0, 0.5)); beaconPh.push(-1); }
    }
    if (!pad) {
      // AC units / vents / stair hut
      const n = Math.min(9, 1 + Math.floor((p.w * p.d) / 160));
      for (let i = 0; i < n; i++) {
        const w = 1.2 + R() * 2.2, d = 1.2 + R() * 1.8, h = 0.8 + R() * 1.4;
        c.setHSL(0.58, 0.04, 0.45 + R() * 0.25);
        boxM.push(mat4(rx(), roofY, rz(), Math.round(R()) * Math.PI / 2, w, h, d)); boxC.push(c.clone());
      }
      if (R() < 0.7) { c.setHSL(0.08, 0.05, 0.5); boxM.push(mat4(rx(), roofY, rz(), 0, 3, 3, 4)); boxC.push(c.clone()); }
      // timber water tanks on brick / older roofs
      if ((p.style === STYLE.BRICK || p.style === STYLE.OFFICE) && top < 50 && R() < 0.55) tankM.push(mat4(rx(), roofY, rz(), R() * 6, 0.9 + R() * 0.3));
    }
    // antennas + aviation lights on towers
    if (tall && !pad) {
      const ah = 8 + R() * 18;
      const ax = p.x + (R() - 0.5) * p.w * 0.3, az = p.z + (R() - 0.5) * p.d * 0.3;
      antM.push(mat4(ax, roofY, az, 0, 1, ah, 1));
      beaconM.push(mat4(ax, roofY + ah, az, 0, 0.7)); beaconPh.push(R());
      if (R() < 0.5) { antM.push(mat4(ax + 3, roofY, az + 2, 0, 0.6, ah * 0.6, 0.6)); }
    } else if (top > 60) {
      for (const [sx, sz] of [[-1, -1], [1, 1]]) { beaconM.push(mat4(p.x + sx * (p.w / 2 - 0.4), top + 0.3, p.z + sz * (p.d / 2 - 0.4), 0, 0.45)); beaconPh.push(R()); }
    }
    // billboards on low/mid roofs in commercial districts
    if (!tall && !pad && (p.dk === 'midtown' || p.dk === 'neon' || p.dk === 'docks') && top < 40 && p.w > 10 && R() < 0.3) {
      const alongX = R() < 0.5;
      const yaw = alongX ? (R() < 0.5 ? 0 : Math.PI) : (R() < 0.5 ? Math.PI / 2 : -Math.PI / 2);
      const bw = Math.min(alongX ? p.w : p.d, 14), bh = bw * 0.375;
      bbM.push(mat4(p.x, top + 2.5 + bh / 2, p.z, yaw, bw, bh, 1)); bbA.push(Math.floor(R() * ADS.length));
      bbFrameM.push(mat4(p.x, top, p.z, yaw, bw, bh, 1));
    } else if (!tall && !pad && (p.dk === 'downtown' || p.dk === 'beach') && top < 32 && p.w > 10 && p.d > 10 && R2() < 0.22) {
      // extra low-roof billboards (own RNG: the main sequence above is unchanged)
      const alongX = R2() < 0.5;
      const yaw = alongX ? (R2() < 0.5 ? 0 : Math.PI) : (R2() < 0.5 ? Math.PI / 2 : -Math.PI / 2);
      const bw = Math.min(alongX ? p.w : p.d, 12), bh = bw * 0.375;
      bbM.push(mat4(p.x, top + 2.5 + bh / 2, p.z, yaw, bw, bh, 1)); bbA.push(Math.floor(R2() * ADS.length));
      bbFrameM.push(mat4(p.x, top, p.z, yaw, bw, bh, 1));
    }
  }
  // meshes
  const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
  addChunked(group, 'roof-boxes', box, hook(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.5 }), 'roof-box-w1', baseHook, weatherHook({ amt: 0.18, streak: 0.16, contact: 0.3, contactH: 0.2, local: true })), boxM, boxC, 'both');
  const tank = mergeGeos([
    tint(xf(new THREE.CylinderGeometry(1.6, 1.6, 3.2, 14), 0, 3.6, 0), 0x6a4a32), tint(xf(new THREE.ConeGeometry(1.75, 1.2, 14), 0, 5.8, 0), 0x3a3a3a),
    ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => tint(xf(new THREE.CylinderGeometry(0.08, 0.08, 2.0, 5), x * 1.1, 1.0, z * 1.1), 0x2a2a2a)),
    tint(xf(new THREE.CylinderGeometry(1.7, 1.7, 0.12, 14), 0, 2.0, 0), 0x2a2a2a),
  ], true);
  addChunked(group, 'roof-tanks', tank, hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }), 'roof-tank-w1', baseHook, weatherHook({ amt: 0.22, streak: 0.2, contact: 0.3, contactH: 0.4, local: true })), tankM);
  const ant = mergeGeos([xf(new THREE.CylinderGeometry(0.06, 0.14, 1, 5), 0, 0.5, 0), xf(new THREE.BoxGeometry(0.9, 0.02, 0.06), 0, 0.7, 0), xf(new THREE.BoxGeometry(0.6, 0.02, 0.06), 0, 0.85, 0)]);
  addChunked(group, 'roof-antennas', ant, mats.std({ color: 0x8a8d90, roughness: 0.4, metalness: 0.8 }), antM, undefined, 'none');
  addBeacons(group, 'aviation-lights', beaconM, beaconPh);
  const padGeo = new THREE.PlaneGeometry(1, 1); padGeo.rotateX(-Math.PI / 2);
  if (padM.length) group.add(instanced(padGeo, mats.std({ map: helipadTex(), roughness: 0.8 }), padM, undefined, 'receive', 'helipads'));
  if (bbM.length) {
    const face = new THREE.PlaneGeometry(1, 1);
    face.setAttribute('aAd', new THREE.InstancedBufferAttribute(new Float32Array(bbA), 1));
    const fm = hook(new THREE.MeshStandardMaterial({ map: adAtlas(), roughness: 0.6 }), 'billboard-v2', baseHook, (s) => {
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aAd;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv = (uv + vec2(mod(aAd, 4.0), 3.0 - floor(aAd / 4.0))) / vec2(4.0, 4.0);');
      s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.75 * uNight;');
    });
    addChunked(group, 'billboard-faces', face, fm, bbM, undefined, 'none');
    const back = new THREE.BoxGeometry(1.03, 1.06, 0.12); back.translate(0, 0, -0.08);
    const fmat = mats.std({ color: 0x2a2c30, roughness: 0.6, metalness: 0.6 });
    addChunked(group, 'billboard-backs', back, fmat, bbM, undefined, 'cast');
    const legs: THREE.Matrix4[] = [];
    for (const m of bbFrameM) {
      const pos = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3(); m.decompose(pos, q, sc);
      const tx = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
      for (const o of [-0.3, 0.3]) legs.push(new THREE.Matrix4().compose(pos.clone().addScaledVector(tx, o * sc.x).add(new THREE.Vector3(0, 0, 0)), q, new THREE.Vector3(0.25, 2.6, 0.25)));
    }
    addChunked(group, 'billboard-legs', box, fmat, legs, undefined, 'none');
  }
}

/** Blinking red aviation lights (phase in [0,1)); phase < 0 = steady green helipad perimeter light. */
export function addBeacons(group: THREE.Group, name: string, beaconM: THREE.Matrix4[], beaconPh: number[]) {
  if (!beaconM.length) return;
  const bgeo = new THREE.SphereGeometry(0.35, 8, 6);
  bgeo.setAttribute('aPh', new THREE.InstancedBufferAttribute(new Float32Array(beaconPh), 1));
  const bmat = hook(new THREE.MeshStandardMaterial({ color: 0x401010, roughness: 0.4 }), 'beacon-v1', baseHook, (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aPh; varying float vPh;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvPh = aPh;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vPh;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float blink = vPh < 0.0 ? 0.8 : step(0.82, fract(uTime * 0.75 + vPh));
        vec3 bc = vPh < 0.0 ? vec3(0.3, 1.0, 0.4) : vec3(1.0, 0.05, 0.03);
        totalEmissiveRadiance += bc * blink * (0.8 + 3.2 * uNight);`);
  });
  addChunked(group, name, bgeo, bmat, beaconM, undefined, 'none');
}
