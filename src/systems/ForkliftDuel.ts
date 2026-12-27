/**
 * S1352 / S3899 - Forklift Duel: lift it high, keep it level (balance, G2).
 * No 'forklift' kind exists in VEHICLE_SPECS, so both forklifts are local
 * scripted merged meshes. Player forklift and one rack at (-428, 108) in the
 * free east strip of the yard (x -433..-425); all three stacks sit in the
 * strip. Hours 08:00-18:00. Lift high for big pay, but the load leans harder
 * higher and faster - spill it and you lose 10 s and half that stack's pay.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -428, CZ = 108, NEAR = 300;
const X_MIN = CX - 3, X_MAX = CX + 3; // free east strip of the yard, clear of the container stacks
const Z_MIN = CZ - 8, Z_MAX = CZ + 28; // z 100..136, clear of the z=82 and z=164 streets
const ROUND = 240, TOTAL = 3;
const START_X = CX, START_Z = CZ, RACK_Z = CZ - 6.5;
const MAX_H = 4, MIN_H = 0.6;
// All three stacks in the free east strip (x -433..-425), inside the play clamp.
const STACKS: { x: number; z: number; color: number }[] = [
  { x: CX, z: CZ + 4, color: 0xd8641e },
  { x: CX, z: CZ + 14, color: 0x2a6ab0 },
  { x: CX, z: CZ + 24, color: 0x3a9a4a },
];
const RACK_X = [-3, 0, 3];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);

interface Forklift { group: THREE.Group; mast: THREE.Group; x: number; z: number; yaw: number; speed: number; height: number; lx: number; lz: number; lyaw: number; lmast: number; ltilt: number; lvis: boolean }

export class ForkliftDuel implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private playerRig!: Forklift;
  private rivalRig!: Forklift;
  private carried!: THREE.Mesh;
  // Material budget: three mats calls - one shared vertex-colour material for
  // every merged standing part and forklift, one glow, one unique spare for
  // the carried pallet. The FORK sign uses PropKit's cached sign material.
  private vertMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 });
  private glowMat = mats.basic({ vertexColors: true });
  private carriedMat = mats.unique({ color: STACKS[0].color, roughness: 0.7, metalness: 0.15 });
  private groundPallets!: InstBatch;
  private rackPallets!: InstBatch;
  private cones!: InstBatch;
  private startRing!: InstHandle;
  private targetRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private visible = false;
  private timeLeft = ROUND;
  private idx = 0;
  private delivered = 0;
  private rivalDelivered = 0;
  private carrying = false;
  private halfPay = false;
  private height = MIN_H;
  private lean = 0;
  private leanV = 0;
  private spillAcc = 0;
  private bumpCd = 0;
  private rivalMode = 0; // seconds spent blocking the player's line
  private wins = 0;
  private craneBusy = false;
  private groundShown: boolean[] = [false, false, false];
  private lastStartScale = -1; private lastStartColor = -1; private lastStartVis = false;
  private lastTargetScale = -1; private lastTargetColor = -1; private lastTargetVis = false; private lastTargetX = NaN; private lastTargetZ = NaN;
  private lastCarriedX = NaN; private lastCarriedY = NaN; private lastCarriedZ = NaN; private lastCarriedYaw = NaN; private lastCarriedTilt = NaN;

  constructor(private game: Game) {
    (game as any).forkliftDuel = this;
    this.group.name = 'forklift-duel';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.buildYard();
    this.playerRig = this.makeForklift(0xf2c200, START_X, START_Z, 0);
    this.rivalRig = this.makeForklift(0xd8262c, CX - 2, CZ + 10, Math.PI);
    this.setRigVisible(this.rivalRig, false); // run only: a visitor sees just the player forklift and one rack
    this.carried = new THREE.Mesh(new THREE.BoxGeometry(2, 1.1, 1.4), this.carriedMat);
    this.carried.name = 'forklift-duel-carried'; this.carried.castShadow = false; this.carried.visible = false;
    this.group.add(this.carried);
    this.groundPallets = inst.batch('box', TOTAL, { owner: this.group, base: new THREE.Matrix4().makeScale(2, 1.1, 1.4) });
    this.groundPallets.count = 0; // run only
    this.rackPallets = inst.batch('box', TOTAL, { owner: this.group, base: new THREE.Matrix4().makeScale(2, 1.1, 1.4) });
    this.rackPallets.count = 0;
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.6, 0.9, 0.6) });
    this.cones.count = 0; // run only
    for (let i = 0; i < TOTAL; i++) {
      _q.setFromAxisAngle(_up, 0.2 * i);
      _m.compose(_v.set(STACKS[i].x, 0.55, STACKS[i].z), _q, _s);
      this.groundPallets.setMatrixAt(i, _m); this.groundPallets.setColorAt(i, _c.setHex(STACKS[i].color)); this.groundShown[i] = true;
      _q.setFromAxisAngle(_up, 0);
      _m.compose(_v.set(CX + RACK_X[i], 0.55, RACK_Z), _q, _s);
      this.rackPallets.setMatrixAt(i, _m); this.rackPallets.setColorAt(i, _c.setHex(STACKS[i].color));
    }
    const conePos: [number, number][] = [
      [X_MIN, Z_MIN], [CX, Z_MIN], [X_MAX, Z_MIN], [X_MIN, CZ + 14],
      [X_MAX, CZ + 14], [X_MIN, Z_MAX], [CX, Z_MAX], [X_MAX, Z_MAX],
    ];
    for (let i = 0; i < 8; i++) {
      _m.compose(_v.set(conePos[i][0], 0, conePos[i][1]), _q.identity(), _s);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(0xd8641e));
    }
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: STACKS[0].x, y: 0.06, z: STACKS[0].z, scale: 2.6, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endDuel(false, 'You went down mid-duel'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'forklift-duel', name: 'FORKLIFT DUEL', glyph: 'F', bg: '#d8641e',
        rows: () => [
          { t: 'Forklift Duel', s: this.active ? `Stack ${this.idx + 1}/${TOTAL} - ${Math.ceil(this.timeLeft)}s, rival ${this.rivalDelivered}` : '08:00-18:00, 3 stacks, lift high and level', c: '#ffd23f' },
          { t: 'Start a duel', s: this.active ? 'Duel live' : `Win pays ${PAY.gig} dollars`, act: () => this.startFromOffer() },
        ],
      });
    } catch { /* phone optional */ }
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-forklift-duel') ?? '{}').wins) || 0; } catch { /* first run */ }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }
  private play(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private craneCheck() {
    try { this.craneBusy = this.game.feature('HarbourCraneShift')?.debug?.().active === true; } catch { this.craneBusy = false; }
  }

  private merged(parts: { g: THREE.BufferGeometry; hex: number; x: number; y: number; z: number }[], mat: THREE.Material = this.vertMat): THREE.Mesh | null {
    const geos: THREE.BufferGeometry[] = [];
    for (const p of parts) {
      const g = p.g;
      const n = g.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(p.hex);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      g.translate(p.x, p.y, p.z);
      geos.push(g.toNonIndexed());
      g.dispose();
    }
    const geo = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    return mesh;
  }

  private buildYard() {
    // One FORK sign, one merged standing mesh (rack, kerbs at CX +/- 3.6 -
    // just outside the +/- 3 play clamp - and hazard posts), one merged
    // glow mesh for the rack beacons. Player forklift is built separately.
    props.add(this.group, 'sign', { x: X_MIN + 0.6, z: CZ - 3, rotY: Math.PI / 2, text: 'FORK', color: 0xd8641e });
    const parts: { g: THREE.BufferGeometry; hex: number; x: number; y: number; z: number }[] = [];
    for (const dx of [-3, 3]) parts.push({ g: new THREE.BoxGeometry(1, 5, 1), hex: 0x39424a, x: CX + dx, y: 2.5, z: RACK_Z - 1.5 });
    for (const y of [1.4, 3.4]) parts.push({ g: new THREE.BoxGeometry(7, 0.5, 0.5), hex: 0xb05018, x: CX, y, z: RACK_Z - 1.5 });
    for (const dx of [-3, 3]) parts.push({ g: new THREE.BoxGeometry(1, 0.8, 5), hex: 0xb05018, x: CX + dx, y: 0.4, z: RACK_Z - 0.5 });
    for (const dx of [-3.6, 3.6]) for (let z = Z_MIN; z <= Z_MAX; z += 4) parts.push({ g: new THREE.BoxGeometry(0.5, 0.35, 3.2), hex: 0x6b7178, x: CX + dx, y: 0.175, z });
    for (const dx of [-3.6, 3.6]) for (const z of [Z_MIN, Z_MAX]) parts.push({ g: new THREE.BoxGeometry(0.25, 1.1, 0.25), hex: 0xd8641e, x: CX + dx, y: 0.55, z });
    const pad = this.merged(parts); if (pad) { pad.name = 'forklift-duel-yard'; pad.matrixAutoUpdate = false; pad.updateMatrix(); this.group.add(pad); }
    const glow = this.merged([
      { g: new THREE.BoxGeometry(0.5, 0.3, 0.5), hex: 0xffb020, x: CX - 3, y: 5.2, z: RACK_Z - 1.5 },
      { g: new THREE.BoxGeometry(0.5, 0.3, 0.5), hex: 0xffb020, x: CX + 3, y: 5.2, z: RACK_Z - 1.5 },
      { g: new THREE.BoxGeometry(6.6, 0.12, 0.3), hex: 0xffd23f, x: CX, y: 3.85, z: RACK_Z - 1.5 },
    ], this.glowMat);
    if (glow) { glow.name = 'forklift-duel-yard-glow'; glow.matrixAutoUpdate = false; glow.updateMatrix(); this.group.add(glow); }
  }

  private makeForklift(color: number, x: number, z: number, yaw: number): Forklift {
    const group = new THREE.Group();
    const parts: { g: THREE.BufferGeometry; hex: number; x: number; y: number; z: number }[] = [
      { g: new THREE.BoxGeometry(1.6, 0.7, 3.2), hex: color, x: 0, y: 0.7, z: 0 },
      { g: new THREE.BoxGeometry(1.5, 0.9, 1.0), hex: 0x22262b, x: 0, y: 1.35, z: -0.9 },
      { g: new THREE.BoxGeometry(1.3, 0.9, 0.6), hex: color, x: 0, y: 1.3, z: -1.55 },
      { g: new THREE.BoxGeometry(1.5, 0.08, 0.08), hex: 0x22262b, x: 0, y: 2.55, z: -0.6 },
      { g: new THREE.BoxGeometry(1.2, 0.5, 0.5), hex: 0x9adfff, x: 0, y: 1.5, z: -0.38 },
    ];
    for (const dx of [-0.7, 0.7]) parts.push({ g: new THREE.BoxGeometry(0.08, 1.1, 0.08), hex: 0x22262b, x: dx, y: 2.0, z: -0.6 });
    for (const dx of [-0.85, 0.85]) for (const dz of [1.05, -1.05]) parts.push({ g: new THREE.CylinderGeometry(0.42, 0.42, 0.3, 12).rotateZ(Math.PI / 2), hex: 0x101010, x: dx, y: 0.42, z: dz });
    const body = this.merged(parts); if (body) group.add(body);
    const mast = new THREE.Group();
    const mastParts: { g: THREE.BufferGeometry; hex: number; x: number; y: number; z: number }[] = [
      { g: new THREE.BoxGeometry(1.6, 0.12, 0.12), hex: 0x39424a, x: 0, y: 3.3, z: 0 },
    ];
    for (const dx of [-0.75, 0.75]) {
      mastParts.push({ g: new THREE.BoxGeometry(0.12, 3.4, 0.12), hex: 0x39424a, x: dx, y: 1.7, z: 0 });
      mastParts.push({ g: new THREE.BoxGeometry(0.12, 0.12, 1.8), hex: 0x9aa2ab, x: dx, y: 0.1, z: 0.8 });
    }
    const mastMesh = this.merged(mastParts); if (mastMesh) mast.add(mastMesh);
    mast.position.set(0, MIN_H, 1.9); group.add(mast);
    group.position.set(x, 0, z); group.rotation.y = yaw; group.userData.noBatch = true; this.group.add(group);
    return { group, mast, x, z, yaw, speed: 0, height: MIN_H, lx: NaN, lz: NaN, lyaw: NaN, lmast: NaN, ltilt: NaN, lvis: true };
  }

  private placeRig(r: Forklift, height: number, leanTilt = 0) {
    if (r.x !== r.lx || r.z !== r.lz || r.yaw !== r.lyaw) { r.group.position.set(r.x, 0, r.z); r.group.rotation.y = r.yaw; r.lx = r.x; r.lz = r.z; r.lyaw = r.yaw; }
    if (height !== r.lmast || leanTilt !== r.ltilt) { r.mast.position.y = height; r.mast.rotation.z = leanTilt; r.lmast = height; r.ltilt = leanTilt; }
    r.height = height;
  }
  private setRigVisible(r: Forklift, v: boolean) { if (r.lvis !== v) { r.lvis = v; r.group.visible = v; } }
  private setGroupVisible(v: boolean) { if (this.group.visible !== v) { this.group.visible = v; this.visible = v; } }
  private clampYard(r: Forklift) {
    r.x = THREE.MathUtils.clamp(r.x, X_MIN, X_MAX);
    r.z = THREE.MathUtils.clamp(r.z, Z_MIN, Z_MAX);
  }

  start() {
    if (this.disposed || this.active) return;
    this.craneCheck();
    this.active = true; this.idx = 0; this.delivered = 0; this.rivalDelivered = 0;
    this.carrying = false; this.halfPay = false; this.timeLeft = ROUND;
    this.lean = 0; this.leanV = 0; this.height = MIN_H; this.bumpCd = 0; this.rivalMode = 0;
    this.playerRig.x = START_X; this.playerRig.z = START_Z; this.playerRig.yaw = 0; this.playerRig.speed = 0;
    this.rivalRig.x = CX - 2; this.rivalRig.z = CZ + 10; this.rivalRig.yaw = Math.PI; this.rivalRig.speed = 0;
    this.setRigVisible(this.rivalRig, true);
    this.rackPallets.count = 0; this.cones.count = 8; this.carried.visible = false;
    this.groundPallets.count = TOTAL;
    for (let i = 0; i < TOTAL; i++) this.showGround(i);
    this.placeRig(this.playerRig, MIN_H); this.placeRig(this.rivalRig, 1.4);
    this.game.player.frozen = true;
    this.game.player.teleport(_v.set(START_X, 0.2, START_Z));
    this.game.player.facing = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'forklift-duel', text: `3 stacks in 4 minutes - rival forklift live` });
    this.game.hud.toast('FORKLIFT DUEL!', 'Lift high, carry level - spill and you lose 10 s');
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private startFromOffer() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - START_X, p.z - START_Z) > 8) { this.game.hud.toast('FORKLIFT DUEL', 'Go to the start pad first'); return; }
    if (!this.openHours()) { this.game.hud.toast('YARD CLOSED', 'Open 08:00-18:00'); return; }
    this.start();
  }

  stop() { if (this.active) this.endDuel(false, 'Duel called off'); }

  private endDuel(win: boolean, why = '') {
    if (!this.active) return;
    this.active = false; this.carrying = false; this.carried.visible = false;
    this.setRigVisible(this.rivalRig, false);
    this.groundPallets.count = 0; this.rackPallets.count = 0; this.cones.count = 0;
    this.game.player.frozen = false;
    this.game.player.teleport(_v.set(START_X, 0.2, START_Z));
    this.placeRig(this.playerRig, MIN_H); this.placeRig(this.rivalRig, 1.4);
    this.hideTargetRing(); this.setHud('');
    if (win) {
      this.wins++;
      try { localStorage.setItem('havocbay-forklift-duel', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'forklift duel win' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'forklift-duel', text: `All 3 stacks banked, rival on ${this.rivalDelivered} - +${PAY.gig} dollars` });
      this.game.hud.toast('DUEL WON!', `All 3 stacks - rival only ${this.rivalDelivered} - +${PAY.gig} dollars`, 5);
      this.play('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'forklift-duel', text: why || `Duel over - ${this.delivered}/3 stacked, rival ${this.rivalDelivered}` });
      this.game.hud.toast('DUEL OVER', why || `${this.delivered}/3 stacked - rival ${this.rivalDelivered}`, 4);
    }
  }

  private setStartRing(scale: number, color: number, vis: boolean) {
    const q = Math.round(scale * 20) / 20;
    if (q === this.lastStartScale && color === this.lastStartColor && vis === this.lastStartVis) return;
    this.lastStartScale = q; this.lastStartColor = color; this.lastStartVis = vis;
    this.startRing.set(START_X, 0.06, START_Z, q); this.startRing.setColor(color); this.startRing.setVisible(vis);
  }
  private setTargetRing(x: number, z: number, scale: number, color: number) {
    const q = Math.round(scale * 20) / 20;
    if (q === this.lastTargetScale && color === this.lastTargetColor && this.lastTargetVis && x === this.lastTargetX && z === this.lastTargetZ) return;
    this.lastTargetScale = q; this.lastTargetColor = color; this.lastTargetVis = true; this.lastTargetX = x; this.lastTargetZ = z;
    this.targetRing.set(x, 0.06, z, q); this.targetRing.setColor(color); this.targetRing.setVisible(true);
  }
  private hideTargetRing() { if (!this.lastTargetVis) return; this.lastTargetVis = false; this.targetRing.setVisible(false); }

  private payFor(h: number): number {
    const base = h < 2 ? PAY.petty : h < 3.2 ? PAY.job : PAY.gig;
    return this.halfPay ? Math.floor(base / 2) : base;
  }

  private showGround(i: number) {
    if (this.groundShown[i]) return;
    _q.setFromAxisAngle(_up, 0.2 * i);
    _m.compose(_v.set(STACKS[i].x, 0.55, STACKS[i].z), _q, _s);
    this.groundPallets.setMatrixAt(i, _m);
    this.groundShown[i] = true;
  }
  private hideGround(i: number) { if (!this.groundShown[i]) return; _m.makeScale(0, 0, 0); this.groundPallets.setMatrixAt(i, _m); this.groundShown[i] = false; }

  private liftPallet() {
    if (!this.active || this.carrying || this.idx >= TOTAL) return;
    this.carrying = true; this.halfPay = false;
    this.carriedMat.color.setHex(STACKS[this.idx].color);
    this.carried.visible = true;
    this.hideGround(this.idx);
    this.game.hud.toast(`PALLET ${this.idx + 1}/${TOTAL}`, 'Raise it - higher pays more, higher leans more');
    this.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.4);
  }

  private spill(reason: string) {
    if (!this.active || !this.carrying) return;
    this.carrying = false; this.carried.visible = false; this.height = MIN_H; this.lean = 0; this.leanV = 0;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.halfPay = true; // this stack pays half next time
    this.showGround(this.idx);
    this.game.hud.toast('SPILLED!', `${reason} -10 s, next stack pays half`);
    this.play('/assets/audio/kenney-impact-sounds/impactWood_medium_001.ogg', 0.5);
  }

  private deliver() {
    if (!this.active || !this.carrying || this.idx >= TOTAL) return;
    const pay = this.payFor(this.height);
    this.game.bus.emit('cash', { amount: pay, reason: 'forklift duel stack' });
    this.game.hud.toast(`STACKED ${this.idx + 1}/${TOTAL}`, `+${pay} dollars at ${this.height.toFixed(1)} m${this.halfPay ? ' (half - spilled before)' : ''}`);
    this.play('/assets/audio/kenney-impact-sounds/success_001.ogg', 0.4);
    this.carrying = false; this.carried.visible = false; this.halfPay = false;
    this.delivered++; this.idx++; this.height = MIN_H; this.lean = 0; this.leanV = 0;
    this.rackPallets.count = this.delivered;
    if (this.delivered >= TOTAL) this.endDuel(true);
  }

  private drivePlayer(dt: number) {
    const r = this.playerRig;
    const throttle = this.game.input.axis('KeyS', 'KeyW');
    const steer = this.game.input.axis('KeyA', 'KeyD');
    r.speed += throttle * 8 * dt;
    if (throttle === 0) r.speed -= Math.sign(r.speed) * Math.min(Math.abs(r.speed), 6 * dt);
    r.speed = THREE.MathUtils.clamp(r.speed, -4, 9);
    const turn = THREE.MathUtils.clamp(r.speed / 5, -1, 1) * (r.speed >= 0 ? 1 : -1);
    r.yaw += steer * 1.5 * turn * dt;
    r.x += Math.sin(r.yaw) * r.speed * dt;
    r.z += Math.cos(r.yaw) * r.speed * dt;
    this.clampYard(r);
    // Balance: steering while loaded leans the load; height amplifies it.
    if (this.carrying) {
      const drive = steer * r.speed * 0.14 * (0.55 + this.height * 0.42);
      this.leanV += (drive - this.lean * 10 - this.leanV * 1.7) * dt;
      if (this.height > 3.2 && Math.abs(r.speed) > 8) this.leanV += steer * 1.2 * dt;
    } else { this.lean *= 0.9; this.leanV *= 0.9; }
    this.lean += this.leanV * dt;
    this.lean = THREE.MathUtils.clamp(this.lean, -1.6, 1.6);
    this.game.player.teleport(_v.set(r.x, 0.2, r.z));
    this.game.player.facing = r.yaw;
  }

  private driveRival(dt: number) {
    const r = this.rivalRig;
    let tx: number, tz: number;
    if (this.active && this.carrying && this.rivalMode > 0) {
      this.rivalMode -= dt;
      tx = CX + (this.playerRig.x - CX) * 0.55; tz = CZ + (this.playerRig.z - CZ) * 0.55;
    } else if (this.active) {
      const s = STACKS[this.rivalDelivered % TOTAL];
      const toRack = this.rivalDelivered % 2 === 1;
      tx = toRack ? CX + RACK_X[this.rivalDelivered % TOTAL] : s.x;
      tz = toRack ? RACK_Z : s.z;
      if (Math.hypot(tx - r.x, tz - r.z) < 4) this.rivalDelivered++;
    } else { tx = CX - 2; tz = CZ + 10; }
    const want = Math.atan2(tx - r.x, tz - r.z);
    let diff = Math.atan2(Math.sin(want - r.yaw), Math.cos(want - r.yaw));
    r.yaw += THREE.MathUtils.clamp(diff, -1.6 * dt, 1.6 * dt);
    r.speed = THREE.MathUtils.clamp(5.5 * Math.cos(diff), -2, 5.5);
    r.x += Math.sin(r.yaw) * r.speed * dt;
    r.z += Math.cos(r.yaw) * r.speed * dt;
    this.clampYard(r);
    if (this.active && this.carrying && !this.rivalMode && Math.random() < dt * 0.35) this.rivalMode = 5;
  }

  update(dt: number) {
    // First line: camera over 300 m and no duel running -> return before any
    // other work. Nothing here is within 60 m of the camera then (the yard
    // sits within 20 m of CX,CZ), and the player ride cannot be here while
    // idle, so hiding nothing is safe. An active duel keeps running: the
    // camera follows the ride, which is at the yard.
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    if (camDist > NEAR && !this.active) { if (this.group.visible) this.group.visible = false; this.visible = false; return; }
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const camNear = camDist <= NEAR;
    this.setGroupVisible(camNear || this.active);

    const p = this.game.player.position;
    if (!this.active) {
      this.placeRig(this.playerRig, MIN_H); this.placeRig(this.rivalRig, 1.4 + Math.sin(this.game.time * 1.3) * 0.2);
      this.setRigVisible(this.rivalRig, false);
      this.setStartRing(2.5 + Math.sin(this.game.time * 3) * 0.2, this.openHours() ? 0xffd23f : 0x888888, camNear);
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#ffd23f' : '#888888'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (camNear && !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - START_X, p.z - START_Z) < 6) {
        (this.game as any).interact?.offer({
          id: 'forklift-duel-start', x: START_X, y: 1, z: START_Z, r: 6, priority: 4, hold: 1,
          label: this.openHours() ? `Start forklift duel - 3 stacks, win pays ${PAY.gig} dollars` : 'Yard closed - open 08:00-18:00',
          act: () => this.startFromOffer(),
        });
      }
      this.setHud('');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endDuel(false, 'Out of time'); return; }
    if (this.rivalDelivered >= TOTAL) { this.endDuel(false, 'Rival stacked all 3 first'); return; }
    this.drivePlayer(d);
    this.driveRival(d);
    this.bumpCd = Math.max(0, this.bumpCd - d);
    this.placeRig(this.playerRig, this.height, this.carrying ? -this.lean * 0.35 : 0);
    this.placeRig(this.rivalRig, this.active ? 1.5 + Math.sin(this.game.time * 1.4) * 0.35 : 1.4, Math.sin(this.game.time * 0.9) * 0.08);

    // Rival bump spills a live load.
    if (this.carrying && this.bumpCd <= 0 && Math.hypot(this.playerRig.x - this.rivalRig.x, this.playerRig.z - this.rivalRig.z) < 2.4) {
      this.bumpCd = 2; this.spill('Rival forklift bumped you');
    }
    // 1 Hz spill check: lean too far on a high lift.
    this.spillAcc += d;
    if (this.spillAcc >= 1) {
      this.spillAcc = 0;
      if (this.carrying && Math.abs(this.lean) > 1.05) this.spill('The load tipped');
    }

    // Carried pallet follows the forks - write its transform only when it moved.
    if (this.carrying) {
      const r = this.playerRig;
      const cx = r.x + Math.sin(r.yaw) * 2.4, cy = this.height + 0.55, cz = r.z + Math.cos(r.yaw) * 2.4, tilt = -this.lean * 0.55;
      if (cx !== this.lastCarriedX || cy !== this.lastCarriedY || cz !== this.lastCarriedZ || r.yaw !== this.lastCarriedYaw || tilt !== this.lastCarriedTilt) {
        this.lastCarriedX = cx; this.lastCarriedY = cy; this.lastCarriedZ = cz; this.lastCarriedYaw = r.yaw; this.lastCarriedTilt = tilt;
        this.carried.position.set(cx, cy, cz);
        this.carried.rotation.set(0, r.yaw, tilt);
      }
    }

    // Target: next stack, or the rack while carrying.
    const tx = this.carrying ? CX : STACKS[this.idx]?.x ?? CX;
    const tz = this.carrying ? RACK_Z : STACKS[this.idx]?.z ?? CZ;
    this.blip.x = tx; this.blip.z = tz; this.blip.color = this.carrying ? '#3cdc5a' : '#ffd23f'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.setTargetRing(tx, tz, 2.6 + Math.sin(this.game.time * 5) * 0.3, this.carrying ? 0x3cdc5a : 0xffd23f);

    // Offers: lift / raise / lower / stack. All hold offers, vehicleOk for the driving state.
    const nearStack = !this.carrying && this.idx < TOTAL && Math.hypot(this.playerRig.x - STACKS[this.idx].x, this.playerRig.z - STACKS[this.idx].z) < 3.5;
    const nearRack = this.carrying && Math.hypot(this.playerRig.x - CX, this.playerRig.z - RACK_Z) < 4.5;
    if (nearStack) {
      (this.game as any).interact?.offer({
        id: 'forklift-duel-lift', x: STACKS[this.idx].x, y: 1, z: STACKS[this.idx].z, r: 4, priority: 6, hold: 1.2, vehicleOk: true,
        label: `Hold to lift pallet ${this.idx + 1}/${TOTAL} - then raise it high for big pay`,
        act: () => this.liftPallet(),
      });
    } else if (this.carrying) {
      if (nearRack) {
        (this.game as any).interact?.offer({
          id: 'forklift-duel-stack', x: CX, y: 1, z: RACK_Z, r: 5, priority: 7, hold: 1, vehicleOk: true,
          label: `Hold to stack pallet ${this.idx + 1}/${TOTAL} - ${this.payFor(this.height)} dollars at ${this.height.toFixed(1)} m`,
          act: () => this.deliver(),
        });
      } else if (this.height < MAX_H - 0.01) {
        (this.game as any).interact?.offer({
          id: 'forklift-duel-raise', x: this.playerRig.x, y: 1, z: this.playerRig.z, r: 4, priority: 6, hold: 0.7, vehicleOk: true,
          label: `Hold to raise forks - ${this.height.toFixed(1)} m, ${this.payFor(this.height)} dollars if stacked now`,
          act: () => { this.height = Math.min(MAX_H, this.height + 1); },
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'forklift-duel-lower', x: this.playerRig.x, y: 1, z: this.playerRig.z, r: 4, priority: 6, hold: 0.7, vehicleOk: true,
          label: `Hold to lower forks - ${this.height.toFixed(1)} m (safer carry)`,
          act: () => { this.height = Math.max(MIN_H, this.height - 1); },
        });
      }
    }
    const m = Math.floor(this.timeLeft / 60), s = Math.floor(this.timeLeft % 60);
    this.setHud(`FORKLIFT ${this.delivered}/${TOTAL} - rival ${this.rivalDelivered} - ${this.carrying ? `carrying ${this.height.toFixed(1)} m, lean ${this.lean.toFixed(1)}` : 'go for the blip'} - ${m}:${String(s).padStart(2, '0')} left`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, delivered: this.delivered, rival: this.rivalDelivered,
      carrying: this.carrying, height: Math.round(this.height * 10) / 10, lean: Math.round(this.lean * 100) / 100,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.openHours(), craneBusy: this.craneBusy, wins: this.wins, x: CX, z: CZ };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.player.frozen = false;
    try { this.groundPallets.dispose(); this.rackPallets.dispose(); this.cones.dispose(); } catch { /* already gone */ }
    try { this.startRing.remove(); this.targetRing.remove(); } catch { /* already gone */ }
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.carriedMat.dispose();
    delete (this.game as any).forkliftDuel;
  }
}
