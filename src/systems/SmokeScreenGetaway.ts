import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -287, CZ = 328;                 // road along x at z = 328 (multiple of 82)
const START_X = -287, START_Z = 339;      // sidewalk, 11 m off the road centre
const PARK_X = -287, PARK_Z = 335.75;     // kerb-side parking: ROAD/2 - 1.25
const OPEN_H = 15, CLOSE_H = 23;
const RUN_S = 180, SHED_GOAL = 30, NEAR = 300;
const SMOKE_N = 240, SMOKE_LIFE = 7, SMOKE_R = 11, SMOKE_NEED = 5;
const _v = new THREE.Vector3(), _f = new THREE.Vector3(), _m = new THREE.Matrix4();

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color), n = geo.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  return geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

export class SmokeScreenGetaway implements System {
  static anchor = { x: -287, z: 328, r: 140 };
  private group = new THREE.Group();
  private arch: THREE.Object3D | null = null;
  private ring: InstHandle;
  private blip: Blip = { x: START_X, z: START_Z, color: '#bcd6e8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private forced = false;
  private car: Vehicle | null = null;
  private fallbackCar: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private propGroups: THREE.Object3D[] = [];
  // smoke Points pool
  private smoke: THREE.Points | null = null;
  private sPos = new Float32Array(SMOKE_N * 3);
  private sVel = new Float32Array(SMOKE_N * 2); // x, z per particle
  private sLife = new Float32Array(SMOKE_N);    // seconds left, 0 = dead
  private sHead = 0;
  private smokeMat: THREE.PointsMaterial | null = null;
  // run state
  private run = false;
  private runLeft = 0;
  private fuel = 100;
  private startHeat = 0;
  private shed = 0;
  private inSmoke = false;
  private smokeAcc = 0;
  private dryCd = 0;
  private ramCd = 0;

  constructor(private game: Game) {
    (game as any).smokeScreenGetaway = this;
    this.group.name = 'smoke-screen-getaway';
    this.game.gfx.scene.add(this.group);
    const arch = props.add(this.group, 'gantry', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'SMOKE', color: 0xbcd6e8 });
    arch.userData.noBatch = true; arch.visible = false; this.arch = arch; this.propGroups.push(arch);
    this.p('sign', { x: START_X, z: START_Z, rotY: Math.PI, text: 'SMOKE', color: 0xbcd6e8 });
    this.p('cones', { x: START_X - 8, z: START_Z, rotY: Math.PI / 2 });
    this.p('cones', { x: START_X + 8, z: START_Z, rotY: -Math.PI / 2 });
    this.p('tank', { x: START_X - 4.5, z: START_Z - 1, rotY: 0.3, text: 'SMOKE', color: 0x9fb6c8 });
    this.p('lamp', { x: START_X + 5, z: START_Z + 1, color: 0xffd98a });
    this.p('lamp', { x: START_X - 5, z: START_Z + 1, color: 0xffd98a });
    this.p('crates', { x: START_X + 4.5, z: START_Z - 0.5, rotY: -0.25 });
    this.p('barrels', { x: START_X - 4.5, z: START_Z + 1.5, rotY: 0.2 });
    this.ring = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 3, color: 0xbcd6e8, owner: this.group });
    this.buildFallbackCar();
    this.buildSmoke();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#d6e8f5;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.game.bus.on('impact', (e: any) => { if (!this.disposed && this.run) this.onImpact(e); });
  }

  private p(kind: Parameters<typeof props.add>[1], o: Parameters<typeof props.add>[2]) {
    this.propGroups.push(props.add(this.group, kind, o));
  }
  private freePropGeos() {
    const seen = new Set<THREE.BufferGeometry>();
    for (const g of this.propGroups) g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
    });
    this.propGroups.length = 0;
  }
  busy(): boolean { return this.run; }

  private isOpen() { const h = this.game.gfx.timeOfDay; return this.forced || (h >= OPEN_H && h < CLOSE_H); }

  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }
  private heatNow() { try { return (this.game as any).wanted?.heat ?? 0; } catch { return 0; } }

  private buildFallbackCar() {
    const body = tint(new THREE.BoxGeometry(1.8, 0.55, 4.4).toNonIndexed(), 0x2a6fd8); body.translate(0, 0.55, 0);
    const cabin = tint(new THREE.BoxGeometry(1.6, 0.5, 2.1).toNonIndexed(), 0x1c2f4a); cabin.translate(0, 1.05, -0.2);
    const geo = mergeGeometries([body, cabin], false);
    body.dispose(); cabin.dispose();
    if (!geo) return;
    this.myGeos.push(geo);
    this.fallbackCar = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.5 }));
    this.fallbackCar.position.set(PARK_X, 0.3, PARK_Z);
    this.fallbackCar.rotation.y = Math.PI / 2;
    this.fallbackCar.castShadow = false;
    this.fallbackCar.visible = false;
    this.group.add(this.fallbackCar);
  }

  private buildSmoke() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.sPos, 3));
    for (let i = 0; i < SMOKE_N; i++) this.sPos[i * 3 + 1] = -10;
    this.myGeos.push(geo);
    this.smokeMat = new THREE.PointsMaterial({ color: 0xd7dee6, size: 2.4, sizeAttenuation: true, transparent: true, opacity: 0.5, depthWrite: false });
    this.myMats.push(this.smokeMat);
    this.smoke = new THREE.Points(geo, this.smokeMat);
    this.smoke.frustumCulled = false;
    this.smoke.visible = false;
    this.group.add(this.smoke);
  }

  private triedSpawn = false;
  private ensureCar() {
    if (this.car && !this.car.destroyed) { if (this.fallbackCar) this.fallbackCar.visible = false; return; }
    if (this.triedSpawn) return;
    this.triedSpawn = true;
    this.car = null;
    try {
      const v = this.game.spawnVehicle('sports', new THREE.Vector3(PARK_X, 0.9, PARK_Z), Math.PI / 2, 0x2a6fd8);
      if (v) { v.input.handbrake = true; this.car = v; if (this.fallbackCar) this.fallbackCar.visible = false; return; }
    } catch { /* spawnVehicle unavailable: fallback car below */ }
    if (this.fallbackCar) this.fallbackCar.visible = true;
  }

  private dropCar(force = false) {
    this.triedSpawn = false;
    if (force && this.car && this.game.player?.vehicle === this.car) { try { this.game.player.exit(); } catch { /* already out */ } }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.fallbackCar) this.fallbackCar.visible = false;
  }

  start() { if (this.disposed) return; this.forced = true; this.ensureCar(); this.startRun(); }
  stop() {
    if (!this.run) return;
    this.run = false; if (this.arch) this.arch.visible = false;
    this.setHud('');
    if (!this.isOpen()) { this.forced = false; this.dropCar(); }
  }

  private startRun() {
    if (this.run || this.disposed || this.game.dead) return;
    this.ensureCar();
    this.run = true; if (this.arch) this.arch.visible = true;
    this.runLeft = RUN_S;
    this.fuel = 100;
    this.addHeat(60); // the crew flagged you - now there is heat worth shedding
    this.startHeat = this.heatNow();
    this.shed = 0;
    this.inSmoke = false;
    this.game.hud.toast('SMOKE SCREEN', 'Burn smoke, let the cops lose you, shed 30 heat');
    this.game.bus.emit('mission', { kind: 'start', id: 'smoke-screen-getaway', text: 'Hide in your own smoke and shed 30 heat' });
  }

  private burnBurst() {
    if (!this.run || this.game.dead) return;
    if (this.fuel <= 0) {
      if (this.dryCd <= 0) {
        this.dryCd = 3;
        this.runLeft = Math.max(5, this.runLeft - 10);
        this.game.hud.toast('SMOKE DRY', '-10 seconds - let the canister refill');
      }
      return;
    }
    this.fuel = Math.max(0, this.fuel - 14);
    const src = this.game.player.vehicle?.position ?? this.game.player.position;
    _f.set(0, 0, 0);
    if (this.game.player.vehicle && !this.game.player.vehicle.destroyed) this.game.player.vehicle.forward(_f);
    else _f.set(Math.sin(this.game.player.facing), 0, Math.cos(this.game.player.facing));
    const wind = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    const wx = wind?.x ?? 1.5, wz = wind?.z ?? 0.8;
    for (let n = 0; n < 30; n++) {
      const i = this.sHead; this.sHead = (this.sHead + 1) % SMOKE_N;
      this.sPos[i * 3] = src.x - _f.x * 1.6 + (Math.random() - 0.5) * 2.4;
      this.sPos[i * 3 + 1] = src.y + 0.8 + Math.random() * 0.6;
      this.sPos[i * 3 + 2] = src.z - _f.z * 1.6 + (Math.random() - 0.5) * 2.4;
      this.sVel[i * 2] = wx * 0.7 - _f.x * 2 + (Math.random() - 0.5) * 2.4;
      this.sVel[i * 2 + 1] = wz * 0.7 - _f.z * 2 + (Math.random() - 0.5) * 2.4;
      this.sLife[i] = SMOKE_LIFE * (0.7 + Math.random() * 0.6);
    }
    if (this.smoke) this.smoke.visible = true;
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/slide_001.ogg', { volume: 0.35, position: _v.set(src.x, 1, src.z) });
  }

  private onImpact(e: any) {
    if (!this.inSmoke || this.ramCd > 0) return;
    if (e?.vehicle !== this.game.player.vehicle || !e?.other || e.other.kind !== 'police') return;
    if (e.force < (e.vehicle.spec?.mass ?? 1200) * 60) return;
    this.ramCd = 3;
    this.addHeat(10);
    this.game.hud.toast('RAMMED IN THE SMOKE', '+10 heat - cops found you by feel');
  }

  private checkSmoke() {
    // 5 Hz only: count live puffs near the player - that is the veil.
    const p = this.game.player.position;
    let count = 0;
    for (let i = 0; i < SMOKE_N; i++) {
      if (this.sLife[i] <= 0) continue;
      const dx = this.sPos[i * 3] - p.x, dz = this.sPos[i * 3 + 2] - p.z;
      if (dx * dx + dz * dz < SMOKE_R * SMOKE_R) count++;
    }
    const nowIn = count >= SMOKE_NEED;
    if (nowIn && !this.inSmoke) this.game.hud.toast('LOST IN THE SMOKE', 'Cops lose your position - heat is bleeding off');
    this.inSmoke = nowIn;
    if (this.inSmoke && this.run && this.heatNow() > 0) {
      this.addHeat(-1);
      this.shed = Math.max(this.shed, this.startHeat - this.heatNow());
    }
  }

  private stepSmoke(dt: number) {
    const wind = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    const wx = wind?.x ?? 1.5, wz = wind?.z ?? 0.8;
    let any = false;
    for (let i = 0; i < SMOKE_N; i++) {
      if (this.sLife[i] <= 0) continue;
      any = true;
      this.sLife[i] -= dt;
      this.sVel[i * 2] += (wx * 0.9 - this.sVel[i * 2]) * Math.min(1, dt * 0.25);
      this.sVel[i * 2 + 1] += (wz * 0.9 - this.sVel[i * 2 + 1]) * Math.min(1, dt * 0.25);
      this.sPos[i * 3] += this.sVel[i * 2] * dt;
      this.sPos[i * 3 + 1] += dt * 0.35;
      this.sPos[i * 3 + 2] += this.sVel[i * 2 + 1] * dt;
      if (this.sLife[i] <= 0) this.sPos[i * 3 + 1] = -10;
    }
    if (this.smoke && this.smoke.geometry) {
      (this.smoke.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      this.smoke.visible = any;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near || this.run;
    if (!near && !this.run) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const open = this.isOpen();
    if (open && !this.run) this.ensureCar();
    else if (!open && !this.run) this.dropCar();
    if (open) this.game.frameBlips.push(this.blip);
    if (!this.run && this.smoke?.visible) this.stepSmoke(d);

    if (!this.run) {
      const p = this.game.player.position;
      const atStart = (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 144 && !this.game.dead;
      if (atStart && open) {
        (this.game as any).interact?.offer({
          id: 'smoke-screen-start', x: START_X, y: 1, z: START_Z, r: 6, priority: 5, hold: 0.8, vehicleOk: true,
          label: `Smoke run - shed 30 heat - ${PAY.gig} dollars`, act: () => this.startRun(),
        });
      }
      this.setHud(atStart && open ? 'Smoke run 15:00-23:00 - hold at the SMOKE sign' : atStart ? 'Smoke run opens 15:00-23:00' : '');
      return;
    }

    // ---- live run ----
    this.runLeft -= d;
    this.dryCd = Math.max(0, this.dryCd - d);
    this.ramCd = Math.max(0, this.ramCd - d);
    this.fuel = Math.min(100, this.fuel + d * 2.2);
    this.stepSmoke(d);
    this.smokeAcc += d;
    if (this.smokeAcc >= 0.2) { this.smokeAcc = 0; this.checkSmoke(); }
    if (this.shed >= SHED_GOAL) { this.bank(); return; }
    if (this.runLeft <= 0) {
      this.game.hud.toast('SMOKE SCREEN FAILED', 'Ran out of time - the cops kept your scent');
      this.game.bus.emit('mission', { kind: 'fail', id: 'smoke-screen-getaway' });
      this.stop();
      return;
    }
    const p = this.game.player.position;
    (this.game as any).interact?.offer({
      id: 'smoke-screen-burn', x: p.x, y: 1, z: p.z, r: 8, priority: 6, hold: 0.4, vehicleOk: true,
      label: `Hold - burn smoke (fuel ${Math.round(this.fuel)}%)`, act: () => this.burnBurst(),
    });
    this.setHud(`SMOKE shed ${Math.min(this.shed, SHED_GOAL)}/30 heat - fuel ${Math.round(this.fuel)}% - ${Math.ceil(this.runLeft)}s - ${this.inSmoke ? 'IN SMOKE - cops lost' : 'clear road - burn smoke'}`);
  }

  private bank() {
    this.run = false; if (this.arch) this.arch.visible = false;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'smoke screen getaway' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'smoke-screen-getaway' });
    this.game.hud.toast('SMOKE SCREEN BANKED', `+${PAY.gig} dollars - you drove out blind and clean`);
    this.setHud('');
    if (!this.isOpen()) { this.forced = false; this.dropCar(); }
  }

  debug() {
    return { active: this.run, visible: this.group.visible, shed: this.shed, fuel: Math.round(this.fuel), inSmoke: this.inSmoke, runLeft: Math.ceil(this.runLeft), open: this.isOpen(), car: !!this.car };
  }

  dispose() {
    this.disposed = true;
    this.run = false;
    this.dropCar(true);
    if (this.smoke) { this.smoke.visible = false; this.smoke = null; }
    this.game.gfx.scene.remove(this.group);
    this.freePropGeos();
    this.ring.remove();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    this.smokeMat = null;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).smokeScreenGetaway;
  }
}
