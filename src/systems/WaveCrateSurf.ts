// clearing: 120
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props, chamferBox } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1196, CZ = -902;
const NEAR = 300;
const LEN = 90;                       // ramp length (m) along +x
const HALF_W = 7;                     // half width of the face
const TOP_Y = 31.5;                   // crate face height at the top
const DROP = 0.09;                    // gentle fall per metre
const RING_S = [18, 38, 58, 78];      // crest positions along the ramp
const RUN_TIME = 240;                 // 4 minutes
const START_X = CX - 16, START_Z = CZ;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function faceY(s: number, lat: number): number {
  // The wave face: a falling slope with a rolling crest bump that travels nowhere - the crate does the riding.
  const crest = Math.sin(s * 0.32) * 1.1 * Math.exp(-s / 55) + Math.sin(s * 0.11) * 0.5;
  const edge = 1 - Math.min(1, Math.max(0, (Math.abs(lat) - 4.5) / 2.5)) * 0.55; // lips fall away at the edges
  return TOP_Y - s * DROP + crest * edge;
}

export class WaveCrateSurf implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private crate = new THREE.Group();
  private rings!: InstBatch;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#37e0ff', size: 9 };
  private disposed = false;
  private running = false;
  private s = 0; private lat = 0; private speed = 0; private runT = 0;
  private ringState: number[] = [-1, -1, -1, -1]; // -1 pending, 1 banked, 0 missed / cut
  private banked = 0; private cuts = 0; private wipes = 0;
  private brakeHeld = false;
  private edgeT = 0;
  private gy = 29.3;

  constructor(private game: Game) {
    (game as any).waveCrateSurf = this;
    this.group.name = 'wave-crate-surf';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.buildRamp();
    this.buildCrate();
    this.buildProps();
    this.rings = inst.batch('ring', 4, { owner: this.group, base: _m.makeScale(3.4, 3.4, 3.4), color: 0xffd23f });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(START_X + RING_S[i], faceY(RING_S[i], 0) + 0.15, START_Z);
      this.rings.setMatrixAt(i, _m);
    }
    this.crate.position.set(START_X, faceY(0, 0) + 0.9, START_Z);
    this.crate.rotation.y = Math.PI / 2;
    this.group.add(this.crate);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9ff3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
  }

  private buildRamp() {
    const segS = 36, segL = 6;
    const pos: number[] = [], idx: number[] = [];
    for (let i = 0; i <= segS; i++) {
      const s = (i / segS) * LEN;
      for (let j = 0; j <= segL; j++) {
        const lat = -HALF_W + (j / segL) * HALF_W * 2;
        pos.push(START_X + s, faceY(s, lat), START_Z + lat);
      }
    }
    for (let i = 0; i < segS; i++) for (let j = 0; j < segL; j++) {
      const a = i * (segL + 1) + j, b = a + segL + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    this.geos.push(geo);
    const face = new THREE.Mesh(geo, mats.std({ color: 0x3fa8bd, roughness: 0.55, metalness: 0.05 }));
    face.receiveShadow = true; face.castShadow = false; face.matrixAutoUpdate = false; face.updateMatrix();
    face.userData.noBatch = true;
    this.group.add(face);

    // Foam crest strips + side berms, merged into one mesh per material.
    const foam: THREE.BufferGeometry[] = [], berm: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const s = RING_S[i];
      const g = chamferBox(4.2, 0.35, HALF_W * 2 - 1);
      g.translate(START_X + s, faceY(s, 0) + 0.35, START_Z);
      foam.push(g);
    }
    for (const side of [-1, 1]) {
      for (let i = 0; i < 6; i++) {
        const s = 8 + i * 15;
        const g = chamferBox(13, 1.4, 1.6);
        g.translate(START_X + s, faceY(s, side * (HALF_W + 0.4)) + 0.3, START_Z + side * (HALF_W + 0.4));
        berm.push(g);
      }
    }
    const foamGeo = mergeGeometries(foam, false); foam.forEach((g) => g.dispose());
    if (foamGeo) { this.geos.push(foamGeo); const m = new THREE.Mesh(foamGeo, mats.basic({ color: 0xeafcff })); m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    const bermGeo = mergeGeometries(berm, false); berm.forEach((g) => g.dispose());
    if (bermGeo) { this.geos.push(bermGeo); const m = new THREE.Mesh(bermGeo, mats.std({ color: 0x8a7a5a, roughness: 0.9 })); m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
  }

  private buildCrate() {
    const parts: THREE.BufferGeometry[] = [];
    const body = chamferBox(1.7, 1.1, 1.7); body.translate(0, 0.75, 0); parts.push(body);
    const lid = chamferBox(1.85, 0.22, 1.85); lid.translate(0, 1.42, 0); parts.push(lid);
    const board = chamferBox(1.9, 0.12, 0.9); board.translate(0, 0.12, 0); parts.push(board);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd89a3a, roughness: 0.75 }));
    mesh.castShadow = true;
    this.crate.add(mesh);
    const strap = new THREE.Mesh(chamferBox(1.78, 1.05, 0.3), mats.std({ color: 0x2f7fd8, roughness: 0.6 }));
    strap.position.set(0, 0.75, 0); strap.castShadow = false;
    this.crate.add(strap);
    const flag = new THREE.Mesh(chamferBox(0.08, 1.1, 0.6), mats.basic({ color: 0xff4a3d }));
    flag.position.set(-0.85, 2.2, 0); flag.castShadow = false;
    this.crate.add(flag);
    const fin = new THREE.Mesh(chamferBox(0.1, 0.7, 0.55), mats.basic({ color: 0x37e0ff }));
    fin.position.set(0.95, 0.45, 0); fin.castShadow = false;
    this.crate.add(fin);
    this.crate.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) this.geos.push(m.geometry); });
  }

  private buildProps() {
    const gy = this.gy;
    props.add(this.group, 'stall', { x: CX - 4, z: CZ - 12, y: gy, rotY: 0.35, text: 'WAVE CRATE', color: 0x37e0ff });
    props.add(this.group, 'lamp', { x: CX - 10, z: CZ - 11, y: gy });
    props.add(this.group, 'floodlight', { x: CX - 12, z: CZ + 8, y: gy, rotY: Math.PI / 4, color: 0x37e0ff });
    props.add(this.group, 'gantry', { x: START_X + 2, z: CZ, y: gy + 1.6, text: 'WAVE CRATE', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 8, z: CZ - 9, y: gy, rotY: 0.3 });
    props.add(this.group, 'pallets', { x: CX + 4, z: CZ - 12, y: gy, rotY: -0.2 });
    props.add(this.group, 'barrels', { x: CX - 13, z: CZ + 4, y: gy, rotY: 0.5, color: 0x37e0ff });
    props.add(this.group, 'cones', { x: START_X + 4, z: CZ - 9, y: gy });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.running || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'wave crate entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to ride`); return; }
    this.running = true; this.s = 0; this.lat = 0; this.speed = 6; this.runT = RUN_TIME;
    this.ringState = [-1, -1, -1, -1]; this.banked = 0; this.cuts = 0;
    for (let i = 0; i < 4; i++) this.rings.setColorAt(i, _c.setHex(0xffd23f));
    this.game.bus.emit('mission', { kind: 'start', id: 'wave-crate-surf', text: 'Ride the wave face to the bottom' });
    this.game.hud.toast('WAVE CRATE', 'W rides, A/D steer, hold E at the crest');
  }

  private stop() { this.running = false; this.setHud(''); }

  private finish(wiped: boolean) {
    this.running = false;
    if (wiped) {
      this.wipes++;
      const lost = takeUpTo(this.game, PAY.petty, 'wave crate wipeout');
      this.game.hud.toast('WIPEOUT', lost > 0 ? `-${lost} dollars` : 'The crate cartwheels off the face');
      this.game.bus.emit('mission', { kind: 'fail', id: 'wave-crate-surf' });
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', { volume: 0.5, position: this.crate.position.clone() });
    } else if (this.banked >= 4) {
      if (this.cuts === 0) { this.game.bus.emit('cash', { amount: PAY.score, reason: 'clean wave crate run' }); this.game.hud.toast('CLEAN RUN', `+${PAY.score} dollars - no cuts`); }
      else { this.game.bus.emit('cash', { amount: PAY.job, reason: 'wave crate run' }); this.game.hud.toast('FOUR RINGS', `+${PAY.job} dollars`); }
      this.game.bus.emit('mission', { kind: 'pass', id: 'wave-crate-surf' });
    } else {
      this.game.hud.toast('RUN OVER', `${this.banked} of 4 rings banked`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'wave-crate-surf' });
    }
    this.setHud('');
  }

  private step(d: number) {
    const inp = this.game.input;
    const throttle = inp?.axis('KeyS', 'KeyW') ?? 0;
    const steer = inp?.axis('KeyA', 'KeyD') ?? 0;
    (this.game as any).interact?.line?.('Hold the crate back', 1);
    this.brakeHeld = !!inp?.down('KeyE');
    // The wave carries you for free; W adds push, S lets the face hold you back.
    const wavePush = Math.sin(this.game.time * 0.9 + this.s * 0.05) * (0.6 + this.speed * 0.09);
    this.lat += (steer * Math.max(2.2, 3.6 - this.speed * 0.05) + wavePush * (this.brakeHeld ? 0.55 : 1)) * d;
    if (this.lat > HALF_W - 0.4) this.lat = HALF_W - 0.4;
    if (this.lat < -HALF_W + 0.4) this.lat = -HALF_W + 0.4;
    if (Math.abs(this.lat) > 6.4) { this.edgeT += d; if (this.edgeT > 1.2) { this.finish(true); return; } }
    else this.edgeT = 0;
    if (this.brakeHeld) this.speed = Math.max(3.5, this.speed - 11 * d);
    else this.speed = Math.min(21, this.speed + (1.6 + throttle * 3.2 + Math.max(0, -throttle) * -2.4) * d);
    this.s += this.speed * d;
    this.runT -= d;

    for (let i = 0; i < 4; i++) {
      if (this.ringState[i] !== -1 || this.s < RING_S[i] - 2.4 || this.s > RING_S[i] + 2.4) continue;
      // Banked only on the face: centred and under control (braking keeps you on it).
      if (Math.abs(this.lat) <= 3.5 && (this.brakeHeld || this.speed <= 14)) {
        this.ringState[i] = 1; this.banked++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crest ring' });
        this.game.hud.toast('CREST BANKED', `+${PAY.petty} dollars - ${this.banked} of 4`);
        this.rings.setColorAt(i, _c.setHex(0x3cdc5a));
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.crate.position.clone() });
      } else {
        this.ringState[i] = 0; this.cuts++;
        this.game.hud.toast('CUT ACROSS', 'Stay on the face, brake at the crest');
        this.rings.setColorAt(i, _c.setHex(0xff5544));
      }
    }
    if (this.s >= LEN) { this.finish(false); return; }
    if (this.runT <= 0) { this.finish(false); return; }

    const x = START_X + this.s, y = faceY(this.s, this.lat), z = START_Z + this.lat;
    this.crate.position.set(x, y + 0.85, z);
    this.crate.rotation.y = Math.PI / 2 + this.lat * 0.04;
    this.crate.rotation.z = Math.sin(this.game.time * 5) * 0.03;
    const p = this.game.player.position;
    p.set(x, y + 1.6, z);
    this.game.player.facing = Math.PI / 2;
    this.setHud(`WAVE ${this.banked}/4 - ${Math.ceil(this.runT)}s - ${this.brakeHeld ? 'BRAKING' : this.speed > 16 ? 'TOO FAST' : Math.abs(this.lat) <= 3.5 ? 'ON THE FACE' : 'CUTTING ACROSS'}`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; if (this.running) this.stop(); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    if (this.open() && !this.running && !this.game.player.vehicle && !this.game.dead
      && (p.x - (CX - 4)) ** 2 + (p.z - (CZ - 12)) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'wave-crate-surf', x: CX - 4, y: this.gy + 1, z: CZ - 12, r: 6, priority: 3,
        label: `Ride the wave crate - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    if (this.running) this.step(Math.min(dt, 0.05));
    else if (!this.disposed) this.setHud('');
    if (this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 160 * 160) this.game.frameBlips.push(this.blip);
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, rings: this.banked, cuts: this.cuts, wipes: this.wipes, speed: Math.round(this.speed), s: Math.round(this.s), open: this.open(), runT: Math.max(0, Math.ceil(this.runT)) };
  }

  dispose() {
    this.disposed = true; this.running = false;
    this.rings?.dispose();
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).waveCrateSurf;
  }
}
