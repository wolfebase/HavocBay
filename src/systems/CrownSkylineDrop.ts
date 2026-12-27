import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';

// Drift Catch at (-12, -123), on the pavement west of street x = 0.
// The fun is: the crate fights the wind. A crate drops from the sky, a gust
// shoves it sideways mid-fall and it tumbles to a new landing, so you chase
// the drift shown by the ring instead of standing on a fixed drop point.
// One offer starts a 180-second run for PAY.petty. Catch the crate with a tap
// offer inside the ring after each gust: 6 clean catches bank PAY.job. A
// crate left to land hard costs PAY.petty and 10 heat.
const CX = -12, CZ = -123;
const CATCH_R = 3;          // ring radius (m) - catch inside it
const FALL_H = 18;          // drop height (m)
const FALL_T = 4.5;         // seconds from release to ground
const SETTLE_T = 3.5;       // seconds to catch a landed crate
const GUST_AT = 1.4;        // seconds into the fall when the gust hits
const RUN_T = 180;
const NEED = 6;
const NEAR = 300;           // skip everything beyond this

function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return geo;
}

export class CrownSkylineDrop implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private crateMesh: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private ring: InstHandle;
  private shadow: InstHandle;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private phase: 'falling' | 'settled' | 'wait' = 'wait';
  private phaseT = 0;
  private runT = 0;
  private catches = 0;
  private gustDone = false;
  private cx = CX; private cy = FALL_H; private cz = CZ; // crate position
  private vx = 0; private vz = 0;                         // horizontal drift (m/s)
  private rotX = 0; private rotY = 0;
  private lx = CX; private lz = CZ;                       // predicted landing
  private lastCrateX = NaN; private lastCrateY = NaN; private lastCrateZ = NaN;
  private lastRotX = NaN; private lastRotY = NaN; private lastCrateVis = false;
  private lastRingX = NaN; private lastRingZ = NaN; private lastRingVis = false;
  private lastShadowX = NaN; private lastShadowZ = NaN; private lastShadowVis = false;
  private lastGroupVis = true;
  private geos: THREE.BufferGeometry[] = [];
  // Three materials only: shared vertex-colour for the hero front + crate,
  // unlit vertex-colour for glow inlays, one unique emissive for the lamp.
  private standingMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 });
  private glowMat = mats.basic({ vertexColors: true });
  private lampMat = mats.unique({ color: 0x331a00, emissive: 0xffa02e, emissiveIntensity: 1, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).crownSkylineDrop = this;
    this.group.name = 'crown-skyline-drop';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: CATCH_R, color: 0x3cdc5a, owner: this.group, visible: true });
    this.lastRingVis = true; this.lastRingX = CX; this.lastRingZ = CZ;
    this.shadow = inst.add('shadow', { x: CX, y: 0.04, z: CZ, scale: 1.3, color: 0x000000, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    // One real parked car at the kerb (off the driving lane).
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback-sports';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(-10.5, 0.9, CZ - 7.5), Math.PI / 2, 0x1f8a4a);
    this.car.input.handbrake = true;
  }

  busy() { return this.running; }

  private build() {
    // ONE merged hero mesh: stone catch front, windsock mast, landing rail,
    // catch slab and gold trim - all vertex colours, one material.
    const f: THREE.BufferGeometry[] = [];
    // Catch slab + steps.
    f.push(part(new THREE.BoxGeometry(11, 0.18, 11), 0x8f8b82, CX, 0.09, CZ));
    f.push(part(new THREE.BoxGeometry(9.4, 0.1, 9.4), 0xa39d92, CX, 0.23, CZ));
    f.push(part(new THREE.BoxGeometry(11.4, 0.3, 0.5), 0x7c776d, CX, 0.15, CZ - 5.7));
    // Stone catch front (west face, facing the road / show spot).
    f.push(part(new THREE.BoxGeometry(0.8, 2.7, 11), 0x9a9488, CX - 5.4, 1.35, CZ));
    f.push(part(new THREE.BoxGeometry(1.1, 0.35, 11.4), 0xb5ad9e, CX - 5.4, 2.85, CZ));
    f.push(part(new THREE.BoxGeometry(1.0, 0.3, 11.4), 0x6e685e, CX - 5.4, 0.15, CZ));
    for (const dz of [-4.4, 0, 4.4]) {
      f.push(part(new THREE.BoxGeometry(0.28, 2.7, 0.7), 0x8a8478, CX - 4.95, 1.35, CZ + dz));
      f.push(part(new THREE.BoxGeometry(0.3, 0.22, 0.9), 0xc9a227, CX - 4.95, 2.6, CZ + dz));
    }
    // Gold trim strip + green inlay band on the front face.
    f.push(part(new THREE.BoxGeometry(0.06, 0.18, 10.4), 0xc9a227, CX - 4.97, 2.15, CZ));
    f.push(part(new THREE.BoxGeometry(0.06, 0.5, 10.4), 0x1f8a4a, CX - 4.97, 1.45, CZ));
    // Windsock mast (west corner): pole, crossarm, static sock cone.
    f.push(part(new THREE.CylinderGeometry(0.09, 0.13, 7.2, 8), 0x5a6168, CX - 4.6, 3.6, CZ - 4.6));
    f.push(part(new THREE.BoxGeometry(0.12, 0.12, 2.2), 0x5a6168, CX - 4.6, 6.9, CZ - 3.9));
    f.push(part(new THREE.CylinderGeometry(0.28, 0.42, 1.7, 8), 0xffd23f, CX - 4.6, 6.75, CZ - 2.9, Math.PI / 2, 0, 0));
    f.push(part(new THREE.CylinderGeometry(0.18, 0.3, 0.7, 8), 0x1f8a4a, CX - 4.6, 6.75, CZ - 2.1, Math.PI / 2, 0, 0));
    f.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.5), 0x6e685e, CX - 4.6, 0.25, CZ - 4.6));
    // Landing rail (east edge, facing the kerb): posts + two rails.
    for (let i = 0; i < 6; i++) f.push(part(new THREE.BoxGeometry(0.16, 1.0, 0.16), 0x6d7d84, CX + 4.6, 0.5, CZ - 5 + i * 2));
    f.push(part(new THREE.BoxGeometry(0.1, 0.1, 10.2), 0x9aa4ad, CX + 4.6, 1.0, CZ));
    f.push(part(new THREE.BoxGeometry(0.1, 0.08, 10.2), 0xc9a227, CX + 4.6, 0.55, CZ));
    const heroGeo = merge(f);
    if (heroGeo) {
      this.geos.push(heroGeo);
      const hero = new THREE.Mesh(heroGeo, this.standingMat);
      hero.castShadow = false; hero.receiveShadow = true; hero.matrixAutoUpdate = false; hero.updateMatrix();
      this.group.add(hero);
    }
    // Glow inlays: front-face light strip + rail caps, unlit.
    const g: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(0.05, 0.1, 10.2), 0xffd23f, CX - 4.94, 1.95, CZ),
      part(new THREE.BoxGeometry(0.05, 0.1, 10.2), 0x3cdc5a, CX - 4.94, 0.85, CZ),
    ];
    for (let i = 0; i < 6; i++) g.push(part(new THREE.BoxGeometry(0.2, 0.08, 0.2), 0xffd23f, CX + 4.6, 1.05, CZ - 5 + i * 2));
    const glowGeo = merge(g);
    if (glowGeo) {
      this.geos.push(glowGeo);
      const glow = new THREE.Mesh(glowGeo, this.glowMat);
      glow.castShadow = false; glow.matrixAutoUpdate = false; glow.updateMatrix();
      this.group.add(glow);
    }
    // Front lamp: one small box on the unique emissive material.
    const lampGeo = new THREE.BoxGeometry(0.14, 0.5, 1.4);
    this.geos.push(lampGeo);
    this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampMesh.position.set(CX - 4.9, 1.45, CZ);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
    // Crate: green-and-gold box with lid, straps and corner caps.
    const c: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(1.5, 1.1, 1.5), 0x1f8a4a, 0, 0, 0),
      part(new THREE.BoxGeometry(1.58, 0.2, 1.58), 0xc9a227, 0, 0.62, 0),
      part(new THREE.BoxGeometry(1.56, 0.16, 0.26), 0x3d3d42, 0, 0.15, 0.63),
      part(new THREE.BoxGeometry(1.56, 0.16, 0.26), 0x3d3d42, 0, 0.15, -0.63),
      part(new THREE.BoxGeometry(0.26, 0.16, 1.56), 0x3d3d42, 0.63, 0.15, 0),
      part(new THREE.BoxGeometry(0.26, 0.16, 1.56), 0x3d3d42, -0.63, 0.15, 0),
      part(new THREE.BoxGeometry(0.22, 0.22, 0.22), 0xffd23f, 0.65, 0.65, 0.65),
      part(new THREE.BoxGeometry(0.22, 0.22, 0.22), 0xffd23f, -0.65, 0.65, -0.65),
    ];
    const crateGeo = merge(c);
    if (crateGeo) {
      this.geos.push(crateGeo);
      this.crateMesh = new THREE.Mesh(crateGeo, this.standingMat);
      this.crateMesh.castShadow = false;
      this.crateMesh.visible = false;
      this.group.add(this.crateMesh);
    }
    // Six PropKit props: DROP neon on the front, lamp, floodlight, cones,
    // sign and barrier - all on the pavement, off the driving lanes.
    props.add(this.group, 'neon', { x: CX - 4.75, y: 2.3, z: CZ, rotY: Math.PI / 2, text: 'DROP', color: 0xffc02e });
    props.add(this.group, 'lamp', { x: CX + 4.3, z: CZ + 5.2, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 4.3, z: CZ - 5.2, rotY: Math.PI / 2, color: 0x3cdc5a });
    props.add(this.group, 'cones', { x: CX, z: CZ - 4.4, rotY: Math.PI / 2, color: 0xff7a1a });
    props.add(this.group, 'sign', { x: CX - 2.5, z: CZ + 5.4, rotY: Math.PI / 2, text: 'DRIFT\nCATCH', color: 0x1f8a4a });
    props.add(this.group, 'barrier', { x: CX, z: CZ + 3.6, rotY: Math.PI / 2, color: 0xffc02e });
  }

  start() {
    if (this.disposed || this.running) return;
    if (!charge(this.game, PAY.petty, 'drift catch entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to run the drop`);
      return;
    }
    this.running = true;
    this.catches = 0;
    this.runT = RUN_T;
    this.phase = 'wait'; this.phaseT = 0.6;
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-skyline-drop', text: `Drift Catch - ${NEED} clean catches` });
    this.game.hud.toast('DRIFT CATCH', `Follow the gust - ${NEED} clean catches pay ${PAY.job} dollars`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.phase = 'wait';
    this.setCrateVisible(false);
    this.showRingAt(CX, CZ);
    this.setShadowVis(false);
    this.setHud('');
  }

  private sampleWind() {
    // Real weather wind when present, else a fresh compass gust.
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w && (w.x !== 0 || w.z !== 0)) return { x: w.x, z: w.z };
    const a = Math.random() * Math.PI * 2;
    const s = 2.5 + Math.random() * 3;
    return { x: Math.cos(a) * s, z: Math.sin(a) * s };
  }

  private release() {
    const w = this.sampleWind();
    // Release upwind of the pad centre, drifting downwind from there.
    this.cx = CX - w.x * 1.2; this.cz = CZ - w.z * 1.2; this.cy = FALL_H;
    this.vx = w.x * 0.8; this.vz = w.z * 0.8;
    this.rotX = Math.random() * 0.6; this.rotY = Math.random() * 0.6;
    this.gustDone = false;
    this.phase = 'falling'; this.phaseT = FALL_T;
    this.setShadowVis(true);
  }

  private gust() {
    // The gust: stronger, new direction, shoves the falling crate sideways.
    const w = this.sampleWind();
    const a = Math.atan2(w.z, w.x) + (Math.random() < 0.5 ? 0.5 : -0.5);
    const s = 6.5 + Math.random() * 3.5;
    this.vx = Math.cos(a) * s; this.vz = Math.sin(a) * s;
    this.game.hud.toast('GUST!', 'The crate is drifting - chase the ring');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(this.cx, 2, this.cz) }); } catch { /* optional */ }
  }

  private land() {
    this.phase = 'settled'; this.phaseT = SETTLE_T;
    this.cy = 0.55;
    this.lx = this.cx; this.lz = this.cz;
    this.showRingAt(this.lx, this.lz);
    this.game.hud.toast('CRATE DOWN', 'Tap to catch it inside the ring');
  }

  private catchCrate() {
    if (!this.running || this.phase !== 'settled') return;
    const p = this.game.player.position;
    if ((p.x - this.lx) ** 2 + (p.z - this.lz) ** 2 > CATCH_R * CATCH_R) return;
    this.catches++;
    this.game.hud.toast('CLEAN CATCH', `${this.catches}/${NEED} - chase the next drift`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.lx, 1, this.lz) }); } catch { /* optional */ }
    this.setCrateVisible(false);
    this.showRingAt(CX, CZ);
    this.setShadowVis(false);
    if (this.catches >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'drift catch - 6 clean catches' });
      this.game.hud.toast('DRIFT CATCH BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-skyline-drop', text: 'Drift Catch banked' });
      this.stop();
      return;
    }
    this.phase = 'wait'; this.phaseT = 0.5;
  }

  private hardLanding() {
    const lost = takeUpTo(this.game, PAY.petty, 'hard landing');
    try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
    this.game.hud.toast('HARD LANDING', lost > 0 ? `-${lost} dollars and 10 heat` : '10 heat - you missed the ring');
    this.game.bus.emit('mission', { kind: 'fail', id: 'crown-skyline-drop', text: 'Hard landing' });
    this.setCrateVisible(false);
    this.showRingAt(CX, CZ);
    this.setShadowVis(false);
    this.phase = 'wait'; this.phaseT = 0.6;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
  private setCrateVisible(v: boolean) {
    if (v === this.lastCrateVis || !this.crateMesh) return;
    this.lastCrateVis = v; this.crateMesh.visible = v;
  }
  private showCrate() {
    this.setCrateVisible(true);
    if (this.cx !== this.lastCrateX || this.cy !== this.lastCrateY || this.cz !== this.lastCrateZ || this.rotX !== this.lastRotX || this.rotY !== this.lastRotY) {
      if (this.crateMesh) { this.crateMesh.position.set(this.cx, this.cy, this.cz); this.crateMesh.rotation.set(this.rotX, this.rotY, 0); }
      this.lastCrateX = this.cx; this.lastCrateY = this.cy; this.lastCrateZ = this.cz;
      this.lastRotX = this.rotX; this.lastRotY = this.rotY;
    }
  }
  private showRingAt(x: number, z: number) {
    if (!this.lastRingVis) { this.ring.setVisible(true); this.lastRingVis = true; }
    if (x !== this.lastRingX || z !== this.lastRingZ) {
      this.ring.set(x, 0.06, z, CATCH_R); this.lastRingX = x; this.lastRingZ = z;
    }
  }
  private showShadow() {
    if (!this.lastShadowVis) { this.shadow.setVisible(true); this.lastShadowVis = true; }
    if (this.cx !== this.lastShadowX || this.cz !== this.lastShadowZ) {
      this.shadow.set(this.cx, 0.04, this.cz, 1.3); this.lastShadowX = this.cx; this.lastShadowZ = this.cz;
    }
  }
  private setShadowVis(v: boolean) {
    if (v === this.lastShadowVis) return;
    this.lastShadowVis = v; this.shadow.setVisible(v);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      const p0 = this.game.player.position;
      if ((p0.x - CX) ** 2 + (p0.z - CZ) ** 2 > 60 * 60 && this.lastGroupVis) { this.lastGroupVis = false; this.group.visible = false; }
      return;
    }
    if (!this.lastGroupVis) { this.lastGroupVis = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    // Front lamp pulses on its one unique emissive material.
    this.lampMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3.2) * 0.55;
    const p = this.game.player.position;
    if (!this.running) {
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'crown-skyline-drop', x: CX, y: 1, z: CZ, r: 7, priority: 3,
          label: `Start Drift Catch - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 400) this.setHud('Drift Catch - catch the crate where the gust takes it');
      else this.setHud('');
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.runT -= d;
    if (this.runT <= 0) {
      this.game.hud.toast('TIME UP', `${this.catches}/${NEED} clean catches - no bank`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-skyline-drop', text: 'Drift Catch time up' });
      this.stop();
      return;
    }
    this.phaseT -= d;
    if (this.phase === 'wait') {
      if (this.phaseT <= 0) this.release();
    } else if (this.phase === 'falling') {
      const elapsed = FALL_T - Math.max(0, this.phaseT);
      if (!this.gustDone && elapsed >= GUST_AT) { this.gustDone = true; this.gust(); }
      this.cy = Math.max(0.55, FALL_H * (1 - elapsed / FALL_T));
      this.cx += this.vx * d; this.cz += this.vz * d;
      // Keep the landing on the pavement west of the street.
      this.cx = Math.max(CX - 5, Math.min(CX + 4.6, this.cx));
      this.cz = Math.max(CZ - 5, Math.min(CZ + 5, this.cz));
      this.rotX += d * 3.1; this.rotY += d * 2.2;
      this.showCrate();
      this.showShadow();
      this.showRingAt(this.cx, this.cz);
      this.setHud(`GUST DRIFT - ${this.catches}/${NEED}, ${Math.ceil(this.runT)}s left`);
      if (this.phaseT <= 0) this.land();
    } else if (this.phase === 'settled') {
      this.showCrate();
      this.showRingAt(this.lx, this.lz);
      if (!this.game.player.vehicle && !this.game.dead && (p.x - this.lx) ** 2 + (p.z - this.lz) ** 2 <= CATCH_R * CATCH_R) {
        (this.game as any).interact?.offer({
          id: 'crown-skyline-drop-catch', x: this.lx, y: 1, z: this.lz, r: CATCH_R, priority: 9,
          label: `Catch the crate - ${this.catches + 1}/${NEED}`,
          act: () => this.catchCrate(),
        });
      }
      this.setHud(`CRATE DOWN - catch it, ${this.catches}/${NEED}, ${Math.ceil(this.phaseT)}s`);
      if (this.phaseT <= 0) this.hardLanding();
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, phase: this.phase, catches: this.catches, runT: Math.round(this.runT * 10) / 10, crate: [Math.round(this.cx * 10) / 10, Math.round(this.cy * 10) / 10, Math.round(this.cz * 10) / 10] };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { this.game.removeVehicle(this.car); this.car = null; }
    this.ring.remove();
    this.shadow.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.lampMat.dispose();
    delete (this.game as any).crownSkylineDrop;
  }
}
