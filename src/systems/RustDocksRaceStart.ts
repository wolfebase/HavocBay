/**
 * S3386 - Rust Docks: a street race starts from the south pavement.
 * The lights are the rival: red, amber and green run on their own cycle,
 * so a launch only pays on green - hold the offer on amber or red and the
 * start loses 10 s. Six clean green launches bank PAY.job. A start
 * auto-starts every 5 real minutes and lasts 60-90 s; the rival car revs
 * in the lane on street z = -164 (z -167.2) while the lights stand on the
 * south pavement at (-460, -176), lanes stay free.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -460, CZ = -176;
const NEAR = 300;
const LANE_Z = -167.2; // rival lane on street z = -164
const JOIN_R = 4.5, JOIN_HOLD = 1, JOIN_CD = 2.5;
const NEED_CLEAN = 6;
const FIRST_DELAY = 8, REPEAT_DELAY = 300;
const RED_T = 2.2, AMBER_T = 2.2, GREEN_T = 2.8;
const CYCLE_T = RED_T + AMBER_T + GREEN_T;

type Phase = 'red' | 'amber' | 'green';

export class RustDocksRaceStart implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#3cdc5a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private rival: Vehicle | null = null;
  private starter: CharacterModel | null = null;

  private redMat = mats.uniqueBasic({ color: 0x551111 });
  private amberMat = mats.uniqueBasic({ color: 0x554411 });
  private greenMat = mats.uniqueBasic({ color: 0x114411 });
  private frameGeo: THREE.BufferGeometry | null = null;
  private myGeos: THREE.BufferGeometry[] = [];

  private live = false;
  private startT = 0;
  private startLeft = 0;
  private nextStartIn = FIRST_DELAY;
  private tickAcc = 0;
  private joinCd = 0;
  private clean = 0;
  private banked = false;
  private phase: Phase = 'red';
  private revPulse = 0;

  constructor(private game: Game) {
    (game as any).rustDocksRaceStart = this;
    this.group.name = 'rust-docks-race-start';
    this.liveGroup.name = 'rust-docks-race-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7dff9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // At rest: only the RACE sign and one ring. Gantry and starter are live-only.
    // Front (+z) turned to -z (towards the street) via rotY = PI.
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ, rotY: Math.PI, text: 'RACE', color: 0x3cdc5a });
    this.buildGantry();
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.61));
    m.object.position.set(CX + 1.2, 0, CZ + 1.2);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.liveGroup.add(m.object);
    this.starter = m;
  }

  // One merged mesh: two posts, a crossbar and a dark lamp housing on the
  // south pavement (z -176), facing the street - never over the lanes.
  private buildGantry() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => {
      geo.translate(x, y, z); parts.push(geo);
    };
    add(new THREE.BoxGeometry(0.35, 4.4, 0.35).toNonIndexed(), CX - 1.6, 2.2, CZ);
    add(new THREE.BoxGeometry(0.35, 4.4, 0.35).toNonIndexed(), CX + 1.6, 2.2, CZ);
    add(new THREE.BoxGeometry(4.6, 0.35, 0.35).toNonIndexed(), CX, 4.4, CZ);
    add(new THREE.BoxGeometry(3.4, 1.1, 0.5).toNonIndexed(), CX, 3.55, CZ);
    add(new THREE.BoxGeometry(0.6, 0.6, 0.12).toNonIndexed(), CX - 1.05, 3.55, CZ - 0.28);
    add(new THREE.BoxGeometry(0.6, 0.6, 0.12).toNonIndexed(), CX, 3.55, CZ - 0.28);
    add(new THREE.BoxGeometry(0.6, 0.6, 0.12).toNonIndexed(), CX + 1.05, 3.55, CZ - 0.28);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.frameGeo = geo;
    const frame = new THREE.Mesh(geo, mats.std({ color: 0x22262e, roughness: 0.6, metalness: 0.7 }));
    frame.castShadow = false; frame.receiveShadow = true;
    frame.matrixAutoUpdate = false; frame.updateMatrix();
    this.liveGroup.add(frame);
    const defs: [number, THREE.Material][] = [[CX - 1.05, this.redMat], [CX, this.amberMat], [CX + 1.05, this.greenMat]];
    for (const [x, mat] of defs) {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.44, 0.1), mat);
      lamp.position.set(x, 3.55, CZ - 0.36);
      lamp.castShadow = false;
      this.liveGroup.add(lamp);
      this.myGeos.push(lamp.geometry);
    }
  }

  start() {
    if (this.disposed || this.live) return;
    this.beginStart();
  }

  stop() { this.endStart(); }

  busy(): boolean { return this.live; }

  private beginStart() {
    if (this.rival) this.endStart();
    try {
      const kind = 'race' in VEHICLE_SPECS ? 'race' : 'sports';
      this.rival = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, LANE_Z), Math.PI / 2, 0xd8121f);
    } catch { this.rival = null; return; }
    if (!this.rival) return;
    this.rival.driver = 'ai';
    this.rival.input.handbrake = true;
    this.rival.input.throttle = 0;
    this.rival.input.steer = 0;
    this.rival.headlightsOn = true;
    this.live = true;
    this.startT = 0;
    this.startLeft = 60 + Math.floor(Math.random() * 31);
    this.clean = 0;
    this.banked = false;
    this.joinCd = 0;
    this.tickAcc = 0;
    this.revPulse = 0;
    this.liveGroup.visible = true;
    this.game.hud.toast('RACE START!', 'Launch on green only - amber or red costs 10 s');
  }

  private endStart() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.rival.input.throttle = 0; this.rival.input.handbrake = true; this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.rival = null;
    this.liveGroup.visible = false;
    if (this.live) {
      this.live = false;
      this.nextStartIn = REPEAT_DELAY;
      this.setPhase('red');
      this.setHud('');
    }
  }

  private phaseAt(t: number): Phase {
    const p = t % CYCLE_T;
    return p < RED_T ? 'red' : p < RED_T + AMBER_T ? 'amber' : 'green';
  }

  private setPhase(p: Phase) {
    if (p === this.phase) return;
    this.phase = p;
    this.redMat.color.setHex(p === 'red' ? 0xff2a2a : 0x551111);
    this.amberMat.color.setHex(p === 'amber' ? 0xffaa1e : 0x554411);
    this.greenMat.color.setHex(p === 'green' ? 0x2dff5a : 0x114411);
  }

  // 10 Hz only while live: revving (throttle pulses, handbrake held).
  private driveTick() {
    if (!this.rival || this.rival.destroyed) { this.endStart(); return; }
    this.revPulse = (this.revPulse + 1) % 5;
    this.rival.input.handbrake = true;
    this.rival.input.steer = 0;
    this.rival.input.throttle = this.phase === 'green' ? (this.revPulse < 2 ? 0.9 : 0.4) : (this.revPulse % 2 === 0 ? 0.75 : 0.25);
  }

  private launch() {
    if (!this.live || this.joinCd > 0) return;
    this.joinCd = JOIN_CD;
    if (this.phase === 'green') {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'rust docks race green launch' });
      if (this.clean >= NEED_CLEAN && !this.banked) {
        this.banked = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'rust docks race banked' });
        this.game.hud.toast('RACE BANKED!', `6 clean launches - +${PAY.job} dollars`);
        return;
      }
      this.game.hud.toast('GREEN LAUNCH!', `+${PAY.petty} dollars - ${this.clean}/${NEED_CLEAN} clean`);
    } else {
      this.startLeft = Math.max(0, this.startLeft - 10);
      this.game.hud.toast(this.phase === 'amber' ? 'LAUNCHED ON AMBER' : 'JUMPED THE START', 'Too early - 10 s off the start');
      if (this.startLeft <= 0) this.endStart();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;
    if (this.live && camD2 < 120 * 120 && this.starter) this.starter.update(d);

    if (!this.live) {
      this.nextStartIn -= d;
      if (this.nextStartIn <= 0 && !this.game.dead) this.beginStart();
      this.setHud('');
      return;
    }
    this.startT += d;
    this.startLeft -= d;
    this.joinCd = Math.max(0, this.joinCd - d);
    this.game.frameBlips.push(this.blip);
    if (this.startLeft <= 0) { this.endStart(); return; }
    this.setPhase(this.phaseAt(this.startT));
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.driveTick(); }

    const p = this.game.player.position;
    const nearSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < JOIN_R * JOIN_R;
    if (nearSpot && !this.game.player.vehicle && !this.game.dead && this.joinCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'rust-docks-race-start-launch', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 6, hold: JOIN_HOLD,
        label: this.phase === 'green'
          ? `Launch on green - hold, +${PAY.petty} dollars (${this.clean}/${NEED_CLEAN})`
          : `Launch - ${this.phase.toUpperCase()} light, hold, -10 s`,
        act: () => this.launch(),
      });
    }
    if (nearSpot) {
      this.setHud(this.phase === 'green'
        ? `GREEN - hold to launch, +${PAY.petty} (${this.clean}/${NEED_CLEAN})`
        : `${this.phase.toUpperCase()} - wait for green, ${Math.ceil(this.startLeft)} s`);
    } else {
      this.setHud(`RACE START - ${this.phase.toUpperCase()}, ${Math.ceil(this.startLeft)} s`);
    }
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      phase: this.phase, startLeft: Math.max(0, Math.round(this.startLeft)),
      clean: this.clean, hasRival: !!this.rival,
    };
  }

  dispose() {
    this.disposed = true;
    this.endStart();
    this.hud?.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    if (this.frameGeo) this.frameGeo.dispose();
    this.redMat.dispose(); this.amberMat.dispose(); this.greenMat.dispose();
    delete (this.game as any).rustDocksRaceStart;
  }
}
