import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// Pavement west of street x = 164 (road edge x = 155). Front faces east, ground y 0, flat.
const CX = 152, CZ = -217;
const NEAR = 300;
const MAX_FLYERS = 6;
const SHIFT_S = 150;
const STABLE_S = 20; // calm window before the first gust
const GUST_S = 4;
const CYCLE = STABLE_S + GUST_S;
const ADD_COOL = 0.35;

const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, color: number, x: number, y: number, z: number): void {
  const geo = new THREE.BoxGeometry(w, h, d);
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  geo.translate(x, y, z);
  parts.push(geo);
}

export class DowntownNewsstandPanic implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private ring!: InstHandle;
  private stack!: InstBatch;
  private vendor: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private carGone = true;
  private lampMat = mats.unique({ color: 0x2a1c08, emissive: 0xffb02e, emissiveIntensity: 1.4, roughness: 0.4 });
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 8 };
  private disposed = false;
  private active = false;
  private flyers = 0;
  private timeLeft = 0;
  private phaseT = 0;
  private gust = false;
  private windSpeed = 0;
  private windAcc = 0;
  private addCool = 0;
  private lastRingColor = -1;
  private shown = false;

  constructor(private game: Game) {
    (game as any).downtownNewsstandPanic = this;
    this.group.name = 'downtown-newsstand-panic';
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffb02e, owner: this.group });
    this.stack = inst.batch('box', MAX_FLYERS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.6, 0.06, 0.45), color: 0xf2ead8 });
    this.stack.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false, 'WIPED OUT'); });
    this.spawnCar();
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'newsstandpanic', name: 'NEWS STACK', glyph: 'N', bg: '#b06a10',
        rows: () => [
          { t: 'Downtown Newsstand', s: this.active ? `${this.flyers} of ${MAX_FLYERS} flyers - ${Math.ceil(this.timeLeft)}s - ${this.gust ? 'GUST' : 'stable'}` : 'Stack flyers, bank before the gust', c: '#ffb02e' },
          { t: this.active ? 'Add a flyer' : 'Start a shift', s: `${PAY.petty} dollars entry, ${MAX_FLYERS} flyers pay ${PAY.job} dollars`, act: () => this.act() },
        ],
      });
    } catch { /* phone absent */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, flyers: this.flyers, timeLeft: Math.round(this.timeLeft), gust: this.gust, windSpeed: +this.windSpeed.toFixed(2) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private spawnCar() {
    try {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(157.5, 0.9, CZ), 0, 0xd8a63a);
      this.car.input.handbrake = true;
      this.carGone = false;
    } catch { this.car = null; }
  }

  private build() {
    // Steel frame, counter and flyer rail: one merged vertex-colour mesh.
    const steel: THREE.BufferGeometry[] = [];
    box(steel, 3.2, 1.05, 2.6, 0x3a3f47, CX, 0.53, CZ); // counter
    box(steel, 3.5, 0.12, 2.9, 0x2b2b30, CX, 1.12, CZ); // counter top
    box(steel, 3.6, 0.16, 3.0, 0x22242a, CX, 2.95, CZ); // roof slab
    box(steel, 0.18, 1.8, 0.18, 0x5a5e64, CX - 1.65, 2.0, CZ - 1.35);
    box(steel, 0.18, 1.8, 0.18, 0x5a5e64, CX + 1.65, 2.0, CZ - 1.35);
    box(steel, 0.18, 1.8, 0.18, 0x5a5e64, CX - 1.65, 2.0, CZ + 1.35);
    box(steel, 0.18, 1.8, 0.18, 0x5a5e64, CX + 1.65, 2.0, CZ + 1.35);
    // Flyer rail on the street (east) face: two bars with brackets.
    box(steel, 0.12, 0.12, 2.9, 0xd8a63a, CX + 1.78, 1.45, CZ);
    box(steel, 0.12, 0.12, 2.9, 0xd8a63a, CX + 1.78, 2.35, CZ);
    for (let i = 0; i < 4; i++) box(steel, 0.3, 0.08, 0.12, 0x5a5e64, CX + 1.68, 1.9, CZ - 1.2 + i * 0.8);
    for (let i = 0; i < 5; i++) box(steel, 0.9, 0.5, 0.55, i % 2 ? 0xd8d2c4 : 0xd8a63a, CX + 2.0, 2.6, CZ - 1.1 + i * 0.55); // amber awning, east face
    const steelGeo = mergeGeometries(steel, false);
    steel.forEach((g) => g.dispose());
    if (steelGeo) {
      this.myGeos.push(steelGeo);
      const mesh = new THREE.Mesh(steelGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Glass front: two panes plus a header pane, one transparent merged mesh.
    const glass: THREE.BufferGeometry[] = [];
    box(glass, 0.08, 1.15, 1.1, 0x9fc8e8, CX + 1.55, 1.65, CZ - 0.62);
    box(glass, 0.08, 1.15, 1.1, 0x9fc8e8, CX + 1.55, 1.65, CZ + 0.62);
    box(glass, 0.08, 0.5, 2.5, 0x9fc8e8, CX + 1.55, 2.6, CZ);
    const glassGeo = mergeGeometries(glass, false);
    glass.forEach((g) => g.dispose());
    if (glassGeo) {
      this.myGeos.push(glassGeo);
      const mesh = new THREE.Mesh(glassGeo, mats.std({ vertexColors: true, roughness: 0.12, metalness: 0.1, transparent: true, opacity: 0.55, depthWrite: false }));
      mesh.castShadow = false; mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Glow: roof bulbs and rail lights, one merged basic mesh.
    const glow: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 7; i++) box(glow, 0.14, 0.14, 0.14, i % 2 ? 0xffb02e : 0xfff2c8, CX - 1.6 + i * 0.53, 3.12, CZ + 1.55);
    for (let i = 0; i < 4; i++) box(glow, 0.1, 0.1, 0.1, 0xffb02e, CX + 1.84, 1.9, CZ - 1.2 + i * 0.8);
    const glowGeo = mergeGeometries(glow, false);
    glow.forEach((g) => g.dispose());
    if (glowGeo) {
      this.myGeos.push(glowGeo);
      const mesh = new THREE.Mesh(glowGeo, mats.basic({ vertexColors: true }));
      mesh.castShadow = false; mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Front lamp on its own unique emissive material (the moving thing, with the stack).
    const lampGeo = new THREE.BoxGeometry(0.22, 0.34, 0.9);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX + 1.68, 2.05, CZ);
    lamp.castShadow = false;
    lamp.name = 'newsstand-front-lamp';
    this.group.add(lamp);
    // Six PropKit props, amber accent, all on the pavement.
    props.add(this.group, 'neon', { x: CX + 1.9, y: 3.55, z: CZ, rotY: Math.PI / 2, text: 'NEWS', color: 0xffb02e });
    props.add(this.group, 'lamp', { x: CX + 2.2, z: CZ + 3.8 });
    props.add(this.group, 'floodlight', { x: CX - 3.2, z: CZ + 4.2, rotY: Math.PI / 4, color: 0xffb02e });
    props.add(this.group, 'stall', { x: CX - 3.4, z: CZ - 3.2, rotY: Math.PI / 2, text: 'FLYERS', color: 0xd8a63a });
    props.add(this.group, 'sign', { x: CX - 3.6, z: CZ + 3.2, rotY: Math.PI / 2, text: 'NEWS\nSTACK', color: 0xd8a63a });
    props.add(this.group, 'crates', { x: CX + 2.4, z: CZ - 2.2 });
    try {
      const v = new CharacterModel(MODELS.man);
      v.applyLook(randomLook('worker', false, () => 0.3));
      v.object.position.set(CX - 0.4, 0, CZ - 0.3);
      v.object.rotation.y = Math.PI / 2;
      v.whenReady.then(() => v.play('idle', 0)).catch(() => {});
      this.group.add(v.object);
      this.vendor = v;
    } catch { /* vendor is dressing only */ }
  }

  start(): void {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'newsstand shift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.active = true;
    this.flyers = 0;
    this.timeLeft = SHIFT_S;
    this.phaseT = 0;
    this.gust = false;
    this.addCool = 0;
    this.stack.visible = true;
    this.stack.count = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-newsstand-panic', text: `Stack ${MAX_FLYERS} flyers, bank before the gust` });
    this.game.hud.toast('FLYER STACK', `Add ${MAX_FLYERS} flyers - bank before the gust`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop(ok: boolean, why = ''): void {
    if (!this.active) return;
    if (ok && this.flyers >= MAX_FLYERS) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'flyer stack' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-newsstand-panic', text: 'Stack banked' });
      this.game.hud.toast('STACK BANKED', `+${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.7, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-newsstand-panic', text: why || 'Shift over' });
      this.game.hud.toast('STACK DOWN', why || 'Shift over');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    }
    this.endRun();
  }

  private endRun() {
    this.active = false;
    this.flyers = 0;
    this.gust = false;
    this.stack.visible = false;
    this.stack.count = 0;
    this.setHud('');
  }

  private act() {
    if (this.disposed || this.game.dead) return;
    if (!this.active) { this.start(); return; }
    if (this.flyers >= MAX_FLYERS) { this.stop(true); return; }
    if (this.gust) {
      this.game.hud.toast('GUST', 'The stack is shaking - wait for calm');
      return;
    }
    if (this.addCool > 0) return;
    this.addCool = ADD_COOL;
    this.flyers++;
    this.stack.count = this.flyers;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.flyers >= MAX_FLYERS) this.game.hud.toast('STACK FULL', 'Bank now - before the gust');
  }

  private sampleWind() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w) this.windSpeed = Math.hypot(w.x, w.z);
  }

  private setVisible(v: boolean) {
    if (v === this.shown) return;
    this.shown = v; this.group.visible = v;
  }

  private stepStack(d: number) {
    const sway = this.gust ? 0.16 : 0.02 + Math.min(0.06, this.windSpeed * 0.004);
    const lean = 0.03 * this.flyers;
    for (let i = 0; i < this.flyers; i++) {
      const t = this.game.time;
      const yaw = (i % 2 ? 0.06 : -0.06) + Math.sin(t * (this.gust ? 9 : 2.2) + i * 1.3) * sway;
      const lift = Math.sin(t * 2.2 + i * 1.3) * (this.gust ? 0.04 : 0.008);
      _e.set(Math.sin(t * (this.gust ? 9 : 2.2) + i) * lean * 0.4, yaw, Math.cos(t * (this.gust ? 9 : 2.2) + i * 0.9) * lean);
      _q.setFromEuler(_e);
      _m.compose(_p.set(CX - 0.9 + Math.sin(t * 1.7 + i) * (this.gust ? 0.12 : 0.02), 1.18 + i * 0.07 + lift, CZ - 0.6), _q, _s.set(1, 1, 1));
      this.stack.setMatrixAt(i, _m);
    }
    this.lampMat.emissiveIntensity = this.gust ? 2.2 + Math.sin(this.game.time * 9) * 0.8 : 1.3 + Math.sin(this.game.time * 3) * 0.4;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      this.setVisible(false);
      this.setHud('');
      return;
    }
    this.setVisible(true);
    const d = Math.min(dt, 0.05);
    if (this.vendor && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.vendor.update(d);
    const p = this.game.player;
    const near = !p.vehicle && !this.game.dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36;
    if (this.active) {
      this.game.frameBlips.push(this.blip);
      this.timeLeft -= d;
      this.addCool -= d;
      this.phaseT += d;
      const wasGust = this.gust;
      this.gust = this.phaseT >= STABLE_S;
      if (this.phaseT >= CYCLE) this.phaseT -= CYCLE;
      if (this.gust && !wasGust) {
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
        if (this.flyers >= MAX_FLYERS) { this.stop(false, 'A gust topped the stack'); return; }
      }
      this.windAcc += d;
      if (this.windAcc >= 0.1) { this.windAcc = 0; this.sampleWind(); }
      this.stepStack(d);
      if (this.timeLeft <= 0) { this.stop(false, 'Shift over'); return; }
      if (near) {
        (this.game as any).interact?.offer({
          id: 'newsstand-stack', x: CX, y: 1, z: CZ, r: 6, priority: 7,
          label: this.flyers >= MAX_FLYERS ? `Bank the stack - ${PAY.job} dollars`
            : this.gust ? `Gust - wait for calm - ${this.flyers}/${MAX_FLYERS}`
            : `Add a flyer - ${this.flyers}/${MAX_FLYERS}`,
          act: () => this.act(),
        });
        this.setHud(this.flyers >= MAX_FLYERS
          ? `STACK FULL - bank now - ${Math.ceil(this.timeLeft)}s`
          : this.gust
            ? `GUST - wait for calm - ${this.flyers}/${MAX_FLYERS} - ${Math.ceil(this.timeLeft)}s`
            : `STACK ${this.flyers}/${MAX_FLYERS} - ${Math.ceil(this.timeLeft)}s`);
      } else this.setHud('');
    } else {
      this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 2) * 0.35;
      if (near) {
        (this.game as any).interact?.offer({
          id: 'newsstand-stack', x: CX, y: 1, z: CZ, r: 6, priority: 7,
          label: `Start a flyer shift - ${MAX_FLYERS} flyers pay ${PAY.job} dollars`,
          act: () => this.act(),
        });
      }
    }
    const color = this.active && this.gust ? 0xff5040 : this.active ? 0xffb02e : 0xffd23f;
    if (color !== this.lastRingColor) {
      this.lastRingColor = color;
      this.ring.set(CX, 0.05, CZ, 3);
      this.ring.setColor(color);
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.stack?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    if (!this.carGone && this.car && this.game.player.vehicle !== this.car) {
      this.carGone = true;
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
      this.car = null;
    }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    delete (this.game as any).downtownNewsstandPanic;
  }
}
