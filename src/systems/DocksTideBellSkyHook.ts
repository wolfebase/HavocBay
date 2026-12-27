/**
 * S4239 - The Rust Docks Tide Bell Sky Hook. The bell is the grab: a hook
 * only grabs while the bell swings over the tide gate, so you grab on the
 * swing and never on the tide alone. The bell pendulums over the gate on a
 * 5 s cycle; tap the grab offer while it is over the gate for a clean grab
 * (PAY.petty each, 6 clean pay PAY.gig). A wide-swing grab drops the load:
 * 10 s off and 25 heat. A grab on the swing costs 10 s. Quay at (-630, 480),
 * the gate frames the harbour bell tower, hook stays over the quay.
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
const NEAR = 300, TOTAL_S = 180, NEED = 6, PERIOD = 5;
const GATE_HALF = 5.5, OVER_HALF = 2.5, SWING_AMP = 5.2;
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
  private bellX = CX;
  private overGate = false;
  private wide = false;
  private checkAcc = 0;
  private grabCd = 0;
  private lastLamp = '';
  private lastVisible: boolean | null = null;

  constructor(private game: Game) {
    (game as any).docksTideBellSkyHook = this;
    this.group.name = 'docks-tide-bell-sky-hook';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: GATE_HALF + 1, color: TEAL, owner: this.group, visible: false });
    this.spawnPed();
    this.spawnCar();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-grab'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'docks-tide-bell-sky-hook', name: 'SKY HOOK', glyph: 'H', bg: '#0f6f6a',
      rows: () => [
        { t: 'Tide Bell Sky Hook', s: this.active ? `${this.clean}/${NEED} grabs - ${Math.ceil(this.left)}s` : `Entry ${PAY.petty} dollars - 6 clean grabs pay ${PAY.gig} dollars`, c: '#2fd8c8' },
        { t: 'Start a grab', s: this.active ? 'Live - tap the grab offer on the swing' : 'Tap the prompt at the gate', act: () => this.start() },
      ],
    });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Grab called off'); }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'tide bell sky hook')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start grabbing`);
      return;
    }
    this.active = true;
    this.left = TOTAL_S; this.clean = 0; this.penalties = 0;
    this.checkAcc = 0; this.grabCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-tide-bell-sky-hook', text: `Grab ${NEED} times on the bell swing` });
    this.game.hud.toast('SKY HOOK LIVE', `Grab ${NEED} times while the bell swings over the gate - ${TOTAL_S} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private build() {
    // Gate front + crane tower + arm: one merged mesh. The harbour bell
    // tower stands inside the opening, so the bell reads as the grab.
    const p: THREE.BufferGeometry[] = [];
    box(p, 0.7, 4.6, 0.7, RUST, CX - GATE_HALF, 2.3, CZ);
    box(p, 0.7, 4.6, 0.7, RUST, CX + GATE_HALF, 2.3, CZ);
    box(p, GATE_HALF * 2 + 0.8, 0.7, 0.7, RUST_DARK, CX, 4.65, CZ);
    box(p, GATE_HALF * 2, 0.3, 0.5, TEAL, CX, 4.1, CZ + 0.35);
    box(p, GATE_HALF * 2, 0.3, 0.5, TEAL, CX, 1.0, CZ + 0.35);
    box(p, 1.5, 0.5, 1.5, RUST_DARK, CX - GATE_HALF, 0.25, CZ);
    box(p, 1.5, 0.5, 1.5, RUST_DARK, CX + GATE_HALF, 0.25, CZ);
    box(p, 0.9, 0.5, 0.9, STEEL, CX, 5.2, CZ);
    // Crane tower west of the gate, arm reaching east over it.
    box(p, 1.1, 6.6, 1.1, RUST, CX - GATE_HALF - 1.6, 3.3, CZ - 1.2);
    box(p, 1.1, 0.5, 1.1, RUST_DARK, CX - GATE_HALF - 1.6, 0.25, CZ - 1.2);
    box(p, 12.6, 0.45, 0.45, STEEL, CX - GATE_HALF - 1.6 + 6.3, 6.5, CZ - 1.2);
    box(p, 0.45, 0.45, 2.4, STEEL, CX - GATE_HALF - 1.6, 6.5, CZ - 1.2);
    box(p, 1.6, 0.8, 1.2, RUST_DARK, CX - GATE_HALF - 2.4, 6.1, CZ - 1.2);
    box(p, 0.35, 0.9, 0.35, TEAL, CX + GATE_HALF + 0.4, 6.0, CZ - 1.2);
    box(p, 0.35, 0.9, 0.35, TEAL, CX - GATE_HALF - 1.6, 6.0, CZ + 0.2);
    const gate = merged(p, this.gateMat);
    if (gate) { gate.name = 'tide-gate-crane'; this.group.add(gate); this.myGeos.push(gate.geometry); }
    // Bell lamp hangs from the crane arm end.
    const lampGeo = new THREE.SphereGeometry(0.34, 10, 8);
    this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampMesh.position.set(CX + GATE_HALF + 0.4, 5.45, CZ - 1.2);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
    this.myGeos.push(lampGeo);
    // Hook: its own small merged mesh, swung by the bell on a cable.
    const hp: THREE.BufferGeometry[] = [];
    box(hp, 0.12, 1.6, 0.12, STEEL, 0, 0.8, 0);
    box(hp, 0.5, 0.4, 0.5, RUST_DARK, 0, -0.1, 0);
    const clawL = paint(new THREE.ConeGeometry(0.16, 0.8, 6), TEAL); clawL.rotateZ(0.6); clawL.translate(-0.28, -0.6, 0); hp.push(clawL);
    const clawR = paint(new THREE.ConeGeometry(0.16, 0.8, 6), TEAL); clawR.rotateZ(-0.6); clawR.translate(0.28, -0.6, 0); hp.push(clawR);
    const hookMesh = merged(hp, this.gateMat);
    if (hookMesh) { hookMesh.name = 'sky-hook'; this.hookGroup.add(hookMesh); this.myGeos.push(hookMesh.geometry); }
    this.hookGroup.position.set(CX, 5.6, CZ - 1.2);
    this.group.add(this.hookGroup);
    // Dressing: quay side only, lanes stay free.
    props.add(this.group, 'neon', { x: CX, y: 4.3, z: CZ - 8, text: 'BELL', color: TEAL });
    props.add(this.group, 'lamp', { x: CX + 6, z: CZ - 6, color: SODIUM });
    props.add(this.group, 'floodlight', { x: CX - 6, z: CZ - 6, color: TEAL });
    props.add(this.group, 'cones', { x: CX + 4, z: CZ + 6, rotY: Math.PI / 2, color: 0xff6a2a });
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.55));
      m.object.position.set(CX + 2, 0, CZ + 6);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 16, 0.9, CZ - 6), Math.PI / 2, 0x2a6f6a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private bellPhase(): number { return ((this.game.time % PERIOD) + PERIOD) % PERIOD; }

  /** Swing check at 10 Hz, only while a grab is live. */
  private checkSwing() {
    this.bellX = CX + Math.sin((this.bellPhase() / PERIOD) * Math.PI * 2) * SWING_AMP;
    const dx = Math.abs(this.bellX - CX);
    this.overGate = dx <= OVER_HALF;
    this.wide = !this.overGate && dx <= GATE_HALF;
  }

  private grab() {
    if (!this.active || this.grabCd > 0) return;
    this.grabCd = 1;
    if (this.overGate) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sky hook swing grab' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.7, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.clean >= NEED) { this.end(true, 'Six clean grabs - the hook is banked'); return; }
      this.game.hud.toast(`GRABBED ${this.clean}/${NEED}`, `On the swing - +${PAY.petty} dollars`);
    } else {
      this.penalties++;
      this.left = Math.max(0, this.left - 10);
      if (this.wide) {
        this.game.wanted.addHeat(25);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
        this.game.hud.toast('LOAD DROPPED!', 'Wide-swing grab - 10 seconds and 25 heat');
      } else {
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
        this.game.hud.toast('MISSED THE SWING', 'The bell is not over the gate - 10 seconds');
      }
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tide bell sky hook banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'docks-tide-bell-sky-hook', text: 'Six clean swing grabs' });
      this.game.hud.toast('HOOK BANKED!', `${why} - +${PAY.gig} dollars`);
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

  private setLamp(state: string) {
    if (state === this.lastLamp) return;
    this.lastLamp = state;
    if (state === 'over') { this.lampMat.emissive.setHex(TEAL); this.lampMat.emissiveIntensity = 2.4; }
    else if (state === 'wide') { this.lampMat.emissive.setHex(SODIUM); this.lampMat.emissiveIntensity = 1.8; }
    else { this.lampMat.emissive.setHex(SODIUM); this.lampMat.emissiveIntensity = 1.1; }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      if (this.lastVisible !== false) { this.lastVisible = false; this.group.visible = false; }
      if (this.active) this.setHud(`SKY HOOK ${this.clean}/${NEED} - ${Math.ceil(this.left)}s`);
      return;
    }
    if (this.lastVisible !== true) { this.lastVisible = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    // Bell + hook swing every frame, live or idle, so the show spot reads.
    this.bellX = CX + Math.sin((this.bellPhase() / PERIOD) * Math.PI * 2) * SWING_AMP;
    this.hookGroup.position.set(this.bellX, 5.6 + Math.sin(this.game.time * 2.1) * 0.08, CZ - 1.2);
    this.hookGroup.rotation.z = Math.cos((this.bellPhase() / PERIOD) * Math.PI * 2) * 0.14;
    this.ped?.update?.(d);
    const player = this.game.player.position;
    const pdx = player.x - CX, pdz = player.z - CZ;
    const nearGate = pdx * pdx + pdz * pdz < 100;
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function' && !this.game.dead && !this.game.player.vehicle) {
      if (!this.active && nearGate) {
        interact.offer({ id: 'docks-tide-bell-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, label: `Sky Hook - ${PAY.petty} dollars, ${NEED} clean grabs pay ${PAY.gig} dollars`, act: () => this.start() });
      } else if (this.active && nearGate) {
        interact.offer({ id: 'docks-tide-bell-grab', x: CX, y: 1, z: CZ, r: 6, priority: 5, label: this.overGate ? 'GRAB - BELL OVER THE GATE!' : this.wide ? 'Grab - bell wide: load drops' : 'Grab - wait for the swing', act: () => this.grab() });
      }
    }
    if (!this.active) {
      if (nearGate) this.setHud(`Sky Hook - grab on the bell swing, ${NEED} clean pay ${PAY.gig} dollars`);
      else this.setHud('');
      this.setLamp('idle');
      return;
    }
    this.grabCd = Math.max(0, this.grabCd - d);
    this.left -= d;
    if (this.left <= 0) { this.left = 0; this.end(false, `Time up - ${this.clean}/${NEED} clean grabs`); return; }
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkSwing(); }
    this.setLamp(this.overGate ? 'over' : this.wide ? 'wide' : 'far');
    this.ring.setVisible(true);
    this.ring.setColor(this.overGate ? TEAL : SODIUM);
    this.setHud(`SKY HOOK ${this.clean}/${NEED} - ${Math.ceil(this.left)}s - ${this.overGate ? 'BELL OVER GATE - GRAB' : this.wide ? 'bell wide' : 'wait for swing'}`);
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, overGate: this.overGate, wide: this.wide, bellX: Math.round(this.bellX), timeLeft: Math.ceil(this.left), penalties: this.penalties, car: !!this.car && !this.car.destroyed, hour: Math.round(this.game.gfx.timeOfDay * 10) / 10 };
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
