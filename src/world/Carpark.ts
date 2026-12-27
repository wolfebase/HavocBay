import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { CARPARK_BLOCK, PITCH, SLAB, type Rng } from './Layout';
import type { Landmark } from './Parks';
import { type Ramp, addRamp, glowMat } from './Coast';
import { hook, baseHook, canvasTex, mergeGeos, tint, cullByDistance } from './Materials';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

/**
 * Multi-storey car park on CARPARK_BLOCK: 4 decks + roof, scissor ramps in the two side lanes
 * (east lane: even->odd levels heading +z, west lane: odd->even heading -z), rooftop launch ramp.
 * All standing deck parts (slabs, parapets, columns, scissor ramps, deck paint) are ONE merged mesh
 * with vertex colours; ceiling lights are one more merged mesh; the P sign keeps its own text material.
 * Both merged meshes are distance-culled at 120 m. There are no run-only parts in this builder.
 */
const LV = 3.4, LEVELS = 4, HW = 26, LANE = 7, RZ = 20, TH = 0.4;

export function buildCarpark(group: THREE.Group, world: RAPIER.World, _R: Rng, landmarks: Landmark[], ramps: Ramp[]) {
  const cx = (CARPARK_BLOCK[0] + 0.5) * PITCH, cz = (CARPARK_BLOCK[1] + 0.5) * PITCH;
  const yL = (L: number) => SLAB + L * LV;
  const carpark = new THREE.Group();
  carpark.name = 'carpark';
  group.add(carpark);
  const parts: THREE.BufferGeometry[] = [];
  const lightParts: THREE.BufferGeometry[] = [];
  const box = (arr: THREE.BufferGeometry[], x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number) => {
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0);
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    arr.push(tint(g, color));
  };
  const cub = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, color: number) => {
    world.createCollider(RAPIER.ColliderDesc.cuboid((x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2).setTranslation(cx + (x0 + x1) / 2, (y0 + y1) / 2, cz + (z0 + z1) / 2).setFriction(1.0));
    box(parts, cx + x0, y0, cz + z0, cx + x1, y1, cz + z1, color);
  };
  const DECK = 0xb0aca4, WALL = 0xa8a49c, COL = 0xa09c94, RAMPC = 0x9d998f;
  const inner = HW - LANE;
  for (let L = 1; L <= LEVELS; L++) {
    const top = yL(L), bot = top - TH;
    cub(-inner, inner, bot, top, -HW, HW, DECK);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const x0 = sx < 0 ? -HW : inner, x1 = sx < 0 ? -inner : HW;
      const z0 = sz < 0 ? -HW : RZ, z1 = sz < 0 ? -RZ : HW;
      cub(x0, x1, bot, top, z0, z1, DECK);
    }
    // painted bay lines + yellow edge stripe on the deck top
    box(parts, cx - HW, top, cz - HW, cx + HW, top + 0.02, cz - HW + 0.3, 0xf2c230);
    box(parts, cx - HW, top, cz + HW - 0.3, cx + HW, top + 0.02, cz + HW, 0xf2c230);
    box(parts, cx - HW, top, cz - HW + 0.3, cx - HW + 0.3, top + 0.02, cz + HW - 0.3, 0xf2c230);
    box(parts, cx + HW - 0.3, top, cz - HW + 0.3, cx + HW, top + 0.02, cz + HW - 0.3, 0xf2c230);
    for (let k = -7; k <= 7; k++) {
      const lx = k * 2.6;
      if (Math.abs(lx) < 1.5 || Math.abs(lx) >= inner - 1) continue;
      box(parts, cx + lx - 0.065, top, cz + 10.4, cx + lx + 0.065, top + 0.02, cz + 15.6, 0xeeeeee);
      box(parts, cx + lx - 0.065, top, cz - 15.6, cx + lx + 0.065, top + 0.02, cz - 10.4, 0xeeeeee);
    }
    // perimeter parapets (roof: gap on the north side for the launch ramp)
    const ph = 1.05;
    for (const sz of [-1, 1]) {
      if (L === LEVELS && sz < 0) { cub(-HW, -5, top, top + ph, -HW, -HW + 0.3, WALL); cub(5, HW, top, top + ph, -HW, -HW + 0.3, WALL); }
      else {
        cub(-HW, HW, top, top + ph, sz < 0 ? -HW : HW - 0.3, sz < 0 ? -HW + 0.3 : HW, WALL);
        box(parts, cx - HW, top + 0.5, sz < 0 ? cz - HW - 0.05 : cz + HW, cx + HW, top + 0.68, sz < 0 ? cz - HW : cz + HW + 0.05, 0x1e5a8a);
      }
    }
    for (const sx of [-1, 1]) {
      cub(sx < 0 ? -HW : HW - 0.3, sx < 0 ? -HW + 0.3 : HW, top, top + ph, -HW, HW, WALL);
      box(parts, sx < 0 ? cx - HW - 0.05 : cx + HW, top + 0.5, cz - HW, sx < 0 ? cx - HW : cx + HW + 0.05, top + 0.68, cz + HW, 0x1e5a8a);
    }
    // ceiling strip lights on the underside of this deck
    for (let x = -16; x <= 16; x += 8) for (let z = -20; z <= 20; z += 10) box(lightParts, cx + x - 0.15, bot - 0.11, cz + z - 1.2, cx + x + 0.15, bot - 0.05, cz + z + 1.2, 0xffffff);
  }
  // columns (kept out of the ramp lanes)
  for (const x of [-inner + 0.6, -6, 6, inner - 0.6]) for (const z of [-24, -12, 0, 12, 24]) {
    const h = yL(LEVELS) - TH - SLAB;
    cub(x - 0.35, x + 0.35, SLAB, SLAB + h, z - 0.35, z + 0.35, COL);
  }
  // south front: stone piers + green fascia bands + lift shaft (merged into the deck mesh)
  for (let px = -24; px <= 24; px += 8) box(parts, cx + px - 0.7, SLAB, cz + HW - 0.35, cx + px + 0.7, yL(LEVELS) + 1.05, cz + HW, 0x9d968c);
  for (let L = 1; L <= LEVELS; L++) box(parts, cx - HW, yL(L) - 1.15, cz + HW - 0.35, cx + HW, yL(L) - 0.35, cz + HW, 0x1e7a4e);
  box(parts, cx - HW, SLAB, cz + HW - 0.35, cx + HW, SLAB + 0.5, cz + HW, 0x8f8a80);
  box(parts, cx - 2.2, SLAB, cz + HW - 0.5, cx + 2.2, yL(LEVELS) + 1.05, cz + HW + 0.5, 0x8f8a80);
  // scissor ramps
  for (let L = 0; L < LEVELS; L++) {
    const east = L % 2 === 0;
    const x = east ? inner + LANE / 2 : -inner - LANE / 2;
    const zA = east ? -RZ : RZ, zB = -zA;
    const y0 = yL(L), y1 = yL(L + 1), len = Math.abs(zB - zA);
    const ang = Math.atan2(y1 - y0, len), sl = Math.hypot(len, y1 - y0);
    const yaw = east ? 0 : Math.PI;
    const c = new THREE.Vector3(cx + x, (y0 + y1) / 2 - (TH / 2) / Math.cos(ang), cz + (zA + zB) / 2);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-ang, yaw, 0, 'YXZ'));
    world.createCollider(RAPIER.ColliderDesc.cuboid(LANE / 2 - 0.2, TH / 2, sl / 2 + 0.3).setTranslation(c.x, c.y, c.z).setRotation(q).setFriction(1.1));
    const g = new THREE.BoxGeometry(LANE - 0.4, TH, sl + 0.6);
    g.applyMatrix4(new THREE.Matrix4().compose(c, q, new THREE.Vector3(1, 1, 1)));
    parts.push(tint(g, RAMPC));
  }
  // one merged mesh for all standing deck parts
  const deckGeo = mergeGeos(parts, true);
  const deckMesh = new THREE.Mesh(deckGeo, mats.std({ color: 0xffffff, vertexColors: true }));
  deckMesh.name = 'carpark-decks';
  deckMesh.castShadow = true; deckMesh.receiveShadow = true;
  deckMesh.matrixAutoUpdate = false; deckMesh.updateMatrix();
  carpark.add(deckMesh);
  if (deckGeo.boundingSphere) cullByDistance(deckMesh, deckGeo.boundingSphere, 120);
  // one merged mesh for the glowing ceiling lights
  const lightGeo = mergeGeos(lightParts);
  const lightMesh = new THREE.Mesh(lightGeo, glowMat(0.85, 0.95, 1.0, 2.4));
  lightMesh.name = 'carpark-lights';
  carpark.add(lightMesh);
  if (lightGeo.boundingSphere) cullByDistance(lightMesh, lightGeo.boundingSphere, 120);
  // gold CARPARK sign over the front
  const signTex = canvasTex(512, 96, (g) => {
    g.fillStyle = '#0e3d27'; g.fillRect(0, 0, 512, 96); g.strokeStyle = '#f2c230'; g.lineWidth = 6; g.strokeRect(6, 6, 500, 84);
    g.fillStyle = '#f2c230'; g.font = '700 56px Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('CARPARK', 256, 52);
  });
  const signMat = hook(new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.5 }), 'carpark-sign-v1', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * (0.1 + 1.6 * uNight);');
  });
  const sign = new THREE.Mesh(new THREE.BoxGeometry(14, 2.2, 0.4), signMat);
  sign.position.set(cx, yL(LEVELS) + 2.0, cz + HW + 0.2);
  sign.name = 'carpark-sign';
  carpark.add(sign);
  cullByDistance(sign, new THREE.Sphere(sign.position.clone(), 8), 120);
  // deck lamps + lift lamp: one unique emissive material, only the lit deck lamp shows
  const lampMat = mats.unique({ color: 0x0a2a16, emissive: 0x2ee06a, emissiveIntensity: 1.6 });
  const lampGeo = new THREE.BoxGeometry(1.3, 0.55, 0.18);
  const lamps: THREE.Mesh[] = [];
  for (let d = 0; d < LEVELS; d++) {
    const m = new THREE.Mesh(lampGeo, lampMat);
    m.position.set(cx - 12 + d * 8, yL(d + 1) - 1.75, cz + HW + 0.12);
    m.name = `carpark-deck-lamp-${d + 1}`;
    m.visible = d === 0;
    carpark.add(m); lamps.push(m);
  }
  const liftLamp = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.55, 0.18), lampMat);
  liftLamp.position.set(cx, 2.3, cz + HW + 0.12);
  liftLamp.name = 'carpark-lift-lamp';
  carpark.add(liftLamp);
  const LIFT_X = cx, LIFT_Z = cz + HW + 3;
  const ring = inst.add('ring', { x: LIFT_X, y: SLAB + 0.04, z: LIFT_Z, scale: 1.4, color: 0x2ee06a, owner: carpark });
  // front dressing: 6 PropKit props on the slab in front of the building
  props.add(carpark, 'neon', { x: cx - 12, y: 7.5, z: cz + HW + 0.3, text: 'CARPARK', color: 0x2ee06a });
  props.add(carpark, 'lamp', { x: cx + 15, z: LIFT_Z + 0.5 });
  props.add(carpark, 'floodlight', { x: cx + 19, z: LIFT_Z + 0.5, rotY: Math.PI });
  props.add(carpark, 'desk', { x: cx - 15, z: LIFT_Z + 0.5, rotY: 0.2, text: 'LIFT' });
  props.add(carpark, 'crates', { x: cx - 21, z: LIFT_Z + 0.5 });
  props.add(carpark, 'cones', { x: cx + 7, z: LIFT_Z + 0.5 });
  // The Lit Deck: deck light cycles, lift offer starts a 120 s shift, deck-lamp offers take cars.
  const KINDS = ['sedan', 'hatchback-sports', 'suv', 'sports', 'van', 'muscle'].filter((k) => k in VEHICLE_SPECS);
  const blip = { x: LIFT_X, z: LIFT_Z, color: '#2ee06a', size: 8 };
  let lit = 0, cycleT = 0, prevMs = 0, active = false, taken = 0, clean = true, left = 0, cool = 0;
  let parked = false, hudEl: HTMLDivElement | null = null, lastTxt = '';
  const shiftCars: Vehicle[] = [];
  const setHud = (g: any, s: string) => {
    if (s === lastTxt) return; lastTxt = s;
    if (!hudEl && g?.hud?.region) { hudEl = document.createElement('div'); hudEl.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center'; g.hud.region('bc').appendChild(hudEl); }
    if (hudEl) { hudEl.textContent = s; hudEl.style.display = s ? '' : 'none'; }
  };
  const endShift = (g: any, done: boolean, why: string) => {
    if (!active) return; active = false; setHud(g, '');
    for (const v of shiftCars) if (!v.destroyed && g.player.vehicle !== v) g.removeVehicle(v);
    shiftCars.length = 0;
    if (done && clean) { g.bus.emit('cash', { amount: PAY.job, reason: 'lit deck shift' }); g.bus.emit('mission', { kind: 'pass', id: 'carpark-lit-deck' }); g.hud.toast('SHIFT BANKED', `${PAY.job} dollars - 6 clean takes`); }
    else if (done) { g.bus.emit('cash', { amount: PAY.petty, reason: 'lit deck shift' }); g.bus.emit('mission', { kind: 'fail', id: 'carpark-lit-deck' }); g.hud.toast('SHIFT DONE', 'Mixed decks - only petty pay'); }
    else { g.bus.emit('mission', { kind: 'fail', id: 'carpark-lit-deck' }); g.hud.toast('SHIFT LOST', why); }
  };
  const startShift = (g: any) => {
    if (active || !charge(g, PAY.petty, 'lit deck shift')) { if (!active) g.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    active = true; taken = 0; clean = true; left = 120; cool = 0;
    g.bus.emit('mission', { kind: 'start', id: 'carpark-lit-deck', text: 'Take 6 cars from the glowing deck' });
    g.hud.toast('LIT DECK SHIFT', 'Take 6 cars from the glowing deck');
  };
  const takeDeck = (g: any, d: number) => {
    if (!active || cool > 0) return; cool = 1.2;
    if (d !== lit) { clean = false; left -= 10; g.hud.toast('DARK DECK', '-10 seconds - wait for the light'); }
    else g.hud.toast(`DECK ${d + 1} LIT`, 'Clean take');
    taken++;
    if (KINDS.length) { const v = g.spawnVehicle(KINDS[(taken - 1) % KINDS.length], new THREE.Vector3(cx - 18 + (taken - 1) * 6, 0.9, -89.5), 0, 0x2a6fd8); v.input.handbrake = true; shiftCars.push(v); }
    (g as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5 });
    if (taken >= 6) endShift(g, true, '');
  };
  const tick = () => {
    requestAnimationFrame(tick);
    const g: any = (window as any).game, now = performance.now();
    const dt = prevMs ? Math.min(0.1, (now - prevMs) / 1000) : 0; prevMs = now;
    const cam = g?.gfx?.camera?.position;
    if (!g?.player || !cam || (cam.x - cx) ** 2 + (cam.z - cz) ** 2 > 300 * 300) return;
    cycleT += dt;
    if (cycleT >= 2.5) { cycleT -= 2.5; lit = (lit + 1) % LEVELS; for (let d = 0; d < LEVELS; d++) lamps[d].visible = d === lit; }
    lampMat.emissiveIntensity = 1.4 + Math.sin(now / 250) * 0.5;
    if (!parked && KINDS.length) {
      parked = true;
      const v = g.spawnVehicle(KINDS[0], new THREE.Vector3(cx + 8, 0.9, -89.5), 0, 0x2a6fd8);
      v.input.handbrake = true;
    }
    const p = g.player.position;
    if (active) {
      left -= dt; cool -= dt;
      if (left <= 0) { endShift(g, false, 'Out of time'); return; }
      g.frameBlips.push(blip);
      setHud(g, `LIT DECK ${lit + 1} - ${taken}/6 - ${Math.ceil(left)}s`);
      if (!g.dead && !g.player.vehicle && cool <= 0) {
        for (let d = 0; d < LEVELS; d++) {
          const lx = cx - 12 + d * 8;
          if ((p.x - lx) ** 2 + (p.z - LIFT_Z) ** 2 < 30 * 30)
            g.interact?.offer({ id: `carpark-deck-${d}`, x: lx, y: 1, z: LIFT_Z, r: 4.5, priority: 3, label: d === lit ? `Take from DECK ${d + 1} - LIT` : `Take from DECK ${d + 1} - DARK -10s`, act: () => takeDeck(g, d) });
        }
      }
    } else {
      setHud(g, '');
      if (!g.dead && !g.player.vehicle && (p.x - LIFT_X) ** 2 + (p.z - LIFT_Z) ** 2 < 36)
        g.interact?.offer({ id: 'carpark-lit-deck', x: LIFT_X, y: 1, z: LIFT_Z, r: 4, priority: 3, label: `Lit Deck Shift - ${PAY.petty} dollars, 6 cars`, act: () => startShift(g) });
    }
  };
  requestAnimationFrame(tick);
  void ring;
  // rooftop launch: kicker heading north (-z) through the parapet gap, over the road
  addRamp(group, world, ramps, 'Car Park Roof Jump', cx, yL(LEVELS), cz - HW + 16, Math.PI, 12, 8, 2.4);
  landmarks.push({ name: 'Midline Multi-Storey', position: new THREE.Vector3(cx, SLAB, cz) });
  landmarks.push({ name: 'Car Park Roof Jump', position: new THREE.Vector3(cx, yL(LEVELS), cz - HW + 4) });
}
