import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -700, CZ = 1900; // beach seaward of the Fortuna Coast Road (centreline z = 1886)
const GY = 4.9;
const NEAR = 300;
const NEED = 6;
const RUN_TIME = 180;
const CORAL = 0xff6b5e, TURQ = 0x2fd8c8, SAND = 0xe8c99a, FOAM = 0xffffff, DARK = 0x4a3826;
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function part(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  const n = g.attributes.position.count, arr = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  parts.push(g);
}

export class CoastRoadWaveWall implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private foamRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lampMat = mats.unique({ color: 0x2a1f0a, emissive: TURQ, emissiveIntensity: 1.2, roughness: 0.4 });
  private wave: THREE.Mesh | null = null;
  private guard: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ + 4, color: '#2fd8c8', size: 8 };
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private live = false;
  private left = 0;
  private clean = 0;
  private checkAcc = 0;
  private foam = false; // true only while the foam line runs along the break
  private phaseT = 2; // seconds left in the current run / break phase while live
  private foamOff = 0; // metres from CZ+24: running advances shoreward (-z), breaking retreats
  private lastRingZ = 0;
  private rideT = -1;
  private rideFromX = 0;
  private rideFromZ = 0;
  private rideToX = 0;
  private rain = false;
  private pulse = 0;

  constructor(private game: Game) {
    (game as any).coastRoadWaveWall = this;
    this.group.name = 'coast-road-wave-wall';
    game.gfx.scene.add(this.group);
    this.buildWave();
    this.buildFoamLamp();
    this.buildGuard();
    this.buildCar();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ + 4, scale: 3, color: TURQ, owner: this.group });
    this.foamRing = inst.add('ring', { x: CX, y: GY + 0.15, z: CZ + 24, scale: 6, color: FOAM, owner: this.group, visible: false });
    props.add(this.group, 'neon', { x: CX, y: GY + 4.4, z: CZ + 2, rotY: Math.PI, text: 'WAVE', color: TURQ });
    props.add(this.group, 'lamp', { x: CX - 14, z: CZ + 4, color: 0xffd9a0 });
    props.add(this.group, 'floodlight', { x: CX + 14, z: CZ + 4, color: 0x9ff3ff });
    props.add(this.group, 'cones', { x: CX - 8, z: CZ + 8, color: CORAL });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9ff3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, true); });
  }

  private buildWave() {
    // One merged mesh: the wave front (turquoise crest wall, arcing along the break)
    // and its foam rail (white crest + foam band at the base). The wall only reads
    // while the foam rail is lit by the foam line running, so the mesh slides
    // shoreward while foam runs and retreats while it breaks.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 13; i++) {
      const x = CX - 24 + i * 4;
      const arc = Math.cos((x - CX) / 24 * Math.PI * 0.5) * 2.2; // crest bows seaward at the ends
      const h = 1.7 + Math.sin(i * 1.7) * 0.35 + (i % 3 === 0 ? 0.4 : 0);
      part(parts, 3.7, h, 1.3, x, GY - 0.5 + h / 2, CZ + 24 - arc, TURQ);
      part(parts, 3.7, 0.28, 0.9, x, GY - 0.5 + h + 0.12, CZ + 24 - arc + 0.45, FOAM); // foam rail on the crest
      part(parts, 3.7, 0.22, 2.6, x, GY - 0.55, CZ + 24 - arc - 1.2, 0xbfefff); // foam band at the base
      if (i % 2 === 0) part(parts, 3.7, 0.5, 0.5, x, GY - 0.25, CZ + 24 - arc - 2.1, SAND); // wet sand lip
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.wave = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55 }));
    this.wave.castShadow = false; this.wave.receiveShadow = true;
    this.group.add(this.wave);
  }

  private buildFoamLamp() {
    // One pole, one unique emissive bulb: turquoise while the foam line runs, coral and dim when broken.
    const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 4.2, 10);
    poleGeo.translate(CX + 9, GY + 2.1, CZ + 10);
    this.myGeos.push(poleGeo);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: DARK, roughness: 0.6, metalness: 0.4 }));
    pole.castShadow = false;
    this.group.add(pole);
    const bulbGeo = new THREE.SphereGeometry(0.34, 14, 10);
    this.myGeos.push(bulbGeo);
    const bulb = new THREE.Mesh(bulbGeo, this.lampMat);
    bulb.position.set(CX + 9, GY + 4.4, CZ + 10);
    this.group.add(bulb);
  }

  private buildGuard() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('beach', false, () => 0.47));
    m.object.position.set(CX + 6, GY, CZ + 8);
    m.object.rotation.y = 0; // facing +z, seaward, watching the break
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private buildCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 12, GY + 0.9, CZ + 4), Math.PI / 2, CORAL);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  start() {
    if (this.live || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'coast road wave wall')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.live = true; this.left = RUN_TIME; this.clean = 0; this.checkAcc = 0;
    this.phaseT = 2; this.foam = false; this.foamOff = 0; this.rideT = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'coast-road-wave-wall', text: `Ride the foam line ${NEED} times clean - ${RUN_TIME}s` });
    this.game.hud.toast('WAVE WALL LIVE!', `Foam line only - ${NEED} clean rides pays ${PAY.gig} dollars`);
  }

  busy(): boolean { return this.live; }

  stop(ok = false, silent = false) {
    if (!this.live) return;
    this.live = false; this.rideT = -1; this.checkAcc = 0;
    this.foamRing?.setVisible(false);
    this.setHud('');
    if (silent) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'coast-road-wave-wall' });
  }

  private bank(pay: number, title: string) {
    this.game.bus.emit('cash', { amount: pay, reason: 'coast road wave wall' });
    this.game.hud.toast(title, `+${pay} dollars - ${this.clean}/${NEED} clean rides`);
    this.stop(true);
  }

  private expire() {
    if (this.clean >= 3) this.bank(PAY.job, 'WALL BANKED!');
    else if (this.clean > 0) this.bank(this.clean * 10, 'PARTIAL WALL');
    else { this.game.hud.toast('TIME UP!', 'No clean foam-line rides - ride the line, not the swell'); this.stop(false); }
  }

  private ride() {
    if (!this.live || this.rideT >= 0 || this.disposed || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    const foamZ = CZ + 24 + this.foamOff;
    const onLine = this.foam && Math.abs(p.z - foamZ) < 5 && Math.abs(p.x - CX) < 26;
    if (onLine) {
      this.clean++;
      this.rideT = 1.2; this.rideFromX = p.x; this.rideFromZ = foamZ;
      this.rideToX = this.rideFromX < CX ? this.rideFromX + 16 : this.rideFromX - 16;
      this.rideToX = Math.max(CX - 22, Math.min(CX + 22, this.rideToX));
      this.pulse = 1;
      this.game.hud.toast('CLEAN RIDE!', `${this.clean}/${NEED} - on the foam line`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/splash_001.ogg', { volume: 0.7, position: _v.set(CX, GY, foamZ) });
      this.game.bus.emit('mission', { kind: 'objective', id: 'coast-road-wave-wall', text: `${this.clean}/${NEED} clean foam-line rides` });
      if (this.clean >= NEED) { this.bank(PAY.gig, 'SIX CLEAN RIDES - BANKED!'); return; }
    } else {
      this.left = Math.max(0, this.left - 10);
      this.game.wanted.addHeat(25);
      this.game.hud.toast(this.foam ? 'OFF THE LINE!' : 'BROKEN LINE!', `Costs 10 seconds, +25 heat (${Math.ceil(this.left)}s left)`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(CX, GY, CZ + 24) });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private checkFoam() {
    // 10 Hz only while live. Foam runs for a window, then breaks; wind/rain read for the lamp mood.
    const w = (this.game as any).weather as { raining?: boolean } | undefined;
    this.rain = w?.raining === true;
    this.phaseT -= 0.1;
    if (this.phaseT <= 0) {
      this.foam = !this.foam;
      this.phaseT = this.foam ? 12 : 8; // 12 s running, 8 s broken
    }
    this.foamOff += (this.foam ? -0.08 : 0.12); // running advances shoreward, broken retreats
    this.foamOff = Math.max(-6, Math.min(6, this.foamOff));
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);

    // Wave front slides with the foam line; idle bob uses the clock only, never allocates.
    const idleBob = Math.sin(this.game.time * 0.4) * 1.2;
    if (this.wave) {
      this.wave.position.z = this.live ? this.foamOff : idleBob;
      this.wave.position.y = Math.sin(this.game.time * 1.1) * 0.06;
    }
    this.pulse = Math.max(0, this.pulse - d * 1.6);
    this.lampMat.emissive.setHex(this.foam ? TURQ : CORAL);
    this.lampMat.emissiveIntensity = (this.foam ? 2.1 : 0.7) + this.pulse * 2.2 + Math.sin(this.game.time * 3) * 0.2;

    if (this.live) {
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkFoam(); }
      this.left -= d;
      const foamZ = CZ + 24 + this.foamOff;
      if (this.foamRing) {
        if (this.foam) {
          if (Math.abs(foamZ - this.lastRingZ) > 0.05) { this.foamRing.set(CX, GY + 0.15, foamZ, 6); this.lastRingZ = foamZ; }
          this.foamRing.setVisible(true);
        } else this.foamRing.setVisible(false);
      }
      if (this.rideT >= 0) {
        this.rideT -= d;
        const k = Math.min(1, 1 - Math.max(0, this.rideT) / 1.2);
        this.game.player.position.set(this.rideFromX + (this.rideToX - this.rideFromX) * k, GY + 0.2, this.rideFromZ);
        if (this.rideT < 0) this.game.player.position.set(this.rideToX, GY, this.rideFromZ);
      }
      if (this.left <= 0) this.expire();
      else this.setHud(`WAVE WALL ${this.clean}/${NEED} - ${Math.ceil(this.left)}s - ${this.foam ? 'foam running: ride!' : 'foam broken: wait'}`);
    } else {
      this.setHud('');
      this.foam = Math.sin(this.game.time * 0.25) > 0;
    }

    if (this.guard && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.guard.update(d);
    this.game.frameBlips.push(this.blip);

    if (this.game.dead) return;
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function' || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (!this.live) {
      if ((p.x - CX) ** 2 + (p.z - (CZ + 4)) ** 2 < 49) {
        interact.offer({ id: 'wave-wall-join', x: CX, y: GY + 1, z: CZ + 4, r: 7, priority: 3, label: `Start wave wall - ${PAY.petty} dollars` , act: () => this.start() });
      }
      return;
    }
    if (this.rideT >= 0) return;
    const foamZ = CZ + 24 + this.foamOff;
    if ((p.x - CX) ** 2 + (p.z - foamZ) ** 2 < 64) {
      interact.offer({ id: 'wave-wall-ride', x: CX, y: GY + 1, z: foamZ, r: 8, priority: 4, label: this.foam ? `Ride the foam line (${this.clean}/${NEED})` : 'Ride - foam broken, costs 10s', act: () => this.ride() });
    } else if ((p.x - CX) ** 2 + (p.z - (CZ + 4)) ** 2 < 81) {
      interact.offer({ id: 'wave-wall-ride-beach', x: CX, y: GY + 1, z: CZ + 4, r: 9, priority: 3, label: 'Ride - get on the foam line first', act: () => this.ride() });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, foam: this.foam, clean: this.clean, left: Math.max(0, Math.round(this.left)), foamOff: this.foamOff, rain: this.rain, riding: this.rideT >= 0 };
  }

  dispose() {
    this.disposed = true;
    this.stop(false, true);
    this.hud?.remove(); this.hud = null;
    this.ring?.remove(); this.ring = null;
    this.foamRing?.remove(); this.foamRing = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    delete (this.game as any).coastRoadWaveWall;
  }
}
