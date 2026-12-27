/**
 * S1502 + S2366 - Bowling League with real rolling and splits.
 * Portable 5-lane league station at (510, -205). An interact.offer enters a
 * 4-minute league. A/D aims (sidestep on the approach), hold E charges,
 * release rolls a real ball down the merged lane kit; pins are instanced
 * and a hit knocks them with pin-on-pin scatter. Two balls per lane:
 * strike pays PAY.job, three in a row PAY.gig, spare PAY.petty, and a
 * split (one pin left after ball one) converted on ball two pays
 * PAY.score. A gutter costs 10 s and resets the streak. On the last lane
 * a rival bowls first unless you pay PAY.petty to bowl early. Perf: one
 * ball mesh, one instanced pin batch of 10, one blip, far = no work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 510, CZ = -205;
const LEAGUE_SECONDS = 240;
const LANES = 5;
const NEAR = 300;
const APPROACH_Z = CZ + 5;
const PIN_Z = CZ - 11;
const LANE_X = (i: number) => CX - 8 + i * 4;
const ENTRY_X = CX, ENTRY_Z = CZ + 9;
const RIVAL_HOME = { x: CX + 11, z: CZ + 5 };
const GUTTER_HALF = 0.53;
const PIN_ROWS: [number, number[]][] = [[0, [-0.46, -0.15, 0.15, 0.46]], [0.31, [-0.31, 0, 0.31]], [0.62, [-0.15, 0.15]], [0.93, [0]]];
const CHARGE_TIME = 1.1;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3(), _e = new THREE.Euler(), _c = new THREE.Color();

export class BowlingLeague implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private frontGroup = new THREE.Group();
  private liveGroup = new THREE.Group();
  private frontRing!: InstHandle;
  private rings!: InstBatch;
  private ringMats: THREE.Matrix4[] = [];
  private ringSig = '';
  private pins!: InstBatch;
  private pinHomeX = new Float32Array(10);
  private pinHomeZ = new Float32Array(10);
  private pinX = new Float32Array(10);
  private pinZ = new Float32Array(10);
  private pinVX = new Float32Array(10);
  private pinVZ = new Float32Array(10);
  private pinDirX = new Float32Array(10);
  private pinDirZ = new Float32Array(10);
  private pinTilt = new Float32Array(10);
  private pinDown = new Uint8Array(10);
  private pinsShown = false;
  private aimRing!: InstHandle;
  private preview!: InstHandle;
  private ball!: THREE.Mesh;
  private neon!: THREE.Object3D;
  private neonLit = false;
  private rival: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: ENTRY_X, z: ENTRY_Z, color: '#ffd23f', size: 9 };
  private disposed = false;
  private active = false;
  private lane = 0;
  private timeLeft = 0;
  private strikes = 0;
  private spares = 0;
  private gutters = 0;
  private streak = 0;
  private rivalPending = false;
  private rivalDone = false;
  private rivalT = 0;
  private leagues = 0;
  private bestStrikes = 0;
  private bestStreak = 0;
  private phase: 'setup' | 'rolling' | 'pins' = 'setup';
  private aim = 0;
  private charge = 0;
  private charging = false;
  private ballNum = 1;
  private firstStanding = 10;
  private wasSplit = false;
  private bx = 0;
  private bz = 0;
  private bvx = 0;
  private bvz = 0;
  private ballSpeed = 0;
  private hitAny = false;
  private pendingAdvance = false;
  private pendingSecond = false;
  private settleT = 0;
  private previewSig = '';

  constructor(private game: Game) {
    (game as any).bowlingLeague = this;
    this.group.name = 'bowling-league';
    this.frontGroup.name = 'bowling-front'; this.liveGroup.name = 'bowling-live'; this.liveGroup.visible = false;
    this.group.add(this.frontGroup); this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);
    props.add(this.frontGroup, 'sign', { x: CX, z: CZ - 3.5, text: 'BOWLING', color: 0xffd23f });
    this.frontRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.frontGroup });
    this.build();
    this.rings = inst.batch('ring', LANES, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(2, 2, 2) });
    for (let i = 0; i < LANES; i++) {
      const m = new THREE.Matrix4();
      m.makeTranslation(LANE_X(i), 0.06, APPROACH_Z);
      this.ringMats.push(m);
      this.rings.setMatrixAt(i, m);
    }
    this.refreshRings(true);
    if (!inst.hasKind('bowling-pin')) {
      const body = new THREE.CylinderGeometry(0.042, 0.058, 0.30, 10); body.translate(0, 0.15, 0);
      const head = new THREE.SphereGeometry(0.052, 10, 8); head.scale(1, 0.85, 1); head.translate(0, 0.31, 0);
      const geo = mergeGeometries([body.toNonIndexed(), head.toNonIndexed()], false);
      if (geo) inst.defineKind('bowling-pin', geo, mats.std({ color: 0xffffff, roughness: 0.45 }));
    }
    this.pins = inst.batch('bowling-pin', 10, { owner: this.liveGroup });
    this.pins.count = 0;
    this.aimRing = inst.add('ring', { x: 0, y: 0.06, z: APPROACH_Z, scale: 1.6, color: 0x3cdc5a, owner: this.liveGroup, visible: false });
    this.preview = inst.add('disc', { x: 0, y: 0.05, z: PIN_Z, scale: 0.5, color: 0xffd23f, owner: this.liveGroup, visible: false });
    this.rival = new CharacterModel(MODELS.woman);
    this.rival.applyLook(randomLook('gang', true, () => 0.31));
    this.rival.object.position.set(RIVAL_HOME.x, 0, RIVAL_HOME.z);
    this.rival.object.rotation.y = -Math.PI / 2;
    this.rival.object.visible = false;
    this.liveGroup.add(this.rival.object);
    this.rival.whenReady.then(() => { if (!this.disposed) this.rival.play('idle', 0); }).catch(() => {});
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.load();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endLeague(false, 'You went down mid-league'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bowling-league', name: 'BOWLING', glyph: 'B', bg: '#6a2f8a',
        rows: () => [
          { t: 'Bowling League', s: this.active ? `Lane ${this.lane + 1}/${LANES} ball ${this.ballNum} - ${Math.ceil(this.timeLeft)}s - ${this.strikes} strikes, streak ${this.streak}` : `5 lanes, 4 minutes - aim, charge, roll` },
          { t: 'Enter the league', s: this.active ? 'League live' : `Strike ${PAY.job} - convert a split ${PAY.score} - gutter -10s`, act: () => this.startLeague() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private bowlingInfo(): any { try { return (this.game as any).bowling?.debug?.() ?? null; } catch { return null; } }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < LANES; i++) {
      const x = LANE_X(i);
      part(parts, new THREE.BoxGeometry(1.06, 0.06, 17), 0xc89858, x, 0.03, CZ - 3);
      part(parts, new THREE.BoxGeometry(1.06, 0.015, 12), 0x274a63, x, 0.055, CZ - 5);
      for (const s of [-1, 1]) part(parts, new THREE.BoxGeometry(0.22, 0.07, 17), 0x1c1e26, x + s * 0.64, 0.035, CZ - 3);
      for (let z = CZ - 9; z <= CZ + 4; z += 2.15) part(parts, new THREE.BoxGeometry(0.05, 0.01, 1.06), 0x8a6a3a, x, 0.065, z);
      part(parts, new THREE.BoxGeometry(1.5, 0.1, 1.2), 0x1f7a8a, x, 0.05, PIN_Z - 0.6);
      part(parts, new THREE.BoxGeometry(1.5, 2.4, 0.2), 0x14161c, x, 1.2, PIN_Z - 1.2);
      part(parts, new THREE.BoxGeometry(1.4, 0.06, 1.8), 0x6a2f8a, x, 0.03, APPROACH_Z + 0.4);
    }
    part(parts, new THREE.BoxGeometry(23.5, 3.6, 0.2), 0x4a3220, CX, 1.8, CZ - 12.4);
    part(parts, new THREE.BoxGeometry(23.5, 0.14, 0.3), 0xf2ead8, CX, 3.65, CZ - 12.4);
    part(parts, new THREE.BoxGeometry(3.4, 1.05, 1.1), 0x5a3a22, ENTRY_X, 0.53, ENTRY_Z + 1.6);
    part(parts, new THREE.BoxGeometry(3.6, 0.08, 1.3), 0xf2ead8, ENTRY_X, 1.09, ENTRY_Z + 1.6);
    part(parts, new THREE.BoxGeometry(23.5, 0.12, 19), 0x2a2521, CX, 4.1, CZ - 3);
    for (const s of [-1, 1]) part(parts, new THREE.BoxGeometry(0.18, 4.1, 0.18), 0xf2ead8, CX + s * 11.4, 2.05, CZ - 11.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.name = 'bowling-league-lanes'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    this.neon = props.add(this.liveGroup, 'neon', { x: CX, y: 2.2, z: CZ - 12.2, text: 'BOWLING', color: 0xffd23f });
    this.neon.visible = false; // night only: no floor light by day
    props.add(this.liveGroup, 'lamp', { x: ENTRY_X + 3.2, z: ENTRY_Z + 2.2 });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 10), mats.std({ color: 0xc0283a, roughness: 0.25, metalness: 0.4 }));
    this.ball.name = 'bowling-league-ball';
    this.ball.visible = false; this.ball.castShadow = false;
    this.liveGroup.add(this.ball);
  }

  private refreshRings(force = false) {
    const sig = `${this.active}|${this.lane}|${this.rivalPending}|${this.rivalDone}|${this.phase}`;
    if (!force && sig === this.ringSig) return;
    this.ringSig = sig;
    for (let i = 0; i < LANES; i++) {
      this.rings.setMatrixAt(i, this.ringMats[i]);
      if (!this.active) this.rings.setColorAt(i, _c.setHex(0x3a8ad8));
      else if (i < this.lane) this.rings.setColorAt(i, _c.setHex(0x3cdc5a));
      else if (i === this.lane) this.rings.setColorAt(i, _c.setHex(this.rivalPending ? 0xff5a3a : this.phase === 'setup' ? 0xffd23f : 0xffffff));
      else this.rings.setColorAt(i, _c.setHex(0x5a5f6a));
    }
  }

  private resetPins() {
    let idx = 0;
    for (const [dz, xs] of PIN_ROWS) for (const dx of xs) {
      this.pinHomeX[idx] = LANE_X(this.lane) + dx;
      this.pinHomeZ[idx] = PIN_Z + dz;
      this.pinX[idx] = this.pinHomeX[idx];
      this.pinZ[idx] = this.pinHomeZ[idx];
      this.pinVX[idx] = 0; this.pinVZ[idx] = 0;
      this.pinDirX[idx] = 0; this.pinDirZ[idx] = -1;
      this.pinTilt[idx] = 0;
      this.pinDown[idx] = 0;
      idx++;
    }
    this.syncPins();
  }

  private syncPins() {
    for (let i = 0; i < 10; i++) {
      if (this.pinTilt[i] > 0.01) {
        _q.setFromAxisAngle(_v.set(this.pinDirZ[i], 0, -this.pinDirX[i]), Math.min(1.35, this.pinTilt[i]));
      } else _q.identity();
      _m.compose(_v.set(this.pinX[i], 0, this.pinZ[i]), _q, _s.set(1, 1, 1));
      this.pins.setMatrixAt(i, _m);
      this.pins.setColorAt(i, _c.setHex(this.pinDown[i] === 1 ? 0xd8d2c4 : 0xf4f0e8));
    }
  }

  private standingCount(): number { let n = 0; for (let i = 0; i < 10; i++) if (this.pinDown[i] === 0) n++; return n; }

  private knockPin(i: number, vx: number, vz: number) {
    if (this.pinDown[i] === 1) return;
    this.pinDown[i] = 1;
    this.pinVX[i] = vx; this.pinVZ[i] = vz;
    const len = Math.hypot(vx, vz) || 1;
    this.pinDirX[i] = vx / len; this.pinDirZ[i] = vz / len;
    this.hitAny = true;
    this.sound('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', 0.45);
  }

  private setPinsShown(v: boolean) {
    if (v === this.pinsShown) return;
    this.pinsShown = v;
    this.pins.count = v ? 10 : 0;
  }

  private setupLane() {
    this.phase = 'setup';
    this.ballNum = 1;
    this.firstStanding = 10;
    this.wasSplit = false;
    this.aim = 0; this.charge = 0; this.charging = false;
    this.previewSig = '';
    this.setPinsShown(true);
    this.resetPins();
    this.aimRing.set(LANE_X(this.lane), 0.06, APPROACH_Z, 1.6);
    this.aimRing.setColor(0x3cdc5a);
    this.aimRing.setVisible(true);
    this.blip.x = LANE_X(this.lane); this.blip.z = APPROACH_Z; this.blip.color = '#ffd23f';
    this.refreshRings(true);
  }

  private setupSecondBall() {
    this.phase = 'setup';
    this.ballNum = 2;
    this.aim = 0; this.charge = 0; this.charging = false;
    this.previewSig = '';
    this.aimRing.set(LANE_X(this.lane), 0.06, APPROACH_Z, 1.6);
    this.aimRing.setColor(0xffd23f);
    this.aimRing.setVisible(true);
    this.refreshRings(true);
  }

  private startLeague() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - ENTRY_X, p.z - ENTRY_Z) > 7) { this.game.hud.toast('BOWLING LEAGUE', 'Go to the entry desk first'); return; }
    this.active = true; this.lane = 0; this.timeLeft = LEAGUE_SECONDS;
    this.strikes = 0; this.spares = 0; this.gutters = 0; this.streak = 0;
    this.rivalPending = false; this.rivalDone = false; this.rivalT = 0;
    this.rival.object.visible = false;
    this.setupLane();
    this.game.bus.emit('mission', { kind: 'start', id: 'bowling-league', text: 'Bowl 5 lanes in 4 minutes - A/D aims, hold E charges, release to roll' });
    this.game.hud.toast('LEAGUE STARTED', `A/D aim, hold E, release - strike ${PAY.job}, split convert ${PAY.score}, gutter -10s`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private aimFromPlayer(): number {
    return Math.max(-0.75, Math.min(0.75, this.game.player.position.x - LANE_X(this.lane)));
  }

  private updatePreview() {
    const sig = `${this.lane}|${this.ballNum}|${Math.round(this.aim * 1000)}|${Math.round(this.charge * 100)}`;
    if (sig === this.previewSig) return;
    if (this.phase !== 'setup' || this.rivalPending) { this.previewSig = sig; this.preview.setVisible(false); return; }
    this.previewSig = sig;
    const gutter = Math.abs(this.aim) > GUTTER_HALF;
    this.preview.set(LANE_X(this.lane) + this.aim, 0.05, PIN_Z + 0.4, gutter ? 0.3 : 0.45);
    this.preview.setColor(gutter ? 0xff5a3a : 0xffd23f);
    this.preview.setVisible(true);
    this.aimRing.set(LANE_X(this.lane) + this.aim, 0.06, APPROACH_Z, 1.1 + this.charge * 0.9);
    this.aimRing.setColor(this.charge > 0.75 ? 0xff5a3a : this.charge > 0.4 ? 0xffd23f : 0x3cdc5a);
  }

  private rollBall() {
    if (!this.active || this.phase !== 'setup' || this.rivalPending || this.charging) return;
    this.phase = 'rolling';
    this.bx = LANE_X(this.lane) + this.aim; this.bz = APPROACH_Z;
    this.ballSpeed = 6 + this.charge * 9;
    this.bvx = 0; this.bvz = -this.ballSpeed;
    this.hitAny = false;
    this.ball.visible = true;
    this.preview.setVisible(false);
    this.aimRing.setVisible(false);
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'objective', id: 'bowling-league', text: `Lane ${this.lane + 1} ball ${this.ballNum} - charge ${Math.round(this.charge * 100)}%, speed ${Math.round(this.ballSpeed)} m/s` });
    this.sound('/assets/audio/kenney-impact-sounds/impactGeneric_light_000.ogg', 0.35);
  }

  private stepBall(dt: number) {
    const d = Math.min(dt, 0.05);
    this.bx += this.bvx * d; this.bz += this.bvz * d;
    this.ball.position.set(this.bx, 0.13, this.bz);
    this.ball.rotation.x -= d * (6 + this.ballSpeed);
    if (Math.abs(this.bx - LANE_X(this.lane)) > GUTTER_HALF) this.bx = LANE_X(this.lane) + Math.sign(this.bx - LANE_X(this.lane)) * 0.68;
    for (let i = 0; i < 10; i++) {
      if (Math.abs(this.bx - LANE_X(this.lane)) > GUTTER_HALF) break;
      if (this.pinDown[i] === 1 || this.bz < this.pinZ[i] - 0.35 || this.bz > this.pinZ[i] + 0.35) continue;
      const dx = this.pinX[i] - this.bx, dz = this.pinZ[i] - this.bz;
      if (dx * dx + dz * dz > 0.09) continue;
      const away = Math.max(0.4, Math.hypot(dx, dz));
      this.knockPin(i, this.bvx * 0.7 + (dx / away) * this.ballSpeed * 0.45, this.bvz * 0.85 + (dz / away) * 1.5);
      this.bvx += dx * 2.2; this.bvz *= 0.94;
    }
    if (this.bz <= PIN_Z - 2.4) { this.phase = 'pins'; this.settleT = 1.3; this.refreshRings(); }
  }

  private stepPins(dt: number) {
    const d = Math.min(dt, 0.05);
    let moved = false;
    for (let i = 0; i < 10; i++) {
      if (this.pinDown[i] === 1) {
        const sp = Math.hypot(this.pinVX[i], this.pinVZ[i]);
        if (sp > 0.15) {
          this.pinX[i] += this.pinVX[i] * d; this.pinZ[i] += this.pinVZ[i] * d;
          this.pinTilt[i] = Math.min(1.35, this.pinTilt[i] + d * 6);
          const damp = Math.max(0, 1 - 2.4 * d);
          this.pinVX[i] *= damp; this.pinVZ[i] *= damp;
          const lx = LANE_X(this.lane);
          if (this.pinX[i] < lx - 0.55) { this.pinX[i] = lx - 0.55; this.pinVX[i] = Math.abs(this.pinVX[i]) * 0.4; }
          if (this.pinX[i] > lx + 0.55) { this.pinX[i] = lx + 0.55; this.pinVX[i] = -Math.abs(this.pinVX[i]) * 0.4; }
          if (this.pinZ[i] < PIN_Z - 1.7) { this.pinZ[i] = PIN_Z - 1.7; this.pinVZ[i] = Math.abs(this.pinVZ[i]) * 0.4; }
          if (this.pinZ[i] > PIN_Z + 1.7) { this.pinZ[i] = PIN_Z + 1.7; this.pinVZ[i] = -Math.abs(this.pinVZ[i]) * 0.4; }
          moved = true;
        }
      }
    }
    for (let i = 0; i < 10; i++) {
      if (this.pinDown[i] !== 1 || Math.hypot(this.pinVX[i], this.pinVZ[i]) < 0.5) continue;
      for (let j = 0; j < 10; j++) {
        if (this.pinDown[j] === 1) continue;
        const dx = this.pinX[j] - this.pinX[i], dz = this.pinZ[j] - this.pinZ[i];
        if (dx * dx + dz * dz > 0.04) continue;
        this.knockPin(j, this.pinVX[i] * 0.75 + dx * 2.4, this.pinVZ[i] * 0.75 + dz * 2.4);
        moved = true;
      }
    }
    if (moved) this.syncPins();
  }

  private resolveBall() {
    const standing = this.standingCount();
    this.phase = 'pins';
    if (this.ballNum === 1) {
      if (standing === 0) {
        this.strikes++; this.streak++;
        this.bestStreak = Math.max(this.bestStreak, this.streak);
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'bowling league strike' });
        let extra = '';
        if (this.streak >= 3) {
          this.game.bus.emit('cash', { amount: PAY.gig, reason: 'bowling league three strikes in a row' });
          extra = ` - THREE IN A ROW: +${PAY.gig} dollars`;
          this.streak = 0;
        }
        this.game.hud.toast('STRIKE!', `Lane ${this.lane + 1} cleared - +${PAY.job} dollars${extra}`);
        this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
        this.pendingAdvance = true;
      } else {
        this.firstStanding = standing;
        this.wasSplit = standing === 1;
        this.streak = 0;
        if (!this.hitAny) {
          this.gutters++; this.timeLeft -= 10;
          this.game.hud.toast('GUTTER BALL', `Lane ${this.lane + 1} - -10 seconds, ball 2`);
          this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.4);
        } else if (this.wasSplit) {
          this.game.hud.toast('SPLIT!', `One pin left - aim it and convert for ${PAY.score} dollars`);
          this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
        } else {
          this.game.hud.toast('BALL ONE', `${standing} pins left - ball two`);
          this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.4);
        }
        this.pendingSecond = true;
      }
    } else if (standing === 0) {
      this.spares++; this.streak = 0;
      if (this.wasSplit) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'bowling league split converted' });
        this.game.hud.toast('SPLIT CONVERTED!', `Lane ${this.lane + 1} - +${PAY.score} dollars`);
        this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.7);
      } else {
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bowling league spare' });
        this.game.hud.toast('SPARE!', `Lane ${this.lane + 1} - +${PAY.petty} dollars`);
        this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
      }
      this.pendingAdvance = true;
    } else {
      if (!this.hitAny) { this.gutters++; this.timeLeft -= 10; }
      this.game.hud.toast('OPEN FRAME', `Lane ${this.lane + 1} - ${standing} pins still standing`);
      this.pendingAdvance = true;
    }
    this.refreshRings();
  }

  private advanceLane() {
    if (this.lane >= LANES - 1) { this.finishLeague(); return; }
    this.lane++;
    if (this.lane === LANES - 1 && !this.rivalDone) {
      this.rivalPending = true; this.rivalT = 8;
      this.rival.object.visible = true;
      this.rival.object.position.set(RIVAL_HOME.x, 0, RIVAL_HOME.z);
      this.game.hud.toast('RIVAL ON THE LAST LANE', `Rival bowls first in 8 seconds - pay ${PAY.petty} dollars to bowl early`);
      this.refreshRings(true);
      return;
    }
    this.setupLane();
  }

  private payEarly() {
    if (!this.active || !this.rivalPending) return;
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to jump the rival`); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'bowling league early bowl' });
    this.rivalPending = false; this.rivalDone = true;
    this.game.hud.toast('BOWL EARLY', `-${PAY.petty} dollars - the last lane is yours`);
    this.setupLane();
  }

  private finishLeague() {
    this.leagues++;
    this.bestStrikes = Math.max(this.bestStrikes, this.strikes);
    this.bestStreak = Math.max(this.bestStreak, this.streak);
    this.save();
    this.game.bus.emit('mission', { kind: 'pass', id: 'bowling-league', text: `${this.strikes} strikes - league complete` });
    this.game.hud.toast('LEAGUE DONE', `${this.strikes} strikes, ${this.spares} spares, ${this.gutters} gutters - best streak ${this.bestStreak}`);
    this.endLeague(true);
  }

  private endLeague(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false; this.rivalPending = false; this.rivalDone = false;
    this.phase = 'setup'; this.charging = false; this.pendingAdvance = false; this.pendingSecond = false;
    this.rival.object.visible = false;
    this.ball.visible = false;
    this.aimRing.setVisible(false); this.preview.setVisible(false);
    this.setPinsShown(false);
    this.refreshRings(true);
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'bowling-league', text: why }); this.game.hud.toast('LEAGUE OVER', why); }
  }

  private sound(path: string, volume: number) { try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ } }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-bowling-league') ?? '{}'); this.leagues = Number(s.leagues) || 0; this.bestStrikes = Number(s.bestStrikes) || 0; this.bestStreak = Number(s.bestStreak) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-bowling-league', JSON.stringify({ leagues: this.leagues, bestStrikes: this.bestStrikes, bestStreak: this.bestStreak })); } catch { /* private mode */ } }

  update(dt: number) {
    if (this.disposed) return;
    const lit = this.game.gfx.timeOfDay < 6.5 || this.game.gfx.timeOfDay >= 19;
    if (lit !== this.neonLit) { this.neonLit = lit; this.neon.visible = lit; }
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    this.frontGroup.visible = camNear;
    this.liveGroup.visible = this.active;
    this.rings.visible = this.active;
    this.frontRing.setVisible(camNear && !this.active);
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    const nearEntry = !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - ENTRY_X, p.z - ENTRY_Z) < 6;
    if (!this.active) {
      this.ball.visible = false;
      this.rival.object.visible = false;
    this.aimRing.setVisible(false); this.preview.setVisible(false);
      this.setPinsShown(false);
      if (camNear) { this.blip.x = ENTRY_X; this.blip.z = ENTRY_Z; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
      if (nearEntry) (this.game as any).interact?.offer({
        id: 'bowling-league-start', x: ENTRY_X, y: 1, z: ENTRY_Z, r: 6, priority: 4,
        label: `Enter the bowling league - A/D aim, hold E, strike ${PAY.job}, split convert ${PAY.score}`,
        act: () => this.startLeague(),
      });
      const info = this.bowlingInfo();
      const alley = info ? ` Strike & Gutter: ${info.open ? 'open' : 'closed'}${typeof info.pinsStanding === 'number' ? `, ${info.pinsStanding} pins up` : ''}.` : '';
      this.setHud(nearEntry ? `BOWLING LEAGUE - 5 lanes, 4 minutes, strike ${PAY.job} / split convert ${PAY.score} / gutter -10s.${alley}${this.bestStreak ? ` Best streak: ${this.bestStreak}.` : ''}` : '');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endLeague(false, `Out of time on lane ${Math.min(this.lane + 1, LANES)} of ${LANES}`); return; }
    if (this.phase === 'rolling') { this.stepBall(dt); this.stepPins(dt); }
    else if (this.phase === 'pins') {
      this.stepPins(dt);
      this.settleT -= dt;
      if (this.settleT <= 0) {
        this.ball.visible = false;
        this.resolveBall();
        if (this.pendingSecond) { this.pendingSecond = false; this.setupSecondBall(); }
        else if (this.pendingAdvance) { this.pendingAdvance = false; this.advanceLane(); }
      }
    }
    if (this.rivalPending) {
      this.rivalT -= dt;
      const tx = LANE_X(LANES - 1) + 1.2, tz = APPROACH_Z - 0.5;
      const rx = this.rival.object.position.x, rz = this.rival.object.position.z;
      const dx = tx - rx, dz = tz - rz;
      const d = Math.hypot(dx, dz);
      if (d > 0.15) { this.rival.object.position.x += (dx / d) * Math.min(d, dt * 2.2); this.rival.object.position.z += (dz / d) * Math.min(d, dt * 2.2); this.rival.object.rotation.y = Math.atan2(dx, dz); }
      if (Math.hypot(p.x - LANE_X(LANES - 1), p.z - APPROACH_Z) < 3.5 && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'bowling-league-early', x: LANE_X(LANES - 1), y: 1.3, z: APPROACH_Z, r: 3.5, priority: 9,
          label: `Bowl early - pay ${PAY.petty} dollars to jump the rival`, act: () => this.payEarly(),
        });
      }
      if (this.rivalT <= 0) {
        this.rivalPending = false; this.rivalDone = true;
        this.game.hud.toast('RIVAL BOWLS FIRST', 'The last lane is yours - A/D aim, hold E, release');
        this.setupLane();
      }
    }
    this.game.frameBlips.push(this.blip);
    const onFoot = !this.game.dead && !this.game.player.vehicle;
    if (this.phase === 'setup' && !this.rivalPending && onFoot) {
      const aimDist = Math.hypot(p.x - LANE_X(this.lane), p.z - APPROACH_Z);
      if (aimDist < 3.5) {
        if (!this.charging) this.aim = this.aimFromPlayer();
        (this.game as any).interact?.offer({
          id: 'bowling-league-charge', x: LANE_X(this.lane), y: 1.3, z: APPROACH_Z, r: 3.5, priority: 9, hold: 60,
          label: this.charging ? `Charging ${Math.round(this.charge * 100)}% - release to roll` : `Hold to charge - A/D aim, release to roll`,
          act: () => { /* charge is polled from input.down('KeyE') so release rolls it */ },
        });
        if (!this.charging && this.game.input.down('KeyE')) { this.charging = true; this.charge = 0; }
        if (this.charging) {
          if (this.game.input.down('KeyE')) this.charge = Math.min(1, this.charge + dt / CHARGE_TIME);
          else { this.charging = false; this.rollBall(); }
        }
        this.updatePreview();
      } else {
        this.charging = false; this.charge = 0;
        this.preview.setVisible(false); this.aimRing.setVisible(false);
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.rivalPending
      ? `RIVAL FIRST - last lane in ${Math.ceil(this.rivalT)}s - pay ${PAY.petty} to bowl early - strikes ${this.strikes} - ${mins}:${String(secs).padStart(2, '0')}`
      : `LANE ${this.lane + 1}/${LANES} BALL ${this.ballNum} - ${this.wasSplit && this.ballNum === 2 ? 'SPLIT! ' : ''}aim ${Math.round(this.aim * 100)}cm - strikes ${this.strikes} streak ${this.streak} - ${mins}:${String(secs).padStart(2, '0')} left - ${this.phase === 'rolling' ? `ball rolling ${Math.round(this.ballSpeed)} m/s` : this.phase === 'pins' ? 'pins settling' : this.charging ? `charging ${Math.round(this.charge * 100)}% - release to roll` : 'A/D aim, hold E, release to roll'}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, lane: this.lane, strikes: this.strikes,
      spares: this.spares, gutters: this.gutters, streak: this.streak, phase: this.phase,
      ballNum: this.ballNum, aim: Math.round(this.aim * 1000) / 1000, charge: Math.round(this.charge * 100) / 100,
      charging: this.charging, pinsStanding: this.pinsShown ? this.standingCount() : 0, wasSplit: this.wasSplit,
      ballSpeed: Math.round(this.ballSpeed * 10) / 10, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      rivalPending: this.rivalPending, rivalDone: this.rivalDone, leagues: this.leagues,
      bestStrikes: this.bestStrikes, bestStreak: this.bestStreak, bowling: !!this.bowlingInfo(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.rivalPending = false;
    try { this.rings.dispose(); } catch { /* already gone */ }
    try { this.pins.dispose(); } catch { /* already gone */ }
    try { this.aimRing.remove(); this.preview.remove(); this.frontRing.remove(); } catch { /* already gone */ }
    this.liveGroup.remove(this.rival.object);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).bowlingLeague;
  }
}
