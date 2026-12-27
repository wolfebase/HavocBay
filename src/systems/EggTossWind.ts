import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { keyHintCap } from '../ui/KeyHint';

const CX = -560, CZ = -575;
const NEAR = 300;
const PITCH_X = CX - 6, CATCH_X = CX + 6;
const PITCH_Z = [CZ - 6, CZ + 6];
const RANGE = 12;
const RUN_SECS = 150;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1.25, 1);
const _e = new THREE.Euler();

interface Egg { on: boolean; x: number; y: number; z: number; vx: number; vy: number; vz: number; spin: number; leadErr: number }

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class EggTossWind implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private ringPitch: InstHandle[] = [];
  private entryRing: InstHandle;
  private aimRing: InstHandle;
  private windArrow: InstHandle;
  private eggs: Egg[] = [];
  private eggBatch: InstBatch;
  private catchers: CharacterModel[] = [];
  private flagMat = mats.unique({ color: 0xffd23f, roughness: 0.7, side: THREE.DoubleSide });
  private lampMat = mats.unique({ color: 0x554422, emissive: 0xffd98a, emissiveIntensity: 1 });
  private splatMat = mats.uniqueBasic({ color: 0xfff3b0, transparent: true, opacity: 0.85, depthWrite: false });
  private flag: THREE.Mesh;
  private flagBase: Float32Array;
  private lampHead: THREE.Mesh;
  private splat: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private running = false;
  private timeLeft = 0;
  private catches = 0;
  private laughs = 0;
  private bonus6 = false;
  private aim = 0;
  private wind = 0;
  private windX = 0;
  private windZ = 0;
  private splatT = 0;
  private car: Vehicle | null = null;
  private eggGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).eggTossWind = this;
    this.group.name = 'egg-toss-wind';
    this.game.gfx.scene.add(this.group);
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.build();
    const flagGeo = new THREE.PlaneGeometry(2.2, 1.1, 6, 2);
    flagGeo.translate(1.1, 0, 0);
    const pos = flagGeo.attributes.position as THREE.BufferAttribute;
    this.flagBase = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) this.flagBase[i] = pos.getX(i);
    this.flag = new THREE.Mesh(flagGeo, this.flagMat);
    this.flag.position.set(CX - 2, 5.6, CZ - 12);
    this.flag.castShadow = false;
    this.group.add(this.flag);
    this.eggGeos.push(flagGeo);
    this.lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.28, 0.5), this.lampMat);
    this.lampHead.position.set(PITCH_X - 1.6, 3.9, CZ);
    this.group.add(this.lampHead);
    this.eggGeos.push(this.lampHead.geometry);
    this.splat = new THREE.Mesh(new THREE.CircleGeometry(0.55, 20).rotateX(-Math.PI / 2), this.splatMat);
    this.splat.position.y = 0.06; this.splat.visible = false;
    this.group.add(this.splat);
    this.eggGeos.push(this.splat.geometry);
    for (let i = 0; i < 2; i++) this.ringPitch.push(inst.add('ring', { x: PITCH_X, y: 0.06, z: PITCH_Z[i], scale: 1.2, color: 0xffd23f, owner: this.group }));
    this.entryRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    this.aimRing = inst.add('ring', { x: CATCH_X, y: 0.06, z: CZ, scale: 1.0, color: 0x7CFC00, owner: this.group });
    this.windArrow = inst.add('arrow', { x: CX - 2, y: 1.4, z: CZ - 12, scale: 1, color: 0xff8c42, owner: this.group });
    this.eggBatch = inst.batch('sphere', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.16, 0.2, 0.16) });
    for (let i = 0; i < 8; i++) this.eggs.push({ on: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, spin: 0, leadErr: 0 });
    this.makeCatchers();
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private spawnCar() {
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 10, 0.9, CZ - 9), Math.PI / 2, 0xff8c42);
    if (v) { v.input.handbrake = true; this.car = v; }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const apron = tint(new THREE.CircleGeometry(13, 28).rotateX(-Math.PI / 2), 0xc2b18a);
    apron.translate(CX, 0.02, CZ); parts.push(apron);
    const lane = tint(new THREE.BoxGeometry(0.35, 0.04, 14), 0xf5f0dc);
    lane.translate(PITCH_X, 0.04, CZ); parts.push(lane);
    const lane2 = tint(new THREE.BoxGeometry(0.35, 0.04, 14), 0xf5f0dc);
    lane2.translate(CATCH_X, 0.04, CZ); parts.push(lane2);
    for (const pz of PITCH_Z) {
      const disc = tint(new THREE.CircleGeometry(1.1, 20).rotateX(-Math.PI / 2), 0xf5f0dc);
      disc.translate(PITCH_X, 0.045, pz); parts.push(disc);
    }
    // weathered catcher screen: panel facing -x, posts, top bar, faded stripe
    const panel = tint(new THREE.BoxGeometry(0.18, 3.1, 9), 0x9a7a54);
    panel.translate(CATCH_X + 2.6, 1.55, CZ); parts.push(panel);
    const stripe = tint(new THREE.BoxGeometry(0.22, 0.7, 9), 0xff8c42);
    stripe.translate(CATCH_X + 2.6, 2.5, CZ); parts.push(stripe);
    const trim = tint(new THREE.BoxGeometry(0.24, 0.18, 9.4), 0x6b4326);
    trim.translate(CATCH_X + 2.6, 3.2, CZ); parts.push(trim);
    for (const dz of [-4.2, 4.2]) {
      const post = tint(new THREE.BoxGeometry(0.22, 3.2, 0.22), 0x6b4326);
      post.translate(CATCH_X + 2.6, 1.6, CZ + dz); parts.push(post);
    }
    // egg rack
    const rack = tint(new THREE.BoxGeometry(1.6, 0.35, 0.5), 0x8a5a3a);
    rack.translate(CX - 8.5, 0.55, CZ - 2); parts.push(rack);
    for (const dx of [-0.7, 0.7]) {
      const leg = tint(new THREE.BoxGeometry(0.12, 0.5, 0.12), 0x6b4326);
      leg.translate(CX - 8.5 + dx, 0.25, CZ - 2); parts.push(leg);
    }
    // tall flag pole
    const pole = tint(new THREE.CylinderGeometry(0.09, 0.13, 6.5, 8), 0x777777);
    pole.translate(CX - 2, 3.25, CZ - 12); parts.push(pole);
    // pitch lamp pole
    const lampPole = tint(new THREE.CylinderGeometry(0.07, 0.1, 3.9, 8), 0x555555);
    lampPole.translate(PITCH_X - 1.6, 1.95, CZ); parts.push(lampPole);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.receiveShadow = true; mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
      this.eggGeos.push(geo);
    }
    // 6 PropKit props: two canvas pitch stands, EGG sign, lamp, crates, floodlight
    props.add(this.group, 'stall', { x: PITCH_X - 2.5, z: CZ - 6, rotY: Math.PI / 2, text: 'PITCH\nONE', color: 0x2f8f5b });
    props.add(this.group, 'stall', { x: PITCH_X - 2.5, z: CZ + 6, rotY: Math.PI / 2, text: 'PITCH\nTWO', color: 0x2f8f5b });
    props.add(this.group, 'sign', { x: CX + 10, z: CZ + 5, rotY: -Math.PI / 2, text: 'EGG', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 11, z: CZ - 17 });
    props.add(this.group, 'crates', { x: CX - 10, z: CZ + 10, rotY: 0.2 });
    props.add(this.group, 'floodlight', { x: CX - 10, z: CZ - 15, rotY: 0.5 });
  }

  private makeCatchers() {
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS[i ? 'woman' : 'man']);
      m.applyLook(randomLook(i ? 'beach' : 'casual', i === 1, () => 0.25 + i * 0.13));
      m.object.position.set(CATCH_X, 0, CZ + (i ? -4 : 4));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.catchers.push(m);
    }
  }

  private start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'egg toss entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true; this.timeLeft = RUN_SECS;
    this.catches = 0; this.laughs = 0; this.bonus6 = false;
    this.aim = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'egg-toss-wind', text: 'Egg Toss Wind' });
    this.game.hud.toast('EGG TOSS', `${keyHintCap()} A/D or stick to aim, hold to throw`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() { if (this.running) this.end(false); }

  private end(ok: boolean) {
    this.running = false;
    for (const e of this.eggs) e.on = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'egg-toss-wind' });
    this.setHud('');
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: { x: CX, y: 1, z: CZ } });
  }

  private nearSpot(): number {
    const p = this.game.player.position;
    if (Math.abs(p.x - PITCH_X) > 3.2) return -1;
    for (let i = 0; i < 2; i++) if (Math.abs(p.z - PITCH_Z[i]) < 3.2) return i;
    return -1;
  }

  private throwEgg(spot: number) {
    const e = this.eggs.find((x) => !x.on);
    if (!e) return;
    const prog = (this.game as any).interact?.current?.()?.progress;
    const chargeV = typeof prog === 'number' ? Math.max(0.35, prog) : 1;
    const power = 0.35 + chargeV * 0.65;
    const vx = 12.5 + power * 3.5;
    const vz0 = this.aim * 0.5 + (chargeV - 0.5) * 0.8;
    const flight = RANGE / vx;
    // Wind Lead: aim into the wind by the drift the egg will gain in flight.
    const drift = 0.5 * this.wind * flight * flight + vz0 * flight;
    let targetZ = PITCH_Z[spot] + this.aim, best = 1e9;
    for (const c of this.catchers) {
      const d = Math.abs(c.object.position.z - (PITCH_Z[spot] + this.aim));
      if (d < best) { best = d; targetZ = c.object.position.z; }
    }
    const idealAim = targetZ - PITCH_Z[spot] - drift;
    e.leadErr = this.aim - idealAim;
    e.on = true;
    e.x = PITCH_X; e.y = 1.6; e.z = PITCH_Z[spot] + this.aim;
    e.vx = vx; e.vz = vz0; e.vy = 5.2 + chargeV * 4.2;
    e.spin = 6 + chargeV * 8;
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.4);
  }

  private resolve(e: Egg) {
    e.on = false;
    this.splat.position.set(e.x, 0.06, e.z);
    this.splat.visible = true; this.splatT = 1.2;
    let bestD = 1e9;
    for (const c of this.catchers) {
      const d = Math.hypot(c.object.position.x - e.x, c.object.position.z - e.z);
      if (d < bestD) bestD = d;
    }
    const led = Math.abs(e.leadErr) < 1.3;
    if (bestD <= 0.95 && led) {
      this.catches++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'caught egg' });
      this.game.hud.toast('CAUGHT!', `+${PAY.petty} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.45);
      if (this.catches >= 6 && !this.bonus6) {
        this.bonus6 = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six catches' });
        this.game.hud.toast('SIX CATCHES!', `+${PAY.job} dollars bonus`);
      }
    } else if (bestD <= 1.75) {
      this.laughs++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'broken egg on catcher' });
      this.game.hud.toast(led ? 'SPLAT! IT BROKE!' : 'NO LEAD - SPLAT!', `+${PAY.job} dollars - laugh ${this.laughs}`);
      this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg', 0.5);
    } else {
      this.game.hud.toast('MISSED', 'Lead into the flag wind');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.running; }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    this.frameBlip();
    const t = this.game.time;
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    this.windX = w ? w.x : 0;
    this.windZ = w ? w.z : 0;
    this.wind = Math.max(-4.5, Math.min(4.5, (w ? w.z * 0.5 : 0) + 1.4 * Math.sin(t * 0.07 + 1.7)));
    const strength = Math.min(1, Math.abs(this.wind) / 4);
    // flag streams downwind, fluttering harder the stronger the wind
    const ang = w && w.lengthSq() > 0.01 ? -Math.atan2(w.z, w.x) : (this.wind >= 0 ? -Math.PI / 2 : Math.PI / 2);
    this.flag.rotation.y = ang + Math.sin(t * 5) * 0.08 * strength;
    this.flag.rotation.z = -this.wind * 0.03 + Math.sin(t * 7) * 0.06 * strength;
    {
      const pos = this.flag.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        const bx = this.flagBase[i];
        pos.setZ(i, Math.sin(bx * 2.4 - t * (4 + strength * 5)) * 0.13 * (bx / 2.2) * (0.35 + strength * 0.65));
      }
      pos.needsUpdate = true;
    }
    this.lampMat.emissiveIntensity = 0.8 + 0.55 * Math.sin(t * 2.4) + strength * 0.2;
    this.windArrow.setVisible(this.running);
    if (this.running) this.windArrow.set(CX - 2, 1.4, CZ - 12, 1);
    this.windArrow.setColor(this.wind >= 0 ? 0xff8c42 : 0x35c8ff);
    for (let i = 0; i < 2; i++) {
      const m = this.catchers[i];
      const z = CZ + Math.sin(t * (i ? 0.62 : 0.55) + i * 2.4) * 7;
      const vz = Math.cos(t * (i ? 0.62 : 0.55) + i * 2.4) * 7 * (i ? 0.62 : 0.55);
      m.object.position.set(CATCH_X, 0, z);
      m.object.rotation.y = Math.PI / 2;
      if ((cam.x - CATCH_X) * (cam.x - CATCH_X) + (cam.z - z) * (cam.z - z) < 16900) { m.locomote(Math.abs(vz)); m.update(d); }
    }
    for (let i = 0; i < 8; i++) {
      const e = this.eggs[i];
      if (e.on) {
        e.vy -= 12 * d; e.vz += this.wind * d;
        e.x += e.vx * d; e.y += e.vy * d; e.z += e.vz * d;
        if (e.y <= 0.16 || e.x > CATCH_X + 3) { this.resolve(e); continue; }
        _e.set(e.spin * t, e.spin * 0.6 * t, 0); _q.setFromEuler(_e);
        _m.compose(_v.set(e.x, e.y, e.z), _q, _s);
        this.eggBatch.setMatrixAt(i, _m);
      } else {
        _m.makeTranslation(CX - 8.5 + (i % 4) * 0.36, 0.85, CZ - 2.2 + Math.floor(i / 4) * 0.36);
        this.eggBatch.setMatrixAt(i, _m);
      }
    }
    this.eggBatch.instanceMatrix.needsUpdate = true;
    if (this.splatT > 0) { this.splatT -= d; if (this.splatT <= 0) this.splat.visible = false; }
    const h = this.game.gfx.timeOfDay;
    const open = h >= 10 && h < 20;
    if (!this.running) {
      this.runGroup.visible = false; this.aimRing.setVisible(false);
      this.ringPitch.forEach((r) => r.setVisible(false));
      this.entryRing.setVisible(open);
      const p = this.game.player.position;
      if (open && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'egg-toss-wind-entry', x: CX, y: 1, z: CZ, r: 7, priority: 3,
          label: `Egg Toss Wind - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    this.entryRing.setVisible(false);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(this.catches >= 2); return; }
    const spot = this.nearSpot();
    if (spot >= 0) {
      const inp = this.game.input;
      const stick = Math.abs(inp.stickX) > 0.15 ? inp.stickX : inp.axis('KeyA', 'KeyD');
      this.aim = Math.max(-6, Math.min(6, this.aim + stick * 7 * d));
      (this.game as any).interact?.offer({
        id: 'egg-toss-throw', x: PITCH_X, y: 1, z: PITCH_Z[spot], r: 4, priority: 4,
        label: 'Throw egg - lead into the wind', hold: 1.1, act: () => this.throwEgg(spot),
      });
      const prog = (this.game as any).interact?.current?.()?.progress ?? 0;
      this.aimRing.setVisible(true);
      this.aimRing.set(CATCH_X, 0.06, PITCH_Z[spot] + this.aim, 1 + prog * 0.4);
      this.aimRing.setColor(prog > 0 ? 0xffd23f : 0x7CFC00);
    } else {
      this.aimRing.setVisible(false);
    }
    this.ringPitch.forEach((r, i) => r.setVisible(i === spot));
    const windTxt = this.wind > 0.8 ? 'wind >>>' : this.wind < -0.8 ? 'wind <<<' : 'calm';
    const secs = Math.ceil(this.timeLeft);
    const mm = Math.floor(secs / 60), ss = secs % 60;
    this.setHud(`Catches ${this.catches}/6  ${windTxt}  ${mm}:${ss < 10 ? '0' : ''}${ss}`);
  }

  private frameBlip() {
    const h = this.game.gfx.timeOfDay;
    if (this.running || (h >= 10 && h < 20)) this.game.frameBlips.push(this.blip);
  }

  debug() {
    let flying = 0; for (const e of this.eggs) if (e.on) flying++;
    return {
      active: this.running, visible: this.group.visible,
      catches: this.catches, laughs: this.laughs,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      wind: Math.round(this.wind * 10) / 10, eggsFlying: flying, aim: Math.round(this.aim * 10) / 10,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const r of this.ringPitch) r.remove();
    this.entryRing?.remove(); this.aimRing?.remove(); this.windArrow?.remove();
    this.eggBatch?.dispose();
    this.group.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh && !this.eggGeos.includes(mm.geometry)) mm.geometry.dispose(); });
    for (const g of this.eggGeos) g.dispose();
    this.flagMat.dispose(); this.lampMat.dispose(); this.splatMat.dispose();
    this.hud?.remove();
    delete (this.game as any).eggTossWind;
  }
}
