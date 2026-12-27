import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 340, CZ = -287;
const STAGE = { x: 348, z: -259 };
const BAYS = [
  { x: 340.4, z: -315 },
  { x: 340.4, z: -301 },
  { x: 340.4, z: -287 },
  { x: 340.4, z: -273 },
  { x: 340.4, z: -259 },
];
const BAY_X0 = 339.0, BAY_X1 = 341.8, BAY_HALF = 3.1;
const RUN_S = 300, HOLD_S = 1.0, CENTRE_TOL = 0.5;
const ECHO_PERIOD = 2.2, ECHO_MAX_R = 13;
const ECHO_HALF = ECHO_PERIOD / 2; // second (low) echo fires halfway through the period
const MOUTH_X = BAY_X0; // bay entrance: west edge of the bay strip, facing the road
const CENTRE_FROM_MOUTH = (BAY_X0 + BAY_X1) / 2 - MOUTH_X; // nose x offset when centred
const TARGET_STEP_S = 20, ECHO_LAG_S = 2.2;
const CORNER_R = Math.hypot((BAY_X1 - BAY_X0) / 2, BAY_HALF);
const OPEN_H = 10, CLOSE_H = 18;
const NEAR = 300;
const BEEP_URL = '/assets/audio/kenney-interface-sounds/click_001.ogg';
const PING_URL = '/assets/audio/kenney-interface-sounds/click_002.ogg';
const BEEP_OK_URL = '/assets/audio/kenney-interface-sounds/success_001.ogg';
const BEEP_BAD_URL = '/assets/audio/kenney-interface-sounds/error_001.ogg';

interface Cone { x: number; z: number; downT: number; coolT: number }

export class BlindParkingEcho implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // mouth cones: run only
  private disposed = false;
  private car: any = null;
  private fallback: THREE.Group | null = null;
  private ringBatch!: InstBatch;
  private coneBatch!: InstBatch;
  private echoBatch!: InstBatch;
  private mouthBatch!: InstBatch;
  private mouthDiscs: InstHandle[] = [];
  private echoT = 0;
  private hudT = 0;
  private lastGap = 99;
  private lastLine = 99; // high echo: nose distance to the target bay centre line (z)
  private lastMouth = 99; // low echo: nose distance to the bay mouth (MOUTH_X, bay.z)
  private lastSide = 99; // triangulated lateral error from CENTRE_FROM_MOUTH
  private lowT = ECHO_HALF;
  private wrongT = 0;
  private wrongCool = 0;
  private _pos = new THREE.Vector3();
  private stageRing!: InstHandle;
  private stageBeam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private run: { bay: number; left: number; hold: number; done: number[]; stepT: number; echoBay: number; staleT: number; holdBay: number } | null = null;
  private cones: Cone[] = [];
  private beepT = 0;
  private tickT = 0;
  private lastBay = -1;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private coneHits = 0;
  private parkedCount = 0;

  constructor(private game: Game) {
    (game as any).blindParkingEcho = this;
    this.group.name = 'blind-parking-echo';
    this.runGroup.name = 'blind-parking-run';
    this.runGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.buildMarkings();
    this.buildGarden();
    this.buildMouths();
    this.ringBatch = inst.batch('ring', BAYS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.3, 2.3, 2.3) });
    this.coneBatch = inst.batch(prop('coneUnit'), 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.75, 0.35) });
    this.echoBatch = inst.batch('ring', 2, { owner: this.group });
    this.echoBatch.visible = false;
    this.mouthBatch = inst.batch('ring', 1, { owner: this.group });
    this.mouthBatch.visible = false;
    this.stageRing = inst.add('ring', { x: STAGE.x, y: 0.06, z: STAGE.z, scale: 3, color: 0xffd23f, owner: this.group });
    this.stageBeam = inst.add('beam', { x: STAGE.x, y: 0, z: STAGE.z, sy: 18, color: 0xffd23f, owner: this.group, visible: false });
    this.ringBatch.visible = false;
    this.refreshBays();
    this.refreshCones();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'blind-parking', name: 'BLIND PARK', glyph: 'P', bg: '#7a4fd0',
        rows: () => [{ t: 'Blind Parking Echo', s: this.run ? `Target bay ${this.run.bay + 1}/${BAYS.length} - line ${Math.round(this.lastLine)}m, mouth ${Math.round(this.lastMouth)}m` : 'Two echoes: high = target line, low = bay mouth, 10:00-18:00', c: '#ffd23f' },
          { t: 'Start a run', s: `${PAY.job} per bay, ${PAY.gig} for all ${BAYS.length}`, act: () => this.start() }],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private buildMarkings() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, d: number, x: number, z: number) => { const g = new THREE.BoxGeometry(w, 0.06, d).toNonIndexed(); g.translate(x, 0.04, z); parts.push(g); };
    for (const b of BAYS) {
      add(0.14, BAY_HALF * 2, BAY_X0, b.z); add(0.14, BAY_HALF * 2, BAY_X1, b.z);
      add(BAY_X1 - BAY_X0, 0.14, (BAY_X0 + BAY_X1) / 2, b.z - BAY_HALF); add(BAY_X1 - BAY_X0, 0.14, (BAY_X0 + BAY_X1) / 2, b.z + BAY_HALF);
      add(0.14, BAY_HALF * 2, (BAY_X0 + BAY_X1) / 2, b.z);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.basic({ color: 0xf2e9c8, transparent: true, opacity: 0.85 }));
    mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
  }

  private buildMouths() {
    for (const b of BAYS) {
      this.mouthDiscs.push(inst.add('disc', { x: MOUTH_X, y: 0.06, z: b.z, scale: 0.55, color: 0x35e0ff, owner: this.group, visible: false }));
    }
    props.add(this.group, 'lamp', { x: MOUTH_X, z: BAYS[0].z + 2 });
    props.add(this.group, 'lamp', { x: MOUTH_X, z: BAYS[BAYS.length - 1].z - 2 });
    props.add(this.runGroup, 'cones', { x: MOUTH_X, z: BAYS[0].z - 2, rotY: Math.PI / 2, color: 0xff8a3d });
    props.add(this.runGroup, 'cones', { x: MOUTH_X, z: BAYS[BAYS.length - 1].z + 2, rotY: Math.PI / 2, color: 0xff8a3d });
  }

  // Listening garden at (348, -259): three big wooden ear trumpets on posts
  // pointing west at the street, a bench between them and a tub of reeds.
  private buildGarden() {
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry => {
      const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
    };
    const put = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rz = 0, rx = 0) => {
      if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz);
      parts.push(tint(g.toNonIndexed(), hex)); parts[parts.length - 1].translate(x, y, z);
    };
    const horn = (len: number) => { const pts: THREE.Vector2[] = []; for (let i = 0; i <= 8; i++) { const t = i / 8; pts.push(new THREE.Vector2(0.06 + 0.5 * t * t + 0.06 * t, len * t)); } return new THREE.LatheGeometry(pts, 14); };
    const items: [THREE.BufferGeometry, number, number, number, number, number, number][] = [];
    for (const [z, len] of [[STAGE.z - 4, 1.2], [STAGE.z, 1.8], [STAGE.z + 4, 2.0]] as const) {
      items.push([new THREE.CylinderGeometry(0.09, 0.12, 1.25, 10), 0x6b4a33, STAGE.x, 0.62, z, 0, 0]);
      items.push([horn(len), 0x6b4a33, STAGE.x - len / 2, 1.35, z, Math.PI / 2, 0]); // mouth to the west
      items.push([new THREE.TorusGeometry(0.55, 0.05, 8, 18), 0xb8924e, STAGE.x - len, 1.35, z, Math.PI / 2, 0]);
    }
    for (const bz of [STAGE.z - 1.2, STAGE.z - 0.6]) for (const bx of [STAGE.x + 0.25, STAGE.x - 0.25]) items.push([new THREE.BoxGeometry(0.08, 0.45, 0.08), 0x6b4a33, bx, 0.225, bz, 0, 0]);
    items.push([new THREE.BoxGeometry(1.1, 0.06, 0.55), 0xefe4cc, STAGE.x, 0.48, STAGE.z - 0.9, 0, 0]);
    items.push([new THREE.BoxGeometry(0.08, 0.55, 0.55), 0x6b4a33, STAGE.x + 0.45, 0.75, STAGE.z - 0.9, 0, 0]);
    items.push([new THREE.BoxGeometry(1.1, 0.06, 0.12), 0xefe4cc, STAGE.x + 0.42, 0.85, STAGE.z - 0.9, 0, 0]);
    items.push([new THREE.CylinderGeometry(0.5, 0.42, 0.6, 12), 0x8d4f3f, STAGE.x + 2.5, 0.3, STAGE.z, 0, 0]); // reed tub
    for (let i = 0; i < 7; i++) { const a = (i / 7) * Math.PI * 2; items.push([new THREE.CylinderGeometry(0.02, 0.03, 1.3 + (i % 3) * 0.25, 6), 0x4a7a5a, STAGE.x + 2.5 + Math.cos(a) * 0.25, 1.1, STAGE.z + Math.sin(a) * 0.25, Math.cos(a) * 0.12, Math.sin(a) * 0.12]); }
    for (const [g, hex, x, y, z, rz, rx] of items) put(g, hex, x, y, z, rz, rx);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.hero = true; this.group.add(mesh);
  }

  private refreshBays() {
    const _m = new THREE.Matrix4();
    for (let i = 0; i < BAYS.length; i++) {
      _m.makeTranslation(BAYS[i].x, 0.07, BAYS[i].z); this.ringBatch.setMatrixAt(i, _m);
      const done = this.run?.done.includes(i), active = this.run?.bay === i;
      const staleEcho = !!this.run && this.run.echoBay === i && i !== this.run.bay && this.run.staleT < ECHO_LAG_S;
      this.ringBatch.setColorAt(i, new THREE.Color(done ? 0x3cdc5a : active ? 0xffd23f : staleEcho ? 0x4fd8ff : 0x8a8f96));
    }
    this.lastBay = this.run?.bay ?? -1;
  }

  private refreshCones() {
    const _m = new THREE.Matrix4();
    const bay = this.run ? BAYS[this.run.bay] : null;
    if (bay) for (let i = 0; i < 4; i++) {
      const c = this.cones[i];
      _m.makeTranslation(c.x, 0, c.z);
      this.coneBatch.setMatrixAt(i, _m);
    }
    for (let i = 0; i < 4; i++) {
      const h = this.coneBatch.handles[i];
      if (h) h.setVisible(!!bay && this.cones[i].downT <= 0);
    }
  }

  private resetCones() {
    const bay = BAYS[this.run!.bay];
    this.cones = [
      { x: BAY_X0, z: bay.z - BAY_HALF, downT: 0, coolT: 0 },
      { x: BAY_X1, z: bay.z - BAY_HALF, downT: 0, coolT: 0 },
      { x: BAY_X0, z: bay.z + BAY_HALF, downT: 0, coolT: 0 },
      { x: BAY_X1, z: bay.z + BAY_HALF, downT: 0, coolT: 0 },
    ];
    this.refreshCones();
  }

  private sound(url: string, vol = 0.5, rate = 1, at?: THREE.Vector3) {
    try { (this.game as any).audio?.play(url, { volume: vol, rate, position: at ?? this.game.player.position }); } catch { /* optional */ }
  }

  // Two readings from the nose triangulate the centre: line = |nose.z - bay.z|,
  // mouth = distance to (MOUTH_X, bay.z), so the lateral offset from the mouth is
  // sqrt(mouth^2 - line^2); centred means that offset is CENTRE_FROM_MOUTH.
  private pairOf(cp: { x: number; z: number; yaw: number }, bay: { x: number; z: number }) {
    const n = this.noseOf(cp);
    const line = Math.abs(n.z - bay.z);
    const mouth = Math.hypot(n.x - MOUTH_X, n.z - bay.z);
    const fromMouth = Math.sqrt(Math.max(0, mouth * mouth - line * line));
    return { line, mouth, side: Math.abs(fromMouth - CENTRE_FROM_MOUTH) };
  }

  private lineRate(d: number) { return Math.max(1.0, Math.min(1.7, 1.7 - 0.06 * d)); }
  private mouthRate(d: number) { return Math.max(0.45, Math.min(0.8, 0.8 - 0.045 * d)); }
  private echoVol(d: number) { return Math.max(0.25, Math.min(0.55, 0.55 - 0.015 * d)); }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return this.car;
    this.car = null;
    try {
      const spawn = (this.game as any).spawnVehicle?.bind(this.game);
      if (typeof spawn === 'function') this.car = spawn('sedan', new THREE.Vector3(STAGE.x, 0.9, STAGE.z), 0, 0x7a4fd0);
    } catch { /* fall through to fallback */ }
    if (!this.car) {
      if (!this.fallback) {
        const g = new THREE.Group();
        const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.7, 4.4), mats.std({ color: 0x7a4fd0, roughness: 0.4, metalness: 0.5 }));
        body.position.y = 0.6; body.castShadow = false;
        const cab = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.6, 2.2), mats.std({ color: 0x15181c, roughness: 0.2, metalness: 0.4 }));
        cab.position.set(0, 1.2, -0.2); g.add(body, cab); g.name = 'blind-parking-fallback-car'; this.fallback = g;
      }
      this.fallback.position.set(STAGE.x, 0, STAGE.z); this.group.add(this.fallback);
    }
    return this.car;
  }

  private carPos(): { x: number; z: number; yaw: number; speed: number } | null {
    if (this.car && !this.car.destroyed) {
      try { return { x: this.car.position.x, z: this.car.position.z, yaw: this.car.yaw, speed: Math.abs(this.car.speed) }; } catch { /* stale */ }
    }
    if (this.fallback) return { x: this.fallback.position.x, z: this.fallback.position.z, yaw: 0, speed: 0 };
    return null;
  }

  private noseOf(cp: { x: number; z: number; yaw: number }) {
    return { x: cp.x + Math.sin(cp.yaw) * 2.2, z: cp.z + Math.cos(cp.yaw) * 2.2 };
  }

  // Triangulate from the two front corners of the bay: the expanding rings reach the
  // nose together when it is centred laterally, and at CORNER_R when it is centred
  // longitudinally. Gap < 0.5 m means the rings overlap at the nose.
  private echoGap(cp: { x: number; z: number; yaw: number }, bay: { x: number; z: number }) {
    const n = this.noseOf(cp);
    const fz = Math.cos(cp.yaw) >= 0 ? bay.z + BAY_HALF : bay.z - BAY_HALF;
    const dA = Math.hypot(n.x - BAY_X0, n.z - fz);
    const dB = Math.hypot(n.x - BAY_X1, n.z - fz);
    return { gap: Math.max(Math.abs(dA - dB), Math.abs((dA + dB) * 0.5 - CORNER_R)), dA, dB, fz };
  }

  private refreshEchoes(d: number) {
    const run = this.run; if (!run) return;
    const cp = this.carPos(); if (!cp) { this.echoBatch.visible = false; this.mouthBatch.visible = false; return; }
    const bay = BAYS[run.echoBay];
    const e = this.echoGap(cp, bay); this.lastGap = e.gap;
    const pair = this.pairOf(cp, bay);
    this.lastLine = pair.line; this.lastMouth = pair.mouth; this.lastSide = pair.side;
    this.echoT += d;
    const phase = (this.echoT % ECHO_PERIOD) / ECHO_PERIOD;
    const r = Math.max(0.3, phase * ECHO_MAX_R);
    const col = new THREE.Color(e.gap < CENTRE_TOL ? 0x3cdc5a : e.gap < 1.5 ? 0xffd23f : 0x4fd8ff);
    const _m = new THREE.Matrix4();
    _m.makeScale(r, 1, r); _m.setPosition(BAY_X0, 0.08, e.fz);
    this.echoBatch.setMatrixAt(0, _m);
    _m.makeScale(r, 1, r); _m.setPosition(BAY_X1, 0.08, e.fz);
    this.echoBatch.setMatrixAt(1, _m);
    this.echoBatch.setColorAt(0, col); this.echoBatch.setColorAt(1, col);
    this.echoBatch.visible = true;
    // Low echo: a second ring leaving the bay mouth half a period after the high one.
    const mPhase = phase < 0.5 ? 0 : phase * 2 - 1, mr = Math.max(0.3, mPhase * ECHO_MAX_R);
    _m.makeScale(mr, 1, mr); _m.setPosition(MOUTH_X, 0.08, bay.z);
    this.mouthBatch.setMatrixAt(0, _m);
    this.mouthBatch.setColorAt(0, new THREE.Color(pair.line < CENTRE_TOL && pair.side < CENTRE_TOL ? 0x3cdc5a : 0x35e0ff));
    this.mouthBatch.visible = true;
  }

  start() {
    if (this.disposed || this.run) return;
    this.ensureCar();
    if (this.car && this.game.player.vehicle !== this.car) {
      try { if (this.game.player.vehicle) this.game.player.exit(); this.game.player.enter(this.car); this.game.bus.emit('playerEnterVehicle', { vehicle: this.car }); } catch { /* on foot is fine */ }
    }
    this.runGroup.visible = true; this.stageBeam.setVisible(true); this.ringBatch.visible = true;
    for (const h of this.mouthDiscs) h.setVisible(true);
    this.run = { bay: 0, left: RUN_S, hold: 0, done: [], stepT: TARGET_STEP_S, echoBay: 0, staleT: ECHO_LAG_S, holdBay: -1 };
    this.coneHits = 0; this.parkedCount = 0; this.beepT = 0; this.lowT = ECHO_HALF; this.tickT = 0; this.echoT = 0; this.hudT = 0;
    this.lastGap = 99; this.lastLine = 99; this.lastMouth = 99; this.lastSide = 99; this.wrongT = 0; this.wrongCool = 0;
    this.resetCones(); this.refreshBays();
    this.game.bus.emit('mission', { kind: 'start', id: 'blind-parking-echo', text: `Park ${BAYS.length} bays by two echoes` });
    this.game.hud.toast('BLIND PARKING', 'High beep = target line, low beep = bay mouth. Triangulate both, hold centred');
    this.sound(PING_URL, 0.6);
  }

  stop() {
    if (!this.run) return;
    this.run = null;
    this.runGroup.visible = false; this.stageBeam.setVisible(false); this.ringBatch.visible = false;
    for (const h of this.mouthDiscs) h.setVisible(false);
    this.setHud('');
    this.coneBatch.visible = false;
    this.echoBatch.visible = false;
    this.mouthBatch.visible = false;
    this.refreshBays();
  }

  private fail() {
    this.game.hud.toast('TIME UP', 'The echo fades - try again');
    this.game.bus.emit('mission', { kind: 'fail', id: 'blind-parking-echo' });
    this.stop();
  }

  private stepTarget() {
    const run = this.run; if (!run || run.done.length >= BAYS.length) return;
    const old = run.bay;
    let next = old;
    do { next = (next + 1) % BAYS.length; } while (run.done.includes(next) && next !== old);
    if (next === old) return;
    run.bay = next;
    run.stepT = TARGET_STEP_S;
    run.echoBay = old;
    run.staleT = 0;
    run.hold = 0; run.holdBay = -1; this.wrongT = 0;
    this.beepT = 0; this.lowT = ECHO_HALF; // re-anchor the pair on the old bay until the echo catches up
    this.resetCones(); this.refreshBays();
    this.game.hud.toast(`TARGET MOVED`, `Now bay ${next + 1} - echo still shows bay ${old + 1}`);
    this.sound(PING_URL, 0.5);
  }

  private completeBay(idx: number) {
    const run = this.run!;
    if (run.done.includes(idx)) return;
    const onTarget = idx === run.bay;
    run.done.push(idx);
    this.parkedCount++;
    const pay = onTarget ? PAY.job : Math.floor(PAY.job / 2);
    this.game.bus.emit('cash', { amount: pay, reason: onTarget ? 'blind parking bay' : 'blind parking off-target bay' });
    this.game.hud.toast(onTarget ? `BAY ${idx + 1} CENTRED` : `BAY ${idx + 1} - NOT TARGET`, onTarget ? `+${pay} dollars` : `+${pay} dollars (half - follow the moving target)`);
    this.sound(onTarget ? BEEP_OK_URL : BEEP_BAD_URL, 0.6);
    if (run.done.length >= BAYS.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'blind parking gig' });
      this.game.hud.toast('GIG COMPLETE', `+${PAY.gig} dollars - ${BAYS.length} bays by echo rings`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'blind-parking-echo' });
      if (this.car) { try { this.car.input.handbrake = true; } catch { /* gone */ } }
      this.stop();
      return;
    }
    run.hold = 0; run.holdBay = -1;
    this.resetCones(); this.refreshBays();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepConesAndPark(dt: number) {
    const run = this.run; if (!run) return;
    const cp = this.carPos(); if (!cp) return;
    for (const c of this.cones) {
      if (c.coolT > 0) c.coolT -= dt;
      if (c.downT > 0) { c.downT -= dt; continue; }
      if (cp.speed > 0.25 && Math.abs(cp.x - c.x) < 1.15 && Math.abs(cp.z - c.z) < 1.15 && c.coolT <= 0) {
        c.coolT = 2.5; c.downT = 3; this.coneHits++;
        run.left = Math.max(0, run.left - 10);
        this.sound(BEEP_BAD_URL, 0.6);
        try { (this.game as any).wanted?.addHeat?.(15); } catch { /* optional */ }
        this.game.hud.toast('CONE CLIPPED', '-10 seconds');
        this.refreshCones();
      }
    }
    const parallel = Math.abs(Math.sin(cp.yaw)) < 0.35; // forward along +/-z
    // Wrong pair: settled (stopped, parallel) inside a bay but the two readings
    // do not triangulate to the centre. Holding there costs 10 s, once per stop.
    if (this.wrongCool > 0) this.wrongCool -= dt;
    let wrongBay = -1;
    if (parallel && cp.speed < 0.4 && this.wrongCool <= 0) {
      for (let i = 0; i < BAYS.length; i++) {
        if (run.done.includes(i)) continue;
        if (cp.x > BAY_X0 - 0.7 && cp.x < BAY_X1 + 0.7 && Math.abs(cp.z - BAYS[i].z) < BAY_HALF && this.echoGap(cp, BAYS[i]).gap >= CENTRE_TOL) { wrongBay = i; break; }
      }
    }
    if (wrongBay < 0) this.wrongT = 0;
    else {
      this.wrongT += dt;
      if (this.wrongT >= HOLD_S) {
        this.wrongT = 0; this.wrongCool = 4;
        run.left = Math.max(0, run.left - 10);
        this.sound(BEEP_BAD_URL, 0.6);
        this.game.hud.toast('WRONG PAIR', '-10 seconds - the two echoes do not centre');
      }
    }
    let holding = -1;
    if (parallel && cp.speed < 0.4) {
      for (let i = 0; i < BAYS.length; i++) {
        if (run.done.includes(i)) continue;
        if (this.echoGap(cp, BAYS[i]).gap < CENTRE_TOL) { holding = i; break; }
      }
    }
    if (holding < 0) { run.hold = 0; run.holdBay = -1; return; }
    if (run.holdBay !== holding) { run.holdBay = holding; run.hold = 0; }
    run.hold += dt;
    if (run.hold >= HOLD_S) this.completeBay(holding);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      if (this.group.visible) this.group.visible = false;
      return;
    }
    this.group.visible = true;
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const inHours = hour >= OPEN_H && hour < CLOSE_H;
    if (!this.run && !this.game.dead && !(this.game as any).flying && (p.x - STAGE.x) ** 2 + (p.z - STAGE.z) ** 2 < 81) {
      (this.game as any).interact?.offer({
        id: 'blind-parking-start', x: STAGE.x, y: 1, z: STAGE.z, r: 9, priority: 4, vehicleOk: true,
        label: inHours ? `Start blind parking - ${PAY.job} per bay, ${PAY.gig} for ${BAYS.length}` : 'Blind parking opens 10:00-18:00',
        act: () => { if (inHours) this.start(); else this.game.hud.toast('CLOSED', 'Blind parking runs 10:00-18:00'); },
      });
    }
    if (!this.run) { if (this.lastHud) this.setHud(''); return; }
    const run = this.run;
    run.left -= d;
    if (run.left <= 0) { this.fail(); return; }
    run.stepT -= d;
    if (run.stepT <= 0) this.stepTarget();
    if (!this.run) return;
    run.staleT += d;
    if (run.staleT >= ECHO_LAG_S && run.echoBay !== run.bay) { run.echoBay = run.bay; this.refreshBays(); }
    this.blip.x = BAYS[run.bay].x; this.blip.z = BAYS[run.bay].z;
    this.game.frameBlips.push(this.blip);
    const cp = this.carPos();
    this.refreshEchoes(d);
    // HUD shows the two numbers the beeps report (high = line, low = mouth),
    // plus the lateral error triangulated from the pair. Throttled, deduped.
    this.hudT -= d;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const stale = run.echoBay !== run.bay;
      const shown = (v: number) => (Math.round(v * 10) / 10).toFixed(1);
      this.setHud(`BAY ${run.bay + 1}/${BAYS.length}${stale ? ' STALE' : ''} LINE ${shown(this.lastLine)} MOUTH ${shown(this.lastMouth)} SIDE ${shown(this.lastSide)}${this.lastGap < CENTRE_TOL && !stale ? ' HOLD' : ''}  ${Math.ceil(run.stepT)}s  ${Math.ceil(run.left)}s${this.coneHits ? ` CONES x${this.coneHits}` : ''}`);
    }
    // High echo every 1.1 s from the target line; pitch falls as the line recedes.
    this.beepT -= d;
    if (cp && this.beepT <= 0) {
      this.beepT = ECHO_HALF;
      const bay = BAYS[run.echoBay];
      const pair = this.pairOf(cp, bay);
      this.sound(this.lastGap < CENTRE_TOL ? PING_URL : BEEP_URL, this.echoVol(pair.line), this.lineRate(pair.line), this._pos.set(bay.x, 1, bay.z));
    }
    // Low echo half a period later, from the bay mouth; always the lower pitch.
    this.lowT -= d;
    if (cp && this.lowT <= 0) { this.lowT = ECHO_HALF; const bay = BAYS[run.echoBay]; const pair = this.pairOf(cp, bay); this.sound(PING_URL, this.echoVol(pair.mouth), this.mouthRate(pair.mouth), this._pos.set(MOUTH_X, 1, bay.z)); }
    this.tickT -= d;
    if (this.tickT <= 0) { this.tickT = 0.2; this.stepConesAndPark(0.2); }
    if (this.run) this.refreshCones();
  }

  busy() { return !!this.run; }

  debug() {
    return { active: !!this.run, visible: this.group.visible, bay: this.run?.bay ?? -1, target: this.run?.bay ?? -1, echoBay: this.run?.echoBay ?? -1,
      stepT: this.run ? Math.ceil(this.run.stepT) : 0, done: this.run?.done.length ?? this.parkedCount, timeLeft: this.run ? Math.ceil(this.run.left) : 0,
      coneHits: this.coneHits, hasCar: !!this.car, fallback: !!this.fallback, echoGap: Math.round(this.lastGap * 100) / 100,
      line: Math.round(this.lastLine * 100) / 100, mouth: Math.round(this.lastMouth * 100) / 100, side: Math.round(this.lastSide * 100) / 100 };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { (this.game as any).removeVehicle?.(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); this.fallback = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ringBatch?.dispose(); this.coneBatch?.dispose(); this.echoBatch?.dispose(); this.mouthBatch?.dispose();
    for (const h of this.mouthDiscs) h.remove(); this.mouthDiscs.length = 0;
    this.stageRing?.remove(); this.stageBeam?.remove();
    this.hud?.remove();
    delete (this.game as any).blindParkingEcho;
  }
}
