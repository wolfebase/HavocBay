/**
 * S1570 - Curling Car: slide, sweep, tap the stone.
 * Ice sheet at (454..474, 112..124) in a yard east of street x = 410, 12:00-19:00. The fun is a car
 * on ice with almost no brakes: launch gently onto the sheet, coast, tap the
 * target stone and sweep it on the slide into the house. A tapped stone curves
 * away on its slide; brushing the car alongside a sliding stone sweeps it -
 * it keeps its line and slides 30% farther with less friction. A stone resting
 * in the house is pending: sweep a second stone within 1 m of it quickly and
 * both bank double. Left alone for 20 s it freezes solid and pays half. Four
 * banked stones banks PAY.gig. A sliding stone can knock a pending stone out
 * of the house - that costs 10 seconds. Stone physics live in fixedUpdate;
 * the 1 Hz rest check (scored / knocked out / waiting) runs there only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 464, CZ = 118, X0 = 454, X1 = 474, Z0 = 112, Z1 = 124;
const HOUSE_X = 470, HOUSE_R = 3.8;
const LAUNCH_X = 457;
const NEAR = 300, RUN_SECONDS = 240, STONES = 4;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const STONE_COLS = [0xd83a2e, 0x2f7fe0, 0xffc83a, 0x35d65a];
const STONE_STARTS: [number, number][] = [[463.5, 118], [462, 120], [464, 116], [462.5, 119.5]];

interface Stone { x: number; z: number; vx: number; vz: number; state: 'waiting' | 'sliding' | 'resting' | 'done'; scored: boolean; tapped: boolean; swept: boolean; curl: number; houseTime: number; frozen: boolean; sweepCd: number; }

export class CurlingCar implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // slab, borders, barriers, cones, floodlight, neon: run only
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private stage = 0;
  private scored = 0;
  private clusterPays = 0;
  private runs = 0;
  private gigs = 0;
  private stones: Stone[] = [];
  private batch: InstBatch | null = null;
  private houseRing!: InstHandle;
  private innerRing!: InstHandle;
  private launchRing!: InstHandle;
  private blip: Blip = { x: LAUNCH_X, z: CZ, color: '#35d6ff', size: 9 };
  private car: Vehicle | null = null;
  private fallbackCar: THREE.Mesh | null = null;
  private sweepCd = 0;
  private acc1Hz = 0;
  private geo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).curlingCar = this;
    this.group.name = 'curling-car';
    this.runGroup.name = 'curling-run';
    this.runGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.build();
    this.houseRing = inst.add('ring', { x: HOUSE_X, y: 0.08, z: CZ, scale: HOUSE_R, color: 0xff4444, owner: this.group });
    this.innerRing = inst.add('ring', { x: HOUSE_X, y: 0.09, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    this.houseRing.setVisible(false); this.innerRing.setVisible(false);
    // At rest the only ring: 2.2 m at the anchor 464, 118. House rings and
    // the stone batch show only while a run is live.
    this.launchRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2.2, color: 0x35d6ff, owner: this.group });
    this.batch = inst.batch('sphere', STONES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55), color: 0xffffff });
    for (let i = 0; i < STONES; i++) this.stones.push(this.freshStone(i));
    this.placeStones();
    // Rest: one CURL sign and the 2.2 m ring at 464, 118 only. Sheet, stones, house rings and the car are live-only.
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'curling', name: 'CURLING', glyph: 'C', bg: '#2f7fe0',
        rows: () => [
          { t: 'Curling Car', s: this.active ? `Stone ${Math.min(this.stage + 1, STONES)}/${STONES} - ${Math.ceil(this.timeLeft)}s left` : '12:00-19:00, coast and tap stones into the house', c: '#35d6ff' },
          { t: this.active ? 'Sweep and tap the blipped stone' : 'Launch the curling car', s: this.active ? `${this.scored}/${STONES} in the house - ${this.clusterPays} clustered` : `${PAY.job} per stone, double within 1 m, ${PAY.gig} for all 4`, act: () => { if (!this.active) this.start(); } },
          { t: 'Runs', s: `${this.runs} runs - ${this.gigs} gigs banked`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const slab = new THREE.BoxGeometry(X1 - X0, 0.12, Z1 - Z0).toNonIndexed(); slab.translate(CX, 0.06, CZ); parts.push(slab);
    for (const [w, d, x, z] of [[X1 - X0, 0.5, CX, Z0 - 0.25], [X1 - X0, 0.5, CX, Z1 + 0.25], [0.5, Z1 - Z0, X1 + 0.25, CZ]] as const) {
      const b = new THREE.BoxGeometry(w, 0.18, d).toNonIndexed(); b.translate(x, 0.09, z); parts.push(b);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) { this.geo = geo; const mesh = new THREE.Mesh(geo, mats.std({ color: 0xaadcf5, roughness: 0.15, metalness: 0.1 })); mesh.receiveShadow = true; mesh.castShadow = false; this.runGroup.add(mesh); }
    for (let i = 0; i < 4; i++) {
      props.add(this.runGroup, 'barrier', { x: X0 + 2 + i * 5.2, z: Z0 + 1, rotY: Math.PI / 2, color: 0x35d6ff });
      props.add(this.runGroup, 'barrier', { x: X0 + 2 + i * 5.2, z: Z1 - 1, rotY: Math.PI / 2, color: 0x35d6ff });
    }
    props.add(this.runGroup, 'cones', { x: X1 - 2, z: Z0 + 1.2, rotY: Math.PI / 2 });
    props.add(this.runGroup, 'cones', { x: X0 + 2, z: Z1 - 1.2, rotY: Math.PI / 2 });
    props.add(this.runGroup, 'neon', { x: X0 - 3.4, y: 4.4, z: CZ, rotY: -Math.PI / 2, text: 'CURLING', color: 0x35d6ff });
    props.add(this.runGroup, 'floodlight', { x: X1 - 4, z: Z0 - 2.4 });
    // At rest: only this one lettered CURL sign, just north of the sheet.
    props.add(this.group, 'sign', { x: CX, z: Z0 - 2, text: 'CURL', color: 0x35d6ff });
  }

  private freshStone(i: number): Stone {
    return { x: STONE_STARTS[i][0], z: STONE_STARTS[i][1], vx: 0, vz: 0, state: 'waiting', scored: false, tapped: false, swept: false, curl: 0, houseTime: 0, frozen: false, sweepCd: 0 };
  }
  private carSpeed(): number {
    const v = this.game.player.vehicle ?? this.car;
    return v && !v.destroyed ? Math.abs(v.speed) : 0;
  }
  private pendingCount(): number { let n = 0; for (const s of this.stones) if (s.scored && s.state === 'resting') n++; return n; }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 19; }
  busy(): boolean { return this.active; }

  private spawnCar() {
    this.clearCar();
    const spawn = (typeof (this.game as any).spawnVehicle === 'function')
      ? (this.game as any).spawnVehicle('sports' in VEHICLE_SPECS ? 'sports' : 'sedan', new THREE.Vector3(LAUNCH_X - 3, 0.9, CZ), 0, 0x35d6ff) as Vehicle
      : null;
    if (spawn) { spawn.input.handbrake = true; this.car = spawn; }
    else {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.6, 4.2), mats.std({ color: 0x35d6ff, roughness: 0.3, metalness: 0.4 }));
      m.position.set(LAUNCH_X - 3, 0.4, CZ); this.group.add(m); this.fallbackCar = m;
    }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    if (this.fallbackCar) { this.group.remove(this.fallbackCar); this.fallbackCar.geometry.dispose(); this.fallbackCar = null; }
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('CURLING CLOSED', 'Opens 12:00-19:00'); return; }
    this.stage = 0; this.scored = 0; this.clusterPays = 0; this.timeLeft = RUN_SECONDS; this.sweepCd = 0;
    for (let i = 0; i < STONES; i++) this.stones[i] = this.freshStone(i);
    this.placeStones();
    this.houseRing.setColor(0xff4444);
    this.spawnCar();
    this.active = true;
    this.runGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'curling-car', text: 'Slide and sweep four stones into the house - cluster them within 1 m for double pay' });
    this.game.hud.toast('CURLING CAR', 'Get in the car - coast, tap, sweep. Cluster stones within 1 m for double pay');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(LAUNCH_X, 1, CZ) });
    this.setHud('');
  }

  stop() { if (this.active) this.endRun(false, 'Run called off'); }

  private endRun(_done: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.runGroup.visible = false; this.runs++; this.setHud('');
    this.clearCar();
    this.game.hud.toast('CURLING OVER', why);
    this.game.bus.emit('mission', { kind: 'fail', id: 'curling-car' });
  }

  private finishRun() {
    this.active = false; this.runGroup.visible = false; this.runs++; this.gigs++;
    this.clearCar();
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'curling gig' });
    this.game.hud.toast('GIG BANKED', `${PAY.gig} dollars - all four stones in the house`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'curling-car' });
    this.setHud('');
  }

  private sourcePos(): { x: number; z: number } {
    const v = this.game.player.vehicle ?? this.car;
    if (v && !v.destroyed) return { x: v.position.x, z: v.position.z };
    return { x: this.game.player.position.x, z: this.game.player.position.z };
  }

  private advanceStage() {
    this.stage = STONES;
    for (let i = 0; i < STONES; i++) { const s = this.stones[i]; if (s && s.state !== 'done' && !s.scored) { this.stage = i; break; } }
  }

  private inHouse(s: Stone): boolean {
    return (s.x - HOUSE_X) ** 2 + (s.z - CZ) ** 2 <= HOUSE_R * HOUSE_R;
  }

  // Sweep: keep the stone's line, slide 30% farther, low friction until it stops.
  private applySweep(s: Stone, fromBrush: boolean) {
    if (s.state === 'sliding') {
      const sp = Math.hypot(s.vx, s.vz);
      if (sp > 0.3) { s.vx *= 1.3; s.vz *= 1.3; }
      else { s.vx = 3.4; s.vz = (CZ - s.z) * 0.15; }
    } else {
      const dx = HOUSE_X - s.x, dz = CZ - s.z, len = Math.hypot(dx, dz) || 1;
      s.vx = (dx / len) * 3.4; s.vz = (dz / len) * 3.4; s.state = 'sliding';
    }
    s.tapped = false; s.swept = true; s.curl = 0; s.sweepCd = 1.2;
    this.game.hud.toast('SWEEP!', fromBrush ? 'Brushed alongside - it keeps its line and slides farther' : 'Swept - straight line, 30% farther');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: new THREE.Vector3(s.x, 1, s.z) });
  }

  private tapStone() {
    if (!this.active) return;
    this.advanceStage();
    if (this.stage >= STONES) return;
    const s = this.stones[this.stage]; if (!s || s.state === 'sliding' || s.state === 'done' || s.scored) return;
    const p = this.sourcePos();
    let dx = s.x - p.x, dz = s.z - p.z;
    const len = Math.hypot(dx, dz) || 1; dx /= len; dz /= len;
    s.vx = dx * 4.2 + (HOUSE_X - s.x) * 0.12; s.vz = dz * 4.2 + (CZ - s.z) * 0.12;
    s.state = 'sliding'; s.tapped = true; s.swept = false;
    // A bare tap curves away from its launch line - brush it alongside to straighten it.
    s.curl = p.x <= s.x ? 0.38 : -0.38;
    this.game.hud.toast('TAP!', 'It will curve away - brush alongside it to sweep it straight');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: new THREE.Vector3(s.x, 1, s.z) });
  }

  private sweep() {
    if (!this.active || this.sweepCd > 0) return;
    this.advanceStage();
    if (this.stage >= STONES) return;
    const s = this.stones[this.stage]; if (!s || s.state === 'done' || s.scored) return;
    const p = this.sourcePos();
    if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 > 49) return;
    this.sweepCd = 0.6;
    this.applySweep(s, false);
  }

  // Bank a stone: pay, mark done, check for the gig.
  private bankStone(i: number, pay: number, clustered: boolean, reason: string, label: string) {
    const s = this.stones[i]; if (!s) return;
    s.state = 'done'; s.scored = true; this.scored++;
    if (clustered) this.clusterPays++;
    this.game.bus.emit('cash', { amount: pay, reason });
    this.game.hud.toast(label, clustered ? `+${pay} dollars - double pay, ${this.scored}/${STONES} banked` : `+${pay} dollars - ${this.scored}/${STONES} banked`);
    this.advanceStage();
    if (this.scored >= STONES) this.finishRun();
  }

  private placeStones() {
    if (!this.batch) return;
    for (let i = 0; i < STONES; i++) {
      const s = this.stones[i];
      _m.makeTranslation(s.x, 0.55, s.z);
      this.batch.setMatrixAt(i, _m);
      this.batch.setColorAt(i, _c.set(s.frozen ? 0xe8f4ff : s.scored && s.state === 'resting' ? 0xffffff : STONE_COLS[i]));
    }
    this.batch.visible = this.active;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  // Settle one resting stone. A pending stone in the house waits for a
  // cluster partner or the 20 s freeze; a fresh cluster banks both at double.
  private settleStone(i: number) {
    const s = this.stones[i]; if (!s || s.state !== 'resting') return;
    if (s.scored) {
      if (this.inHouse(s)) return; // pending: freeze or cluster banks it
      // knocked out of the house by a later slide: 10 s, rebuild the cluster
      s.scored = false; s.houseTime = 0; s.state = 'waiting'; this.stage = i;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('KNOCKED OUT!', '10 seconds lost - rebuild the cluster');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: new THREE.Vector3(s.x, 1, s.z) });
      return;
    }
    if (s.x > X1 + 0.5 || s.x < X0 - 0.5) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('OFF THE SHEET!', '10 seconds lost - stone reset');
      this.stones[i] = this.freshStone(i);
      return;
    }
    if (this.inHouse(s)) {
      let freshAnchor = -1, bankedAnchor = false, frozenAnchor = false;
      for (let j = 0; j < STONES; j++) {
        const o = this.stones[j];
        if (j === i || !o.scored || (o.x - s.x) ** 2 + (o.z - s.z) ** 2 > 1) continue;
        if (o.state === 'resting') freshAnchor = j;
        else if (o.frozen) frozenAnchor = true;
        else bankedAnchor = true;
      }
      if (freshAnchor >= 0) {
        // Cluster arrived: bank the pending anchor and this stone, both double.
        this.houseRing.setColor(0x3cdc5a);
        this.bankStone(freshAnchor, PAY.job * 2, true, 'curling clustered stone in the house', 'CLUSTERED!');
        if (this.active && this.stones[i]?.state === 'resting' && !this.stones[i].scored) {
          this.bankStone(i, PAY.job * 2, true, 'curling clustered stone in the house', 'CLUSTERED!');
        }
        return;
      }
      if (bankedAnchor) { this.bankStone(i, PAY.job * 2, true, 'curling clustered stone in the house', 'CLUSTERED!'); return; }
      if (frozenAnchor) { this.bankStone(i, PAY.job, false, 'curling stone clustered with a frozen stone', 'FROZEN ANCHOR'); return; }
      // Lone stone: pending - sweep a partner within 1 m within 20 s for double.
      s.scored = true; s.houseTime = 0;
      this.advanceStage();
      this.game.hud.toast('IN THE HOUSE!', 'Pending - sweep the next stone within 1 m before it freezes in 20 s');
      return;
    }
    s.state = 'waiting';
    this.game.hud.toast('STONES STOPPED', 'Tap it again, or brush alongside it to sweep it home');
  }

  // A pending stone left in the house 20 s freezes solid and pays half.
  private freezeStone(i: number) {
    const s = this.stones[i]; if (!s || !s.scored || s.state !== 'resting' || !this.inHouse(s)) return;
    s.frozen = true; s.houseTime = 20;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: new THREE.Vector3(s.x, 1, s.z) });
    this.bankStone(i, Math.floor(PAY.job / 2), false, 'curling frozen stone in the house', 'FROZEN SOLID!');
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.active) return;
    this.sweepCd = Math.max(0, this.sweepCd - dt);
    let moving = false;
    const carP = this.sourcePos();
    const carSp = this.carSpeed();
    for (const s of this.stones) {
      s.sweepCd = Math.max(0, s.sweepCd - dt);
      if (s.state === 'sliding') {
        // Brushing the car alongside a sliding stone sweeps it (passive).
        if (carSp > 1.5 && s.sweepCd <= 0 && (carP.x - s.x) ** 2 + (carP.z - s.z) ** 2 <= 2.8 * 2.8) {
          if (this.sweepCd <= 0) this.sweepCd = 0.6;
          this.applySweep(s, true);
        }
        moving = true;
        if (s.tapped && !s.swept && s.curl !== 0) { // bare taps curve away
          const vx = s.vx, vz = s.vz;
          s.vx = vx - vz * s.curl * dt; s.vz = vz + vx * s.curl * dt;
        }
        s.x += s.vx * dt; s.z += s.vz * dt;
        const sp = Math.hypot(s.vx, s.vz);
        const drag = s.swept ? 0.55 : 1.1; // swept stones glide farther
        if (sp > 0) { const dec = Math.max(0, sp - drag * dt) / sp; s.vx *= dec; s.vz *= dec; }
        if (s.x < X0 + 0.6) { s.x = X0 + 0.6; s.vx = Math.abs(s.vx) * 0.6; }
        if (s.x > X1 - 0.6) { s.x = X1 - 0.6; s.vx = -Math.abs(s.vx) * 0.6; }
        if (s.z < Z0 + 0.6) { s.z = Z0 + 0.6; s.vz = Math.abs(s.vz) * 0.6; }
        if (s.z > Z1 - 0.6) { s.z = Z1 - 0.6; s.vz = -Math.abs(s.vz) * 0.6; }
      } else if (s.scored && s.state === 'resting' && this.inHouse(s)) {
        s.houseTime += dt;
        if (s.houseTime >= 20) this.freezeStone(this.stones.indexOf(s));
      }
    }
    // Stone-on-stone: a sliding stone pushes a waiting/resting (incl. pending)
    // stone. Banked and frozen stones are solid. This is how a later slide
    // knocks a pending stone out of the house.
    for (let i = 0; i < STONES; i++) {
      const a = this.stones[i]; if (!a || a.state !== 'sliding') continue;
      for (let j = 0; j < STONES; j++) {
        if (j === i) continue;
        const b = this.stones[j]; if (!b || (b.state !== 'waiting' && b.state !== 'resting')) continue;
        const dx = b.x - a.x, dz = b.z - a.z, d2 = dx * dx + dz * dz;
        if (d2 >= 1.15 * 1.15) continue;
        // Gentle touch on a pending stone: stop short and cluster, do not knock it out.
        if (b.scored && Math.hypot(a.vx, a.vz) < 3.0) {
          const nx2 = dx / (Math.hypot(dx, dz) || 1), nz2 = dz / (Math.hypot(dx, dz) || 1);
          a.vx *= 0.25; a.vz *= 0.25; a.x += nx2 * dt * 0.4; a.z += nz2 * dt * 0.4; moving = true; continue;
        }
        const len = Math.hypot(dx, dz) || 1, nx = dx / len, nz = dz / len;
        b.vx = a.vx * 0.7 + nx * 0.8; b.vz = a.vz * 0.7 + nz * 0.8;
        b.state = 'sliding'; b.scored = false; b.houseTime = 0; b.tapped = true; b.swept = false; b.curl = 0.3;
        a.vx *= 0.45; a.vz *= 0.45;
        b.x = a.x + nx * 1.16; b.z = a.z + nz * 1.16;
        moving = true;
      }
    }
    for (const s of this.stones) if (s.state === 'sliding' && Math.hypot(s.vx, s.vz) < 0.25) s.state = 'resting';
    if (moving) this.placeStones();
    // 1 Hz rest check only: score, knocked-out charge, or back to waiting
    this.acc1Hz += dt;
    if (this.acc1Hz < 1) return;
    this.acc1Hz = 0;
    for (let i = 0; i < STONES && this.active; i++) if (this.stones[i]?.state === 'resting') this.settleStone(i);
    if (this.active) this.placeStones();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = this.active;
    if (!near) return;
    this.launchRing.setVisible(near && !this.active);
    this.houseRing.setVisible(near && this.active);
    this.innerRing.setVisible(near && this.active);
    if (this.batch) this.batch.visible = near && this.active;
    const p = this.game.player.position;
    if (!this.active) {
      if (this.openHours() && !this.game.dead && (p.x - LAUNCH_X) ** 2 + (p.z - CZ) ** 2 < 25) {
        (this.game as any).interact?.offer({ id: 'curling-start', x: LAUNCH_X, y: 1, z: CZ, r: 5, priority: 3, vehicleOk: true,
          label: `Curling car - ${PAY.job} per stone, ${PAY.gig} for all 4`, act: () => this.start() });
        this.setHud(`CURLING 12:00-19:00 - launch the car, tap stones into the house`);
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'curling-car' }); this.endRun(false, 'Time ran out'); return; }
    this.advanceStage();
    if (this.stage >= STONES) {
      let freezeIn = 20; for (const st of this.stones) if (st.scored && st.state === 'resting') freezeIn = Math.min(freezeIn, Math.ceil(20 - st.houseTime));
      this.setHud(`CURLING - ${this.scored} banked, ${this.pendingCount()} pending in the house - freezes in ${Math.max(0, freezeIn)}s (half pay)`);
      return;
    }
    const s = this.stones[this.stage];
    if (!s) return;
    this.blip.x = s.x; this.blip.z = s.z;
    this.game.frameBlips.push(this.blip);
    const src = this.sourcePos();
    const d2 = (src.x - s.x) ** 2 + (src.z - s.z) ** 2;
    if (d2 < 49) {
      (this.game as any).interact?.offer({ id: 'curling-sweep', x: s.x, y: 1, z: s.z, r: 7, priority: 4, vehicleOk: true,
        label: s.state === 'sliding' ? `Sweep stone ${this.stage + 1}/${STONES} - brush it straight, 30% farther` : `Sweep stone ${this.stage + 1}/${STONES} - straight into the house`, act: () => this.sweep() });
    }
    if (d2 < 16 && s.state === 'waiting') {
      (this.game as any).interact?.offer({ id: 'curling-tap', x: s.x, y: 1, z: s.z, r: 4, priority: 5, vehicleOk: true,
        label: `Tap stone ${this.stage + 1}/${STONES} into the house`, act: () => this.tapStone() });
    }
    this.setHud(`CURLING ${this.stage + 1}/${STONES} - ${this.scored} banked, ${this.pendingCount()} pending (${this.clusterPays} clustered) - ${Math.ceil(this.timeLeft)}s - sweep the slide, cluster within 1 m for double (freeze in 20 s = half pay)`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, stage: this.stage, scored: this.scored, pending: this.pendingCount(), clusterPays: this.clusterPays, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), runs: this.runs, gigs: this.gigs, open: this.openHours(), car: !!this.car || !!this.fallbackCar };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.clearCar();
    this.batch?.dispose(); this.batch = null;
    this.houseRing.remove(); this.innerRing.remove(); this.launchRing.remove();
    this.geo?.dispose(); this.geo = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).curlingCar;
  }
}
