/**
 * S3601 - Palm Flats east: a chase tears past the x = 492 pavement.
 * The siren is the gap: a step-in only pays while the siren is loudest.
 * A stolen car and a cop car tear north (+z) down street x = 492 on their
 * own, looping past the pavement at (504.5, 120) for the whole chase.
 * Hold to step in while the siren is loudest for PAY.petty; a quiet step
 * costs 10 s of chase. Six loud steps bank PAY.job and wave the stolen
 * car on (heat). A chase auto-starts every 5 real minutes and lasts
 * 60-90 s; cars live on the street only, at rest just a CHASE sign and
 * one ring.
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

const CX = 504.5, CZ = 120;
const NEAR = 300;
const STREET_X = 492;
const STOLEN_X = STREET_X - 3.2, COP_X = STREET_X + 3.2;
const START_Z = -160, COP_START_Z = -185, END_Z = 400;
const JOIN_R = 4.5, JOIN_HOLD = 1, JOIN_CD = 2.5;
const NEED_STEPS = 6;
const FIRST_DELAY = 8, REPEAT_DELAY = 300;
// Siren phase: loudest for LOUD_LEN of every SIREN_PERIOD seconds. The
// gap opens only in the loud window, whatever the cars are doing.
const SIREN_PERIOD = 4, LOUD_LEN = 2.2;
const CORAL = 0xff6b57, TURQ = 0x2fd8ff;

export class PalmEastChasePast implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private sirenOrb: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff6b57', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private stolen: Vehicle | null = null;
  private cop: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private signTex: THREE.CanvasTexture | null = null;
  private signMat: THREE.MeshBasicMaterial | null = null;
  private litMat: THREE.MeshStandardMaterial | null = null;
  private glowMat: THREE.MeshBasicMaterial | null = null;
  private groupVis = true;
  private liveVis = false;

  private live = false;
  private chaseT = 0;
  private chaseLeft = 0;
  private nextChaseIn = FIRST_DELAY;
  private tickAcc = 0;
  private joinCd = 0;
  private steps = 0;
  private banked = false;
  private lastLoud: boolean | null = null;

  constructor(private game: Game) {
    (game as any).palmEastChasePast = this;
    this.group.name = 'palm-east-chase-past';
    this.liveGroup.name = 'palm-east-chase-past-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group, this.liveGroup);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: CORAL, owner: this.group });
    this.sirenOrb = inst.add('orb', { x: CX, y: 2.6, z: CZ, scale: 0.35, color: CORAL, owner: this.liveGroup });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private xf(x: number, y: number, z: number, rotY = 0) {
    return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rotY, 0)), new THREE.Vector3(1, 1, 1));
  }

  private mkMesh(parent: THREE.Group, parts: THREE.BufferGeometry[], mat: THREE.Material) {
    if (!parts.length) return;
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.geos.push(geo);
    parent.add(mesh);
  }

  /** One lit mesh (lit + metal parts share the vertex-colour material) + one glow mesh per parent. */
  private buildMerged(parent: THREE.Group, specs: { kind: string; color: number; x: number; y?: number; z: number; rotY?: number }[]) {
    const lit: THREE.BufferGeometry[] = [], glow: THREE.BufferGeometry[] = [];
    for (const s of specs) {
      const b = props.geometry(s.kind as never, s.color);
      const m = this.xf(s.x, s.y ?? 0, s.z, s.rotY ?? 0);
      for (const k of ['lit', 'metal'] as const) { const src = b[k]; if (src) { const g = src.clone(); g.applyMatrix4(m); lit.push(g); } }
      if (b.glow) { const g = b.glow.clone(); g.applyMatrix4(m); glow.push(g); }
    }
    if (!this.litMat) this.litMat = mats.std({ vertexColors: true, roughness: 0.75 });
    if (!this.glowMat) this.glowMat = mats.basic({ vertexColors: true });
    this.mkMesh(parent, lit, this.litMat);
    this.mkMesh(parent, glow, this.glowMat);
  }

  private buildSign() {
    const neon = props.geometry('neon', CORAL);
    const p = neon.panels[0]; if (!p) return;
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 160;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#0a0b10'; c.fillRect(0, 0, 512, 160);
    c.font = '700 96px "Bebas Neue", Rajdhani, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.shadowColor = '#ff6b57'; c.shadowBlur = 18; c.strokeStyle = '#ff6b57'; c.lineWidth = 6;
    c.strokeText('CHASE', 256, 84); c.shadowBlur = 0; c.strokeStyle = '#ffeef6'; c.lineWidth = 2;
    c.strokeText('CHASE', 256, 84);
    this.signTex = new THREE.CanvasTexture(cv); this.signTex.colorSpace = THREE.SRGBColorSpace; this.signTex.anisotropy = 4;
    this.signMat = mats.uniqueBasic({ map: this.signTex });
    const geo = new THREE.PlaneGeometry(p.w, p.h);
    geo.applyMatrix4(new THREE.Matrix4().makeRotationY(p.ry).setPosition(p.x, p.y, p.z));
    geo.applyMatrix4(this.xf(CX, 3.4, CZ + 0.5, -Math.PI / 2));
    const mesh = new THREE.Mesh(geo, this.signMat);
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.geos.push(geo);
    this.group.add(mesh);
  }

  private build() {
    // Standing front + kerb props on the pavement east of the road (x >= 502, clear of the lanes): one mesh each material.
    this.buildMerged(this.group, [
      { kind: 'neon', color: CORAL, x: CX, y: 3.4, z: CZ + 0.5, rotY: -Math.PI / 2 },
      { kind: 'lamp', color: TURQ, x: CX + 1.5, z: CZ + 0.2 },
      { kind: 'cones', color: CORAL, x: CX + 0.5, z: CZ - 4 },
      { kind: 'barrier', color: TURQ, x: CX + 4.5, z: CZ + 3.5, rotY: Math.PI / 2 },
      { kind: 'crates', color: 0xa9784a, x: CX - 2.5, z: CZ + 4 },
    ]);
    this.buildSign();
    // While a chase is live: floodlight + lamp (merged the same way) and one lookout.
    this.buildMerged(this.liveGroup, [
      { kind: 'floodlight', color: TURQ, x: CX + 5, z: CZ + 0.2, rotY: -Math.PI / 2 },
      { kind: 'lamp', color: TURQ, x: CX - 4, z: CZ + 2 },
    ]);
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.31));
    m.object.position.set(CX - 2.5, 0, CZ + 0.5);
    m.object.rotation.y = -Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.liveGroup.add(m.object);
    this.ped = m;
  }

  start() {
    if (this.disposed || this.live) return;
    this.beginChase();
  }

  stop() { this.endChase(); }

  busy(): boolean { return this.live; }

  private isLoudest(): boolean {
    return this.live && (this.chaseT % SIREN_PERIOD) < LOUD_LEN;
  }

  private spawnCar(kind: string, laneX: number, startZ: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(laneX, 0.9, startZ), 0, color);
      v.driver = 'ai';
      v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
      v.headlightsOn = true;
      return v;
    } catch { return null; }
  }

  private beginChase() {
    if (this.stolen || this.cop) this.endChase();
    const stolenKind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    const copKind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    this.stolen = this.spawnCar(stolenKind, STOLEN_X, START_Z, 0xd8121f);
    this.cop = this.spawnCar(copKind, COP_X, COP_START_Z, 0x2244cc);
    if (!this.stolen || !this.cop) { this.endChase(); return; }
    this.live = true;
    this.chaseT = 0;
    this.chaseLeft = 60 + Math.floor(Math.random() * 31);
    this.steps = 0;
    this.banked = false;
    this.joinCd = 0;
    this.tickAcc = 0;
    this.lastLoud = null;
    this.game.hud.toast('SIREN CHASE!', 'Step in while the siren is loudest - the quiet costs 10 s');
  }

  private endChase() {
    if (!this.live && !this.stolen && !this.cop) return;
    for (const v of [this.stolen, this.cop]) {
      if (!v || v.destroyed || this.game.player.vehicle === v) continue;
      try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
    this.stolen = null; this.cop = null;
    if (this.live) {
      this.live = false;
      this.nextChaseIn = REPEAT_DELAY;
      this.setHud('');
    }
  }

  private steerLane(v: Vehicle, laneX: number) {
    const dx = laneX - v.position.x, dz = 20;
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
  }

  private respawnPast(v: Vehicle | null, laneX: number, startZ: number, kind: string, color: number): Vehicle | null {
    if (!v || !v.destroyed && v.position.z <= END_Z) return v;
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* gone */ }
    }
    return this.spawnCar(kind, laneX, startZ, color);
  }

  private driveTick() {
    const stolenKind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    const copKind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    this.stolen = this.respawnPast(this.stolen, STOLEN_X, START_Z, stolenKind, 0xd8121f);
    this.cop = this.respawnPast(this.cop, COP_X, COP_START_Z, copKind, 0x2244cc);
    const s = this.stolen, c = this.cop;
    if (!s || !c || s.destroyed || c.destroyed) { this.endChase(); return; }
    this.steerLane(s, STOLEN_X);
    s.input.throttle = Math.abs(s.speed) < 11 ? 0.9 : Math.abs(s.speed) > 12 ? -0.3 : 0.35;
    const desiredGap = 9 * Math.sin(this.chaseT * (Math.PI * 2 / 14));
    const err = (s.position.z - desiredGap) - c.position.z;
    this.steerLane(c, COP_X);
    c.input.throttle = err > 4 ? 1 : err < -4 ? -0.7 : Math.abs(c.speed) < Math.abs(s.speed) ? 0.6 : 0.15;
  }

  private stepIn() {
    if (!this.live || this.joinCd > 0) return;
    this.joinCd = JOIN_CD;
    if (this.isLoudest()) {
      this.steps++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'palm east loud siren step' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.steps >= NEED_STEPS && !this.banked) {
        this.banked = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm east chase banked' });
        try { this.game.wanted?.addHeat(40); } catch { /* heat optional */ }
        this.game.hud.toast('CHASE BANKED!', `+${PAY.job} dollars - you waved the stolen car on`);
        return;
      }
      this.game.hud.toast('LOUD SIREN!', `+${PAY.petty} dollars - ${this.steps}/${NEED_STEPS} loud steps`);
    } else {
      this.chaseLeft = Math.max(0, this.chaseLeft - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('QUIET SIREN', 'Too quiet - 10 s off the chase');
      if (this.chaseLeft <= 0) this.endChase();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) return;
    if (this.disposed) return;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    const p = this.game.player.position;
    const d = Math.min(dt, 0.05);
    // Visibility writes only on change; never hide within 60 m of the camera, the player or the player ride.
    if (!this.groupVis) { this.group.visible = true; this.groupVis = true; }
    if (this.live && !this.liveVis) { this.liveGroup.visible = true; this.liveVis = true; }
    else if (!this.live && this.liveVis && camD2 > 60 * 60 && (p.x - CX) ** 2 + (p.z - CZ) ** 2 > 60 * 60) {
      const ride = (this.game.player.vehicle ?? (this.game as any).flying) as { position?: THREE.Vector3 } | null | undefined;
      const rp = ride?.position;
      if (!rp || (rp.x - CX) ** 2 + (rp.z - CZ) ** 2 > 60 * 60) { this.liveGroup.visible = false; this.liveVis = false; }
    }
    if (this.live && this.ped && camD2 < 120 * 120) this.ped.update(d);
    const nearSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < JOIN_R * JOIN_R;

    if (!this.live) {
      this.nextChaseIn -= d;
      if (this.nextChaseIn <= 0 && !this.game.dead) this.beginChase();
      this.setHud(nearSpot ? `NEXT CHASE - ${Math.ceil(Math.max(0, this.nextChaseIn))} s` : '');
      return;
    }
    this.chaseT += d;
    this.chaseLeft -= d;
    this.joinCd = Math.max(0, this.joinCd - d);
    this.game.frameBlips.push(this.blip);
    const loud = this.isLoudest();
    if (loud !== this.lastLoud) {
      this.lastLoud = loud;
      this.sirenOrb.setColor(loud ? CORAL : TURQ);
    }
    if (this.chaseLeft <= 0) {
      this.endChase();
      return;
    }
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.driveTick();
    }
    if (nearSpot && !this.game.player.vehicle && !this.game.dead && this.joinCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'palm-east-chase-past-step', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 6, hold: JOIN_HOLD,
        label: loud ? `Step in - siren loudest, hold, +${PAY.petty} dollars (${this.steps}/${NEED_STEPS})`
          : `Step in - siren quiet, hold, -10 s`,
        act: () => this.stepIn(),
      });
    }
    if (nearSpot) {
      this.setHud(loud ? `SIREN LOUD - hold to step in, +${PAY.petty} (${this.steps}/${NEED_STEPS})`
        : `SIREN QUIET - wait, holding costs 10 s`);
    } else {
      this.setHud(`CHASE - ${Math.ceil(this.chaseLeft)} s left, siren ${loud ? 'LOUD' : 'quiet'}`);
    }
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      loudest: this.isLoudest(), steps: this.steps, banked: this.banked,
      chaseLeft: Math.max(0, Math.round(this.chaseLeft)),
      gap: this.stolen && this.cop ? Math.round(this.stolen.position.z - this.cop.position.z) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.endChase();
    this.geos.forEach((g) => g.dispose());
    this.signTex?.dispose(); this.signMat?.dispose();
    this.hud?.remove();
    this.ring.remove();
    this.sirenOrb.remove();
    this.game.gfx.scene.remove(this.group, this.liveGroup);
    delete (this.game as any).palmEastChasePast;
  }
}
