/**
 * S3885 - Rust Docks Crab Races, cheer rebuild: the cheer is the bolt.
 * Hub -480, 60 on the pavement east of street x=-492 (ground y 0, flat).
 * A kerb-side stand with canvas roof watches 4 east-west lanes from start
 * x=-482 to finish x=-466. A crab only dashes while the crowd cheers: cheer
 * builds while the player stands near the lanes and fades when they walk away,
 * so crabs crawl until you get the crowd going. One offer starts a 240-second
 * meet for PAY.petty; hold to bet PAY.petty on each of 4 crabs, hold to call
 * back a bolter while the crowd cheers. A missed bolter costs 10 seconds and
 * the lane. A clean meet (all 4 home) pays PAY.gig; a champion crab pays double.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const HX = -480, HZ = 60;
const START_X = -482, FINISH_X = -466;
const NEAR = 300;
const MEET_SECONDS = 240;
const COUNT = 4;
const BOLT_SECONDS = 12;
const LANE_Z = [57, 59, 61, 63];
const NAMES = ['REDCLAW', 'SHELLBY', 'PINCHER', 'TIDE'];
const COLOURS = [0xc23b22, 0x2f8fd8, 0x3f9e4d, 0xd8a03a];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

interface Lane {
  bolt: boolean; champion: boolean; bet: boolean; paid: boolean; lost: boolean;
  calledBack: boolean; runDur: number; boltAt: number; prog: number;
}

export class CrabRacesHarbour implements System {
  static anchor = { x: HX, z: HZ, r: 50 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private laneBatch!: InstBatch;
  private blip: Blip = { x: HX, z: HZ, color: '#ffb03a', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'bet' | 'run' | 'bolt' = 'bet';
  private index = 0;
  private timeLeft = 0;
  private boltLeft = 0;
  private boltSide = 1;
  private meets = 0;
  private betsPlaced = 0;
  private paidCount = 0;
  private cheer = 0;
  private lanes: Lane[] = [];
  private crabBodies: THREE.Mesh[] = [];
  private claws: THREE.Mesh[][] = [];
  private crabGeo: THREE.BufferGeometry | null = null;
  private clawGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x2a2a2a, emissive: 0xffb03a, emissiveIntensity: 0.8, roughness: 0.5 });
  private folk: Crowd | null = null;
  private car: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).crabRacesHarbour = this;
    this.group.name = 'crab-races-harbour';
    game.gfx.scene.add(this.group);
    this.build();
    this.buildCrabs();
    this.ring = inst.add('ring', { x: HX, y: 0.06, z: HZ, scale: 3, color: 0xffb03a, owner: this.group });
    this.laneBatch = inst.batch('disc', COUNT, { owner: this.group });
    for (let i = 0; i < COUNT; i++) {
      _v.set((START_X + FINISH_X) / 2, 0.07, LANE_Z[i]); _q.setFromAxisAngle(_v.set(0, 1, 0), 0); _s.set(0.55, 1, 9);
      _m.compose(new THREE.Vector3((START_X + FINISH_X) / 2, 0.07, LANE_Z[i]), _q, _s);
      this.laneBatch.setMatrixAt(i, _m);
      this.laneBatch.setColorAt(i, new THREE.Color(COLOURS[i]));
    }
    try {
      const kind = 'sedan' in { sedan: 1 } ? 'sedan' : 'sedan';
      this.car = game.spawnVehicle(kind, new THREE.Vector3(-485.5, 0.9, 72), 0, 0x8a3a1f);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.folk = crowd('casual', COUNT, { owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe2a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endMeet(false, 'You went down mid-meet'); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Rust-docks sand sheet + lane bases + start / finish lines.
    part(parts, new THREE.BoxGeometry(19, 0.08, 11), 0xb98d55, HX, 0.04, HZ);
    part(parts, new THREE.BoxGeometry(19, 0.02, 11), 0xc9a860, HX, 0.09, HZ);
    for (let i = 0; i < COUNT; i++) {
      part(parts, new THREE.BoxGeometry(16.6, 0.03, 1.6), i % 2 ? 0xd9b878 : 0xcfa96a, (START_X + FINISH_X) / 2, 0.1, LANE_Z[i]);
      part(parts, new THREE.BoxGeometry(0.14, 0.04, 1.6), COLOURS[i], START_X, 0.11, LANE_Z[i]);
    }
    part(parts, new THREE.BoxGeometry(0.9, 0.05, 8.6), 0xf2ead8, START_X, 0.12, HZ);
    part(parts, new THREE.BoxGeometry(0.9, 0.05, 8.6), 0xf2ead8, FINISH_X, 0.12, HZ);
    part(parts, new THREE.BoxGeometry(0.25, 0.06, 8.6), 0x222222, FINISH_X + 1.1, 0.13, HZ);
    // Kerb-side stand: posts, bench, teal canvas roof, rust trim.
    for (let i = 0; i < 4; i++) part(parts, new THREE.BoxGeometry(0.22, 2.6, 0.22), 0x7a3d22, -486 + i * 4, 1.3, 66.4);
    part(parts, new THREE.BoxGeometry(13.6, 0.12, 1.4), 0x8a5a34, HX, 0.55, 66.4);
    part(parts, new THREE.BoxGeometry(13.6, 0.1, 1.0), 0x5a3a1e, HX, 1.05, 66.4);
    part(parts, new THREE.BoxGeometry(14.2, 0.14, 2.6), 0x1f8f8a, HX, 2.75, 66.4, 0.06);
    part(parts, new THREE.BoxGeometry(14.2, 0.1, 0.25), 0xb8501f, HX, 2.6, 65.2);
    part(parts, new THREE.BoxGeometry(14.2, 0.1, 0.25), 0xb8501f, HX, 2.6, 67.6);
    // Finish lamp mast (head uses the unique emissive material below).
    part(parts, new THREE.CylinderGeometry(0.09, 0.11, 3.2, 6), 0x3a3f45, FINISH_X + 1.4, 1.6, 55.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'crab-races-stand'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.25, 0.5), this.lampMat);
    head.position.set(FINISH_X + 1.4, 3.35, 55.6); head.castShadow = false;
    this.group.add(head);
    props.add(this.group, 'neon', { x: -483, y: 4.1, z: HZ, rotY: -Math.PI / 2, text: 'CRAB', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: -474, z: 55, color: 0xffd98a });
    props.add(this.group, 'stall', { x: -474, z: 68, rotY: Math.PI, text: 'CRAB BETS', color: 0x2f9e8f });
    props.add(this.group, 'sign', { x: -481, y: 2.4, z: 67.8, rotY: Math.PI, text: 'CHEER = BOLT', color: 0xffb03a });
    props.add(this.group, 'cones', { x: -466.5, z: 64.5, rotY: 0.3, color: 0xffb03a });
    props.add(this.group, 'floodlight', { x: -466, z: 66.5, rotY: -Math.PI / 2, color: 0xffd98a });
  }

  private crabBodyGeo(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(0.56, 0.16, 0.72), 0xc23b22, 0, 0.16, 0);
    part(parts, new THREE.BoxGeometry(0.42, 0.09, 0.42), 0xa82f18, 0, 0.26, 0);
    for (const s of [-1, 1]) {
      part(parts, new THREE.CylinderGeometry(0.035, 0.035, 0.16, 5), 0x8a2a14, s * 0.1, 0.35, 0.2);
      part(parts, new THREE.BoxGeometry(0.06, 0.06, 0.06), 0x141414, s * 0.1, 0.45, 0.2);
      part(parts, new THREE.BoxGeometry(0.26, 0.05, 0.09), 0x8a2a14, s * 0.42, 0.09, -0.28);
      part(parts, new THREE.BoxGeometry(0.26, 0.05, 0.09), 0x8a2a14, s * 0.42, 0.09, 0.28);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    return geo!;
  }

  private buildCrabs() {
    this.crabGeo = this.crabBodyGeo();
    this.clawGeo = tint(new THREE.BoxGeometry(0.34, 0.16, 0.3).toNonIndexed(), 0xa82f18);
    const mat = mats.std({ vertexColors: true, roughness: 0.6 });
    for (let i = 0; i < COUNT; i++) {
      const body = new THREE.Mesh(this.crabGeo, mat);
      body.name = `crab-${NAMES[i]}`; body.castShadow = false;
      body.position.set(START_X, 0, LANE_Z[i]);
      this.group.add(body);
      this.crabBodies.push(body);
      const pair: THREE.Mesh[] = [];
      for (const s of [-1, 1]) {
        const claw = new THREE.Mesh(this.clawGeo, mat);
        claw.position.set(s * 0.42, 0.16, 0.42); claw.castShadow = false;
        body.add(claw); pair.push(claw);
      }
      this.claws.push(pair);
    }
  }

  private startMeet() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - HX, p.z - HZ) > 8) { this.game.hud.toast('CRAB RACES', 'Go to the stand first'); return; }
    if (!charge(this.game, PAY.petty, 'crab race meet')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.lanes = [];
    for (let i = 0; i < COUNT; i++) {
      this.lanes.push({
        bolt: Math.random() < 0.4, champion: Math.random() < 0.2, bet: false, paid: false, lost: false,
        calledBack: false, runDur: 4 + Math.random() * 2, boltAt: 0.3 + Math.random() * 0.25, prog: 0,
      });
    }
    if (!this.lanes.some((l) => l.bolt)) this.lanes[Math.floor(Math.random() * COUNT)].bolt = true;
    if (!this.lanes.some((l) => l.champion)) this.lanes[Math.floor(Math.random() * COUNT)].champion = true;
    this.index = 0; this.phase = 'bet'; this.timeLeft = MEET_SECONDS;
    this.betsPlaced = 0; this.paidCount = 0; this.active = true; this.meets++;
    this.game.bus.emit('mission', { kind: 'start', id: 'crab-races-harbour', text: 'Cheer to make crabs bolt - bet on 4 crabs' });
    this.game.hud.toast('CRAB RACE MEET!', `Cheer loud - crabs only dash while the crowd cheers - finish pays ${PAY.gig} dollars`);
    this.showLane();
  }

  private showLane() {
    const lane = this.lanes[this.index];
    if (!lane) return;
    this.blip.x = START_X; this.blip.z = LANE_Z[this.index];
    this.blip.color = lane.champion ? '#ffd23f' : '#ffb03a'; this.blip.size = 10;
    this.ring.set(START_X, 0.06, LANE_Z[this.index], 3); this.ring.setColor(lane.champion ? 0xffd23f : 0xffb03a); this.ring.setVisible(true);
    const crab = this.crabBodies[this.index];
    if (crab) { crab.visible = true; crab.position.set(START_X, 0, LANE_Z[this.index]); crab.rotation.y = Math.PI / 2; }
  }

  private placeBet() {
    const lane = this.lanes[this.index];
    if (!this.active || !lane || this.phase !== 'bet' || lane.bet) return;
    if (!charge(this.game, PAY.petty, 'crab race bet')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for a bet`); return; }
    lane.bet = true; this.betsPlaced++;
    this.phase = 'run'; lane.prog = 0;
    this.game.hud.toast(`BET PLACED - ${NAMES[this.index]} ${this.index + 1}/${COUNT}`, lane.champion ? 'Champion crab - pays double if it finishes' : `-${PAY.petty} dollars - stake back if it finishes`);
  }

  private callBack() {
    const lane = this.lanes[this.index];
    if (!this.active || !lane || this.phase !== 'bolt') return;
    lane.calledBack = true;
    this.phase = 'run';
    const crab = this.crabBodies[this.index];
    if (crab) crab.position.z = LANE_Z[this.index];
    this.game.hud.toast('BOLTER CALLED BACK!', `${NAMES[this.index]} is back in its lane - keep cheering`);
  }

  private loseLane() {
    const lane = this.lanes[this.index];
    if (!lane) return;
    lane.lost = true; this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('BOLTER GONE!', `${NAMES[this.index]} escaped - stake lost and 10 seconds off the meet`);
    this.advance();
  }

  private finishLane() {
    const lane = this.lanes[this.index];
    if (!lane) return;
    lane.paid = true; this.paidCount++;
    const pay = lane.champion ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'crab race payout' });
    this.game.hud.toast(lane.champion ? `CHAMPION PAYS DOUBLE - ${this.paidCount}/${COUNT}` : `CRAB HOME - ${this.paidCount}/${COUNT}`,
      `+${pay} dollars - ${NAMES[this.index]} crossed the line${lane.calledBack ? ' after a bolter rescue' : ''}`);
    this.advance();
  }

  private advance() {
    const done = this.crabBodies[this.index];
    if (done) done.visible = false;
    this.index++;
    if (this.index >= COUNT) { this.finishMeet(); return; }
    this.phase = 'bet';
    this.showLane();
  }

  private finishMeet() {
    if (this.paidCount >= COUNT) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'crab race meet complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'crab-races-harbour', text: `All 4 crabs home - +${PAY.gig} dollars` });
      this.game.hud.toast('MEET BANKED!', `All 4 lanes settled - +${PAY.gig} dollars. Cheer loud, you earned it`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crab-races-harbour', text: `${this.paidCount}/${COUNT} lanes paid` });
      this.game.hud.toast('MEET OVER', `${this.paidCount}/${COUNT} lanes paid - no gig payout`);
    }
    this.endMeet(true);
  }

  private endMeet(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false);
    for (const c of this.crabBodies) { c.visible = true; c.position.set(START_X, 0, LANE_Z[this.crabBodies.indexOf(c)]); }
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'crab-races-harbour', text: why }); this.game.hud.toast('MEET OVER', why); }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - HX, cam.z - HZ) < NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    // Cheer swell: builds near the lanes, fades away. Crabs only dash on cheer.
    const hubDist = Math.hypot(p.x - HX, p.z - HZ);
    this.cheer = Math.max(0, Math.min(1, this.cheer + (hubDist < 12 ? d * 0.7 : -d * 0.4)));
    if (this.folk) {
      for (let i = 0; i < COUNT; i++) {
        this.folk.setAt(i, -484 + i * 2.7, 0, 67.6, Math.PI);
        this.folk.act(i, this.cheer > 0.55 ? 'cheer' : this.cheer > 0.25 ? 'clap' : 'stand');
      }
    }
    this.lampMat.emissiveIntensity = 0.6 + this.cheer * 2.2 + Math.sin(this.game.time * 6) * 0.2 * this.cheer;
    // Idle crabs idle-bob at the start; claws flap faster as the cheer rises.
    for (let i = 0; i < COUNT; i++) {
      const c = this.crabBodies[i]; if (!c) continue;
      if (!this.active) c.position.y = Math.abs(Math.sin(this.game.time * 2 + i * 1.3)) * 0.05;
      const flap = (this.active && i === this.index ? 0.55 : 0.15) + this.cheer * 0.5;
      for (const claw of this.claws[i] ?? []) claw.rotation.z = Math.sin(this.game.time * (6 + this.cheer * 8) + i) * flap;
    }
    if (!this.active) {
      this.ring.set(HX, 0.06, HZ, 3); this.ring.setVisible(true);
      this.blip.x = HX; this.blip.z = HZ; this.blip.color = '#ffb03a'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && hubDist < 6) {
        (this.game as any).interact?.offer({
          id: 'crab-races-start', x: HX, y: 1, z: HZ, r: 6, priority: 4,
          label: `Start crab race meet - 4 lanes, finish pays ${PAY.gig} dollars`,
          act: () => this.startMeet(),
        });
      }
      this.setHud(hubDist < 10 ? `RUST DOCKS CRAB RACES - cheer loud, crabs only dash on cheer - bets ${PAY.petty} dollars, finish ${PAY.gig} dollars` : '');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endMeet(false, 'Out of time - the meet was called'); return; }
    const lane = this.lanes[this.index];
    if (!lane) return;
    const crab = this.crabBodies[this.index];
    if (this.phase === 'bet') {
      if (crab) { crab.position.set(START_X, Math.abs(Math.sin(this.game.time * 3)) * 0.05, LANE_Z[this.index]); crab.rotation.y = Math.PI / 2; }
      this.ring.set(START_X, 0.06, LANE_Z[this.index], 3);
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - START_X) ** 2 + (p.z - LANE_Z[this.index]) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: 'crab-races-bet', x: START_X, y: 1, z: LANE_Z[this.index], r: 5, priority: 6, hold: 1,
          label: `Bet on ${NAMES[this.index]} ${this.index + 1}/${COUNT} - hold to work, ${PAY.petty} dollars${lane.champion ? ' - CHAMPION: pays double' : ''}`,
          act: () => this.placeBet(),
        });
      }
    } else if (this.phase === 'run') {
      if (this.cheer > 0.35) lane.prog += d / lane.runDur;
      const prog = Math.min(1, lane.prog);
      if (lane.bolt && !lane.calledBack && prog >= lane.boltAt && this.cheer > 0.5) {
        this.phase = 'bolt'; this.boltLeft = BOLT_SECONDS;
        this.boltSide = Math.random() < 0.5 ? -1 : 1;
        this.game.hud.toast('BOLTER!', `${NAMES[this.index]} dashed early - call it back in ${BOLT_SECONDS}s or lose the lane`);
      }
      if (crab) {
        crab.position.set(START_X + prog * (FINISH_X - START_X), Math.abs(Math.sin(this.game.time * 12)) * 0.08, LANE_Z[this.index]);
        crab.rotation.y = Math.PI / 2;
        this.blip.x = crab.position.x; this.blip.z = crab.position.z; this.blip.color = '#ff9a3a'; this.blip.size = 9;
        this.game.frameBlips.push(this.blip);
      }
      this.ring.set(FINISH_X, 0.06, LANE_Z[this.index], 3);
      if (prog >= 1) this.finishLane();
    } else {
      this.boltLeft -= d;
      if (crab) {
        crab.position.z = Math.max(54, Math.min(68, crab.position.z + this.boltSide * d * 2.2));
        crab.position.y = Math.abs(Math.sin(this.game.time * 10)) * 0.08;
        crab.rotation.y = Math.PI / 2;
        this.blip.x = crab.position.x; this.blip.z = crab.position.z; this.blip.color = '#ff5a3a'; this.blip.size = 11;
        this.game.frameBlips.push(this.blip);
      }
      this.ring.set(crab ? crab.position.x : START_X, 0.06, crab ? crab.position.z : LANE_Z[this.index], 3);
      if (!this.game.dead && !this.game.player.vehicle && crab && (p.x - crab.position.x) ** 2 + (p.z - crab.position.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'crab-races-callback', x: crab.position.x, y: 1, z: crab.position.z, r: 4, priority: 7, hold: 1,
          label: `Call back ${NAMES[this.index]} - hold to work - ${Math.ceil(this.boltLeft)}s or lane lost`,
          act: () => this.callBack(),
        });
      }
      if (this.boltLeft <= 0) this.loseLane();
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.phase === 'bolt'
      ? `BOLTER - ${NAMES[this.index]} ${this.index + 1}/${COUNT} - CALL IT BACK - ${Math.ceil(this.boltLeft)}s - ${mins}:${String(secs).padStart(2, '0')} left`
      : this.phase === 'run'
        ? `RACING - ${NAMES[this.index]} ${this.index + 1}/${COUNT}${lane.champion ? ' - CHAMPION: DOUBLE PAY' : ''} - ${Math.round(Math.min(1, lane.prog) * 100)}% home - cheer ${Math.round(this.cheer * 100)}% - ${mins}:${String(secs).padStart(2, '0')} left`
        : `BET ON ${NAMES[this.index]} ${this.index + 1}/${COUNT} - hold to bet ${PAY.petty} dollars${lane.champion ? ' - CHAMPION: DOUBLE PAY' : ''} - ${this.paidCount} paid - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, phase: this.phase,
      lane: this.index + 1, lanes: this.lanes.length, bets: this.betsPlaced,
      paid: this.paidCount, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      cheer: Math.round(this.cheer * 100) / 100, meets: this.meets, x: HX, z: HZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); } catch { /* already gone */ }
    try { this.laneBatch.dispose(); } catch { /* already gone */ }
    this.folk?.dispose(); this.folk = null;
    if (this.car && this.car !== this.game.player.vehicle && !this.car.destroyed) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.crabGeo?.dispose(); this.crabGeo = null;
    this.clawGeo?.dispose(); this.clawGeo = null;
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).crabRacesHarbour;
  }
}
