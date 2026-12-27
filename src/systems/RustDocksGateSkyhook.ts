/**
 * S3566 - The Rust Docks Gate Skyhook. The container is the pendulum: it hangs
 * from a gate hook and only swings clean through the gate while it is under
 * 10 degrees, so you wait out the swing, not a countdown. Start a 3-minute
 * shift for PAY.petty, hold 1 s to swing it through on a clean pass for
 * PAY.petty each; over 25 degrees costs 10 s and raises heat. Six clean
 * swings pay PAY.gig. Pavement at (-480, -480), swing stays on the
 * pavement along x, the lanes of streets x/z = -492 stay free.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -480, CZ = -480;
const NEAR = 300, TOTAL_S = 180, SWINGS = 6, HOLD_S = 1;
const PIVOT_Y = 12.0, CABLE = 8;
const CAR_X = -469, CAR_Z = -480;
const GRAV = 9.81;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class RustDocksGateSkyhook implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // gantry, hook, container, dressing: visible only while a shift is live
  private ownGeos: THREE.BufferGeometry[] = [];
  private hullMat = mats.std({ vertexColors: true, roughness: 0.62, metalness: 0.4 });
  private containerMat = mats.unique({ vertexColors: true, roughness: 0.78, metalness: 0.35 });
  private pivot = new THREE.Group();
  private containerMesh!: THREE.Mesh;
  private ring!: ReturnType<typeof inst.add>;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff8c2a', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = TOTAL_S;
  private swings = 0;
  private deg = 0;
  private degV = 0;
  private sampleDeg = 0;
  private inWindow = false;
  private swingAcc = 0;
  private peakDeg = 0;
  private peakTimer = 0;
  private lastVisible: boolean | null = null;
  private lastRingVis: boolean | null = null;

  constructor(private game: Game) {
    (game as any).rustDocksGateSkyhook = this;
    this.group.name = 'rust-docks-gate-skyhook';
    this.runGroup.name = 'rust-docks-gate-skyhook-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildGantry();
    this.buildHook();
    this.buildContainer();
    this.buildDressing();
    // Rest front: one HOOK sign + one ring at the spot (owner = main group, so it stays when runGroup hides).
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff8c2a, owner: this.group });
    this.spawnPed();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-swing'); });
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Shift called off'); }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'rust docks gate skyhook')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start the shift`);
      return;
    }
    this.active = true;
    this.runGroup.visible = true;
    this.spawnCar();
    this.left = TOTAL_S; this.swings = 0;
    this.deg = THREE.MathUtils.degToRad(30); this.degV = 0;
    this.peakDeg = 30; this.peakTimer = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-gate-skyhook', text: `Swing ${SWINGS} clean passes under 10 degrees` });
    this.game.hud.toast('SKYHOOK LIVE', `Hold 1 s as the container crosses under 10 degrees - ${SWINGS} clean swings pay ${PAY.gig} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private buildGantry() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Feet, legs and feet plates on the pavement (z = -480, 12 m off the road).
    for (const sx of [-1, 1]) {
      put(new THREE.BoxGeometry(1.1, 0.4, 1.6), 0x565b61, CX + sx * 4.6, 0.2, CZ);
      put(new THREE.BoxGeometry(0.5, 12.2, 0.5), 0x8a4a24, CX + sx * 4.6, 6.1, CZ);
      put(new THREE.BoxGeometry(0.5, 12.2, 0.5), 0x6b3a1c, CX + sx * 4.6, 6.1, CZ - 0.55);
      put(new THREE.BoxGeometry(0.34, 3.4, 0.34), 0xb8542a, CX + sx * 4.6, 1.7, CZ - 0.28, 0, 0, sx * 0.35);
    }
    // Top beam, pivot housing, braces and rust trim.
    put(new THREE.BoxGeometry(10.4, 0.7, 1.1), 0x7a3f1e, CX, 12.15, CZ);
    put(new THREE.BoxGeometry(10.4, 0.22, 1.2), 0xd8c9a0, CX, 12.58, CZ);
    put(new THREE.BoxGeometry(1.2, 0.9, 1.2), 0x3a3f45, CX, 11.7, CZ);
    put(new THREE.BoxGeometry(4.2, 0.22, 0.22), 0xb8542a, CX - 2.3, 8.4, CZ, 0, 0, 0.65);
    put(new THREE.BoxGeometry(4.2, 0.22, 0.22), 0xb8542a, CX + 2.3, 8.4, CZ, 0, 0, -0.65);
    put(new THREE.BoxGeometry(0.9, 0.9, 0.9), 0xff8c2a, CX, 12.3, CZ + 0.55);
    put(new THREE.BoxGeometry(0.16, 1.4, 0.16), 0xffb13c, CX - 5.0, 5.2, CZ + 0.55);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    const mesh = new THREE.Mesh(merged, this.hullMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.runGroup.add(mesh);
  }

  private buildHook() {
    this.pivot.position.set(CX, PIVOT_Y, CZ);
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    put(new THREE.BoxGeometry(0.7, 0.5, 0.7), 0xff8c2a, 0, -0.25, 0);
    put(new THREE.CylinderGeometry(0.05, 0.05, CABLE, 6), 0x2b2e33, 0, -CABLE / 2 - 0.45, 0);
    put(new THREE.BoxGeometry(0.5, 0.35, 0.5), 0x3a3f45, 0, -CABLE - 0.55, 0);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.ownGeos.push(merged);
      const hook = new THREE.Mesh(merged, this.hullMat);
      hook.castShadow = false; hook.userData.noBatch = true;
      this.pivot.add(hook);
    }
    this.runGroup.add(this.pivot);
  }

  private buildContainer() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    // Weathered rust-red container, 6 m long along x, hanging below the cable.
    put(new THREE.BoxGeometry(6, 2.6, 2.4), 0xa8431f, 0, -1.35, 0);
    for (let i = 0; i < 9; i++) put(new THREE.BoxGeometry(0.16, 2.6, 2.48), 0x8a3518, -2.6 + i * 0.65, -1.35, 0);
    put(new THREE.BoxGeometry(6.1, 0.18, 2.5), 0x5e2a12, 0, 0.08, 0);
    put(new THREE.BoxGeometry(6.1, 0.22, 2.5), 0x4a4e54, 0, -2.68, 0);
    put(new THREE.BoxGeometry(1.4, 2.4, 0.12), 0x6e3115, 3.06, -1.35, 0);
    put(new THREE.BoxGeometry(1.4, 2.4, 0.12), 0x6e3115, 3.06, -1.35, 0, 0, 0, 0);
    put(new THREE.BoxGeometry(0.18, 2.4, 0.12), 0xd8c9a0, 3.12, -1.35, -0.5);
    put(new THREE.BoxGeometry(0.18, 2.4, 0.12), 0xd8c9a0, 3.12, -1.35, 0.5);
    put(new THREE.BoxGeometry(0.5, 0.3, 0.5), 0x3a3f45, -0.8, 0.3, 0);
    put(new THREE.BoxGeometry(0.5, 0.3, 0.5), 0x3a3f45, 0.8, 0.3, 0);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.ownGeos.push(merged);
    this.containerMesh = new THREE.Mesh(merged, this.containerMat);
    this.containerMesh.position.set(0, -CABLE - 0.72, 0);
    this.containerMesh.castShadow = false;
    this.containerMesh.userData.noBatch = true;
    this.pivot.add(this.containerMesh);
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: CX + 7, y: 4.2, z: CZ - 3.4, rotY: Math.PI / 2, text: 'HOOK', color: 0xff8c2a });
    props.add(this.runGroup, 'lamp', { x: CX + 3, z: CZ + 11 });
    props.add(this.runGroup, 'floodlight', { x: CX + 7, z: CZ + 5, rotY: Math.PI });
    props.add(this.runGroup, 'crates', { x: CX + 6.5, z: CZ + 10.5, rotY: 0.3 });
    props.add(this.runGroup, 'barrels', { x: CX + 9.5, z: CZ + 11.5, rotY: 0.2 });
    props.add(this.runGroup, 'cones', { x: CX, z: CZ + 6.5, rotY: 0 });
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.3));
      m.object.position.set(CX + 2.2, 0, CZ + 4.2);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.runGroup.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private spawnCar() {
    if (this.car) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_X, 0.9, CAR_Z), 0, 0xb8542a);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    const v = this.car; this.car = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
  }

  /** Judge one held swing from the latest 10 Hz sample. */
  private swingIt() {
    if (!this.active || this.disposed) return;
    const deg = Math.abs(THREE.MathUtils.radToDeg(this.sampleDeg));
    if (deg < 10) {
      this.swings++;
      this.degV += 1.1; // operator pushes it through the gate
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'skyhook clean swing' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.swings >= SWINGS) { this.end(true, 'Six clean swings through the gate'); return; }
      this.game.hud.toast(`CLEAN SWING ${this.swings}/${SWINGS}`, `Under 10 degrees - +${PAY.petty} dollars`);
    } else if (deg > 25) {
      this.left = Math.max(0, this.left - 10);
      this.degV += 0.8;
      try { this.game.wanted.addHeat(35); } catch { /* wanted optional */ }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('LANDED OVER 25 DEGREES!', 'The load slewed -10 s and heat rose');
    } else {
      this.degV += 0.7;
      this.game.hud.toast('TOO WIDE', 'Swing under 10 degrees to bank it - wait for the next pass');
    }
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.removeCar();
    this.ring.set(CX, 0.06, CZ, 3); this.ring.setColor(0xff8c2a); this.ring.setVisible(true);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'rust docks gate skyhook' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-gate-skyhook', text: 'Six clean swings' });
      this.game.hud.toast('SKYHOOK BANKED!', `${why} - +${PAY.gig} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-gate-skyhook', text: why });
      this.game.hud.toast('SKYHOOK OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      if (this.lastVisible !== false) { this.lastVisible = false; this.group.visible = false; }
      if (this.active) this.setHud(`SKYHOOK ${this.swings}/${SWINGS} - ${Math.ceil(this.left)}s`);
      return;
    }
    if (this.lastVisible !== true) { this.lastVisible = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);

    // Pendulum physics only while a shift is live; at rest the run group is hidden.
    if (this.active) {
      this.degV += (-(GRAV / CABLE) * Math.sin(this.deg) - this.degV * 0.012) * d;
      this.deg += this.degV * d;
    } else {
      this.deg = 0;
    }
    this.pivot.rotation.z = -this.deg;

    if (dx * dx + dz * dz < 120 * 120) this.ped?.update(dt);

    const p = this.game.player.position;
    const nearGate = Math.hypot(p.x - CX, p.z - CZ) < 7 && !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      if (nearGate) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-skyhook-start', x: CX, y: 1.2, z: CZ, r: 7, priority: 4,
          label: `Work the gate skyhook - ${PAY.petty} dollars, ${SWINGS} clean swings pay ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud('SKYHOOK - tap the prompt to start the swing shift');
      } else this.setHud('');
      this.ring.set(CX, 0.06, CZ, 2.7 + Math.sin(this.game.time * 3) * 0.3);
      if (this.lastRingVis !== true) { this.lastRingVis = true; this.ring.setVisible(true); }
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false, 'The shift ran out'); return; }

    // Swing check at 10 Hz, only while a swing is live: sample the angle,
    // flag the clean window and keep the amplitude alive for the operator.
    this.swingAcc += d;
    if (this.swingAcc >= 0.1) {
      this.swingAcc = 0;
      this.sampleDeg = this.deg;
      this.inWindow = Math.abs(this.sampleDeg) < THREE.MathUtils.degToRad(10);
      const absDeg = Math.abs(THREE.MathUtils.radToDeg(this.deg));
      if (absDeg > this.peakDeg) this.peakDeg = absDeg;
      this.peakTimer += 0.1;
      if (this.peakTimer > 6) {
        if (this.peakDeg < 18) this.degV += this.degV >= 0 ? 0.9 : -0.9;
        this.peakDeg = 0; this.peakTimer = 0;
      }
    }

    if (nearGate) {
      const degNow = Math.round(THREE.MathUtils.radToDeg(this.sampleDeg));
      (this.game as any).interact?.offer({
        id: 'rust-docks-skyhook-swing', x: CX, y: 1.2, z: CZ, r: 7, priority: 4, hold: HOLD_S,
        label: this.inWindow
          ? `Hold to swing ${this.swings + 1}/${SWINGS} - ${degNow} degrees, CLEAN`
          : `Hold to swing ${this.swings + 1}/${SWINGS} - ${degNow} degrees, wait for under 10`,
        act: () => this.swingIt(),
      });
      this.game.frameBlips.push(this.blip);
    }
    const degNow = Math.round(THREE.MathUtils.radToDeg(this.sampleDeg));
    this.setHud(`SKYHOOK ${this.swings}/${SWINGS} - ${Math.ceil(this.left)}s - ${degNow} degrees ${this.inWindow ? 'CLEAN' : 'wait under 10'}`);
    // Ring stays visible throughout; colour/scale mark the clean window.
    if (this.lastRingVis !== this.inWindow) {
      this.lastRingVis = this.inWindow;
      this.ring.setVisible(true);
      this.ring.set(CX, 0.06, CZ, this.inWindow ? 3 : 2.8);
      this.ring.setColor(this.inWindow ? 0xff8c2a : 0x8a5a2e);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, swings: this.swings, degrees: Math.round(THREE.MathUtils.radToDeg(this.sampleDeg)), inWindow: this.inWindow, left: Math.ceil(this.left) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    if (this.ped) { this.ped.object.parent?.remove(this.ped.object); this.ped = null; }
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.containerMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).rustDocksGateSkyhook;
  }
}
