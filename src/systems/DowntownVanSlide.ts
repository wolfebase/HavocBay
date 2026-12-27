import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// The fun is: the drift is the slide - a slide only counts while the van
// drifts, so you ride the drift and wait out the straight.
// Front at (94, 12), pavement east of street x = 82, ground y 0, flat.
const CX = 94, CZ = 12;
const NEAR = 300;
const RUN_S = 150;
const NEED = 6;
const CYCLE_S = 7;       // one drift + one straight
const DRIFT_S = 4;        // drifting for this long, then straight
const COOL_S = 2.5;       // seconds between slides
const STRAIGHT_COST_S = 10;
const VAN_X = 82;         // street centre line
const VAN_Z_MIN = -20, VAN_Z_MAX = 44;

const TOP: [number, number] = [98.6, 7.6];
const BOT: [number, number] = [92.4, 17.4];
const RAIL_LEN = Math.hypot(BOT[0] - TOP[0], BOT[1] - TOP[1]);
const UX = (BOT[0] - TOP[0]) / RAIL_LEN, UZ = (BOT[1] - TOP[1]) / RAIL_LEN;
const RAIL_YAW = -Math.atan2(BOT[1] - TOP[1], BOT[0] - TOP[0]);

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = geo.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class DowntownVanSlide implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private mergedGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x332200, emissive: 0xffb02e, emissiveIntensity: 0.35, roughness: 0.4 });
  private lampGeo = new THREE.BoxGeometry(0.18, 0.3, 0.9);
  private ring: ReturnType<typeof inst.add> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private remain = 0;
  private clean = 0;
  private coolT = 0;
  private phaseT = 0;
  private van: import('../entities/Vehicle').Vehicle | null = null;
  private vanTargetZ = VAN_Z_MAX;
  private blip: Blip = { x: CX, z: CZ, color: '#fff2cc', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).downtownVanSlide = this;
    this.group.name = 'downtown-van-slide';
    this.runGroup.name = 'downtown-van-slide-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);

    this.buildFrame();
    // At rest: only the SLIDE neon and one ring (scale <= 3).
    // The other five props live in runGroup and appear only while a run is live.
    props.add(this.group, 'neon', { x: 99.2, y: 4.2, z: 6, rotY: -Math.PI / 2, text: 'SLIDE', color: 0xfff2cc });
    props.add(this.runGroup, 'lamp', { x: 92.6, z: 19.2, rotY: 0 });
    props.add(this.runGroup, 'floodlight', { x: 99.6, z: 18.6, rotY: -0.4, color: 0xfff2cc });
    props.add(this.runGroup, 'sign', { x: 99.4, z: 9.6, rotY: -Math.PI / 2, text: 'DRIFT\nSLIDE', color: 0xfff2cc });
    props.add(this.runGroup, 'stall', { x: 96.2, z: 19.2, rotY: Math.PI / 2, text: 'SLIDE', color: 0xffb02e });
    props.add(this.runGroup, 'crates', { x: 99.6, z: 10.4, rotY: 0.3, color: 0x8a5a3a });

    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.6, color: 0xfff2cc, owner: this.group });

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#fff2cc;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFrame() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    const mx = (TOP[0] + BOT[0]) / 2, mz = (TOP[1] + BOT[1]) / 2;
    // One drift rail: two steel rails on cross ties, on the pavement.
    for (const side of [-0.45, 0.45]) {
      const g = new THREE.BoxGeometry(RAIL_LEN, 0.14, 0.18);
      g.rotateY(RAIL_YAW); g.translate(mx - UZ * side, 0.1, mz + UX * side);
      push(g, 0x9aa3ad);
    }
    for (let i = 0; i < 6; i++) {
      const d = RAIL_LEN * (0.08 + i * 0.17);
      const g = new THREE.BoxGeometry(1.15, 0.08, 0.34);
      g.rotateY(RAIL_YAW); g.translate(TOP[0] + UX * d, 0.06, TOP[1] + UZ * d);
      push(g, 0x6b7078);
    }
    // Steel slide frame: legs, top beam, amber foot and glass panel.
    push(new THREE.BoxGeometry(0.35, 3.4, 0.35).translate(92.8, 1.7, 17.8), 0x8f979f);
    push(new THREE.BoxGeometry(0.35, 3.4, 0.35).translate(98.8, 1.7, 6.6), 0x8f979f);
    push(new THREE.BoxGeometry(0.3, 0.3, 6.4).rotateY(RAIL_YAW).translate(mx, 3.45, mz), 0x9aa3ad);
    push(new THREE.BoxGeometry(2.4, 0.35, 2.4).translate(CX, 0.18, CZ), 0x4a545c);
    push(new THREE.BoxGeometry(1.9, 1.7, 0.2).translate(99.35, 1.35, 6.2), 0x9fc4d8);
    push(new THREE.BoxGeometry(2.0, 0.28, 2.5).translate(99.35, 2.35, 6.2), 0xffb02e);
    push(new THREE.BoxGeometry(2.0, 0.12, 2.5).translate(99.35, 0.5, 6.2), 0xffb02e);
    push(new THREE.BoxGeometry(0.22, 1.1, 0.22).translate(92.8, 0.55, 17.8), 0x2e4a63);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.mergedGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.55 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(92.95, 3.45, 17.8);
    lamp.castShadow = false;
    this.group.add(lamp);
  }

  busy() { return this.live; }
  start() { this.begin(); }
  stop() { if (this.live) this.end(false); }

  private get drifting() { return this.live && this.phaseT < DRIFT_S; }

  private startPaid() {
    if (!charge(this.game, PAY.petty, 'van drift slide')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the drift slide`);
      return;
    }
    this.begin();
  }

  private begin() {
    if (this.disposed || this.live) return;
    this.live = true;
    this.runGroup.visible = true;
    this.remain = RUN_S; this.clean = 0; this.coolT = 0; this.phaseT = 0;
    this.vanTargetZ = VAN_Z_MAX;
    // The real van, on the street only while a run is live.
    this.van = this.game.spawnVehicle('van', new THREE.Vector3(VAN_X, 0.9, VAN_Z_MIN + 4), 0, 0xffb02e);
    this.van.input.throttle = 0.8; this.van.input.steer = 0; this.van.input.handbrake = false;
    this.game.hud.toast('DRIFT SLIDE!', `Slide only while the van drifts - ${NEED} clean slides pays ${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-van-slide', text: 'Slide while the van drifts' });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private end(paid: boolean) {
    if (!this.live) return;
    this.live = false;
    this.runGroup.visible = false;
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      this.van.input.throttle = 0; this.van.input.steer = 0; this.van.input.handbrake = true;
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
    if (paid) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-van-slide' });
      this.game.hud.toast('DRIFT SLIDE BANKED!', `${PAY.job} dollars for ${NEED} clean slides`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-van-slide' });
      this.game.hud.toast('SLIDE OVER', `${this.clean}/${NEED} clean slides - no bonus`);
    }
    this.setHud('');
  }

  private slide() {
    if (!this.live || this.coolT > 0 || this.disposed) return;
    this.coolT = COOL_S;
    if (this.drifting) {
      this.clean++;
      this.game.hud.toast(`CLEAN SLIDE ${this.clean}/${NEED}`, 'On the drift - clean');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean drift slides' });
        this.end(true);
      }
    } else {
      this.remain = Math.max(0, this.remain - STRAIGHT_COST_S);
      this.game.hud.toast('STRAIGHT SLIDE!', `Van is straight - costs ${STRAIGHT_COST_S} seconds`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.remain <= 0) this.end(false);
    }
  }

  private driveVan() {
    const v = this.van;
    if (!v || v.destroyed || this.game.player.vehicle === v) {
      if (v && !v.destroyed && this.game.player.vehicle === v) { v.input.throttle = 0; v.input.handbrake = true; }
      return;
    }
    const p = v.position;
    if (this.vanTargetZ === VAN_Z_MAX && p.z > VAN_Z_MAX) this.vanTargetZ = VAN_Z_MIN;
    else if (this.vanTargetZ === VAN_Z_MIN && p.z < VAN_Z_MIN) this.vanTargetZ = VAN_Z_MAX;
    const tx = this.drifting ? VAN_X + Math.sin(this.game.time * 1.1) * 2.8 : VAN_X;
    const want = Math.atan2(tx - p.x, this.vanTargetZ - p.z);
    const diff = Math.atan2(Math.sin(want - v.yaw), Math.cos(want - v.yaw));
    v.input.steer = THREE.MathUtils.clamp(-diff * 1.8, -1, 1);
    v.input.throttle = Math.abs(diff) > 1.9 ? -0.5 : Math.abs(diff) > 0.6 && Math.abs(v.speed) > 11 ? 0.15 : 0.8;
    v.input.handbrake = this.drifting; // handbrake + steer = real slip on the street
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 >= NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (this.coolT > 0) this.coolT -= d;

    const p = this.game.player.position;
    const pDist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.live) {
      this.lampMat.emissive.setHex(0xffb02e); this.lampMat.emissiveIntensity = 0.35;
      if (onFoot && pDist2 < 49) {
        this.setHud(`DRIFT SLIDE - ${PAY.petty} dollars, ${NEED} clean slides, ${RUN_S}s`);
        (this.game as any).interact?.offer({
          id: 'downtown-van-slide-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Start the drift slide - ${PAY.petty} dollars, ${RUN_S} seconds`,
          act: () => this.startPaid(),
        });
      } else this.setHud('');
      return;
    }

    this.remain -= d;
    this.phaseT += d; if (this.phaseT >= CYCLE_S) this.phaseT -= CYCLE_S;
    if (this.remain <= 0) { this.end(false); return; }
    this.driveVan();
    // One frame lamp: warm-white and bright on the drift, dim amber on the straight.
    if (this.drifting) {
      this.lampMat.emissive.setHex(0xfff2cc);
      this.lampMat.emissiveIntensity = 1.4 + Math.sin(this.game.time * 9) * 0.6;
    } else {
      this.lampMat.emissive.setHex(0xffb02e);
      this.lampMat.emissiveIntensity = 0.35;
    }
    this.game.frameBlips.push(this.blip);
    if (pDist2 < 3600) {
      this.setHud(`DRIFT SLIDE ${this.clean}/${NEED} - ${Math.ceil(this.remain)}s - ${this.drifting ? 'DRIFTING - SLIDE' : 'STRAIGHT - WAIT'}`);
    } else this.setHud('');
    if (onFoot && pDist2 < 49 && this.coolT <= 0) {
      (this.game as any).interact?.offer({
        id: this.drifting ? 'downtown-van-slide-drift' : 'downtown-van-slide-straight',
        x: CX, y: 1, z: CZ, r: 7, priority: 5,
        label: this.drifting ? 'Slide - on the drift, clean' : `Slide - on the straight, costs ${STRAIGHT_COST_S} seconds`,
        act: () => this.slide(),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, drifting: this.drifting, remain: Math.max(0, Math.ceil(this.remain)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      this.van.input.throttle = 0; this.van.input.steer = 0; this.van.input.handbrake = true;
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
    this.game.gfx.scene.remove(this.group);
    this.mergedGeo?.dispose();
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).downtownVanSlide;
  }
}
