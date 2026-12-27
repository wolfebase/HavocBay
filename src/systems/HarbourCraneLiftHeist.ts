/** S1302 - Harbour Crane Lift Heist, 22:00-04:00 at (-369, 205): hook 4 containers, swing each to the barge, then ram an armoured van door head-on. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -369, CZ = 205;
const NEAR = 300;
const RUN_SECS = 240, GOAL = 4, HOLD_SECS = 2, HOOK_RANGE = 5;
const SWING_BASE = 8, SWING_MAX = 14, SWAY_EVERY = 25, SWAY_PULSE = 3;
const GUARD_RANGE = 3, GUARD_COST = 10, GUARD_HEAT = 50;
const BARGE = { x: -369, z: 182 }; // in the dock yard, 18 m north of street z = 164
const BEAM_Y = 24;
const VAN_X = -369, VAN_Z = 232, VAN_YAW = Math.PI / 2;
const RAM_SPEED = 12, HITS_TO_CRACK = 3, HIT_R = 4.6, REARM_R = 7, HIT_COOL = 1, SLOW_PENALTY = 10;
const _vanF = new THREE.Vector3(), _vanL = new THREE.Vector3(), _vanP = new THREE.Vector3(), _pvF = new THREE.Vector3();
const _m4 = new THREE.Matrix4(), _q0 = new THREE.Quaternion(), _pv = new THREE.Vector3(), _sv = new THREE.Vector3(), _col = new THREE.Color();
const CONTAINERS: ReadonlyArray<{ x: number; z: number; color: number }> = [
  { x: -389, z: 195, color: 0xc23b2a }, { x: -349, z: 195, color: 0x2a6ab0 }, { x: -389, z: 215, color: 0xd8a02a }, { x: -349, z: 215, color: 0x3a9a4a },
];
const GUARD_WP: ReadonlyArray<{ x: number; z: number }> = [{ x: -392, z: 198 }, { x: -346, z: 198 }, { x: -346, z: 212 }, { x: -392, z: 212 }];
const BARGE_SLOTS: ReadonlyArray<{ x: number; z: number }> = [{ x: -376, z: 180 }, { x: -362, z: 180 }, { x: -376, z: 186 }, { x: -362, z: 186 }];

const _tintC = new THREE.Color();
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count; _tintC.setHex(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = _tintC.r; a[i * 3 + 1] = _tintC.g; a[i * 3 + 2] = _tintC.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, hex: number): void {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
}
function cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8): void {
  const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
}
function ball(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, hex: number): void {
  const g = new THREE.SphereGeometry(r, 10, 8).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
}

export class HarbourCraneLiftHeist implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private disposed = false;
  // Only four materials in this file: shared vertex-colour standing, glow, sign, spare (containers + hook).
  private standMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 });
  private glowMat = mats.basic({ vertexColors: true, toneMapped: false });
  private spareMat = mats.unique({ vertexColors: true, roughness: 0.55, metalness: 0.45 });
  private signMat: THREE.MeshBasicMaterial | null = null; private signTex: THREE.CanvasTexture | null = null;
  private hookBoxes!: InstBatch; private hookPole!: InstBatch; private containerBatch!: InstBatch;
  private containerPos: Array<{ x: number; y: number; z: number; landed: boolean }> = [];
  private hookXShown = NaN; private hookLenShown = NaN; private groupVisShown = true; private guardVisShown = false;
  private active = false; private phase: 'hook' | 'swing' | 'van' = 'hook';
  private idx = 0; private done = 0; private timeLeft = 0; private swingT = 0; private swingDur = SWING_BASE;
  private fromX = 0; private fromZ = 0; private swayAmp = 0.25; private swayT = SWAY_EVERY; private guardCd = 0; private hzAcc = 0;
  private best = 0; private dockYardSeen = false;
  private guard: CharacterModel | null = null; private guardWp = 0;
  private guardX = GUARD_WP[0].x; private guardZ = GUARD_WP[0].z;
  private startRing!: InstHandle; private targetRing!: InstHandle; private bargeRing!: InstHandle; private vanRing!: InstHandle;
  private van: Vehicle | null = null; private vanHits = 0; private vanArmed = true; private vanCool = 0;
  private blip: Blip = { x: CONTAINERS[0].x, z: CONTAINERS[0].z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null; private lastHud = '';
  private hookPaid: boolean[] = [false, false, false, false];

  constructor(private game: Game) {
    (game as any).harbourCraneLiftHeist = this;
    this.group.name = 'harbour-crane-lift-heist';
    this.game.gfx.scene.add(this.group);
    this.dockYardSeen = !!this.game.feature('DockYard');
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-harbour-crane') ?? '{}').best) || 0; } catch { /* first run */ }
    this.buildStanding();
    this.buildContainers();
    this.startRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: CONTAINERS[0].x, y: 0.08, z: CONTAINERS[0].z, scale: 3.4, color: 0xffd23f, owner: this.group, visible: false });
    this.bargeRing = inst.add('ring', { x: BARGE.x, y: 0.35, z: BARGE.z, scale: 7, color: 0x3cdc5a, owner: this.group, visible: false });
    this.vanRing = inst.add('ring', { x: VAN_X, y: 0.06, z: VAN_Z, scale: 2.2, color: 0xff5533, owner: this.group, visible: false });
    this.buildHook();
    this.setCage(CX, 6);
    const guard = new CharacterModel(MODELS.man);
    guard.applyLook(randomLook('worker', false, () => 0.51));
    guard.object.position.set(this.guardX, 0, this.guardZ); guard.object.visible = false;
    guard.whenReady.then(() => { if (!this.disposed) guard.play('walk', 0); }).catch(() => {});
    this.guard = guard; this.group.add(guard.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'the lift crew pulled you off the quay'); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 4; }

  private addMerged(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string): void {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildStanding(): void {
    const s: THREE.BufferGeometry[] = [], g: THREE.BufferGeometry[] = [];
    const OR = 0xc97a1a, DK = 0x2a2c30, ST = 0x5a6a78, WO = 0x7a5a34, RD = 0xb03028;
    for (const sx of [-6.5, 6.5]) for (const sz of [-2, 2]) box(s, CX + sx, 12, CZ + sz, 0.8, 24, 0.8, OR);
    box(s, CX, 24.6, CZ, 20, 1.3, 2.6, OR); box(s, CX - 11, 25.2, CZ, 4, 1.4, 2.6, OR); box(s, CX - 11, 26.6, CZ, 0.5, 2.6, 0.5, OR);
    box(s, CX + 5, 22.8, CZ, 2.8, 2.4, 2.4, DK); box(s, CX, 23.4, CZ - 2.6, 18, 0.5, 0.5, DK);
    for (const sx of [-6.5, 6.5]) for (const sz of [-2, 2]) box(s, CX + sx, 0.4, CZ + sz, 3, 0.8, 3, 0x8a6a2a);
    box(s, CX - 9.5, 8, CZ, 0.5, 16, 0.5, OR); box(s, CX - 9.5, 17.5, CZ, 6.5, 0.5, 0.5, OR);
    box(s, CX, 0.12, CZ - 4.5, 5, 0.24, 0.24, DK); box(s, CX - 2.2, 1.6, CZ - 4.5, 0.24, 3.2, 0.24, DK); box(s, CX + 2.2, 1.6, CZ - 4.5, 0.24, 3.2, 0.24, DK);
    box(s, CX, 3.3, CZ - 4.5, 4.9, 1.0, 0.18, 0x1a2a38); // sign backing
    // Barge.
    box(s, BARGE.x, 0.6, BARGE.z, 26, 1.2, 14, ST); box(s, BARGE.x, 1.45, BARGE.z, 25, 0.25, 13, 0x6a7a88);
    box(s, BARGE.x - 11, 2.2, BARGE.z - 5, 2, 1.6, 2, DK); box(s, BARGE.x + 11, 2.2, BARGE.z - 5, 2, 1.6, 2, DK);
    box(s, BARGE.x, 2.4, BARGE.z + 6, 24, 0.3, 1.2, DK);
    // Yard dressing, kept off the driving lanes (z=164 road edge is 173).
    for (const [x, z] of [[-392, 204], [-346, 208], [-385, 224], [-353, 188]] as const) { box(s, x, 0.1, z, 5, 0.2, 4, 0x7a7a72); box(s, x - 1.6, 0.55, z, 1.2, 0.7, 1.2, WO); box(s, x + 1.5, 0.55, z - 0.8, 1.2, 0.7, 1.2, WO); }
    for (const [x, z, c] of [[-394, 190, RD], [-344, 190, ST], [-394, 222, ST], [-344, 222, RD]] as const) cyl(s, x, 0.65, z, 0.55, 1.3, c);
    const lamps: ReadonlyArray<readonly [number, number]> = [[-393, 206], [-345, 206], [-393, 230], [-345, 230]];
    for (const [x, z] of lamps) { cyl(s, x, 1.6, z, 0.09, 3.2, DK); box(s, x, 3.3, z, 0.5, 0.5, 0.5, DK); ball(g, x, 3.45, z, 0.28, 0xffd98a); }
    for (const x of [-393, -385, -377, -369, -361, -353, -345]) { box(s, x, 0.5, 230, 0.12, 1, 0.12, DK); box(s, x, 0.5, 180, 0.12, 1, 0.12, DK); }
    box(s, -369, 0.9, 230, 48, 0.08, 0.08, DK); box(s, -369, 0.9, 180, 48, 0.08, 0.08, DK);
    // Glow: beacons, cab window, lamp heads, barge lights.
    ball(g, CX - 11, 28.1, CZ, 0.35, 0xff5533); box(g, CX + 5, 23.4, CZ + 1.25, 2.4, 1.0, 0.06, 0xffd23f);
    ball(g, BARGE.x - 11, 3.1, BARGE.z - 5, 0.22, 0x3cdc5a); ball(g, BARGE.x + 11, 3.1, BARGE.z - 5, 0.22, 0x3cdc5a);
    this.addMerged(s, this.standMat, 'harbour-crane-standing');
    this.addMerged(g, this.glowMat, 'harbour-crane-glow');
    // Sign face: one canvas texture on the single sign material.
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 96;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#1a2a38'; c.fillRect(0, 0, 512, 96);
    c.fillStyle = '#ffd23f'; c.fillRect(0, 84, 512, 12);
    c.font = '700 58px Rajdhani, Arial, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillStyle = '#ffd98a'; c.fillText('LIFT HEIST', 256, 44);
    this.signTex = new THREE.CanvasTexture(cv); this.signTex.colorSpace = THREE.SRGBColorSpace;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(4.7, 0.88), mats.uniqueBasic({ map: this.signTex, toneMapped: false }));
    face.name = 'harbour-crane-sign'; face.position.set(CX, 3.3, CZ - 4.4); face.castShadow = false;
    face.matrixAutoUpdate = false; face.updateMatrix(); this.group.add(face);
    this.signMat = face.material as THREE.MeshBasicMaterial;
  }

  // Moving hook: one SharedInst batch of boxes (trolley + hook platform) and one pole batch (the cable).
  private buildHook(): void {
    this.hookBoxes = inst.batch('box', 2, { owner: this.group });
    this.hookPole = inst.batch('pole', 1, { owner: this.group });
    this.hookBoxes.setColorAt(0, _col.setHex(0x2a2c30));
    this.hookBoxes.setColorAt(1, _col.setHex(0x2a2c30));
    this.hookPole.setColorAt(0, _col.setHex(0x1c1e20));
  }

  private setCage(x: number, cableLen: number): void {
    const len = Math.max(0.5, cableLen);
    if (x === this.hookXShown && len === this.hookLenShown) return;
    this.hookXShown = x; this.hookLenShown = len;
    _m4.compose(_pv.set(x, BEAM_Y, CZ), _q0, _sv.set(1.8, 1.1, 2)); this.hookBoxes.setMatrixAt(0, _m4);
    _m4.compose(_pv.set(x, BEAM_Y - 0.55 - len - 0.18, CZ), _q0, _sv.set(5.6, 0.35, 2.4)); this.hookBoxes.setMatrixAt(1, _m4);
    _m4.compose(_pv.set(x, BEAM_Y - 0.55, CZ), _q0, _sv.set(0.05, len, 0.05)); this.hookPole.setMatrixAt(0, _m4);
  }

  private setGroupVisible(v: boolean): void { if (v !== this.groupVisShown) { this.groupVisShown = v; this.group.visible = v; } }
  private setGuardVisible(v: boolean): void { if (this.guard && v !== this.guardVisShown) { this.guardVisShown = v; this.guard.object.visible = v; } }

  // All four containers: one SharedInst batch, one vertex-colour geometry (white body, dark ribs),
  // per-instance colour carries the container colour (greener once landed).
  private buildContainers(): void {
    if (!inst.hasKind('harbour-container')) {
      const p: THREE.BufferGeometry[] = [];
      box(p, 0, 0, 0, 6.06, 2.6, 2.44, 0xffffff);
      for (const rx of [-2.2, 0, 2.2]) box(p, rx, 1.42, 0, 0.5, 0.22, 2.5, 0x2e2e2e);
      const geo = mergeGeometries(p, false); p.forEach((x) => x.dispose());
      if (geo) inst.defineKind('harbour-container', geo, this.spareMat);
    }
    this.containerBatch = inst.batch('harbour-container', CONTAINERS.length, { owner: this.group });
    for (let i = 0; i < CONTAINERS.length; i++) {
      this.containerPos.push({ x: NaN, y: NaN, z: NaN, landed: true }); // NaN/true force the first write
      this.setContainer(i, CONTAINERS[i].x, 1.3, CONTAINERS[i].z);
      this.setContainerColor(i, false);
    }
  }

  private setContainer(i: number, x: number, y: number, z: number): void {
    const s = this.containerPos[i]; if (!s) return;
    if (s.x === x && s.y === y && s.z === z) return;
    s.x = x; s.y = y; s.z = z;
    _m4.compose(_pv.set(x, y, z), _q0, _sv.set(1, 1, 1)); this.containerBatch.setMatrixAt(i, _m4);
  }

  private setContainerColor(i: number, landed: boolean, force = false): void {
    const s = this.containerPos[i]; if (!s || (!force && s.landed === landed)) return;
    s.landed = landed;
    _col.setHex(CONTAINERS[i].color);
    if (landed) _col.lerp(new THREE.Color(0x3cdc5a), 0.5);
    this.containerBatch.setColorAt(i, _col);
  }

  private start(): void {
    if (this.active || this.disposed || !this.open() || this.game.dead || this.game.player.vehicle) return;
    this.active = true; this.phase = 'hook'; this.idx = 0; this.done = 0;
    this.timeLeft = RUN_SECS; this.swayT = SWAY_EVERY; this.swayAmp = 0.25; this.guardCd = 0; this.hzAcc = 0;
    this.removeVan(); this.vanHits = 0; this.vanArmed = true; this.vanCool = 0;
    this.vanRing.setVisible(false);
    this.hookPaid = [false, false, false, false];
    for (let i = 0; i < CONTAINERS.length; i++) {
      this.setContainer(i, CONTAINERS[i].x, 1.3, CONTAINERS[i].z);
      this.setContainerColor(i, false);
    }
    this.startRing.setVisible(false);
    this.targetRing.set(CONTAINERS[0].x, 0.08, CONTAINERS[0].z, 3.4).setVisible(true);
    this.blip.x = CONTAINERS[0].x; this.blip.z = CONTAINERS[0].z;
    this.game.bus.emit('mission', { kind: 'start', id: 'harbour-crane-lift-heist', text: `Hook ${GOAL} containers onto the barge in ${RUN_SECS}s` });
    this.game.hud.toast('CRANE HEIST', 'Hook the blipped containers - hold to lift, then swing to the barge');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private hook(): void {
    if (!this.active || this.phase !== 'hook' || this.idx >= GOAL) return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.hookPaid[this.idx] = true;
    this.game.bus.emit('cash', { amount: pay, reason: 'crane container hooked' });
    this.game.hud.toast(`HOOKED ${this.idx + 1}/${GOAL}`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''} - swinging to the barge`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(CONTAINERS[this.idx].x, 1.5, CONTAINERS[this.idx].z) });
    this.phase = 'swing';
    this.fromX = CONTAINERS[this.idx].x; this.fromZ = CONTAINERS[this.idx].z;
    this.swingT = 0; this.swingDur = SWING_BASE + this.swayAmp * 3;
    this.targetRing.setVisible(false);
    this.bargeRing.setVisible(true);
    this.blip.x = BARGE.x; this.blip.z = BARGE.z; this.blip.color = '#3cdc5a';
  }

  private land(): void {
    const slot = BARGE_SLOTS[this.idx];
    this.setContainer(this.idx, slot.x, 2.95, slot.z);
    this.setContainerColor(this.idx, true);
    this.done++;
    this.bargeRing.setVisible(false);
    this.blip.color = '#ffd23f';
    this.idx++;
    if (this.idx >= GOAL) { this.beginVan(); return; }
    this.phase = 'hook';
    this.targetRing.set(CONTAINERS[this.idx].x, 0.08, CONTAINERS[this.idx].z, 3.4);
    this.targetRing.setVisible(true);
    this.blip.x = CONTAINERS[this.idx].x; this.blip.z = CONTAINERS[this.idx].z;
  }

  private drop(): void {
    this.setContainer(this.idx, CONTAINERS[this.idx].x, 1.3, CONTAINERS[this.idx].z);
    this.setContainerColor(this.idx, false);
    this.phase = 'hook';
    this.bargeRing.setVisible(false);
    this.targetRing.set(CONTAINERS[this.idx].x, 0.08, CONTAINERS[this.idx].z, 3.4);
    this.targetRing.setVisible(true);
    this.blip.x = CONTAINERS[this.idx].x; this.blip.z = CONTAINERS[this.idx].z; this.blip.color = '#ffd23f';
    this.game.hud.toast('CONTAINER DROPPED', 'The pendulum settled too hard - hook it again');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(CONTAINERS[this.idx].x, 1.5, CONTAINERS[this.idx].z) });
  }

  private beginVan(): void {
    this.phase = 'van'; this.vanHits = 0; this.vanArmed = true; this.vanCool = 0;
    this.targetRing.setVisible(false); this.bargeRing.setVisible(false);
    const kind = 'van' in VEHICLE_SPECS ? 'van' : 'delivery' in VEHICLE_SPECS ? 'delivery' : 'sedan';
    try {
      this.van = this.game.spawnVehicle(kind, new THREE.Vector3(VAN_X, 0.9, VAN_Z), VAN_YAW, 0x9aa3ad);
      this.van.input.handbrake = true;
    } catch { this.van = null; }
    if (!this.van) { this.end(true, `all ${GOAL} containers on the barge`); return; }
    this.blip.x = VAN_X; this.blip.z = VAN_Z; this.blip.color = '#ff5533';
    this.game.hud.toast('ARMOURED VAN ON THE QUAY', `Get in a car - ram its door side head-on, ${HITS_TO_CRACK} hits over ${RAM_SPEED} m/s`);
    this.game.bus.emit('crime', { kind: 'harbour-crane-van', heat: 30, position: new THREE.Vector3(VAN_X, 0, VAN_Z) });
  }

  private removeVan(): void {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
  }

  private ramVan(pv: Vehicle, spd: number): void {
    const v = this.van!;
    v.health = Math.max(0, v.health - 30);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.7, position: v.position.clone().setY(1) });
    const f = v.forward(_vanF);
    _vanL.set(-f.z, 0, f.x); // door side (left flank)
    _vanP.copy(v.position);
    const onDoorSide = (pv.position.x - _vanP.x) * _vanL.x + (pv.position.z - _vanP.z) * _vanL.z > 0.3;
    const headOn = pv.forward(_pvF).dot(_vanL) < -0.45; // driving into the door, not past it
    if (!onDoorSide || !headOn) { this.game.hud.toast('WRONG ANGLE', 'Ram the door side head-on - follow the red ring'); return; }
    if (spd < RAM_SPEED) {
      this.timeLeft -= SLOW_PENALTY;
      this.game.hud.toast('TOO SLOW', `Door held - under ${RAM_SPEED} m/s costs ${SLOW_PENALTY}s`);
      return;
    }
    this.vanHits++;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'armoured van door ram' });
    if (this.vanHits >= HITS_TO_CRACK) {
      this.game.hud.toast('DOOR CRACKED', `+${pay} dollars${wanted ? ' (wanted +25%)' : ''} - van open`);
      this.game.bus.emit('crime', { kind: 'armoured-van-crack', heat: 20, position: v.position.clone() });
      this.removeVan();
      this.end(true, `all ${GOAL} containers on the barge, armoured van door cracked`);
    } else {
      this.game.hud.toast(`DOOR HIT ${this.vanHits}/${HITS_TO_CRACK}`, `+${pay} dollars - ${HITS_TO_CRACK - this.vanHits} more head-on ram${HITS_TO_CRACK - this.vanHits === 1 ? '' : 's'}`);
    }
  }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    this.removeVan();
    this.setCage(CX, 6);
    this.targetRing.setVisible(false); this.bargeRing.setVisible(false); this.vanRing.setVisible(false);
    this.setGuardVisible(false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'harbour crane lift heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'harbour-crane-lift-heist', text: why });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - barge loaded, quay quiet`);
      if (this.done > this.best) { this.best = this.done; try { localStorage.setItem('havocbay-harbour-crane', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'harbour-crane-lift-heist', text: why });
      this.game.hud.toast('HEIST OVER', why);
    }
    this.setHud('');
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private updateGuard(dt: number): void {
    if (!this.guard) return;
    this.setGuardVisible(true);
    const wp = GUARD_WP[this.guardWp];
    const dx = wp.x - this.guardX, dz = wp.z - this.guardZ;
    const d2 = dx * dx + dz * dz;
    if (d2 < 1) { this.guardWp = (this.guardWp + 1) % GUARD_WP.length; return; }
    const d = Math.sqrt(d2);
    this.guardX += (dx / d) * 2.4 * dt; this.guardZ += (dz / d) * 2.4 * dt;
    this.guard.object.position.set(this.guardX, 0, this.guardZ);
    this.guard.object.rotation.y = Math.atan2(dx, dz);
    this.guard.update(dt);
  }

  private updateRun(dt: number): void {
    this.timeLeft -= dt;
    this.swayAmp = Math.max(0.15, this.swayAmp - dt * 0.03);
    this.guardCd = Math.max(0, this.guardCd - dt);
    if (this.timeLeft <= 0) { this.end(false, 'out of time - the shift changed'); return; }
    // 1 Hz sway pulses + guard catch, cheap and throttled.
    this.hzAcc += dt;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      this.swayT -= 1;
      if (this.swayT <= 0) {
        this.swayT = SWAY_EVERY;
        this.swayAmp = Math.min(1, this.swayAmp + 0.35);
        if (this.phase === 'swing') {
          this.swingDur = Math.min(SWING_MAX + 4, this.swingDur + SWAY_PULSE);
          this.game.hud.toast('CRANE SWAY!', `Pendulum fights the lift - swing drags on (${this.phase === 'swing' ? Math.ceil(this.swingDur - this.swingT) : 0}s)`);
        } else this.game.hud.toast('CRANE SWAY', 'The gantry shudders - next lift will swing harder');
      }
      if (this.guard && this.guardCd <= 0) {
        const p = this.game.player.position;
        if ((p.x - this.guardX) ** 2 + (p.z - this.guardZ) ** 2 < GUARD_RANGE * GUARD_RANGE) {
          this.guardCd = 5;
          this.timeLeft = Math.max(0, this.timeLeft - GUARD_COST);
          try { this.game.wanted.addHeat(GUARD_HEAT); } catch { /* wanted optional */ }
          this.game.hud.toast('GUARD SPOTTED YOU', `-${GUARD_COST}s and +${GUARD_HEAT} heat - break line of sight`);
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6, position: new THREE.Vector3(this.guardX, 1.5, this.guardZ) });
        }
      }
    }
    this.updateGuard(dt);
    const p = this.game.player.position;
    if (this.phase === 'hook' && this.idx < GOAL) {
      const t = CONTAINERS[this.idx];
      this.blip.x = t.x; this.blip.z = t.z;
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && !this.game.dead && (p.x - t.x) ** 2 + (p.z - t.z) ** 2 < HOOK_RANGE * HOOK_RANGE) {
        const wanted = this.game.wanted.level > 0;
        (this.game as any).interact?.offer({
          id: 'harbour-crane-hook', x: t.x, y: 1, z: t.z, r: HOOK_RANGE, priority: 5, hold: HOLD_SECS,
          label: `Hold to hook container ${this.idx + 1}/${GOAL} - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${wanted ? ' (wanted +25%)' : ''}`,
          act: () => this.hook(),
        });
      }
    } else if (this.phase === 'swing') {
      this.blip.x = BARGE.x; this.blip.z = BARGE.z;
      this.game.frameBlips.push(this.blip);
      this.swingT += dt;
      const slot = BARGE_SLOTS[this.idx];
      const k = Math.min(1, this.swingT / this.swingDur);
      const e = k * k * (3 - 2 * k);
      const sway = Math.sin(this.game.time * 2.2) * this.swayAmp * 2.2;
      const x = this.fromX + (slot.x - this.fromX) * e + sway * 0.4;
      const z = this.fromZ + (slot.z - this.fromZ) * e + sway;
      const y = 1.3 + Math.sin(k * Math.PI) * (BEAM_Y - 6);
      this.setContainer(this.idx, x, y, z);
      this.setCage(THREE.MathUtils.clamp(x, CX - 10, CX + 10), Math.max(0.5, BEAM_Y - 1.1 - y));
      if (this.swingT >= this.swingDur) {
        if (this.swingDur > SWING_MAX && this.swayAmp > 0.8) this.drop();
        else { this.setCage(CX, 6); this.land(); }
      }
    } else if (this.phase === 'van') {
      this.setCage(CX, 6);
      if (this.vanCool > 0) this.vanCool -= dt;
      if (!this.van || this.van.destroyed) { if (this.van) this.end(true, 'armoured van wrecked open'); else this.end(false, 'the van slipped away'); return; }
      const v = this.van;
      this.blip.x = v.position.x; this.blip.z = v.position.z;
      this.game.frameBlips.push(this.blip);
      const f = v.forward(_vanF);
      _vanL.set(-f.z, 0, f.x);
      this.vanRing.set(v.position.x + _vanL.x * 1.8, 0.06, v.position.z + _vanL.z * 1.8, 2.2);
      this.vanRing.setColor(this.vanHits ? 0xffd23f : 0xff5533);
      this.vanRing.setVisible(true);
      const pv = this.game.player.vehicle;
      this.setHud(pv ? `VAN DOOR ${this.vanHits}/${HITS_TO_CRACK} - ${Math.ceil(Math.max(0, this.timeLeft))}s - ram door side >${RAM_SPEED} m/s` : `VAN DOOR ${this.vanHits}/${HITS_TO_CRACK} - ${Math.ceil(Math.max(0, this.timeLeft))}s - get in a car`);
      if (pv && !pv.destroyed) {
        const dist = Math.hypot(pv.position.x - v.position.x, pv.position.z - v.position.z);
        if (dist > REARM_R) this.vanArmed = true;
        if (this.vanArmed && dist < HIT_R && this.vanCool <= 0) {
          this.vanArmed = false; this.vanCool = HIT_COOL;
          this.ramVan(pv, Math.abs(pv.speed));
        }
      }
    } else {
      this.setCage(CX + Math.sin(this.game.time * 0.3) * 1.2, 6);
    }
    if (this.phase !== 'van') {
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`CRANE HEIST ${this.done}/${GOAL} - ${mins}:${String(secs).padStart(2, '0')} left - ${this.phase === 'hook' ? 'hook container ' + (this.idx + 1) : 'swinging to barge'} - sway ${Math.round(this.swayAmp * 100)}%`);
    }
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      // Over 300 m from the feature: nothing here can be within 60 m of the camera.
      // Hide only if the player is also clear, then do no other work this frame.
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 60 * 60) this.setGroupVisible(false);
      return;
    }
    this.setGroupVisible(true);
    if (!this.active) {
      this.setCage(CX, 6);
      this.setGuardVisible(false);
      this.startRing.setVisible(!this.game.dead);
      this.targetRing.setVisible(false); this.bargeRing.setVisible(false); this.vanRing.setVisible(false);
      const p = this.game.player.position;
      if (this.open() && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'harbour-crane-start', x: CX, y: 1, z: CZ, r: 9, priority: 5,
          label: `Harbour Crane Heist - ${GOAL} containers in ${RUN_SECS}s, ${PAY.petty} dollars each, ${PAY.heist} dollars to finish`,
          act: () => this.start(),
        });
        this.setHud(`CRANE HEIST - ${GOAL} containers, ${PAY.heist} dollars${this.best ? ` (best ${this.best})` : ''}`);
      } else this.setHud(this.open() ? '' : 'CRANE HEIST - open 22:00-04:00');
      return;
    }
    this.updateRun(dt);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, phase: this.phase, idx: this.idx, done: this.done,
      timeLeft: Math.ceil(this.timeLeft), swayAmp: +this.swayAmp.toFixed(2), open: this.open(),
      best: this.best, dockYard: this.dockYardSeen, containers: this.containerPos.length,
      van: !!this.van, vanHits: this.vanHits,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.removeVan();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    // spareMat stays: it backs the shared 'harbour-container' kind registered in the pool.
    this.signMat?.dispose(); this.signTex?.dispose();
    this.hookBoxes.dispose(); this.hookPole.dispose(); this.containerBatch.dispose();
    this.startRing.remove(); this.targetRing.remove(); this.bargeRing.remove(); this.vanRing.remove();
    this.hud?.remove();
    delete (this.game as any).harbourCraneLiftHeist;
  }
}
