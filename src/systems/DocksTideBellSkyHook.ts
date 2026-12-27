/**
 * S4393 - Rust Docks Tide Bell Sky Hook, swing rebuild. The swing is the
 * bite: the bell carriage runs the swing rail above a rust quay front, and
 * a hook only bites while the bell is still swinging through the gate
 * centre. Tap to drop on the swing and haul on the return; a settled drop
 * (bell at its end of travel) costs 10 s. One offer starts a 150 s hook
 * for PAY.petty; 6 clean hooks pay PAY.job, each clean hook PAY.petty.
 * Front at (-630, 480), quay strip x -645..-620, ground y 0, flat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -630, CZ = 480;
const NEAR = 300, TOTAL_S = 150, NEED = 6, PERIOD = 5;
const GATE_HALF = 5.5, OVER_HALF = 2.5, SWING_AMP = 5.2, RAIL_X = CX - 1.5;
const RUST = 0x8a4a2e, RUST_DARK = 0x4a2c1e, TEAL = 0x2fd8c8, SODIUM = 0xffb84d, STEEL = 0x6a7680;

const _col = new THREE.Color();

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _col.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _col.r; arr[i * 3 + 1] = _col.g; arr[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const g = paint(new THREE.BoxGeometry(w, h, d), hex);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(g);
}

function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.userData.noBatch = true;
  return mesh;
}

export class DocksTideBellSkyHook implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private gateMat = mats.std({ vertexColors: true, roughness: 0.72, metalness: 0.35 });
  private lampMat = mats.unique({ color: 0x222222, emissive: SODIUM, emissiveIntensity: 1.2, roughness: 0.4 });
  private carriage = new THREE.Group();
  private hookGroup = new THREE.Group();
  private lampMesh: THREE.Mesh | null = null;
  private ring: InstHandle;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private left = TOTAL_S;
  private clean = 0;
  private penalties = 0;
  private bellZ = CZ;
  private swinging = false;
  private settled = false;
  private grabCd = 0;
  private dropT = 0;
  private lampState = '';

  constructor(private game: Game) {
    (game as any).docksTideBellSkyHook = this;
    this.group.name = 'docks-tide-bell-sky-hook';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: TEAL, owner: this.group, visible: true });
    this.spawnPed();
    this.spawnCar();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-hook'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'docks-tide-bell-sky-hook', name: 'SKY HOOK', glyph: 'H', bg: '#0f6f6a',
      rows: () => [
        { t: 'Tide Bell Sky Hook', s: this.active ? `${this.clean}/${NEED} hooks - ${Math.ceil(this.left)}s` : `Entry ${PAY.petty} dollars - 6 clean hooks pay ${PAY.job} dollars`, c: '#2fd8c8' },
        { t: 'Start a hook', s: this.active ? 'Live - drop only while the bell swings' : 'Tap the prompt at the quay front', act: () => this.start() },
      ],
    });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Hook called off'); }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'tide bell sky hook')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start hooking`);
      return;
    }
    this.active = true;
    this.left = TOTAL_S; this.clean = 0; this.penalties = 0;
    this.grabCd = 0; this.dropT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-tide-bell-sky-hook', text: `Hook ${NEED} times while the bell swings` });
    this.game.hud.toast('SKY HOOK LIVE', `Drop only while the bell swings through the gate - ${TOTAL_S} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private build() {
    // Rust quay front facing east (+x, the show camera side): back wall,
    // gate pillars, lintel and one swing rail above, all one merged mesh.
    const p: THREE.BufferGeometry[] = [];
    box(p, 0.6, 5.6, 24, RUST_DARK, CX - 3.5, 2.8, CZ);
    box(p, 0.25, 5.6, 0.5, RUST, CX - 3.1, 2.8, CZ - 10.5);
    box(p, 0.25, 5.6, 0.5, RUST, CX - 3.1, 2.8, CZ - 5.25);
    box(p, 0.25, 5.6, 0.5, RUST, CX - 3.1, 2.8, CZ);
    box(p, 0.25, 5.6, 0.5, RUST, CX - 3.1, 2.8, CZ + 5.25);
    box(p, 0.25, 5.6, 0.5, RUST, CX - 3.1, 2.8, CZ + 10.5);
    box(p, 0.25, 0.4, 24, TEAL, CX - 3.15, 4.9, CZ);
    box(p, 0.25, 0.4, 24, TEAL, CX - 3.15, 0.8, CZ);
    box(p, 0.7, 4.6, 0.7, RUST, CX - 2, 2.3, CZ - GATE_HALF);
    box(p, 0.7, 4.6, 0.7, RUST, CX - 2, 2.3, CZ + GATE_HALF);
    box(p, 0.7, 0.7, GATE_HALF * 2 + 0.8, RUST_DARK, CX - 2, 4.65, CZ);
    box(p, 0.5, 0.3, GATE_HALF * 2, TEAL, CX - 1.6, 4.1, CZ);
    box(p, 1.5, 0.5, 1.5, RUST_DARK, CX - 2, 0.25, CZ - GATE_HALF);
    box(p, 1.5, 0.5, 1.5, RUST_DARK, CX - 2, 0.25, CZ + GATE_HALF);
    // Swing rail: steel beam along z on two posts, trolley runs it.
    box(p, 0.45, 0.45, 13.2, STEEL, RAIL_X, 6.5, CZ);
    box(p, 0.45, 0.45, 2.4, STEEL, RAIL_X, 6.5, CZ - 6.6);
    box(p, 0.55, 6.5, 0.55, RUST, RAIL_X, 3.25, CZ - 6.2);
    box(p, 0.55, 6.5, 0.55, RUST, RAIL_X, 3.25, CZ + 6.2);
    box(p, 0.35, 0.9, 0.35, TEAL, RAIL_X, 6.0, CZ - 6.2);
    box(p, 0.35, 0.9, 0.35, TEAL, RAIL_X, 6.0, CZ + 6.2);
    box(p, 0.9, 0.5, 0.9, RUST_DARK, RAIL_X, 6.15, CZ);
    const front = merged(p, this.gateMat);
    if (front) { front.name = 'rust-quay-front'; this.group.add(front); this.myGeos.push(front.geometry); }
    // Front lamp on the east face of the front wall, one unique material.
    const lampGeo = new THREE.SphereGeometry(0.34, 10, 8);
    this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampMesh.position.set(CX - 1.6, 3.4, CZ - GATE_HALF);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
    this.myGeos.push(lampGeo);
    // Bell carriage: frame + bell, runs the rail; hook hangs below it.
    const cp: THREE.BufferGeometry[] = [];
    box(cp, 0.8, 0.35, 0.8, RUST_DARK, 0, 0, 0);
    box(cp, 0.12, 0.5, 0.12, STEEL, -0.3, -0.25, 0);
    box(cp, 0.12, 0.5, 0.12, STEEL, 0.3, -0.25, 0);
    const bell = paint(new THREE.ConeGeometry(0.55, 0.9, 10), TEAL); bell.rotateX(Math.PI); bell.translate(0, -0.85, 0); cp.push(bell);
    const clapper = paint(new THREE.SphereGeometry(0.16, 8, 6), SODIUM); clapper.translate(0, -1.35, 0); cp.push(clapper);
    const carriageMesh = merged(cp, this.gateMat);
    if (carriageMesh) { carriageMesh.name = 'tide-bell-carriage'; this.carriage.add(carriageMesh); this.myGeos.push(carriageMesh.geometry); }
    const hp: THREE.BufferGeometry[] = [];
    box(hp, 0.12, 1.4, 0.12, STEEL, 0, -0.7, 0);
    box(hp, 0.5, 0.4, 0.5, RUST_DARK, 0, -1.5, 0);
    const clawL = paint(new THREE.ConeGeometry(0.16, 0.8, 6), TEAL); clawL.rotateZ(0.6); clawL.translate(-0.28, -1.9, 0); hp.push(clawL);
    const clawR = paint(new THREE.ConeGeometry(0.16, 0.8, 6), TEAL); clawR.rotateZ(-0.6); clawR.translate(0.28, -1.9, 0); hp.push(clawR);
    const hookMesh = merged(hp, this.gateMat);
    if (hookMesh) { hookMesh.name = 'sky-hook'; this.hookGroup.add(hookMesh); this.myGeos.push(hookMesh.geometry); }
    this.hookGroup.position.set(0, -1.55, 0);
    this.carriage.add(this.hookGroup);
    this.carriage.position.set(RAIL_X, 6.3, CZ);
    this.group.add(this.carriage);
    // Six PropKit props on the quay, lanes untouched.
    props.add(this.group, 'neon', { x: CX - 3.0, y: 4.2, z: CZ, rotY: Math.PI / 2, text: 'HOOK', color: TEAL });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ - 7, color: SODIUM });
    props.add(this.group, 'floodlight', { x: CX + 4, z: CZ + 7, color: TEAL });
    props.add(this.group, 'crates', { x: CX + 3, z: CZ - 10, rotY: 0.3 });
    props.add(this.group, 'barrier', { x: CX + 5, z: CZ + 10, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX + 6, z: CZ + 5, rotY: Math.PI / 2, color: 0xff6a2a });
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.55));
      m.object.position.set(CX + 3, 0, CZ + 4);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 14, 0.9, CZ - 6), Math.PI / 2, 0x2a6f6a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private grab() {
    if (!this.active || this.grabCd > 0) return;
    this.grabCd = 1;
    this.dropT = 0.5;
    if (this.swinging) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'swing hook bite' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.7, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.clean >= NEED) { this.end(true, 'Six clean swing hooks - banked'); return; }
      this.game.hud.toast(`HOOKED ${this.clean}/${NEED}`, `On the swing - +${PAY.petty} dollars`);
    } else {
      this.penalties++;
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast(this.settled ? 'SETTLED DROP!' : 'MISSED THE SWING', 'Bell not swinging through - 10 seconds');
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tide bell swing hook banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'docks-tide-bell-sky-hook', text: 'Six clean swing hooks' });
      this.game.hud.toast('HOOK BANKED!', `${why} - +${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'docks-tide-bell-sky-hook', text: why });
      this.game.hud.toast('HOOK OVER', why);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private setLamp(state: string, pulse: number) {
    const base = state === 'over' ? 2.4 : state === 'wide' ? 1.8 : 1.1;
    if (state !== this.lampState) {
      this.lampState = state;
      this.lampMat.emissive.setHex(state === 'over' ? TEAL : SODIUM);
    }
    const want = base + pulse * 0.5;
    if (Math.abs(this.lampMat.emissiveIntensity - want) > 0.02) this.lampMat.emissiveIntensity = want;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      if (this.active) this.setHud(`SKY HOOK ${this.clean}/${NEED} - ${Math.ceil(this.left)}s`);
      return;
    }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // Bell carriage and hook swing every frame, live or idle.
    const phase = ((this.game.time % PERIOD) + PERIOD) % PERIOD;
    const ang = (phase / PERIOD) * Math.PI * 2;
    const dzBell = Math.sin(ang) * SWING_AMP;
    this.bellZ = CZ + dzBell;
    this.swinging = Math.abs(Math.cos(ang)) > 0.35 && Math.abs(dzBell) <= OVER_HALF;
    this.settled = !this.swinging && Math.abs(dzBell) <= GATE_HALF;
    this.carriage.position.z = this.bellZ;
    this.carriage.rotation.x = Math.cos(ang) * 0.12;
    if (this.dropT > 0) {
      this.dropT = Math.max(0, this.dropT - d);
      this.hookGroup.position.y = -1.55 - Math.sin((1 - this.dropT / 0.5) * Math.PI) * 1.3;
    } else if (this.hookGroup.position.y !== -1.55) {
      this.hookGroup.position.y = -1.55;
    }
    this.ped?.update?.(d);
    const pulse = Math.sin(this.game.time * 6) * 0.5 + 0.5;
    this.setLamp(this.active ? (this.swinging ? 'over' : this.settled ? 'wide' : 'far') : 'idle', pulse);
    this.ring.setColor(this.active && this.swinging ? TEAL : SODIUM);
    const player = this.game.player.position;
    const pdx = player.x - CX, pdz = player.z - CZ;
    const nearGate = pdx * pdx + pdz * pdz < 100;
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function' && !this.game.dead && !this.game.player.vehicle) {
      if (!this.active && nearGate) {
        interact.offer({ id: 'docks-tide-bell-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, label: `Swing Hook - ${PAY.petty} dollars, ${NEED} clean hooks pay ${PAY.job} dollars`, act: () => this.start() });
      } else if (this.active && nearGate) {
        interact.offer({ id: 'docks-tide-bell-drop', x: CX, y: 1, z: CZ, r: 6, priority: 5, label: this.swinging ? 'DROP - BELL SWINGING!' : this.settled ? 'Drop - bell settled: -10s' : 'Drop - wait for the swing', act: () => this.grab() });
      }
    }
    if (!this.active) {
      if (nearGate) this.setHud(`Swing Hook - drop while the bell swings, ${NEED} clean pay ${PAY.job} dollars`);
      else this.setHud('');
      return;
    }
    this.grabCd = Math.max(0, this.grabCd - d);
    this.left -= d;
    if (this.left <= 0) { this.left = 0; this.end(false, `Time up - ${this.clean}/${NEED} clean hooks`); return; }
    this.setHud(`SKY HOOK ${this.clean}/${NEED} - ${Math.ceil(this.left)}s - ${this.swinging ? 'SWINGING - DROP!' : this.settled ? 'settled' : 'wait for swing'}`);
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, swinging: this.swinging, settled: this.settled, bellZ: Math.round(this.bellZ), timeLeft: Math.ceil(this.left), penalties: this.penalties, car: !!this.car && !this.car.destroyed, hour: Math.round(this.game.gfx.timeOfDay * 10) / 10 };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.ped = null;
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).docksTideBellSkyHook;
  }
}
