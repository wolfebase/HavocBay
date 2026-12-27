/**
 * S3710 - The Skyline balloon: the basket only lifts while the wind turns.
 * The wind is the lift, not the burner: hold 1 s to climb a band while the
 * wind veers (direction shifting and gust speed changing, sampled 10 Hz
 * from game.weather.wind) for PAY.petty; in dead air a band costs a 10 s
 * hold and pays nothing. Six clean (all-veer) bands pay PAY.gig and clear
 * 25 heat. One envelope + basket in one merged mesh, one pilot, one parked
 * car, on the pavement 12 m west of street x = -328 at -340, 340.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -340, CZ = 340;
const BANDS = 6, FLIGHT_S = 180, BAND_H = 9, FAR = 300;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo.toNonIndexed();
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, rx = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(coloured(g, color));
}

export class SkylineBalloon implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private balloon: THREE.Mesh | null = null;
  private burner: THREE.Mesh | null = null;
  private burnerMat: THREE.MeshBasicMaterial | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private pilot: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a2a', size: 9, job: true };
  private disposed = false;
  private active = false;
  private flightT = 0;
  private band = 0;
  private cleanBands = 0;
  private veering = false;
  private veerAcc = 0;
  private hist: { ang: number; spd: number }[] = [];
  private altY = 0; // current basket lift above the pavement
  private bx = CX; private bz = CZ; // smoothed balloon ground position
  private ringColor = 0xffd23f;

  constructor(private game: Game) {
    (game as any).skylineBalloon = this;
    this.group.name = 'skyline-balloon';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'skylineballoon', name: 'BALLOON', glyph: 'B', bg: '#8a3d0b',
      rows: () => [
        { t: 'Skyline balloon', s: this.active ? `Band ${this.band}/${BANDS} - ${this.veering ? 'WIND VEERING' : 'DEAD AIR'}` : 'Open - catch the veer', c: '#ff8a2a' },
        { t: this.active ? 'Climb a band' : 'Start a flight', s: this.active ? (this.veeringLabel()) : `${PAY.petty} dollars`, act: () => { if (this.active) this.climb(); else this.start(); } },
      ],
    });
  }

  private veeringLabel(): string { return this.veering ? 'Hold 1 s on the veer' : 'Dead air: hold 10 s'; }

  private build() {
    // One merged mesh: envelope, latitude bands, basket, rim and ropes.
    const parts: THREE.BufferGeometry[] = [];
    const env = new THREE.SphereGeometry(3.4, 20, 14);
    env.scale(1, 1.18, 1);
    env.translate(0, 8.6, 0);
    parts.push(coloured(env, 0xff6a1f));
    for (const [y, r, col] of [[7.4, 3.28, 0xffe08a], [9.8, 3.34, 0x2a6fd8], [11.9, 2.6, 0xffe08a]] as const) {
      const band = new THREE.SphereGeometry(r, 20, 6, 0, Math.PI * 2, Math.PI * 0.42, Math.PI * 0.16);
      band.scale(1, 1.18, 1);
      band.translate(0, y, 0);
      parts.push(coloured(band, col));
    }
    box(parts, 1.5, 1.15, 1.5, 0, 1.05, 0, 0x7a4a22); // basket
    box(parts, 1.7, 0.18, 1.7, 0, 1.68, 0, 0x3a2a18); // rim
    box(parts, 1.7, 0.18, 1.7, 0, 0.48, 0, 0x3a2a18); // foot
    box(parts, 0.5, 0.4, 0.5, 0, 1.92, 0, 0xffd23f); // burner housing
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const rope = new THREE.BoxGeometry(0.07, 5.6, 0.07);
      rope.rotateX(sz * 0.42); rope.rotateZ(-sx * 0.42);
      rope.translate(sx * 0.55, 4.4, sz * 0.55);
      parts.push(coloured(rope, 0x222222));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.balloon = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.15 }));
      this.balloon.castShadow = false;
      this.balloon.position.set(CX, 0, CZ);
      this.group.add(this.balloon);
    }
    // Burner flame: a small glowing box that flares on a veer.
    this.burnerMat = mats.uniqueBasic({ color: 0xffc233, transparent: true, opacity: 0.35 });
    this.burner = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.55, 0.45), this.burnerMat);
    this.burner.position.set(0, 2.25, 0);
    if (this.balloon) this.balloon.add(this.burner);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    // Dressing, all on the pavement (12 m+ from the x = -328 lanes).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 7, rotY: Math.PI, text: 'BALLOON', color: 0xff8a2a });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 8 });
    props.add(this.group, 'floodlight', { x: CX - 5, z: CZ + 6, rotY: Math.PI / 2 });
    // Pilot ped at the basket.
    this.pilot = new CharacterModel(MODELS.man);
    this.pilot.applyLook(randomLook('worker', false, () => 0.71));
    this.pilot.object.position.set(CX + 1.6, 0, CZ + 1.8);
    this.pilot.object.rotation.y = Math.PI;
    this.pilot.whenReady.then(() => this.pilot?.play('idle', 0)).catch(() => {});
    this.group.add(this.pilot.object);
    // Parked real car in the kerb bay, 6.5 m west of street x = -328.
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-334.5, 0.9, CZ), 0, 0xff6a1f);
    v.input.handbrake = true;
    this.car = v;
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'skyline balloon flight')) this.game.hud.toast('SKYLINE BALLOON', 'Flight started on credit - catch the veer');
    this.active = true; this.flightT = FLIGHT_S; this.band = 0; this.cleanBands = 0;
    this.veering = false; this.veerAcc = 0; this.hist.length = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'skyline-balloon', text: 'Climb on the wind veer' });
    this.game.hud.toast('SKYLINE BALLOON', 'Catch the veer - hold 1 s on a turn of the wind');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'skyline-balloon' });
  }

  private climb() {
    if (!this.active || this.band >= BANDS) return;
    this.band++;
    if (this.veering) {
      this.cleanBands++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'skyline balloon veer band' });
      this.game.hud.toast('WIND VEER', `+${PAY.petty} dollars - band ${this.band} of ${BANDS}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.bx, this.altY + 2, this.bz) });
    } else {
      this.game.hud.toast('DEAD AIR', `Band ${this.band} of ${BANDS} - no pay, no clean flight`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(this.bx, this.altY + 2, this.bz) });
    }
    if (this.band >= BANDS) this.finish(true);
  }

  private finish(reachedTop: boolean) {
    this.active = false;
    const clean = reachedTop && this.cleanBands >= BANDS;
    if (clean) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'clean skyline balloon flight' });
      try { this.game.wanted?.addHeat?.(-25); } catch { /* heat is a bonus */ }
      this.game.hud.toast('CLEAN FLIGHT', `+${PAY.gig} dollars - 25 heat cleared`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'skyline-balloon' });
    } else {
      this.game.hud.toast('FLIGHT OVER', `${this.cleanBands} of ${BANDS} bands on the veer`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'skyline-balloon' });
    }
    this.setHud('');
  }

  private sampleVeer() {
    const w = (this.game as any).weather;
    if (!w || !(w.wind instanceof THREE.Vector3)) { this.veering = false; return; }
    const ang = Math.atan2(w.wind.z, w.wind.x);
    this.hist.push({ ang, spd: w.wind.length() });
    if (this.hist.length > 21) this.hist.shift();
    if (this.hist.length < 15) { this.veering = false; return; }
    const first = this.hist[0], last = this.hist[this.hist.length - 1];
    let dAng = last.ang - first.ang;
    while (dAng > Math.PI) dAng -= Math.PI * 2;
    while (dAng < -Math.PI) dAng += Math.PI * 2;
    this.veering = Math.abs(dAng) > 0.014 && Math.abs(last.spd - first.spd) > 0.3;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dcx = cam.x - CX, dcz = cam.z - CZ;
    if (dcx * dcx + dcz * dcz > FAR * FAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const w = (this.game as any).weather;
    const wx = w?.wind instanceof THREE.Vector3 ? w.wind.x : 1.5;
    const wz = w?.wind instanceof THREE.Vector3 ? w.wind.z : 0.8;
    // Balloon drifts gently over pavement and street, then comes home.
    const targetX = this.active ? CX + Math.max(-3, Math.min(3, wx * 0.3)) : CX;
    const targetZ = this.active ? CZ + Math.max(-2.5, Math.min(2.5, wz * 0.25)) : CZ;
    this.bx += (targetX - this.bx) * Math.min(1, d * 0.6);
    this.bz += (targetZ - this.bz) * Math.min(1, d * 0.6);
    const targetAlt = this.active ? this.band * BAND_H : 0;
    this.altY += (targetAlt - this.altY) * Math.min(1, d * 1.1);
    if (Math.abs(targetAlt - this.altY) < 0.05) this.altY = targetAlt;
    if (this.balloon) {
      this.balloon.position.set(this.bx, this.altY + (this.active ? 0 : Math.sin(this.game.time * 0.7) * 0.15), this.bz);
      this.balloon.rotation.z = Math.sin(this.game.time * 0.9) * 0.02 + wx * 0.006;
      this.balloon.rotation.x = Math.sin(this.game.time * 0.8 + 1) * 0.015;
    }
    if (this.burnerMat) this.burnerMat.opacity = this.active && this.veering ? 0.85 + Math.sin(this.game.time * 22) * 0.25 : 0.3;
    if (this.ring) {
      const col = this.active ? (this.veering ? 0xff8a2a : 0x888888) : 0xffd23f;
      if (col !== this.ringColor) { this.ringColor = col; this.ring.setColor(col); }
      this.ring.setVisible(true);
    }
    if (this.pilot && dcx * dcx + dcz * dcz < 120 * 120) this.pilot.update(d);
    const p = this.game.player.position;
    const nearBase = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.active) {
      if (nearBase) (this.game as any).interact?.offer({
        id: 'skyline-balloon-flight', x: CX, y: 1, z: CZ, r: 5, priority: 5, hold: 1,
        label: `Fly the SKYLINE BALLOON - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
      return;
    }
    // Veer check 10 Hz, only while a flight is live.
    this.veerAcc += d;
    if (this.veerAcc >= 0.1) { this.veerAcc = 0; this.sampleVeer(); }
    this.flightT -= d;
    if (this.flightT <= 0) { this.finish(false); return; }
    this.game.frameBlips.push(this.blip);
    if (nearBase && this.band < BANDS) {
      (this.game as any).interact?.offer({
        id: `skyline-balloon-band-${this.band}`, x: CX, y: 1, z: CZ, r: 6, priority: 6,
        hold: this.veering ? 1 : 10,
        label: this.veering ? `Hold - climb a band on the veer (+${PAY.petty})` : 'Dead air - hold 10 s to climb',
        act: () => this.climb(),
      });
    }
    this.setHud(`SKYLINE BALLOON ${this.band}/${BANDS} bands - ${this.veering ? 'WIND VEERING' : 'DEAD AIR'} - ${Math.ceil(this.flightT)}s left`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, band: this.band, cleanBands: this.cleanBands, veering: this.veering, flightT: Math.ceil(this.flightT), alt: Math.round(this.altY) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring?.remove(); this.ring = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.balloon = null; this.burner = null;
    this.burnerMat?.dispose(); this.burnerMat = null;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).skylineBalloon;
  }
}
