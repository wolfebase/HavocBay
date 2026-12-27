/**
 * S4169 - Neon Strip race start on the pavement east of street x = 164, at 176, 369.
 * The rival is the gate: the start gate only opens while the rival drifts wide,
 * so you launch on his slide and not on a light. A straight-line launch costs
 * 10 s. 6 clean launches pay PAY.job; shoving a car into the lane raises heat.
 * At rest only the cyan START sign and a 3 m ring show; the dark race front,
 * gantry, gate lamp and two race cars exist only while a 150 s run is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 176, CZ = 369, GY = 0;
const NEAR = 300;
const RUN_S = 150;
const CYCLE_S = 4.8; // rival drifts half of each cycle, runs straight the other half
const DRIFT_S = 2.4;
const NEED_LAUNCHES = 6;
const CYAN = 0x35e0ff;
const PINK = 0xff3d8a;
const WARM = 0xffe6b0;
const DARK = 0x14161d;
const _t = { x: 0, y: 0.9, z: 0 };
const _q = { x: 0, y: 0, z: 0, w: 1 };
const _l = { x: 0, y: 0, z: 0 };
const _a = { x: 0, y: 0, z: 0 };

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class NeonStripRaceStart implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private ring = inst.add('ring', { x: CX, y: GY + 0.05, z: CZ, scale: 3, color: CYAN, owner: this.group });
  private liveGroup = new THREE.Group(); // gantry, lamp and props: only while a run is live
  private gantryGeo: THREE.BufferGeometry | null = null;
  private gateMat = mats.unique({ color: 0x22252e, emissive: CYAN, emissiveIntensity: 0.4 });
  private lampHead!: THREE.Mesh;
  private cars: Vehicle[] = [];
  private rival: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private live = false;
  private runStart = 0;
  private launches = 0;
  private readyAt = 0;
  private drifting = false;
  private driftAmt = 0;
  private rivalX = CX; private rivalZ = CZ - 6; private prevX = CX; private prevZ = CZ - 6;
  private heatAt = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).neonStripRaceStart = this;
    this.group.name = 'neon-strip-race-start';
    // At rest: only this START sign (plus the ring above).
    props.add(this.group, 'neon', { x: CX, y: GY + 3.4, z: CZ - 8.5, rotY: -Math.PI / 2, text: 'START', color: CYAN });
    this.buildGantry();
    this.liveGroup.visible = false;
    props.add(this.liveGroup, 'lamp', { x: CX + 3.2, z: CZ - 5, rotY: -Math.PI / 2, color: WARM });
    props.add(this.liveGroup, 'floodlight', { x: CX + 4.5, z: CZ + 6, rotY: Math.PI, color: CYAN });
    props.add(this.liveGroup, 'cones', { x: CX - 1.5, z: CZ + 9, rotY: Math.PI, color: 0xff7a1a });
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#b6ecff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: the gate still drifts */ }
  }

  private buildGantry() {
    // Dark race front: posts, crossbar, gate rail, banner and feet - one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    add(new THREE.BoxGeometry(0.45, 3.8, 0.45), CX, GY + 1.9, CZ - 7, DARK);
    add(new THREE.BoxGeometry(0.45, 3.8, 0.45), CX, GY + 1.9, CZ + 7, DARK);
    add(new THREE.BoxGeometry(0.4, 0.4, 15), CX, GY + 3.8, CZ, 0x23262f);
    add(new THREE.BoxGeometry(0.16, 0.16, 14.4), CX - 0.3, GY + 3.05, CZ, CYAN);
    add(new THREE.BoxGeometry(0.16, 0.16, 14.4), CX + 0.3, GY + 3.05, CZ, PINK);
    add(new THREE.BoxGeometry(0.12, 0.7, 12.6), CX, GY + 2.62, CZ, DARK); // dark front banner
    add(new THREE.BoxGeometry(0.14, 0.14, 12.6), CX, GY + 3.02, CZ, CYAN);
    add(new THREE.BoxGeometry(0.2, 0.2, 13.4), CX, GY + 1.15, CZ, 0x2c303b); // gate rail
    add(new THREE.BoxGeometry(0.14, 0.14, 13.4), CX, GY + 1.15, CZ, WARM);
    add(new THREE.BoxGeometry(1.4, 0.25, 1.4), CX, GY + 0.12, CZ - 7, 0x1b1e26);
    add(new THREE.BoxGeometry(1.4, 0.25, 1.4), CX, GY + 0.12, CZ + 7, 0x1b1e26);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.gantryGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.09, 3.2, 8), mats.std({ color: 0x2b2f38, roughness: 0.5, metalness: 0.7 }));
    pole.position.set(CX + 2.4, GY + 1.6, CZ - 5);
    pole.castShadow = false;
    this.liveGroup.add(pole);
    this.lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.5, 0.7), this.gateMat);
    this.lampHead.position.set(CX + 2.4, GY + 3.4, CZ - 5);
    this.lampHead.castShadow = false;
    this.liveGroup.add(this.lampHead);
  }

  start() { if (!this.live && !this.disposed) this.beginRun(true); }
  stop() { if (this.live) this.endRun(); }
  busy() { return this.live; }

  private beginRun(free: boolean) {
    if (this.live || this.disposed) return;
    if (!free && !charge(this.game, PAY.petty, 'neon strip drift launch')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start`);
      return;
    }
    this.live = true;
    this.runStart = this.game.time;
    this.launches = 0;
    this.readyAt = 0;
    this.driftAmt = 0;
    this.prevX = CX; this.prevZ = CZ - 6; this.rivalX = CX; this.rivalZ = CZ - 6;
    this.liveGroup.visible = true;
    this.ring.setColor(CYAN);
    this.spawnCars();
    this.game.hud.toast('DRIFT LAUNCH', `Launch only while the rival drifts - ${RUN_S} seconds, ${NEED_LAUNCHES} clean pay ${PAY.job}`);
  }

  private spawnCars() {
    this.clearCars();
    try {
      const player = this.game.spawnVehicle('race', new THREE.Vector3(CX, GY + 0.9, CZ - 6), Math.PI, PINK);
      player.input.handbrake = true;
      this.cars.push(player);
    } catch { /* pen stays short; the rival still runs */ }
    try {
      this.rival = this.game.spawnVehicle('sports', new THREE.Vector3(CX, GY + 0.9, CZ - 6), Math.PI, CYAN);
      this.rival.input.handbrake = true;
      this.cars.push(this.rival);
    } catch { this.rival = null; }
  }

  private clearCars() {
    for (const c of this.cars) {
      if (!c.destroyed && this.game.player.vehicle !== c) {
        try { this.game.removeVehicle(c); } catch { /* already gone */ }
      }
    }
    this.cars.length = 0;
    this.rival = null;
  }

  private endRun() {
    this.live = false;
    this.clearCars();
    this.liveGroup.visible = false;
    this.ring.setColor(CYAN);
    this.gateMat.emissiveIntensity = 0.4;
    this.setHud('');
    this.game.hud.toast('GATE CLOSED', this.launches > 0 ? `You banked ${this.launches} clean launch${this.launches === 1 ? '' : 'es'}` : 'No clean launches this start');
  }

  private placeRival(x: number, z: number, yaw: number) {
    const v = this.rival;
    if (!v || v.destroyed) return;
    try {
      _t.x = x; _t.z = z;
      _q.y = Math.sin(yaw / 2); _q.w = Math.cos(yaw / 2); _q.x = 0; _q.z = 0;
      v.body.setTranslation(_t, true);
      v.body.setRotation(_q, true);
      v.body.setLinvel(_l, true);
      v.body.setAngvel(_a, true);
    } catch { /* physics busy */ }
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
  }

  private stepRival(dt: number) {
    const phase = ((this.game.time % CYCLE_S) + CYCLE_S) % CYCLE_S;
    this.drifting = phase < DRIFT_S;
    this.driftAmt += ((this.drifting ? 1 : 0) - this.driftAmt) * Math.min(1, dt * 3.5);
    const s = this.game.time * 0.55; // sweeps the pen back and forth along z
    const nx = CX + Math.sin(s * 2.2) * (0.4 + 1.7 * this.driftAmt);
    const nz = CZ + Math.sin(s) * 6;
    let yaw = Math.PI;
    if (Math.abs(nx - this.prevX) + Math.abs(nz - this.prevZ) > 0.001) {
      yaw = Math.atan2(nx - this.prevX, nz - this.prevZ);
    }
    this.prevX = this.rivalX; this.prevZ = this.rivalZ;
    this.rivalX = nx; this.rivalZ = nz;
    // Wide slide: yaw leads the heading, so the car reads sideways while drifting.
    this.placeRival(nx, nz, yaw + this.driftAmt * 0.55);
  }

  private takeLaunch() {
    if (!this.live || this.disposed || this.game.time < this.readyAt) return;
    if (this.drifting) {
      this.launches++;
      this.readyAt = this.game.time + 1.2;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.launches >= NEED_LAUNCHES) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon strip six clean drift launches' });
        this.game.hud.toast('SIX CLEAN LAUNCHES', `+${PAY.job} dollars - banked`);
        this.endRun();
      } else {
        this.game.hud.toast('CLEAN LAUNCH', `${this.launches}/${NEED_LAUNCHES} - launch on the next slide`);
      }
    } else {
      this.readyAt = this.game.time + 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('STRAIGHT LINE', 'He was not drifting - 10 seconds off the gate');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.live && this.game.time - this.runStart >= RUN_S) this.endRun();
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearPlayer = !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
    if (!this.live) {
      if (nearPlayer && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'neon-strip-race-start-join', x: CX, y: GY + 1, z: CZ, r: 6, priority: 4,
          label: `Drift Launch - ${PAY.petty} dollars, ${NEED_LAUNCHES} clean pay ${PAY.job}`,
          act: () => this.beginRun(false),
        });
      }
      this.setHud(nearPlayer ? `Drift Launch - ${PAY.petty} dollars entry, ${NEED_LAUNCHES} clean pay ${PAY.job}` : '');
      return;
    }
    // Live: rival drifts, gate lamp pulses on one unique emissive material.
    this.stepRival(Math.min(dt, 0.05));
    this.gateMat.emissive.setHex(this.drifting ? CYAN : PINK);
    this.gateMat.emissiveIntensity = this.drifting ? 1.6 + Math.sin(this.game.time * 10) * 1.1 : 0.35;
    this.game.frameBlips.push(this.blip);
    // Shoving a car into the lane raises heat.
    const pv = this.game.player.vehicle;
    if (pv && this.rival && !this.rival.destroyed && this.game.time > this.heatAt) {
      const dx = pv.position.x - this.rivalX, dz = pv.position.z - this.rivalZ;
      if (dx * dx + dz * dz < 25) {
        this.heatAt = this.game.time + 8;
        try { this.game.wanted.addHeat(60); } catch { /* wanted optional */ }
        this.game.hud.toast('RIVAL SHOVED INTO THE LANE', 'Heat rising');
      }
    }
    const left = Math.max(0, Math.ceil(RUN_S - (this.game.time - this.runStart)));
    if (nearPlayer) {
      if (this.game.time < this.readyAt) this.setHud(`OFF THE GATE - ${Math.ceil(this.readyAt - this.game.time)}s - ${left}s left`);
      else if (this.drifting) this.setHud(`GATE OPEN - launch on the slide! ${this.launches}/${NEED_LAUNCHES} - ${left}s`);
      else this.setHud(`Gate shut - wait for the drift - ${this.launches}/${NEED_LAUNCHES} - ${left}s`);
      (this.game as any).interact?.offer({
        id: 'neon-strip-race-start', x: CX, y: GY + 1, z: CZ, r: 8, priority: 4, vehicleOk: true,
        label: this.drifting ? `Launch now - rival drifting, ${this.launches}/${NEED_LAUNCHES}` : `Launch - gate shut, ${this.launches}/${NEED_LAUNCHES}`,
        act: () => this.takeLaunch(),
      });
    } else this.setHud('');
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      drifting: this.drifting,
      launches: this.launches,
      cars: this.cars.length,
      runLeft: this.live ? Math.max(0, Math.round(RUN_S - (this.game.time - this.runStart))) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.live) this.live = false;
    this.clearCars();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.gantryGeo?.dispose();
    this.lampHead.geometry.dispose();
    this.gateMat.dispose();
    this.hud?.remove();
    delete (this.game as any).neonStripRaceStart;
  }
}
