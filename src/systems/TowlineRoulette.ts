// clearing: 24
/**
 * S2639 Towline Roulette - the winch pays for every metre it drags.
 * A wreck car on a rope climbs a slope from the winch rig at the low end.
 * The fun is weight that argues back: W hauls in, S pays out, A/D swings the
 * rope sideways. Hauling straight up the slope pulls the wreck up; paying out
 * lets the slope roll it back (slack rope pulls nothing), and a rope swung
 * sideways loses pull. Drag the wreck through 4 markers uphill for PAY.job,
 * or PAY.score if it never slips back more than 6 m. A slip-back over 6 m
 * costs PAY.petty. Entry PAY.petty, 4 minutes, open 08:00-18:00.
 * Ground is flat y 73.6 at (-360, -1990); the slope is a raised ramp the
 * wreck is driven up kinematically, so the drag feels like a winch, not a
 * drive. Phone tier: haul is the hold offer / stick, swing is the stick.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -360, CZ = -1990, GY = 73.6, NEAR = 300;
const OPEN_H = 8, CLOSE_H = 18, DURATION = 240;
const RIG_Z = CZ + 16, START_Z = CZ + 10; // rig at low end, wreck starts 6 m uphill of it
const MARKERS = [8, 16, 24, 32]; // metres along the track from the start
const SLOPE = 0.2; // rise per metre along the track
const TRACK_LEN = 34;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

export class TowlineRoulette implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private markers: InstBatch | null = null;
  private rigRing: InstHandle | null = null;
  private ropeMat = mats.uniqueBasic({ color: 0xffd23f });
  private ropeGeo = new THREE.CylinderGeometry(0.06, 0.06, 1, 6);
  private rope: THREE.Mesh;
  private drum: THREE.Mesh | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };

  private active = false;
  private timeLeft = 0;
  private s = 0; private v = 0; // progress along track (m), speed along track
  private lat = 0; private latV = 0; // rope swing offset (m)
  private peakS = 0;
  private slipped = false; // forfeits the clean score payout
  private hit: boolean[] = [false, false, false, false];
  private taut = true;
  private checkAcc = 0;
  private wreck: Vehicle | null = null;
  private runs = 0; private wins = 0; private slips = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).towlineRoulette = this;
    this.group.name = 'towline-roulette';
    this.dyn.name = 'towline-roulette-dyn';
    this.rope = new THREE.Mesh(this.ropeGeo, this.ropeMat);
    this.rope.castShadow = false;
    this.dyn.add(this.rope);
    this.buildStatic();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dyn);
    this.markers = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4) });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(CX, GY + 0.06 + MARKERS[i] * SLOPE, START_Z - MARKERS[i]);
      this.markers.setMatrixAt(i, _m);
      this.markers.setColorAt(i, _c.setHex(0xffd23f));
    }
    this.rigRing = inst.add('ring', { x: CX, y: GY + 0.06, z: RIG_Z, scale: 3, color: 0xff8c42, owner: this.group });
    this.ensureWreck();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'towline-roulette', name: 'TOWLINE', glyph: 'T', bg: '#b05a1d',
        rows: () => [
          { t: 'Towline Roulette', s: this.active ? `Marker ${this.hit.filter(Boolean).length}/4 - ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00, entry ${PAY.petty}, 4 markers pays ${PAY.job}`, c: '#ffd23f' },
          { t: this.active ? 'Winch live' : 'Start a drag', s: this.active ? 'Hold to haul, stick to swing' : 'Haul the wreck up the slope', act: () => { if (!this.disposed) this.start(); } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down'); });
  }

  busy(): boolean { return this.active; }
  cancel() { this.stop(false, 'Drag called off'); }
  abort() { this.stop(false, 'Drag called off'); }
  start() { this.begin(); }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      progress: Math.round(this.s * 10) / 10, markers: this.hit.filter(Boolean).length,
      timeLeft: this.active ? Math.ceil(this.timeLeft) : 0,
      rope: this.active ? (this.taut ? 'taut' : 'slack') : 'off',
      slip: this.slipped, hoursOpen: this.hoursOpen(),
      wreck: this.wreck ? [Math.round(this.wreck.position.x), Math.round(this.wreck.position.z)] : null,
      runs: this.runs, wins: this.wins, slips: this.slips,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private canSpawn() { return typeof (this.game as any).spawnVehicle === 'function' && ('hatchback' in VEHICLE_SPECS || 'sedan' in VEHICLE_SPECS); }
  private kind() { return 'hatchback' in VEHICLE_SPECS ? 'hatchback' : 'sedan'; }

  private buildParts: THREE.BufferGeometry[] = [];
  private part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
    if (!g) return;
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz);
    g.translate(x, y, z);
    this.buildParts.push(tint(flat(g), hex));
  }
  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Group) {
    const valid = parts.filter((g) => !!g && !!g.getAttribute?.('position'));
    if (!valid.length) return;
    const merged = mergeGeometries(valid, false);
    valid.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private buildStatic() {
    // Slope ramp: a wedge-ish raised deck rising from the start toward -z, built in 4 slabs.
    for (let i = 0; i < 4; i++) {
      const z0 = START_Z - i * 8, y0 = GY + i * 8 * SLOPE;
      const slab = new THREE.BoxGeometry(8, 0.5, 8.4);
      this.part(slab, CX, y0 + 0.25, z0 - 4, i % 2 ? 0x6b6257 : 0x7a7166, -Math.atan(SLOPE));
      for (let k = 0; k < 3; k++) this.part(new THREE.BoxGeometry(0.25, 0.12, 8), CX - 3 + k * 3, y0 + 0.55 + (4 - k) * 0, z0 - 4, 0xffd23f);
    }
    // Winch rig: A-frame posts, crossbeam, drum bed, cable head at the low end.
    for (const sx of [-2.6, 2.6]) {
      this.part(new THREE.BoxGeometry(0.5, 4.2, 0.5), CX + sx, GY + 2.1, RIG_Z, 0x39434e);
      this.part(new THREE.BoxGeometry(0.5, 4.2, 0.5), CX + sx, GY + 2.1, RIG_Z + 2.2, 0x39434e);
      this.part(new THREE.BoxGeometry(0.4, 3.6, 0.4), CX + sx, GY + 1.8, RIG_Z + 1.1, 0x4a5560, 0.3 * (sx < 0 ? 1 : -1), 0, 0);
    }
    this.part(new THREE.BoxGeometry(6.4, 0.5, 0.6), CX, GY + 4.3, RIG_Z + 1.1, 0xb05a1d);
    this.part(new THREE.BoxGeometry(2.2, 0.9, 1.6), CX, GY + 0.45, RIG_Z + 1.1, 0x2e343b);
    this.part(new THREE.BoxGeometry(2.4, 0.25, 0.4), CX, GY + 3.2, RIG_Z + 0.4, 0xffd23f);
    // Ground pad under the rig and side rails along the track (off the driving lanes: this is a plot).
    this.part(new THREE.BoxGeometry(9, 0.12, 6), CX, GY + 0.04, RIG_Z + 1, 0x3a4148);
    for (const sx of [-4.2, 4.2]) this.part(new THREE.BoxGeometry(0.4, 0.7, 34), CX + sx, GY + 0.35, START_Z - 15, 0x8a8f96);
    this.merge(this.buildParts, mats.std({ vertexColors: true, roughness: 0.85 }), this.group);
    // Drum: the one moving part of the rig, spun by the haul input.
    const drumGeo = new THREE.CylinderGeometry(0.55, 0.55, 1.8, 12);
    drumGeo.rotateZ(Math.PI / 2);
    this.geos.push(drumGeo);
    this.drum = new THREE.Mesh(drumGeo, mats.unique({ color: 0xd8dee2, roughness: 0.35, metalness: 0.7 }));
    this.drum.position.set(CX, GY + 1.15, RIG_Z + 1.1);
    this.drum.castShadow = false;
    this.dyn.add(this.drum);
    props.add(this.group, 'gantry', { x: CX, y: GY, z: RIG_Z - 5, rotY: Math.PI, text: 'TOWLINE ROULETTE', color: 0xff8c42 });
    props.add(this.group, 'stall', { x: CX - 8, y: GY, z: RIG_Z + 4, rotY: 0.4, text: 'WINCH BAY', color: 0xb05a1d });
    props.add(this.group, 'lamp', { x: CX + 7, y: GY, z: RIG_Z + 2 });
    props.add(this.group, 'floodlight', { x: CX - 7, y: GY, z: CZ - 20, rotY: Math.PI / 2, color: 0xfff2c0 });
    props.add(this.group, 'crates', { x: CX + 8, y: GY, z: CZ - 16, rotY: 0.3, color: 0x8a5a3a });
  }

  private ensureWreck() {
    if (!this.canSpawn()) return;
    if (!this.wreck || this.wreck.destroyed) {
      try { this.wreck = this.game.spawnVehicle(this.kind(), new THREE.Vector3(CX, GY + 0.9, START_Z), Math.PI, 0x8a4a2a); } catch { this.wreck = null; }
      if (!this.wreck) return;
      this.wreck.input.handbrake = true;
    }
    this.placeWreck(0, 0);
  }

  private placeWreck(s: number, lat: number) {
    const w = this.wreck; if (!w || w.destroyed) return;
    w.input.throttle = 0; w.input.steer = 0; w.input.handbrake = true;
    try {
      w.body.setTranslation({ x: CX + lat, y: GY + s * SLOPE + 0.9, z: START_Z - s }, true);
      _e.set(Math.atan(SLOPE), Math.PI, 0, 'YXZ');
      _q.setFromEuler(_e);
      w.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
      w.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      w.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
  }

  private begin() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('TOWLINE CLOSED', `Winch drags run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.canSpawn()) { this.game.hud.toast('NO WRECK', 'No wreck car is available here'); return; }
    if (!charge(this.game, PAY.petty, 'towline roulette entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    if (!this.wreck || this.wreck.destroyed) this.ensureWreck();
    if (!this.wreck) return;
    this.active = true; this.timeLeft = DURATION;
    this.s = 0; this.v = 0; this.lat = 0; this.latV = 0;
    this.peakS = 0; this.slipped = false; this.taut = true; this.checkAcc = 0;
    this.hit = [false, false, false, false];
    this.placeWreck(0, 0);
    this.updateMarkerColors();
    this.runs++;
    this.game.bus.emit('mission', { kind: 'start', id: 'towline-roulette', text: 'Haul the wreck through 4 markers uphill - W hauls, S pays out, A/D swings' });
    this.game.hud.toast('TOWLINE ROULETTE!', `4 markers pays ${PAY.job} dollars, clean run pays ${PAY.score} - slack slips back`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private stop(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.rope.visible = false;
    if (win) this.wins++;
    if (win) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'towline-roulette' });
      this.game.hud.toast('WRECK HAULED!', why);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'towline-roulette' });
      this.game.hud.toast('DRAG OVER', why);
    }
    this.setHud('');
    this.s = 0; this.v = 0; this.lat = 0; this.latV = 0;
    this.hit = [false, false, false, false];
    this.updateMarkerColors();
    this.placeWreck(0, 0);
  }

  private finish() {
    const clean = !this.slipped;
    const pay = clean ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: clean ? 'towline roulette clean drag' : 'towline roulette drag' });
    this.stop(true, clean ? `All 4 markers, no slip-back - +${pay} dollars` : `All 4 markers - +${pay} dollars`);
  }

  private slipBack() {
    this.slips++;
    this.slipped = true;
    this.peakS = this.s;
    const took = takeUpTo(this.game, PAY.petty, 'towline slip-back');
    this.game.hud.toast('SLIPPED BACK 6 m!', took > 0 ? `-${took} dollars - haul before it rolls` : 'Hold on - haul before it rolls');
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
  }

  private updateMarkerColors() {
    if (!this.markers) return;
    for (let i = 0; i < 4; i++) this.markers.setColorAt(i, _c.setHex(this.hit[i] ? 0x3cdc5a : 0xffd23f));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* optional */ }
  }

  private stepDrag(d: number) {
    const inp = this.game.input;
    const haul = inp.stickY !== 0 ? inp.stickY : inp.axis('KeyS', 'KeyW'); // +1 haul, -1 pay out
    const swing = inp.stickX !== 0 ? inp.stickX : inp.axis('KeyA', 'KeyD');
    // Rope angle: hauling straight pulls hardest; a sideways rope wastes pull.
    const angle = Math.min(1, Math.abs(this.lat) / 3);
    const eff = 1 - angle * 0.55;
    const pull = Math.max(0, haul) * 4.6 * eff;
    const slope = 2.9; // gravity rolling the wreck back down the ramp
    const payPenalty = haul < 0 ? 1.6 : 0; // paying out feeds slack: slope wins
    const accel = pull - slope - payPenalty - this.v * 0.9;
    this.v += accel * d;
    if (this.v > 4) this.v = 4; else if (this.v < -4.5) this.v = -4.5;
    this.s += this.v * d;
    if (this.s <= 0) { this.s = 0; this.v = Math.max(0, this.v); }
    if (this.s >= TRACK_LEN) { this.s = TRACK_LEN; this.v = Math.min(0, this.v); }
    this.latV += (swing * 5 - this.latV * 3 - this.lat * 1.1) * d;
    this.lat += this.latV * d;
    if (this.lat > 3.5) { this.lat = 3.5; this.latV = Math.min(0, this.latV); }
    if (this.lat < -3.5) { this.lat = -3.5; this.latV = Math.max(0, this.latV); }
    if (this.drum) this.drum.rotation.x += haul * d * 5;
    // 10 Hz rope check: taut vs slack, markers, and slip-back of over 6 m.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.taut = haul > 0 && angle < 0.8;
      if (this.s > this.peakS) this.peakS = this.s;
      if (this.peakS - this.s > 6) this.slipBack();
      for (let i = 0; i < 4; i++) {
        if (!this.hit[i] && this.s >= MARKERS[i]) {
          this.hit[i] = true;
          this.updateMarkerColors();
          this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.5);
          if (this.hit.filter(Boolean).length < 4) this.game.hud.toast(`MARKER ${this.hit.filter(Boolean).length}/4`, 'Keep the rope taut - one more haul');
        }
      }
    }
    this.placeWreck(this.s, this.lat);
    this.updateRope();
  }

  private updateRope() {
    const w = this.wreck;
    if (!this.active || !w || w.destroyed) { this.rope.visible = false; return; }
    this.rope.visible = true;
    const hx = CX, hy = GY + 3.2, hz = RIG_Z + 0.4;
    const kx = CX + this.lat, ky = GY + this.s * SLOPE + 1.1, kz = START_Z - this.s + 2.4;
    _dir.set(kx - hx, 0, kz - hz);
    const len = Math.hypot(_dir.x, _dir.z) || 0.001;
    const sag = this.taut ? 0.15 : 0.9;
    this.rope.position.set((hx + kx) / 2, (hy + ky) / 2 - sag * 0.4, (hz + kz) / 2);
    this.rope.scale.set(1, len, 1);
    _q.setFromUnitVectors(_up, _dir.set(_dir.x / len, 0, _dir.z / len));
    this.rope.quaternion.copy(_q);
    const want = this.taut ? 0xffd23f : 0x35e0ff;
    if (this.ropeMat.color.getHex() !== want) this.ropeMat.color.setHex(want);
  }

  private offerStart() {
    const inter = (this.game as any).interact;
    if (!inter || this.game.dead || this.active) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - RIG_Z) ** 2 > 100) return;
    inter.offer({
      id: 'towline-roulette-start', x: CX, y: GY + 1, z: RIG_Z, r: 6, priority: 3,
      label: this.hoursOpen() ? `Run the winch - entry ${PAY.petty} dollars, 4 markers pays ${PAY.job}` : `Towline Roulette ${OPEN_H}:00-${CLOSE_H}:00`,
      act: () => this.begin(),
    });
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    this.dyn.visible = nearCam;
    if (!nearCam && !this.active) { this.setHud(''); return; }
    const p = this.game.player?.position;

    if (!this.active) {
      if (!this.wreck || this.wreck.destroyed) this.ensureWreck();
      else if ((this.wreck.position.x - CX) ** 2 + (this.wreck.position.z - START_Z) ** 2 > 1) this.placeWreck(0, 0);
      if (p && (p.x - CX) ** 2 + (p.z - RIG_Z) ** 2 < 100 && !this.game.dead) {
        this.setHud(this.hoursOpen() ? `TOWLINE ROULETTE - haul the wreck up for ${PAY.job} dollars` : `TOWLINE ROULETTE ${OPEN_H}:00-${CLOSE_H}:00`);
      } else this.setHud('');
      this.offerStart();
      this.updateRope();
      return;
    }
    this.timeLeft -= d;
    if (this.game.dead) { this.stop(false, 'You went down'); return; }
    if (!this.wreck || this.wreck.destroyed) { this.stop(false, 'Wreck vanished'); return; }
    if (p && (p.x - CX) ** 2 + (p.z - RIG_Z) ** 2 > 900) { this.stop(false, 'You left the winch'); return; }
    if (this.timeLeft <= 0) { this.stop(false, 'Out of time - the wreck stays put'); return; }
    if (this.s >= MARKERS[3]) { this.finish(); return; }
    this.stepDrag(d);
    this.blip.x = CX + this.lat; this.blip.z = START_Z - this.s;
    this.game.frameBlips.push(this.blip);
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    this.setHud(`${this.hit.filter(Boolean).length}/4 MARKERS - ${mm}:${ss} - ${this.taut ? 'TAUT, hauling' : 'SLACK, haul in'} - ${this.slipped ? 'slip-back cost you the clean pay' : 'clean so far'}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.wreck && !this.wreck.destroyed && this.game.player.vehicle !== this.wreck) {
      try { this.game.removeVehicle(this.wreck); } catch { /* already gone */ }
    }
    this.wreck = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.ropeGeo.dispose(); this.ropeMat.dispose();
    if (this.drum?.material) (this.drum.material as THREE.Material).dispose();
    this.markers?.dispose();
    this.rigRing?.remove();
    this.hud?.remove();
    delete (this.game as any).towlineRoulette;
  }
}
