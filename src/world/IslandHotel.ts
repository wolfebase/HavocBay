/**
 * Hotel Fortuna (Isla Fortuna cliff-top resort): stepped white slab with continuous glass window bands (room-by-room lit at
 * night by a facade shader), balconies with glass balustrades and fins, setback terraces with pergolas + striped awnings,
 * porte-cochere, palms, a raised pool terrace with a real 1.6 m basin (registered in POOLS so you can dive and swim),
 * and the cliff-edge helipad. Geometry goes through the shared Kit buckets; the glass is one extra mesh.
 */
import { lobbyInterior } from './RoomLobby';
import * as THREE from 'three';
import { terrainHeight, type Rng } from './Layout';
import { RESORT, POOLS } from './IslandLayout';
import { hook, baseHook, mergeGeos, tint, xf } from './Materials';
import { waterMaterial } from './Water';
import type { Kit } from './RuralKit';
import type { RuralCtx } from './RuralWorld';
import type { TreeSpot } from './Props';
import { kitLamp, type SignAtlas } from './IslandPOI';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const M = (x: number, y: number, z: number, yaw = 0) => new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z);
const WHITE = 0xf3ede0, TRIM = 0xffffff, SAND = 0xcfc6b4, TEAL = 0x2a8a9a, CREAM = 0xf2efe6, GLASSRAIL = 0x9fc4c8;

/** Glass: dark teal by day; at night individual rooms (4 m x one floor) light up warm, with dark mullions every 2 m. */
function glassMat() {
  return hook(new THREE.MeshStandardMaterial({ color: 0x2b4554, metalness: 0.65, roughness: 0.14 }), 'isle-hotel-glass-v1', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      { vec3 an = abs(vHbN);
        float u = an.x > 0.5 ? vHbW.z : vHbW.x;
        vec2 room = floor(vec2(u / 4.0, (vHbW.y + 0.6) / 3.4));
        float lit = step(0.42, hbH1(room * 1.37 + 3.1));
        float warmth = 0.75 + 0.5 * hbH1(room + 11.0);
        float mull = step(0.08, abs(fract(u / 2.0) - 0.5) * 2.0);
        diffuseColor.rgb *= 0.55 + 0.45 * mull;
        totalEmissiveRadiance += vec3(1.0, 0.74, 0.46) * warmth * lit * mull * (1.5 * uNight); }`);
  });
}

export function buildHotel(c: RuralCtx, k: Kit, sg: SignAtlas, R: Rng): TreeSpot[] {
  const palms: TreeSpot[] = [];
  const glass: THREE.BufferGeometry[] = [];
  const pane = (x: number, y: number, z: number, w: number, h: number, d: number) => glass.push(tint(xf(new THREE.BoxGeometry(w, h, d), x, y + h / 2, z), 0xffffff));
  const y0 = terrainHeight(RESORT.x + 6, RESORT.z - 2);
  const hx = RESORT.x + 8, hz = RESORT.z + 12, W = 58, D = 15, FL = 3.4, NF = 5, base = y0 + 0.4;
  const nZ = hz - D / 2, sZ = hz + D / 2;

  // ---- podium + main slab (floors 0..4) ----
  k.box('wall', hx, y0 - 2, hz, W + 2, 2.4, D + 2, SAND);
  // main slab: upper floors solid; the ground floor is hollow at the lobby (x hx-16..hx+4, z sZ-12..sZ: InteriorRooms.lobbyInterior)
  k.box('wall', hx, base + FL, hz, W, (NF - 1) * FL, D, WHITE);
  k.box('wall', hx - (W / 2 + 16) / 2, base, hz, W / 2 - 16, FL, D, WHITE);
  k.box('wall', hx + (W / 2 + 4) / 2, base, hz, W / 2 - 4, FL, D, WHITE);
  k.box('wall', hx - 6, base, (nZ + sZ - 12) / 2, 20, FL, D - 12, WHITE);
  for (let f = 0; f < NF; f++) {
    const y = base + f * FL;
    // continuous window bands on both long faces (ground floor south: lobby glass, full height)
    pane(hx, y + 0.55, nZ - 0.04, W - 2.4, 2.3, 0.1);
    if (f === 0) { // lobby glass, split around the sliding doors at hx - 6
      const a0 = -W / 2 + 1.2, a1 = W / 2 - 1.2;
      pane(hx + (a0 - 7.3) / 2, y + 0.1, sZ + 0.04, -7.3 - a0, 3.0, 0.1); pane(hx + (a1 - 4.7) / 2, y + 0.1, sZ + 0.04, a1 + 4.7, 3.0, 0.1);
      pane(hx - 6, y + 2.7, sZ + 0.04, 2.6, 0.4, 0.1);
    } else pane(hx, y + 0.55, sZ + 0.04, W - 2.4, 2.3, 0.1);
    for (const s of [-1, 1]) pane(hx + s * (W / 2 + 0.04), y + 0.55, hz, 0.1, 2.3, 4.2); // end-wall slot windows
    // slab-edge string courses
    k.box('wall', hx, y + FL - 0.2, nZ - 0.12, W + 0.3, 0.32, 0.3, TRIM, 0, false);
    k.box('wall', hx, y + FL - 0.2, sZ + 0.12, W + 0.3, 0.32, 0.3, TRIM, 0, false);
    if (f === 0) continue;
    // sea-side balconies: slab + glass balustrade + divider fins every 8 m + warm soffit downlights
    k.box('wall', hx, y - 0.18, nZ - 0.85, W - 1, 0.22, 1.7, TRIM, 0, false);
    k.box('metal', hx, y + 0.04, nZ - 1.66, W - 1, 1.0, 0.06, GLASSRAIL, 0, false);
    for (let fx = -W / 2 + 0.6; fx <= W / 2 - 0.5; fx += 8) k.box('wall', hx + fx, y - 0.18, nZ - 0.85, 0.22, FL, 1.7, TRIM, 0, false);
    for (let fx = -W / 2 + 4; fx < W / 2 - 1; fx += 8) k.add('warm', xf(new THREE.BoxGeometry(0.5, 0.04, 0.5), hx + fx, y - 0.2, nZ - 0.9));
  }
  // ---- stepped terraces: two setback floors, then a glass penthouse ----
  const t1 = base + NF * FL, W1 = W - 18, D1 = D - 4, z1 = hz + 1;
  k.box('wall', hx, t1, z1, W1, 2 * FL, D1, 0xf6f1e6);
  for (let f = 0; f < 2; f++) {
    pane(hx, t1 + f * FL + 0.55, z1 - D1 / 2 - 0.04, W1 - 2, 2.3, 0.1);
    pane(hx, t1 + f * FL + 0.55, z1 + D1 / 2 + 0.04, W1 - 2, 2.3, 0.1);
    k.box('wall', hx, t1 + (f + 1) * FL - 0.2, z1 - D1 / 2 - 0.12, W1 + 0.3, 0.32, 0.3, TRIM, 0, false);
  }
  const t2 = t1 + 2 * FL, W2 = W1 - 16, D2 = D1 - 3;
  k.box('wall', hx, t2, z1 + 1, W2, 0.4, D2, TRIM);
  pane(hx, t2 + 0.4, z1 + 1, W2 - 1, 2.8, D2 - 1);                               // glass penthouse
  k.box('wall', hx, t2 + 3.2, z1 + 1, W2 + 2.4, 0.35, D2 + 2.4, TRIM, 0, false); // floating roof plate
  // terrace edges: glass balustrades, pergolas, striped awnings
  for (const [ty, tw, tz, td] of [[t1, W, hz, D], [t2, W1, z1, D1]] as const) {
    k.box('metal', hx, ty, tz - td / 2 + 0.1, tw - 0.4, 1.05, 0.06, GLASSRAIL, 0, false);
    for (const s of [-1, 1]) k.box('metal', hx + s * (tw / 2 - 0.1), ty, tz, 0.06, 1.05, td - 0.4, GLASSRAIL, 0, false);
  }
  for (const s of [-1, 1]) {
    const px = hx + s * (W1 / 2 + 4.5);
    for (const [a, b] of [[-3, -5], [3, -5], [-3, 3], [3, 3]]) k.cyl('wall', px + a, t1, hz + b, 0.14, 2.8, TRIM, 6);
    for (let i = -3; i <= 3; i++) k.box('wall', px + i, t1 + 2.8, hz - 1, 0.16, 0.22, 9, TRIM, 0, false);
  }
  for (let i = 0; i < 5; i++) {
    const ax = hx - W1 / 2 + 4 + i * ((W1 - 8) / 4);
    for (let st = 0; st < 4; st++) k.put('wall', xf(new THREE.BoxGeometry(0.9, 0.05, 2.4), 0, 0, -1.0, 0, 1, 1, 1, -0.42), st % 2 ? CREAM : TEAL, M(ax - 1.35 + st * 0.9, t1 + 2.9, z1 - D1 / 2 - 0.1));
  }
  // ground-floor awnings over the lobby glass (road side) + porte-cochere
  for (let i = 0; i < 6; i++) {
    const ax = hx - W / 2 + 6 + i * 9.2;
    if (Math.abs(ax - (hx - 6)) < 8) continue;
    for (let st = 0; st < 4; st++) k.put('wall', xf(new THREE.BoxGeometry(0.9, 0.05, 1.8), 0, 0, 0.75, 0, 1, 1, 1, 0.42), st % 2 ? CREAM : TEAL, M(ax - 1.35 + st * 0.9, base + 3.15, sZ + 0.1));
  }
  k.box('wall', hx - 6, base + 3.8, sZ + 5, 16, 0.5, 10, 0xe8e0d0, 0, false);
  k.box('metal', hx - 6, base + 4.3, sZ + 9.9, 16, 0.9, 0.12, 0x1a2230, 0, false);
  sg.quad(0, 9, 1.8, M(hx - 6, base + 4.75, sZ + 10.0));                           // HOTEL FORTUNA over the drive
  for (const [a, b] of [[-13, 3], [1, 3], [-13, 9], [1, 9]]) k.cyl('wall', hx + a, y0, sZ + b, 0.25, base + 3.8 - y0, 0xe8e0d0, 8, true);
  for (let i = 0; i < 5; i++) k.add('warm', xf(new THREE.BoxGeometry(0.6, 0.06, 0.6), hx - 12 + i * 3, base + 3.77, sZ + 5));
  k.box('wall', hx - 6, y0 - 0.3, sZ + 1.25, 6, base - 0.19 - (y0 - 0.3), 0.5, SAND);  // entry step up to the podium (0.2 m risers)
  lobbyInterior(c, hx, sZ, base, FL);
  // rooftop sign facing the city
  sg.quad(0, 22, 4.4, M(hx, t2 + 4.6, z1 + 1 - D2 / 2 - 1.3, Math.PI));
  k.box('metal', hx, t2 + 3.55, z1 + 1 - D2 / 2 - 1.2, 22, 0.3, 0.3, 0x2a2c30, 0, false);
  // palms along the drive
  for (let i = 0; i < 6; i++) for (const s of [-1, 1]) {
    const x = hx - 26 + i * 10 + (s > 0 ? 5 : 0), z = sZ + (s > 0 ? 17 : 13.5);
    if (Math.abs(x - (hx - 6)) < 9 && s < 0) continue;
    palms.push({ x, z, y: terrainHeight(x, z), kind: 'palm', scale: 0.95 + R() * 0.35, yaw: R() * 6.28 });
  }

  // ---- raised pool terrace: deck 1.95 m above the grounds, basin floor ~1.6 m under the water ----
  const px = RESORT.x - 4, pz = RESORT.z - 16, PW = 26, PD = 8, dw = 44, dd = 18, top = y0 + 1.95, T = top - y0 + 0.4;
  const deck = (x0: number, x1: number, z0: number, z1: number) => k.box('wall', (x0 + x1) / 2, top - T, (z0 + z1) / 2, x1 - x0, T, z1 - z0, 0xe9e1cf);
  deck(px - dw / 2, px + dw / 2, pz - dd / 2, pz - PD / 2);
  deck(px - dw / 2, px + dw / 2, pz + PD / 2, pz + dd / 2);
  deck(px - dw / 2, px - PW / 2, pz - PD / 2, pz + PD / 2);
  deck(px + PW / 2, px + dw / 2, pz - PD / 2, pz + PD / 2);
  const floorY = top - 1.85;
  k.box('wall', px, floorY - 0.4, pz, PW, 0.4, PD, 0x8fd6dc);                      // basin floor (solid)
  k.box('wall', px, floorY, pz, PW - 0.2, 0.02, PD - 0.2, 0x5fc2cc, 0, false);
  const level = top - 0.22;
  const water = new THREE.Mesh(new THREE.PlaneGeometry(PW, PD).rotateX(-Math.PI / 2), waterMaterial(null, 1.4));
  water.position.set(px, level, pz); water.name = 'isle-pool'; water.receiveShadow = true;
  c.group.add(water);
  POOLS.length = 0;
  POOLS.push({ name: 'Hotel Fortuna pool', x0: px - PW / 2, x1: px + PW / 2, z0: pz - PD / 2, z1: pz + PD / 2, level });
  // steps from the hotel lawn up to the deck (0.33 m risers, inside the player's autostep)
  for (let i = 0; i < 8; i++) k.box('wall', px, y0 - 0.3, pz + dd / 2 + 0.2 + i * 0.4, 10, top - y0 + 0.3 - (i + 1) * ((top - y0) / 8), 0.4, 0xe2d9c6);
  for (const [x, z, w, d] of [[px, pz - PD / 2 - 0.15, PW + 0.6, 0.3], [px, pz + PD / 2 + 0.15, PW + 0.6, 0.3], [px - PW / 2 - 0.15, pz, 0.3, PD], [px + PW / 2 + 0.15, pz, 0.3, PD]]) {
    k.add('cyan', xf(new THREE.BoxGeometry(w, 0.06, d), x, top + 0.02, z));
  }
  // north stair (4 m, centred) down to the cliff lawn
  for (let i = 0; i < 8; i++) k.box('wall', px, y0 - 0.3, pz - dd / 2 - 0.2 - i * 0.4, 4, top - y0 + 0.3 - (i + 1) * ((top - y0) / 8), 0.4, 0xe2d9c6);
  terraceDress(k, px, pz, dw, dd, y0, top);
  const TOWELS = [0x2a8a9a, 0xf2c230, 0xe86a5a, 0xffffff, 0x3a6ad8];
  for (let i = 0; i < 8; i++) for (const s of [-1, 1]) {
    const x = px - PW / 2 + 2 + i * 3.2, z = pz + s * (PD / 2 + 2.4);
    lounger(k, x, top, z, s > 0 ? Math.PI : 0, TOWELS[(i * 3 + (s > 0 ? 1 : 0)) % TOWELS.length]);
    if (i % 2 === 0) { k.cyl('wall', x + 1.6, top, z + s * 1.2, 0.04, 2.3, 0xdddddd, 5); k.put('wall', new THREE.ConeGeometry(1.5, 0.5, 8, 1, true).translate(0, 2.4, 0), R() < 0.5 ? TEAL : CREAM, M(x + 1.6, top, z + s * 1.2)); }
  }
  for (const [x, z] of [[px - dw / 2 + 1.5, pz - dd / 2 + 1.5], [px + dw / 2 - 1.5, pz - dd / 2 + 1.5], [px - dw / 2 + 1.5, pz + dd / 2 - 1.5], [px + dw / 2 - 1.5, pz + dd / 2 - 1.5]]) {
    palms.push({ x, z, y: top, kind: 'palm', scale: 1.1, yaw: R() * 6.28 });
  }
  for (const sd of [-1, 1]) k.box('metal', px + sd * (dw / 4 + 1), top, pz - dd / 2 + 0.1, dw / 2 - 2, 1.1, 0.08, GLASSRAIL, 0, true); // cliff-side glass (stair gap)
  for (const s of [-1, 1]) k.box('metal', px + s * (dw / 2 - 0.05), top, pz, 0.08, 1.1, dd, GLASSRAIL, 0, true);

  // ---- S3307 Current Lap: coral deck trim, lettered HOTEL neon, deck props, one Points current + one unique lamp material ----
  for (const [x, z, w, d] of [[px, pz - dd / 2 + 0.15, dw, 0.3], [px, pz + dd / 2 - 0.15, dw, 0.3], [px - dw / 2 + 0.15, pz, 0.3, dd], [px + dw / 2 - 0.15, pz, 0.3, dd]] as const)
    k.box('wall', x, top + 0.03, z, w, 0.06, d, 0xff6f52, 0, false);
  props.add(c.group, 'neon', { x: hx - 6, y: base + 4.7, z: sZ + 10.3, text: 'HOTEL', color: 0xffd98a, scale: 2.4 });
  props.add(c.group, 'lamp', { x: px - dw / 2 + 2.2, y: top, z: pz - dd / 2 + 2.2 });
  props.add(c.group, 'floodlight', { x: px + dw / 2 - 2.2, y: top, z: pz - dd / 2 + 2.2 });
  props.add(c.group, 'bench', { x: px + dw / 2 - 3, y: top, z: pz + dd / 2 - 1.6, rotY: -Math.PI / 2 });
  props.add(c.group, 'stall', { x: px - dw / 2 + 4.5, y: top, z: pz + dd / 2 - 1.6, rotY: Math.PI, text: 'CURRENT LAP', color: 0xff6f52 });
  props.add(c.group, 'sign', { x: px + dw / 2 - 1.2, y: top, z: pz + 2, rotY: -Math.PI / 2, text: 'POOL\nCURRENT', color: 0x35e8ff });
  // guests: merged into the Kit standing batch (one vertex-colour mesh per material via k.flush),
  // so there is no separate guest mesh, material or per-frame guest loop to cull
  {
    const body = new THREE.CylinderGeometry(0.27, 0.3, 1.05, 8).translate(0, 0.75, 0);
    const head = new THREE.SphereGeometry(0.27, 8, 6).translate(0, 1.55, 0);
    const one = mergeGeos([body, head]);
    body.dispose(); head.dispose();
    if (one) {
      const parts: THREE.BufferGeometry[] = [];
      for (const [ox, ry, oz] of [[-14, 1, 6.4], [-11, 0.6, 6.4], [-4, 1, 6.4], [6, 0.6, 6.4], [12, 1, 6.4], [2, 0.6, -6.4]] as [number, number, number][])
        parts.push(one.clone().applyMatrix4(M(px + ox, top, pz + oz, ry)));
      one.dispose();
      const merged = mergeGeos(parts);
      for (const g of parts) g.dispose();
      if (merged) k.add('wall', tint(merged, 0xe8ddc4));
    }
  }
  // the current: one Points pool (3 flow rows) + one deck lamp head on a unique emissive material; both flip together
  const NP = 45, phase: number[] = [];
  const posArr = new Float32Array(NP * 3);
  for (let i = 0; i < NP; i++) phase.push((i % 15) / 15);
  const ptsGeo = new THREE.BufferGeometry();
  ptsGeo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  const ptsMat = new THREE.PointsMaterial({ color: 0x35e8ff, size: 0.4, sizeAttenuation: true, transparent: true, opacity: 0.95, depthWrite: false });
  const current = new THREE.Points(ptsGeo, ptsMat);
  current.name = 'pool-current'; current.frustumCulled = false; current.renderOrder = 3;
  c.group.add(current);
  const lampMat = mats.unique({ color: 0x111111, emissive: 0x35e8ff, emissiveIntensity: 1.4 });
  k.cyl('metal', px + dw / 2 - 3.5, top, pz + dd / 2 - 2.2, 0.09, 2.6, 0x3a3f44, 6, true);
  const lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.18, 0.9), lampMat);
  lampHead.position.set(px + dw / 2 - 3.5, top + 2.7, pz + dd / 2 - 2.2); lampHead.name = 'pool-current-lamp';
  c.group.add(lampHead);
  // runtime: static world build, so poll window.game lazily (PeopleKit pattern); skip everything beyond 600 m
  const cur = { dir: 1, flipAt: 15, t: 0, on: false, laps: 0, left: 0, lastGate: -1, outT: 0, lastTxt: '' };
  let hudEl: HTMLDivElement | null = null, prevMs = 0;
  const setHud = (g: any, s: string) => {
    if (s === cur.lastTxt) return; cur.lastTxt = s;
    if (!hudEl && g?.hud?.region) { hudEl = document.createElement('div'); hudEl.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center'; g.hud.region('bc').appendChild(hudEl); }
    if (hudEl) { hudEl.textContent = s; hudEl.style.display = s ? '' : 'none'; }
  };
  const endLap = (g: any, ok: boolean, why: string) => {
    if (!cur.on) return; cur.on = false; setHud(g, '');
    if (ok) { g.bus.emit('cash', { amount: PAY.job, reason: 'Current Lap' }); g.bus.emit('mission', { kind: 'pass', id: 'fortuna-current-lap' }); g.hud.toast('CURRENT LAP', `${PAY.job} dollars - 5 laps with the current`); }
    else { g.bus.emit('mission', { kind: 'fail', id: 'fortuna-current-lap' }); g.hud.toast('CURRENT LAP LOST', why); }
  };
  const startLap = (g: any) => {
    if (cur.on || !charge(g, PAY.petty, 'Current Lap')) { if (!cur.on) g.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    cur.on = true; cur.laps = 0; cur.left = 120; cur.outT = 0;
    cur.lastGate = g.player.position.x < px ? 0 : 1; cur.flipAt = cur.t + 15;
    g.bus.emit('mission', { kind: 'start', id: 'fortuna-current-lap', text: '5 laps with the current' });
    g.hud.toast('CURRENT LAP', 'Swim 5 laps with the current - it reverses on its own');
  };
  // visibility writes only when the shown state actually changes
  const setCurrentVisible = (v: boolean) => { if (current.visible !== v || lampHead.visible !== v) { current.visible = v; lampHead.visible = v; } };
  const tick = () => {
    requestAnimationFrame(tick);
    const g = (globalThis as any).game, now = performance.now();
    const dt = prevMs ? Math.min(0.1, (now - prevMs) / 1000) : 0; prevMs = now;
    const cam = g?.gfx?.camera?.position;
    if (!g?.player || !cam) { setCurrentVisible(false); return; }
    // first line out: over 200 m the current / lamp are untouched (no matrix or
    // visibility writes), except never hide them within 60 m of the player or their ride
    if ((cam.x - px) ** 2 + (cam.z - pz) ** 2 > 200 * 200) {
      const pp = g.player.position, ride = g.player.vehicle?.position ?? (g as any).flying?.position;
      const near = (pp.x - px) ** 2 + (pp.z - pz) ** 2 <= 60 * 60 || !!ride && (ride.x - px) ** 2 + (ride.z - pz) ** 2 <= 60 * 60;
      setCurrentVisible(near); return;
    }
    setCurrentVisible(true);
    cur.t += dt;
    const raining = (g as any).weather?.raining === true;
    if (cur.t >= cur.flipAt) { cur.dir *= -1; cur.flipAt = cur.t + (raining ? 11 : 15); ptsMat.color.setHex(cur.dir > 0 ? 0x35e8ff : 0xff9a3c); lampMat.emissive.setHex(cur.dir > 0 ? 0x35e8ff : 0xff9a3c); }
    const span = PW - 3, pos = ptsGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < NP; i++) {
      let f = phase[i] + cur.t * 0.055 * cur.dir; f -= Math.floor(f);
      pos.setXYZ(i, px - PW / 2 + 1.5 + f * span, level + 0.15, pz + ((i % 3) - 1) * 2.6);
    }
    pos.needsUpdate = true;
    lampMat.emissiveIntensity = 1.2 + Math.sin(cur.t * 4) * 0.5;
    const p = g.player.position, x0 = px - PW / 2, x1 = px + PW / 2, z0 = pz - PD / 2, z1 = pz + PD / 2;
    if ((p.x - px) ** 2 + (p.z - pz) ** 2 > 600 * 600) { if (cur.on) endLap(g, false, 'Left the pool area'); return; }
    if (cur.on && !g.dead && !g.player.vehicle) {
      cur.left -= dt;
      if (cur.left <= 0) { endLap(g, false, 'Out of time'); return; }
      const inPool = p.x >= x0 && p.x <= x1 && p.z >= z0 && p.z <= z1 && p.y < level + 1.2 && p.y > floorY - 0.6;
      if (inPool) { cur.outT = 0; p.x = Math.max(x0 + 0.4, Math.min(x1 - 0.4, p.x + cur.dir * 0.35 * dt)); }
      else { cur.outT += dt; if (cur.outT > 12) { endLap(g, false, 'Left the water'); return; } }
      if (inPool) {
        const gate = Math.abs(p.x - (x0 + 1.8)) < 2.2 ? 0 : Math.abs(p.x - (x1 - 1.8)) < 2.2 ? 1 : -1;
        if (gate >= 0 && gate !== cur.lastGate) {
          if (cur.lastGate >= 0) {
            const travel = gate === 1 ? 1 : -1;
            if (cur.dir === travel) { cur.laps++; g.hud.toast(`LAP ${cur.laps}/5`, 'With the current'); if (cur.laps >= 5) { endLap(g, true, ''); return; } }
            else { cur.left -= 10; g.hud.toast('AGAINST THE CURRENT', '-10 seconds - wait for the turn'); }
          }
          cur.lastGate = gate;
        }
      }
      setHud(g, `CURRENT LAP ${cur.laps}/5 - ${Math.ceil(cur.left)}s - CURRENT ${cur.dir > 0 ? 'EAST' : 'WEST'}`);
    } else setHud(g, '');
    if (!g.player.vehicle && !g.dead) {
      const ox = px, oz = pz + PD / 2 + 1.2;
      if ((p.x - ox) ** 2 + (p.z - oz) ** 2 < 49)
        (g as any).interact?.offer(cur.on
          ? { id: 'fortuna-current-stop', x: ox, y: top + 1, z: oz, r: 5, priority: 4, label: 'Stop Current Lap', act: () => endLap(g, false, 'Stopped') }
          : { id: 'fortuna-current-lap', x: ox, y: top + 1, z: oz, r: 5, priority: 4, label: `Current Lap - ${PAY.petty} dollars, 5 laps`, act: () => startLap(g) });
    }
  };
  requestAnimationFrame(tick);

  // ---- helipad on a raised platform at the cliff edge ----
  const hpx = RESORT.x + 38, hpz = RESORT.z - 18, hy = y0 + 1.2;
  k.cyl('metal', hpx, hy - 0.4, hpz, 11, 0.4, 0x4a4e54, 24, true);
  for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2; k.cyl('metal', hpx + Math.cos(a) * 8, y0 - 3, hpz + Math.sin(a) * 8, 0.35, hy - y0 + 2.6, 0x5a5e64, 6); }
  k.put('wall', new THREE.RingGeometry(8.2, 8.8, 40).rotateX(-Math.PI / 2), 0xf2c230, M(hpx, hy + 0.02, hpz));
  for (const [x, z, w, d] of [[-2.2, 0, 0.9, 6], [2.2, 0, 0.9, 6], [0, 0, 3.5, 0.9]]) k.box('wall', hpx + x, hy, hpz + z, w, 0.03, d, 0xffffff, 0, false);
  for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; k.add('cyan', xf(new THREE.BoxGeometry(0.3, 0.18, 0.3), hpx + Math.cos(a) * 10.4, hy + 0.08, hpz + Math.sin(a) * 10.4)); }
  kitLamp(k, c, hx - 22, sZ + 11, 0);
  kitLamp(k, c, hx + 18, sZ + 11, 0);

  const gm = new THREE.Mesh(mergeGeos(glass), glassMat());
  gm.name = 'isle-hotel-glass'; gm.castShadow = false; gm.receiveShadow = true;
  c.group.add(gm);
  c.spills.push({ x: px, y: top, z: pz, r: 20, c: 0x40e0ff, k: 0.25 });
  c.pois.push({ name: 'Hotel Fortuna', x: Math.round(hx), z: Math.round(hz), kind: 'resort' });
  c.pois.push({ name: 'Hotel Fortuna helipad', x: Math.round(hpx), z: Math.round(hpz), kind: 'resort' });
  c.landmarks.push({ name: 'Hotel Fortuna', position: new THREE.Vector3(hx, y0, hz) });
  c.landmarks.push({ name: 'Hotel Fortuna Helipad', position: new THREE.Vector3(hpx, hy, hpz) });
  return palms;
}

/** Sun lounger: aluminium frame + legs, cushion, reclined back, towel. Head end toward local -z (yaw turns it). */
function lounger(k: Kit, x: number, y: number, z: number, yaw: number, towel: number) {
  const m = new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z);
  const part = (b: 'wall' | 'metal', g: THREE.BufferGeometry, col: number) => k.put(b, g, col, m);
  for (const sx of [-0.33, 0.33]) {
    part('metal', new THREE.BoxGeometry(0.04, 0.04, 1.3).translate(sx, 0.3, 0.25), 0xc8ccd0);
    for (const lz of [-0.35, 0.85]) part('metal', new THREE.BoxGeometry(0.04, 0.3, 0.04).translate(sx, 0.15, lz), 0xc8ccd0);
  }
  part('wall', new THREE.BoxGeometry(0.66, 0.08, 1.3).translate(0, 0.36, 0.25), 0xf4f1ea);                   // seat cushion
  part('wall', new THREE.BoxGeometry(0.66, 0.08, 0.78).rotateX(0.62).translate(0, 0.586, -0.716), 0xf4f1ea); // reclined back
  part('wall', new THREE.BoxGeometry(0.5, 0.02, 0.9).translate(0, 0.41, 0.35), towel);                          // towel
}

/** Breaks up the terrace retaining walls: stone cladding band, pilasters, coping, wall lights, scuppers + stains, planters. */
function terraceDress(k: Kit, px: number, pz: number, dw: number, dd: number, y0: number, top: number) {
  const H = top - y0;
  // faces: [centre along, fixed coord, length, outward sign, axis ('x' = face runs along x), stair gaps (half widths)]
  const faces: [number, number, number, number, 'x' | 'z', number][] = [
    [px, pz - dd / 2, dw, -1, 'x', 2.2], [px, pz + dd / 2, dw, 1, 'x', 5.2], [pz, px - dw / 2, dd, -1, 'z', 0], [pz, px + dw / 2, dd, 1, 'z', 0],
  ];
  for (const [c0, f, L, o, ax, gap] of faces) {
    const at = (u: number, out: number): [number, number] => (ax === 'x' ? [c0 + u, f + o * out] : [f + o * out, c0 + u]);
    const bx = (u: number, y: number, len: number, h: number, out: number, depth: number, col: number, bucket: 'wall' | 'warm' | 'metal' = 'wall') => {
      const [x, z] = at(u, out);
      if (bucket === 'warm') { k.add('warm', xf(new THREE.BoxGeometry(ax === 'x' ? len : depth, h, ax === 'x' ? depth : len), x, y + h / 2, z)); return; }
      k.box(bucket, x, y, z, ax === 'x' ? len : depth, h, ax === 'x' ? depth : len, col, 0, false);
    };
    const inGap = (u: number, w: number) => gap > 0 && Math.abs(u) < gap + w;
    // stone cladding band + coping (split around the stair)
    const runs: [number, number][] = gap > 0 ? [[-L / 2, -gap], [gap, L / 2]] : [[-L / 2, L / 2]];
    for (const [a, b] of runs) {
      bx((a + b) / 2, y0 - 0.1, b - a, 0.95, 0.06, 0.14, 0xb39f82);
      bx((a + b) / 2, y0 + 0.85, b - a, 0.08, 0.1, 0.22, 0x9c8a70);
      bx((a + b) / 2, top - 0.14, b - a + 0.2, 0.16, 0.1, 0.3, 0xffffff);
    }
    for (let u = -L / 2 + 0.3; u <= L / 2 - 0.2; u += 6) if (!inGap(u, 0.4)) bx(u, y0 + 0.85, 0.5, H - 0.95, 0.05, 0.12, 0xdcd2bf); // pilasters
    for (let u = -L / 2 + 3.3; u < L / 2 - 1; u += 6) {
      if (inGap(u, 1.2)) continue;
      bx(u, y0 + 1.25, 0.32, 0.12, 0.06, 0.1, 0, 'warm');                     // wall light
      bx(u + 1.4, top - 0.42, 0.18, 0.12, 0.17, 0.34, 0x3a3f44, 'metal');      // scupper
      bx(u + 1.4, y0 + 0.9, 0.22, top - 0.5 - y0 - 0.9, 0.035, 0.02, 0xcfc4ae); // drip stain
      bx(u, y0, 1.6, 0.5, 0.55, 0.8, 0x8a7a66);                                // planter
      const [sx, sz] = at(u, 0.55);
      k.put('wall', new THREE.IcosahedronGeometry(0.5, 0).scale(1.5, 0.8, 0.9), 0x4f7a3a, new THREE.Matrix4().makeRotationY(ax === 'x' ? 0 : Math.PI / 2).setPosition(sx, y0 + 0.75, sz));
    }
  }
}
