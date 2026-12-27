/**
 * Club Marea interior: the beach-club pavilion enclosed (charcoal walls on three sides, glass + sliding door to the beach
 * terrace on +x, entrance on the land side -x). Inside: animated LED dance floor, DJ booth on a riser with decks, mixer,
 * speaker stacks and an LED wall, truss with six sweeping coloured beams (one instanced draw) whose floor pools move with
 * them (room lamp uniforms), mirror ball, backlit bar with bottles + stools, velvet lounge. Dark fill; ticks only when drawn.
 */
import * as THREE from 'three';
import { Room, glassMaterial, doorMaterial, pane, glowPanel } from './Interiors';
import { hook, baseHook } from './Materials';
import type { Kit } from './RuralKit';
import type { RuralCtx } from './RuralWorld';

const CHAR = 0x1e2026, VELVET = 0x4a1a5a;

function danceFloor(x0: number, z0: number, n: number, s: number, y: number): THREE.Mesh {
  const p: number[] = [], t: number[] = [], nn: number[] = [], idx: number[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const b = p.length / 3, ax = x0 + i * s + 0.03, az = z0 + j * s + 0.03, w = s - 0.06;
    p.push(ax, y, az, ax + w, y, az, ax + w, y, az + w, ax, y, az + w);
    for (let q = 0; q < 4; q++) { t.push(i, j); nn.push(0, 1, 0); }
    idx.push(b, b + 2, b + 1, b, b + 3, b + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nn, 3));
  g.setAttribute('aTile', new THREE.Float32BufferAttribute(t, 2)); g.setIndex(idx); g.computeBoundingSphere();
  const m = hook(new THREE.MeshStandardMaterial({ color: 0x101014, roughness: 0.18, metalness: 0.2 }), 'club-floor-v1', baseHook, (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 aTile; varying vec2 vTile;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvTile = aTile;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vTile;').replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      { float h = hbH1(vTile + 0.37); float st = floor(uTime * 2.1 + h * 3.0); float k2 = hbH1(vTile * 1.31 + st * 0.173);
        vec3 col = k2 < 0.33 ? vec3(1.0, 0.18, 0.62) : (k2 < 0.66 ? vec3(0.15, 0.8, 1.0) : vec3(0.62, 0.28, 1.0));
        float wave = 0.5 + 0.5 * sin(uTime * 3.2 - length(vTile - ${((n - 1) / 2).toFixed(1)}) * 1.4);
        totalEmissiveRadiance += col * (0.12 + 1.5 * wave * step(0.3, k2)); }`);
  });
  const mesh = new THREE.Mesh(g, m); mesh.name = 'club-dancefloor'; mesh.receiveShadow = false; return mesh;
}

/** Pavilion centre (x, z), deck top dy, size W (x) x D (z). Exterior walls go into the island Kit (always drawn). */
export function clubInterior(c: RuralCtx, kk: Kit, x: number, z: number, dy: number, W: number, D: number, ground: number) {
  const r = new Room('Club Marea', c.world, c.group, 0xd070ff), k = r.kit, a = r.atlas;
  r.fill = 0.07;
  const XW = W / 2 - 0.4, ZW = D / 2 - 0.7, H = 4.2, top = dy + H - 0.05;
  // exterior shell: charcoal walls (-z, +z, -x with door), glass beach front (+x) with mullions, entry steps both doors
  for (const s of [-1, 1]) kk.box('wall', x, dy, z + s * ZW, 2 * XW + 0.2, H, 0.2, CHAR, 0, false);
  for (const s of [-1, 1]) kk.box('wall', x - XW, dy, z + s * (0.8 + (ZW - 0.8) / 2), 0.2, H, ZW - 0.8, CHAR, 0, false);
  kk.box('wall', x - XW, dy + 2.5, z, 0.2, H - 2.5, 1.6, CHAR, 0, false);
  for (let t = -ZW; t <= ZW + 0.01; t += 2.4) if (Math.abs(t) > 1.3) kk.box('metal', x + XW, dy, z + t, 0.12, H, 0.12, 0x1a1c20, 0, false);
  kk.box('metal', x + XW, dy + 2.7, z, 0.12, 0.12, 2.6, 0x1a1c20, 0, false);
  for (const s of [-1, 1]) {
    pane(r.ext, x + XW, dy, z + s * (1.2 + (ZW - 1.2) / 2), 0.03, H, ZW - 1.2, 'club-glass');
    r.impostor(glowPanel(x + XW - 0.25, dy, z + s * (1.2 + (ZW - 1.2) / 2), 0.02, H - 0.2, ZW - 1.4, 0xb050ff, 'club-impostor'));
  }
  pane(r.ext, x + XW, dy + 2.7, z, 0.03, H - 2.7, 2.4, 'club-glass'); r.window(x + XW, dy + 2.1, z, 1, 0, ZW);
  for (const sx of [-1, 1]) for (let i = 0; i < 2; i++) {
    const hh = (dy - ground) * (i + 1) / 3;
    kk.box('wall', x + sx * (W / 2 + 0.3 + (1 - i) * 0.45), ground - 0.2, z, 0.45, hh + 0.2, 3.2, 0x8a7a68);
  }
  // interior linings: dark walls with neon strips, black ceiling, polished floor
  k.box(x, dy, z, 2 * XW, 0.01, 2 * ZW, 0x16161a, 0, 0, 4);
  for (const s of [-1, 1]) {
    r.wallX(x - XW, x + XW, z + s * (ZW - 0.12), dy, top, 0x24222a, -s, 0x0a0a0c);
    for (const hy of [0.9, 3.4]) k.box(x, dy + hy, z + s * (ZW - 0.15), 2 * XW, 0.05, 0.03, hy < 1 ? 0xff3aa8 : 0x36d8ff, 0, 1.6);
  }
  for (const s of [-1, 1]) r.wallZ(z + s * 0.8, z + s * ZW, x - XW + 0.12, dy, top, 0x24222a, 1, 0x0a0a0c);
  k.box(x - XW + 0.12, dy + 2.5, z, 0.04, top - dy - 2.5, 1.6, 0x24222a);
  k.box(x - XW + 0.15, dy + 2.45, z, 0.03, 0.05, 1.7, 0xff3aa8, 0, 1.6);
  r.ceiling(x - XW, z - ZW, x + XW, z + ZW, top, 0x0c0c10, false);
  // dance floor + truss + beams + mirror ball
  const fx = x + 3, fz = z + 1.0, n = 6, s = 1.2;
  r.group.add(danceFloor(fx - n * s / 2, fz - n * s / 2, n, s, dy + 0.02));
  k.box(fx, dy, fz, n * s + 0.3, 0.02, n * s + 0.3, 0x2a2a30);
  const ty = top - 0.6;
  for (const [ox, oz, w, d] of [[0, -n * s / 2, n * s, 0.25], [0, n * s / 2, n * s, 0.25], [-n * s / 2, 0, 0.25, n * s], [n * s / 2, 0, 0.25, n * s]]) k.boxC(fx + ox, ty, fz + oz, w + 0.25, 0.25, d, 0x3a3c40);
  for (const [ox, oz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) k.box(fx + ox * n * s / 2, ty, fz + oz * n * s / 2, 0.04, top - ty, 0.04, 0x3a3c40);
  k.box(fx, ty, fz, 0.03, top - ty, 0.03, 0x3a3c40); k.lump(fx, ty - 0.45, fz, 0.32, 0.32, 0.32, 0xd8dce0, 0, 0.5);
  const beamPos: THREE.Vector3[] = [], beamCol = [0xff3aa8, 0x36d8ff, 0xb050ff, 0xff3aa8, 0x36d8ff, 0xffe040];
  for (let i = 0; i < 6; i++) {
    const side = i < 3 ? -1 : 1, t = (i % 3 - 1) * 2.2;
    beamPos.push(new THREE.Vector3(fx + t, ty - 0.15, fz + side * n * s / 2));
    k.box(fx + t, ty - 0.35, fz + side * n * s / 2, 0.26, 0.24, 0.26, 0x1a1a1c); k.lump(fx + t, ty - 0.38, fz + side * n * s / 2, 0.08, 0.06, 0.08, beamCol[i], 0, 2.0);
    r.lamp(fx + t, dy + 1.2, fz, 2.4);
  }
  const cone = new THREE.ConeGeometry(0.7, 4.6, 12, 1, true).translate(0, -2.3, 0);
  const beams = new THREE.InstancedMesh(cone, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }), 6);
  beams.name = 'club-beams'; beams.frustumCulled = false;
  for (let i = 0; i < 6; i++) beams.setColorAt(i, new THREE.Color(beamCol[i]));
  r.group.add(beams);
  // DJ riser: platform, booth with LED front, decks + mixer, speaker stacks, LED wall with the club logo
  const djx = fx, djz = z + ZW - 1.6;
  k.box(djx, dy, djz, 7, 0.3, 2.6, 0x1a1a1e); k.box(djx, dy + 0.28, djz - 1.3, 7, 0.03, 0.03, 0x36d8ff, 0, 1.6);
  k.box(djx, dy + 0.3, djz - 0.6, 3.2, 0.8, 0.7, 0x141416); for (let i = 0; i < 6; i++) k.box(djx - 1.3 + i * 0.52, dy + 0.4, djz - 0.96, 0.3, 0.6, 0.02, i % 2 ? 0xff3aa8 : 0x36d8ff, 0, 1.4);
  k.box(djx, dy + 1.1, djz - 0.6, 3.3, 0.04, 0.8, 0x2a2a30);
  for (const sx of [-0.9, 0.9]) { k.prism(djx + sx, dy + 1.14, djz - 0.55, 0.24, 0.03, 0x0a0a0c, 16); k.prism(djx + sx, dy + 1.17, djz - 0.55, 0.06, 0.01, 0x36d8ff, 8, 1.6); }
  k.box(djx, dy + 1.14, djz - 0.55, 0.5, 0.05, 0.4, 0x1a1a1c); for (let i = 0; i < 6; i++) k.box(djx - 0.18 + (i % 3) * 0.18, dy + 1.19, djz - 0.65 + Math.floor(i / 3) * 0.2, 0.04, 0.02, 0.04, i % 2 ? 0xff3aa8 : 0x40ff90, 0, 1.6);
  for (const sx of [-3.0, 3.0]) {
    k.box(djx + sx, dy + 0.3, djz + 0.2, 1.0, 2.4, 0.9, 0x141416);
    for (const yy of [0.75, 1.65, 2.35]) k.lump(djx + sx, dy + yy, djz - 0.26, yy > 2 ? 0.15 : 0.33, yy > 2 ? 0.15 : 0.33, 0.05, 0x3a3a40);
  }
  a.quad('neonMarea', djx, dy + 2.6, z + ZW - 0.16, 5.6, 2.8, Math.PI, 1.5);
  r.lamp(djx, dy + 2.4, z + ZW - 1.0, 4.0);
  r.solid(djx, dy, djz, 3.5, 0.15, 1.3); r.solid(djx, dy + 0.3, djz - 0.6, 1.6, 0.4, 0.35);
  for (const sx of [-3.0, 3.0]) r.solid(djx + sx, dy + 0.3, djz + 0.2, 0.5, 1.2, 0.45);
  r.extra.dj = [djx, dy + 0.3, djz - 0.1, Math.PI];
  for (const [ox, oz] of [[-1.2, -1.2], [1.2, -0.6], [-0.4, 1.0], [1.4, 1.6]]) r.look(fx + ox, dy, fz + oz, 0);
  // bar along -z: lit front strip, stone top, backlit bottle shelves, neon sign, stools
  const bx = x - 6, bz = z - ZW + 2.2;
  k.box(bx, dy, bz, 9, 1.08, 0.7, 0x1a1a1e); k.box(bx, dy + 1.08, bz - 0.05, 9.2, 0.05, 0.85, 0x3a3a40);
  k.box(bx, dy + 1.0, bz + 0.36, 9.0, 0.03, 0.02, 0xff3aa8, 0, 1.8); k.box(bx, dy + 0.06, bz + 0.36, 9.0, 0.03, 0.02, 0x36d8ff, 0, 1.4);
  k.box(bx, dy, z - ZW + 0.45, 9, 0.95, 0.5, 0x141416); k.box(bx, dy + 0.95, z - ZW + 0.45, 9.1, 0.04, 0.55, 0x3a3a40);
  for (let sh = 0; sh < 3; sh++) {
    const sy = dy + 1.35 + sh * 0.5;
    k.box(bx, sy - 0.03, z - ZW + 0.32, 8.6, 0.03, 0.28, 0xffe0f0, 0, 0.9);
    for (let i = 0; i < 26; i++) a.item('bottle', [3, 10, 2, 0, 1, 15][(i + sh) % 6], bx - 4.1 + i * 0.33, sy, z - ZW + 0.32, 0.09, 0.3, 0.09, 0, [0xffffff, 0x9ad87a, 0xd8a040, 0xb0e0ff][i % 4], 0.35);
  }
  a.quad('neonMarea', bx, dy + 3.35, z - ZW + 0.14, 3.0, 1.5, 0, 1.4);
  r.lamp(bx - 2.5, dy + 2.0, bz - 0.6, 3.2); r.lamp(bx + 2.5, dy + 2.0, bz - 0.6, 3.2);
  for (let i = 0; i < 8; i++) {
    const sx = bx - 3.85 + i * 1.1, sz = bz + 0.85;
    k.prism(sx, dy, sz, 0.2, 0.03, 0x8a8e92, 10); k.prism(sx, dy, sz, 0.035, 0.74, 0x8a8e92, 6); k.prism(sx, dy + 0.74, sz, 0.2, 0.08, 0x2a1a30, 12);
    r.solid(sx, dy, sz, 0.18, 0.4, 0.18);
  }
  r.seat(bx - 0.55, dy, bz + 0.85, Math.PI); r.seat(bx + 0.55, dy, bz + 0.85, Math.PI);
  r.solid(bx, dy, bz, 4.5, 0.55, 0.35); r.solid(bx, dy, z - ZW + 0.45, 4.5, 0.5, 0.25);
  // velvet lounge on the land side, flanking the entrance
  for (const sz of [-1, 1]) {
    const lz = z + sz * 5.2, lx = x - XW + 0.75;
    k.box(lx, dy, lz, 0.9, 0.42, 4.2, VELVET); k.box(lx - 0.36, dy + 0.42, lz, 0.18, 0.6, 4.2, VELVET); k.box(lx + 0.45, dy + 0.42, lz, 0.02, 0.02, 4.2, 0xd8b048);
    k.box(lx + 1.3, dy, lz, 0.8, 0.4, 1.8, 0x141416); k.box(lx + 1.3, dy + 0.4, lz, 0.84, 0.03, 1.84, 0xd8b048);
    for (let i = 0; i < 3; i++) k.prism(lx + 1.3, dy + 0.43, lz - 0.5 + i * 0.5, 0.04, 0.16, [0xff3aa8, 0x36d8ff, 0xffe040][i], 8, 1.2);
    r.solid(lx, dy, lz, 0.45, 0.45, 2.1); r.solid(lx + 1.3, dy, lz, 0.4, 0.22, 0.9);
    r.lamp(lx + 1.0, dy + 1.0, lz, 2.0);
  }
  r.seat(x - XW + 0.8, dy, z - 5.2, Math.PI / 2); r.seat(x - XW + 0.8, dy, z + 5.2, Math.PI / 2);
  // shell colliders + doors
  for (const sgn of [-1, 1]) r.solid(x, dy, z + sgn * ZW, XW + 0.1, H / 2, 0.1);
  for (const sgn of [-1, 1]) { r.solid(x - XW, dy, z + sgn * (0.8 + (ZW - 0.8) / 2), 0.1, H / 2, (ZW - 0.8) / 2); r.solid(x + XW, dy, z + sgn * (1.2 + (ZW - 1.2) / 2), 0.1, H / 2, (ZW - 1.2) / 2); }
  for (const sx of [-1, 1]) for (let i = 0; i < 2; i++) { const hh = (dy - ground) * (i + 1) / 3; r.solid(x + sx * (W / 2 + 0.3 + (1 - i) * 0.45), ground - 0.2, z, 0.225, (hh + 0.2) / 2, 1.6); }
  r.door('swing', x - XW - 0.02, dy, z, -1, 0, 1.6, 2.5, doorMaterial(), 0x1a1a1c);
  r.door('slide', x + XW + 0.02, dy, z, 1, 0, 2.4, 2.7, glassMaterial(), 0xffffff);
  // moving beams + their floor pools (no allocation)
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), one = new THREE.Vector3(1, 1, 1), dir = new THREE.Vector3();
  r.tick = (t) => {
    for (let i = 0; i < 6; i++) {
      const pitch = 0.45 + 0.3 * Math.sin(t * 0.8 + i * 1.7), yaw = t * (0.6 + i * 0.07) + i * 1.05;
      q.setFromEuler(e.set(pitch, yaw, 0, 'YXZ'));
      m4.compose(beamPos[i], q, one); beams.setMatrixAt(i, m4);
      dir.set(0, -1, 0).applyQuaternion(q);
      const d = (beamPos[i].y - dy) / Math.max(0.2, -dir.y), L = r.lamps[i];
      L.set(beamPos[i].x + dir.x * d, dy + 0.9, beamPos[i].z + dir.z * d, 2.2);
    }
    beams.instanceMatrix.needsUpdate = true;
  };
  r.finish(new THREE.Vector3(x - XW, dy, z - ZW), new THREE.Vector3(x + XW, top, z + ZW), { x: bx, y: dy, z: z - ZW + 1.25, yaw: 0 },
    { x: x + XW, z, nx: 1, nz: 0, dist: 60 });
}
