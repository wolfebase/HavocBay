import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// The fun is lift you share with a rival: both gliders rise in the same
// thermal, whoever leaves first sinks. Hold the lift, let the rival burn his
// air, and cut out on the last rising column - cutting early drops you below
// the ridge. 4 thermals in 5 minutes pays PAY.big; an early drop or a
// shared-lift stall costs 10 seconds. Hands-free lift, cut-outs are tap offers.
const CX = 1254, CZ = -619; // launch pad, 12 m off the country road
const NEAR = 300;
const RUN_S = 300;
const NEED = 4;
const PENALTY_S = 10;
const OPEN_H = 10, CLOSE_H = 17;
const CHECK_S = 0.1; // lift check 10 Hz, only during a duel
const THERMAL_S = 30; // rise, waning, last column, dead
const LAST_FROM = 20, LAST_TO = 26;
const RESET_S = 6;
const RIDGE_ABOVE = 8; // ridge line above local ground

// 4 thermal columns, drifting east up the gentle slope
const THERMALS: { x: number; z: number }[] = [
  { x: CX + 24, z: CZ - 6 },
  { x: CX + 38, z: CZ + 9 },
  { x: CX + 52, z: CZ - 14 },
  { x: CX + 66, z: CZ + 5 },
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class ThermalSoarDuel implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private groundY = 66.5;
  private thermalY: number[] = THERMALS.map(() => 66.5);
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  private playerGlider!: THREE.Group;
  private rivalGlider!: THREE.Group;
  private beams!: InstBatch;
  private rings!: InstBatch;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private car: unknown = null; // display van at the pad, if spawnVehicle works

  private running = false;
  private phase: 'idle' | 'thermal' | 'reset' = 'idle';
  private left = RUN_S;
  private done = 0;
  private t = 0; // time in current thermal / reset
  private checkAcc = 0;
  private rivalCutAt = 15;
  private rivalLeft = false;
  private pAng = 0; private rAng = Math.PI;
  private pY = 0; private rY = 0; // absolute altitude
  private pPeak = 0; private rPeak = 0;
  private pRadius = 8.5; private rRadius = 9.5;
  private baseY = 66.5;
  private beamColor = 0x3cdc5a;
  private lastBeamColor = -1;

  constructor(private game: Game) {
    (game as any).thermalSoarDuel = this;
    this.group.name = 'thermal-soar-duel';
    this.game.gfx.scene.add(this.group);
    this.groundY = this.heightAt(CX, CZ);
    this.thermalY = THERMALS.map((th) => this.heightAt(th.x, th.z));
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 66.5;
  }

  private makeGlider(color: number, canopy: number): THREE.Group {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(0.55, 0.55, 4.6).toNonIndexed();
    body.translate(0, 0, 0); parts.push(body);
    const nose = new THREE.ConeGeometry(0.4, 1.4, 8).toNonIndexed();
    nose.rotateX(Math.PI / 2); nose.translate(0, 0, 3.0); parts.push(nose);
    const wing = new THREE.BoxGeometry(7.4, 0.1, 1.7).toNonIndexed();
    wing.translate(0, 0.15, 0.4); parts.push(wing);
    const tail = new THREE.BoxGeometry(2.2, 0.08, 1.1).toNonIndexed();
    tail.translate(0, 0.1, -2.3); parts.push(tail);
    const fin = new THREE.BoxGeometry(0.08, 0.7, 1.1).toNonIndexed();
    fin.translate(0, 0.4, -2.3); parts.push(fin);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const g = new THREE.Group();
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color, roughness: 0.55, metalness: 0.25 }));
      mesh.castShadow = false;
      g.add(mesh);
    }
    const canopyGeo = new THREE.SphereGeometry(0.32, 10, 8).toNonIndexed();
    canopyGeo.scale(1, 0.7, 1.6); canopyGeo.translate(0, 0.42, 1.1);
    this.myGeos.push(canopyGeo);
    const canopyMat = mats.uniqueBasic({ color: canopy });
    this.myMats.push(canopyMat);
    const cm = new THREE.Mesh(canopyGeo, canopyMat);
    cm.castShadow = false;
    g.add(cm);
    return g;
  }

  private build() {
    const gy = this.groundY;
    props.add(this.group, 'gantry', { x: CX + 12, y: gy, z: CZ, rotY: -Math.PI / 2, text: 'SOAR DUEL', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 3.4, y: gy, z: CZ - 2.4, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'crates', { x: CX + 4.6, y: gy, z: CZ + 3.2, rotY: -0.5, color: 0xa07a44 });
    props.add(this.group, 'neon', { x: CX + 0.5, y: gy + 3.6, z: CZ + 2.4, text: 'SOAR', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 3.6, y: gy, z: CZ - 2.4, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 5.4, y: gy, z: CZ + 3.4, rotY: 0.8, color: 0xfff2cc });
    props.add(this.group, 'barrels', { x: CX - 5.8, y: gy, z: CZ - 3.4, color: 0xd86a2e });

    this.playerGlider = this.makeGlider(0xe86a1e, 0x9fe8ff);
    this.rivalGlider = this.makeGlider(0x1eb8c8, 0xff9fd0);
    this.playerGlider.userData.hero = true;
    this.rivalGlider.userData.hero = true;
    this.group.add(this.playerGlider, this.rivalGlider);

    // 1 thermal batch: 4 rising beams + 4 ground rings, one per thermal
    this.beams = inst.batch('beam', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 1, 3), color: 0x3cdc5a });
    this.rings = inst.batch('ring', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(10, 10, 10), color: 0x3cdc5a });
    for (let i = 0; i < NEED; i++) {
      const gyT = this.thermalY[i];
      _m.makeScale(1, 46, 1); _m.setPosition(THERMALS[i].x, gyT + 23, THERMALS[i].z);
      this.beams.setMatrixAt(i, _m);
      _m.makeScale(1, 1, 1); _m.setPosition(THERMALS[i].x, gyT + 0.06, THERMALS[i].z);
      this.rings.setMatrixAt(i, _m);
    }
    this.startRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 1.8, color: 0xffd23f, owner: this.group });
    this.setBeamVisibility();
    try {
      if (typeof (this.game as any).spawnVehicle === 'function' && Array.isArray((this.game as any).vehicles)) {
        this.car = this.game.spawnVehicle('van', new THREE.Vector3(CX - 9, gy + 0.9, CZ + 5), -Math.PI / 2, 0x2a6fd8);
        const v = this.car as any; if (v?.input) v.input.handbrake = true;
      }
    } catch { this.car = null; }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }
  start() { this.begin(); }
  stop() { this.end(false); }

  private begin() {
    if (this.running) return;
    try { (this.game as any).weather?.setWeather?.('clear', false); } catch { /* weather optional */ }
    this.running = true; this.left = RUN_S; this.done = 0;
    this.beginThermal();
    this.game.bus.emit('mission', { kind: 'start', id: 'thermal-soar-duel', text: 'Out-soar the rival over 4 thermals' });
    this.game.hud.toast('THERMAL SOAR DUEL', `Out-soar the rival ${NEED} times in ${RUN_S / 60} minutes - pays ${PAY.big} dollars`);
  }

  private beginThermal() {
    const idx = Math.min(this.done, NEED - 1);
    this.phase = 'thermal'; this.t = 0; this.checkAcc = 0;
    this.baseY = this.thermalY[idx];
    // rival burns his air first: always leaves before the last column
    this.rivalCutAt = 12 + ((this.done * 7 + 3) % 6); // 12..17
    this.rivalLeft = false;
    this.pAng = this.done * 1.7; this.rAng = this.pAng + Math.PI;
    this.pY = this.baseY + 6; this.rY = this.baseY + 6;
    this.pPeak = this.pY; this.rPeak = this.rY;
    this.pRadius = 8.5; this.rRadius = 9.5;
    this.setBeamVisibility();
  }

  private setBeamVisibility() {
    const idx = Math.min(this.done, NEED - 1);
    this.beams.visible = this.running || this.phase === 'idle';
    this.rings.visible = this.beams.visible;
    if (this.phase === 'idle') { this.beams.count = 1; this.rings.count = 1; return; }
    this.beams.count = NEED; this.rings.count = NEED;
    for (let i = 0; i < NEED; i++) {
      // only the live thermal glows; the rest are dim markers
      _c.setHex(i === idx ? 0xffffff : 0x2a3a2a);
      this.beams.setColorAt(i, _c);
    }
  }

  private liftAt(t: number): number {
    if (t < 4) return (t / 4) * 0.7;
    if (t < LAST_FROM) return 0.85 + Math.sin(t * 1.3) * 0.1;
    if (t <= LAST_TO) return 1.45; // the last rising column
    return 0.15;
  }

  private cutOut() {
    if (!this.running || this.phase !== 'thermal') return;
    if (this.t >= LAST_FROM && this.t <= LAST_TO && this.pPeak > this.rPeak) {
      this.done++;
      this.game.hud.toast(`OUT-SOARED ${this.done} OF ${NEED}`, this.done >= NEED ? 'Rival dropped below the ridge' : 'Last column taken - next thermal rising');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: CX, y: this.groundY + 2, z: CZ } });
      if (this.done >= NEED) { this.end(true); return; }
      this.phase = 'reset'; this.t = 0;
      this.setBeamVisibility();
      return;
    }
    if (this.t < LAST_FROM) {
      this.pY = this.baseY + RIDGE_ABOVE - 4; // below the ridge
      this.penalize('BELOW THE RIDGE!', `Cut early at ${Math.round(this.t)}s - minus ${PENALTY_S} seconds`);
    } else {
      this.penalize('SHARED-LIFT STALL!', `Lift already dead - minus ${PENALTY_S} seconds`);
    }
    if (this.running) { this.phase = 'reset'; this.t = 0; this.setBeamVisibility(); }
  }

  private penalize(label: string, detail: string) {
    this.left = Math.max(0, this.left - PENALTY_S);
    this.game.hud.toast(label, detail);
    if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The thermals went flat'); }
  }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.phase = 'idle'; this.done = 0;
    this.setHud('');
    this.setBeamVisibility();
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'thermal-soar-duel', text: `Out-soared the rival ${NEED} times - +${PAY.big} dollars` });
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'thermal soar duel' });
      this.game.hud.toast('DUEL WON', `+${PAY.big} dollars - you rode the last column ${NEED} times`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'thermal-soar-duel' });
    }
  }

  // 10 Hz only in a duel: rival burns his air, thermal dies
  private check() {
    if (!this.rivalLeft && this.t >= this.rivalCutAt) {
      this.rivalLeft = true;
      this.game.hud.toast('RIVAL CUT OUT', 'His air is burning - hold for the last column');
    }
    if (this.t >= THERMAL_S) { // held past the dead lift: stall
      this.penalize('SHARED-LIFT STALL!', `Lift dead for ${Math.round(this.t - LAST_TO)}s - minus ${PENALTY_S} seconds`);
      if (this.running) { this.phase = 'reset'; this.t = 0; this.setBeamVisibility(); }
    }
  }

  private placeGliders(d: number) {
    const th = THERMALS[Math.min(this.done, NEED - 1)];
    if (this.phase === 'thermal') {
      this.pAng += d * 0.55; this.rAng += d * 0.5;
      const lift = this.liftAt(this.t);
      if (!this.rivalLeft) {
        this.rY += (lift * 3.1 - 1.0) * 0.92 * d;
        this.rPeak = Math.max(this.rPeak, this.rY);
      } else {
        this.rY -= 2.6 * d; this.rRadius = Math.min(14, this.rRadius + d * 2);
      }
      this.pY += (lift * 3.4 - 1.0) * d;
      this.pPeak = Math.max(this.pPeak, this.pY);
      if (this.pY < this.baseY + 2) this.pY = this.baseY + 2;
      this.playerGlider.position.set(th.x + Math.cos(this.pAng) * this.pRadius, this.pY, th.z + Math.sin(this.pAng) * this.pRadius);
      this.playerGlider.rotation.set(0, -this.pAng + Math.PI / 2, 0.12);
      this.rivalGlider.position.set(th.x + Math.cos(this.rAng) * this.rRadius, this.rY, th.z + Math.sin(this.rAng) * this.rRadius);
      this.rivalGlider.rotation.set(0, -this.rAng + Math.PI / 2, -0.12);
    } else if (this.phase === 'reset') {
      // gliders sink back to the pad, ready for the next column
      const k = Math.min(1, this.t / RESET_S);
      this.pY += (this.baseY + 6 - this.pY) * d * 2;
      this.rY += (this.baseY + 6 - this.rY) * d * 2;
      this.playerGlider.position.set(th.x + Math.cos(this.pAng + k) * this.pRadius, this.pY, th.z + Math.sin(this.pAng + k) * this.pRadius);
      this.rivalGlider.position.set(th.x + Math.cos(this.rAng + k) * this.rRadius, this.rY, th.z + Math.sin(this.rAng + k) * this.rRadius);
    } else {
      // idle: both circle the first thermal so the spot always reads
      this.pAng += d * 0.35; this.rAng -= d * 0.3;
      this.playerGlider.position.set(th.x + Math.cos(this.pAng) * 9, this.baseY + 9 + Math.sin(this.game.time * 0.7) * 0.8, th.z + Math.sin(this.pAng) * 9);
      this.playerGlider.rotation.set(0, -this.pAng + Math.PI / 2, 0.1);
      this.rivalGlider.position.set(th.x + Math.cos(this.rAng) * 11, this.baseY + 7.5 + Math.cos(this.game.time * 0.6) * 0.8, th.z + Math.sin(this.rAng) * 11);
      this.rivalGlider.rotation.set(0, -this.rAng + Math.PI / 2, -0.1);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    if (cdx * cdx + cdz * cdz > NEAR * NEAR) { this.setHud(''); this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    if (p && !this.running && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: 'thermal-soar-duel', x: CX, y: this.groundY + 1, z: CZ, r: 8, priority: 3, vehicleOk: true,
        label: `Soar duel - out-soar the rival ${NEED} times, ${PAY.big} dollars`,
        act: () => this.begin(),
      });
      this.setHud(`THERMAL DUEL ${OPEN_H}:00-${CLOSE_H}:00 - out-soar the rival ${NEED} times`);
    } else if (!this.running) {
      this.setHud('');
    }
    if (!this.running) {
      if (this.phase !== 'idle') { this.phase = 'idle'; this.baseY = this.thermalY[0]; this.setBeamVisibility(); }
      this.placeGliders(d);
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The thermals went flat'); return; }
    if (this.phase === 'thermal') {
      this.t += d;
      this.checkAcc += d;
      if (this.checkAcc >= CHECK_S) { this.checkAcc = 0; this.check(); if (!this.running) return; }
      // cut-out is a tap offer at the pad (phones + desktop), only in a duel
      if (p) {
        (this.game as any).interact?.offer({
          id: 'thermal-soar-cut', x: CX, y: this.groundY + 1, z: CZ, r: 8, priority: 4, vehicleOk: true,
          label: this.t >= LAST_FROM && this.t <= LAST_TO ? 'CUT OUT - last rising column!' : 'Cut out of the lift',
          act: () => this.cutOut(),
        });
      }
      const mins = Math.floor(this.left / 60), secs = Math.floor(this.left % 60);
      const state = this.t >= LAST_FROM && this.t <= LAST_TO ? 'LAST COLUMN - CUT NOW' : this.rivalLeft ? 'RIVAL LEFT - HOLD THE LIFT' : 'HOLD THE LIFT';
      this.setHud(`THERMAL ${this.done + 1}/${NEED} - ${state} - ${mins}:${secs < 10 ? '0' : ''}${secs}`);
      // beam colour: green lift, gold last column
      const want = this.t >= LAST_FROM && this.t <= LAST_TO ? 0xffd23f : this.t > LAST_TO ? 0xff5544 : 0x3cdc5a;
      if (want !== this.lastBeamColor) {
        this.lastBeamColor = want; this.beamColor = want;
        _c.setHex(want);
        this.beams.setColorAt(Math.min(this.done, NEED - 1), _c);
      }
    } else if (this.phase === 'reset') {
      this.t += d;
      this.setHud(`NEXT THERMAL ${Math.max(0, Math.ceil(RESET_S - this.t))}s - thermal ${this.done + 1} of ${NEED}`);
      if (this.t >= RESET_S) this.beginThermal();
    }
    this.placeGliders(d);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      running: this.running, phase: this.phase, done: this.done,
      left: Math.round(this.left), t: Math.round(this.t * 10) / 10,
      playerY: Math.round(this.pY * 10) / 10, rivalY: Math.round(this.rY * 10) / 10,
      rivalLeft: this.rivalLeft, open: this.open(), x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.beams?.dispose();
    this.rings?.dispose();
    this.startRing?.remove();
    if (this.car && typeof (this.game as any).removeVehicle === 'function' && (this.car as any).destroyed !== true) {
      try { this.game.removeVehicle(this.car as any); } catch { /* already gone */ }
    }
    this.car = null;
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).thermalSoarDuel;
  }
}
