/**
 * S4172 - Neon Sign Storm, rebuilt as the Risk Light (push your luck).
 * The fun is: luck is the light - every sign you keep lit raises the pot
 * and the blackout load together, so you keep the storm and bank before
 * it dies. One dark storm front with a pink STORM sign, one sign gantry
 * and light rail on a merged mesh, one parked real car at the kerb.
 * A PAY.petty offer starts a 150 s storm: tap a lit sign to keep it
 * (pot grows 10, 15, 20, 25, 25, 25 dollars), tap BANK to cash out
 * early. A blackout while loaded clears the pot and drops the signs
 * (heat); 6 kept signs banked pay PAY.job. At rest only the STORM sign
 * and one 3 m ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 176, CZ = 123; // storm front centre, 12 m east of street x = 164
const FACE_X = 175.35; // west face, toward the street
const NEAR = 300;
const ROUND_SECS = 150, NEED = 6, LIT_MIN = 0.6;
const GAINS = [10, 15, 20, 25, 25, 25]; // pot per keep, sums to PAY.job
const TUBE_Z = [122.2, 122.2, 122.2, 125.8, 125.8, 125.8];
const TUBE_Y = [0.9, 2.6, 4.3, 0.9, 2.6, 4.3];
const TUBE_COL = [0xff2a8a, 0x22e6ff, 0xffe9c4, 0x22e6ff, 0xff2a8a, 0xffe9c4];
const TUBE_LEN = 1.5;

function part(hex: number, x: number, y: number, z: number, w: number, h: number, d: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  const cols = new Float32Array(g.attributes.position.count * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < cols.length; i += 3) { cols[i] = c.r; cols[i + 1] = c.g; cols[i + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  g.translate(x, y, z);
  return g;
}

export class NeonSignStorm implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // front, tubes, lamp, dressing, car: run only
  private lampMat = mats.unique({ color: 0x221122, emissive: 0xff2a8a, emissiveIntensity: 1.4, roughness: 0.4 });
  private lampHead: THREE.Mesh | null = null;
  private tubes!: InstBatch;
  private ring!: InstHandle;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff2a8a', size: 10 };
  private targetBlip: Blip = { x: FACE_X, z: CZ, color: '#ffd23f', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private left = 0;
  private elapsed = 0;
  private kept: boolean[] = new Array(NEED).fill(false);
  private lit: number[] = new Array(NEED).fill(0.2);
  private shown: number[] = new Array(NEED).fill(-1);
  private brightest = -1;
  private pot = 0;
  private load = 0; // blackout load 0..100, rises faster with every kept sign
  private tickAcc = 0;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).neonSignStorm = this;
    this.group.name = 'neon-sign-storm';
    this.runGroup.name = 'neon-sign-storm-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    // At rest a visitor sees only this: one STORM sign and one 3 m ring.
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: CZ, rotY: -Math.PI / 2, text: 'STORM', color: 0xff2a8a });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff2a8a, owner: this.group });
    this.buildFront();
    this.buildTubes();
    this.buildDressing();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'neonstorm', name: 'RISK LIGHT', glyph: 'N', bg: '#c2185b',
      rows: () => this.disposed ? [] : [
        { t: 'Storm front', s: this.running ? `${this.keptCount()}/${NEED} kept - pot ${this.pot} dollars - load ${Math.floor(this.load)}%` : `${PAY.petty} dollars, ${ROUND_SECS} s, 6 kept signs pay ${PAY.job}` },
        { t: this.running ? `BANK the pot - ${this.pot} dollars` : 'Start the storm', s: this.running ? 'Bank before the blackout' : 'Keep lit signs, raise the pot', act: () => this.running ? this.bank() : this.startStorm(false) },
      ],
    });
  }

  private keptCount(): number { let n = 0; for (const k of this.kept) if (k) n++; return n; }
  private nextGain(): number { return GAINS[Math.min(this.keptCount(), NEED - 1)]; }

  private buildFront() {
    const dark = 0x23272e, dark2 = 0x17191d, warm = 0xd8c9a8, pink = 0xff2a8a, cyan = 0x22e6ff;
    const parts: THREE.BufferGeometry[] = [
      part(dark2, CX + 0.8, 3.5, CZ, 1.6, 7, 4.4), // storm front back panel
      part(dark, CX + 0.25, 0.4, CZ - 2.1, 0.3, 0.8, 0.3), part(dark, CX + 0.25, 0.4, CZ + 2.1, 0.3, 0.8, 0.3),
      part(dark, CX + 0.25, 3.5, CZ - 2.1, 0.3, 7, 0.3), part(dark, CX + 0.25, 3.5, CZ + 2.1, 0.3, 7, 0.3),
      part(dark, CX + 0.25, 6.9, CZ, 0.4, 0.3, 4.6), // gantry crown beam
      part(dark, CX + 0.25, 0.15, CZ, 0.4, 0.3, 4.6), // gantry foot beam
      part(pink, CX + 0.12, 6.55, CZ - 2.28, 0.08, 0.12, 4.56), part(cyan, CX + 0.12, 6.55, CZ + 2.28, 0.08, 0.12, 4.56), // light rail
      part(warm, CX + 0.1, 1.45, CZ - 2.28, 0.08, 0.1, 4.56), part(warm, CX + 0.1, 1.45, CZ + 2.28, 0.08, 0.1, 4.56),
      part(dark, CX - 1.1, 3.15, CZ, 2.6, 0.14, 6.6), // awning slab over the parked car
      part(pink, CX - 2.32, 3.08, CZ, 0.1, 0.12, 6.6), // awning edge trim
      part(dark, CX - 2.2, 1.6, CZ - 3.1, 0.12, 3, 0.12), part(dark, CX - 2.2, 1.6, CZ + 3.1, 0.12, 3, 0.12),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; this.runGroup.add(mesh);
    }
    // Storm lamp: one unique emissive material, pulses on the crown.
    const headGeo = new THREE.BoxGeometry(0.34, 0.34, 2.6).toNonIndexed();
    this.myGeos.push(headGeo);
    this.lampHead = new THREE.Mesh(headGeo, this.lampMat);
    this.lampHead.position.set(CX + 0.4, 7.25, CZ);
    this.lampHead.castShadow = false;
    this.runGroup.add(this.lampHead);
  }

  private buildTubes() {
    this.tubes = inst.batch('pole', NEED, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.09, 1, 0.09) });
    for (let i = 0; i < NEED; i++) {
      this._m.compose(this._v.set(FACE_X, TUBE_Y[i], TUBE_Z[i]), this._q.identity(), this._s.set(1, TUBE_LEN, 1));
      this.tubes.setMatrixAt(i, this._m);
      this.tubes.setColorAt(i, this._c.setHex(TUBE_COL[i]).multiplyScalar(0.25));
    }
  }

  private buildDressing() {
    props.add(this.runGroup, 'lamp', { x: CX + 1.5, z: CZ - 3.5, color: 0xffd23f });
    props.add(this.runGroup, 'floodlight', { x: CX + 1.5, z: CZ + 3.5, rotY: -Math.PI / 2, color: 0x9fe8ff });
    props.add(this.runGroup, 'cones', { x: CX + 2.4, z: CZ + 6.4, rotY: Math.PI / 2, color: 0xff6a2a });
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    const v = this.game.spawnVehicle(kind, new THREE.Vector3(174.2, 0.9, CZ - 2.5), Math.PI / 2, 0xff2a8a);
    v.input.handbrake = true;
    this.car = v;
  }

  private despawnCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private audio(path: string, volume = 0.5) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat?.(h); } catch { /* heat optional */ }
  }

  busy() { return this.running; }
  /** On-air test entry: start without a charge. */
  start() { this.startStorm(true); }
  stop() { if (this.running) this.endRun(false, false); }

  private startStorm(force: boolean) {
    if (this.running || this.disposed) return;
    if (!force && !charge(this.game, PAY.petty, 'neon sign storm')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return;
    }
    this.running = true; this.runGroup.visible = true; this.spawnCar();
    this.left = ROUND_SECS; this.elapsed = 0; this.pot = 0; this.load = 0; this.brightest = -1;
    this.kept.fill(false); this.lit.fill(0.2); this.shown.fill(-1);
    this.lampMat.emissive.setHex(0xff2a8a);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-sign-storm', text: 'Risk Light - keep signs lit, bank before the blackout' });
    this.game.hud.toast('RISK LIGHT!', `Keep lit signs in ${ROUND_SECS} s - 6 kept pay ${PAY.job} dollars`);
    this.audio('/assets/audio/kenney-digital-audio/powerUp1.ogg', 0.5);
    this.refreshTubes(true);
  }

  private refreshTubes(force = false) {
    const t = this.game.time;
    const wave = this.running ? (this.elapsed * 0.55) % NEED : (t * 0.3) % NEED;
    let best = -1, bestB = LIT_MIN;
    for (let i = 0; i < NEED; i++) {
      let b: number;
      if (this.kept[i]) b = 1;
      else if (this.running) {
        let d = Math.abs(i - wave); d = Math.min(d, NEED - d);
        const flick = 0.75 + 0.25 * Math.sin(t * 13 + i * 2.3) * Math.sin(t * 6.7 + i);
        b = Math.max(0, Math.min(1, Math.exp(-d * d * 1.1) * flick + 0.08));
      } else {
        b = 0.3 + 0.2 * Math.sin(t * 1.8 + i * 1.3) + 0.1 * Math.sin(t * 11 + i * 3);
        b = Math.max(0.05, Math.min(0.45, b));
      }
      this.lit[i] = b;
      if (this.running && !this.kept[i] && b > bestB) { bestB = b; best = i; }
      const shown = this.kept[i] ? 1 : Math.round(b * 20) / 20;
      if (!force && Math.abs(shown - this.shown[i]) < 0.05) continue;
      this.shown[i] = shown;
      this.tubes.setColorAt(i, this._c.setHex(this.kept[i] ? 0x2aff88 : TUBE_COL[i]).multiplyScalar(this.kept[i] ? 1 : 0.12 + 0.88 * b));
    }
    if (this.running && best !== this.brightest) {
      this.brightest = best;
      if (best >= 0) this.ring.set(FACE_X - 0.3, 0.06, TUBE_Z[best], 2.2); else this.ring.set(FACE_X, 0.06, CZ, 3);
      this.ring.setColor(best >= 0 ? 0xffd23f : 0xff2a8a);
    }
    if (!this.running) { this.ring.set(CX, 0.06, CZ, 3); this.ring.setColor(0xff2a8a); }
  }

  private keepSign(i: number) {
    if (!this.running || this.disposed || this.kept[i]) return;
    if (this.lit[i] >= LIT_MIN) {
      const gain = this.nextGain();
      this.kept[i] = true;
      this.pot += gain;
      this.game.hud.toast(`SIGN KEPT ${this.keptCount()}/${NEED}`, `+${this.pot} dollars pot - load ${Math.floor(this.load)}% and climbing`);
      this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
      this.refreshTubes(true);
      if (this.keptCount() >= NEED) this.game.hud.toast('ALL SIX LIT!', `Bank now for ${PAY.job} dollars before the blackout`);
    } else {
      this.addHeat(15); // a dropped sign lands on the lane and draws heat
      this.game.hud.toast('SIGN DROPPED!', 'That sign was dark - dropped on the lane, heat up');
      this.audio('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
    }
  }

  private bank() {
    if (!this.running || this.disposed || this.pot <= 0) return;
    const pay = Math.min(this.pot, PAY.job);
    this.endRun(true, false);
    this.game.bus.emit('cash', { amount: pay, reason: `risk light - ${this.keptCount()} signs banked` });
    this.game.hud.toast('POT BANKED!', `+${pay} dollars - ${this.keptCount()}/${NEED} signs kept`);
    this.audio('/assets/audio/kenney-digital-audio/powerUp1.ogg', 0.6);
  }

  private endRun(paid: boolean, blackout: boolean) {
    if (!this.running) return;
    const kept = this.keptCount(), lost = this.pot;
    this.running = false; this.brightest = -1; this.pot = 0; this.load = 0;
    this.runGroup.visible = false; this.despawnCar();
    this.game.bus.emit('mission', { kind: paid ? 'pass' : 'fail', id: 'neon-sign-storm' });
    if (blackout && kept > 0) {
      this.addHeat(Math.min(100, 20 * kept)); // dropped signs on the lane
      this.game.hud.toast('BLACKOUT!', `${lost} dollars pot cleared - ${kept} signs dropped, heat up`);
    } else if (!paid) {
      this.game.hud.toast('STORM DIED', `${kept}/${NEED} signs kept - pot gone`);
    }
    this.setHud('');
    this.refreshTubes(true);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDistSq = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camDistSq <= NEAR * NEAR;
    if (camDistSq > NEAR * NEAR) { this.setHud(''); return; }
    if (this.lampHead && this.running) {
      this.lampHead.rotation.y += dt * 2.2;
      this.lampMat.emissiveIntensity = 1.3 + 0.8 * Math.sin(this.game.time * 5);
      this.lampMat.emissive.setHex(this.load > 70 ? 0xff3344 : 0xff2a8a);
    }
    const p = this.game.player.position;
    const playerNear = Math.hypot(p.x - CX, p.z - CZ);
    if (!this.running) {
      this.runGroup.visible = false;
      if (playerNear < 16) this.game.frameBlips.push(this.blip);
      this.setHud(playerNear < 9 ? `Risk Light - ${PAY.petty} dollars, 6 kept signs pay ${PAY.job}` : '');
      if (!this.game.player.vehicle && !this.game.dead && playerNear < 6) {
        (this.game as any).interact?.offer({
          id: 'neon-sign-storm-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start Risk Light - ${PAY.petty} dollars, 6 kept signs pay ${PAY.job}`,
          act: () => this.startStorm(false),
        });
      }
      return;
    }
    this.elapsed += dt; this.left -= dt;
    this.load += dt * (0.55 + 0.85 * this.keptCount()); // every kept sign feeds the blackout
    if (this.left <= 0 || this.load >= 100) { this.endRun(false, true); return; }
    if (this.game.dead) { this.endRun(false, false); return; }
    this.tickAcc += dt;
    if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.refreshTubes(); }
    if (this.brightest >= 0) { this.targetBlip.x = FACE_X; this.targetBlip.z = TUBE_Z[this.brightest]; this.game.frameBlips.push(this.targetBlip); }
    this.setHud(`RISK LIGHT ${this.keptCount()}/${NEED} POT ${this.pot} ${Math.ceil(this.left)}s LOAD ${Math.floor(this.load)}%`);
    if (this.game.player.vehicle || this.game.dead) return;
    if (this.pot > 0 && playerNear < 6) {
      (this.game as any).interact?.offer({
        id: 'neon-sign-storm-bank', x: CX, y: 1, z: CZ, r: 6, priority: 6,
        label: `BANK the pot - ${this.pot} dollars (${this.keptCount()}/${NEED} kept)`,
        act: () => this.bank(),
      });
    }
    for (let i = 0; i < NEED; i++) {
      if (this.kept[i] || Math.hypot(p.x - (FACE_X - 0.3), p.z - TUBE_Z[i]) > 2.6) continue;
      (this.game as any).interact?.offer({
        id: `neon-sign-storm-sign-${i}`, x: FACE_X, y: 1.2, z: TUBE_Z[i], r: 2.6, priority: i === this.brightest ? 5 : 3, hold: 0.6,
        label: this.lit[i] >= LIT_MIN ? `Keep sign ${i + 1} - lit, pot +${this.nextGain()} dollars` : `Keep sign ${i + 1} - dark, risk a drop`,
        act: () => this.keepSign(i),
      });
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      kept: this.keptCount(), need: NEED, pot: this.pot, load: Math.floor(this.load),
      left: this.running ? Math.ceil(this.left) : 0, brightest: this.brightest, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.running) { this.running = false; this.brightest = -1; this.pot = 0; this.load = 0; }
    this.setHud(''); this.hud?.remove(); this.hud = null;
    this.runGroup.visible = false; this.despawnCar();
    this.tubes?.dispose();
    this.ring?.remove();
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).neonSignStorm;
  }
}
