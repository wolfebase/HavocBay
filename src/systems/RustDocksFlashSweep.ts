/**
 * S4055 - Rust Docks flash sweep, pause rebuild.
 * The pause is the catch: the sweep lamp swings along the east strip
 * (x -529..-505, z 300) and pauses over each of 6 spots. Tap the prompt
 * only while it pauses for a clean catch; catching on a moving beam
 * costs 10 s. Start pays PAY.petty for a 120 s sweep; 6 clean catches
 * pay PAY.job. At rest: the SWEEP front, a parked car, props and one ring.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -517, CZ = 300;
const NEAR = 300, NEED = 6, RUN_S = 120;
const SPOTS = [-526, -522, -518, -514, -510, -506];
const RAIL_Y = 4.6;
const MOVE_S = 1.5, PAUSE_S = 2.4;
const SODIUM = 0xffb02e, TEAL = 0x2fb8a6, RUST = 0x8a4a2e;
const _c = new THREE.Color();

export class RustDocksFlashSweep implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private spotRing: InstHandle | null = null;
  private head: THREE.Mesh | null = null;
  private beam: THREE.Mesh | null = null;
  private frontGeo: THREE.BufferGeometry | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private beamMat: THREE.MeshBasicMaterial | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 10 };
  private live = false;
  private timeLeft = 0;
  private catches = 0;
  private paused = false;
  private caughtPause = false;
  private phaseT = 0;
  private fromX = CX;
  private headX = CX;
  private spotIdx = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).rustDocksFlashSweep = this;
    this.group.name = 'rust-docks-flash-sweep';
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: SODIUM, owner: this.group });
    this.spotRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: SODIUM, owner: this.group });
    this.spotRing.setVisible(false);
    this.buildFront();
    this.buildHead();
    // Six PropKit props: neon, lamp, floodlight, cones, barrier, crates.
    props.add(this.group, 'neon', { x: CX, y: 5.3, z: CZ + 0.6, rotY: Math.PI / 2, text: 'SWEEP', color: SODIUM });
    props.add(this.group, 'lamp', { x: -508, z: 294 });
    props.add(this.group, 'floodlight', { x: -526, z: 306, rotY: Math.PI / 2, color: TEAL });
    props.add(this.group, 'cones', { x: -512, z: 306, rotY: Math.PI / 2, color: SODIUM });
    props.add(this.group, 'barrier', { x: -505, z: 295, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: -521, z: 306 });
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-503.5, 0.9, 306), Math.PI / 2, 0x2a6f6a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'flashsweep', name: 'SWEEP', glyph: 'S', bg: '#8a4a2e',
        rows: () => [
          { t: 'Flash Sweep', s: this.live ? `${this.catches}/${NEED} catches - ${Math.ceil(this.timeLeft)}s left` : 'Sweep front on the strip', c: '#ffb02e' },
          { t: this.live ? 'Catch on the pause' : 'Start a sweep', s: this.live ? 'Tap only while the lamp pauses' : `${PAY.petty} dollars entry, ${NEED} clean catches pays ${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, catches: this.catches, timeLeft: this.live ? Math.ceil(this.timeLeft) : 0, paused: this.paused, headX: Math.round(this.headX * 10) / 10 };
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'rust docks flash sweep')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true;
    this.timeLeft = RUN_S;
    this.catches = 0;
    this.spotIdx = 0;
    this.fromX = SPOTS[0];
    this.headX = SPOTS[0];
    this.paused = true;
    this.caughtPause = false;
    this.phaseT = PAUSE_S;
    this.spotRing?.setVisible(true);
    this.spotRing?.set(SPOTS[0], 0.06, CZ, 2);
    this.spotRing?.setColor(SODIUM);
    if (this.beam) this.beam.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-flash-sweep', text: 'Catch the light on the pause' });
    this.game.hud.toast('FLASH SWEEP!', `Catch ${NEED} lights while the sweep pauses - ${PAY.job} dollars`);
    this.playSound('whoosh_001', 0.6);
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.paused = false;
    if (this.beam) this.beam.visible = false;
    this.spotRing?.setVisible(false);
    if (this.lampMat) this.lampMat.emissiveIntensity = 1.1;
    if (this.beamMat) this.beamMat.opacity = 0;
    this.setHud('');
  }

  private end(success: boolean) {
    const wasLive = this.live;
    const caught = this.catches;
    this.stop();
    if (!wasLive) return;
    if (success) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-flash-sweep' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'flash sweep - 6 clean catches' });
      this.game.hud.toast('SWEEP BANKED!', `All ${NEED} caught on the pause - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-flash-sweep' });
      this.game.hud.toast('SWEEP OVER', `Caught ${caught}/${NEED} on the pause`);
    }
    this.playSound(success ? 'confirmation_001' : 'error_004', 0.5);
  }

  private tryCatch() {
    if (!this.live || this.disposed || this.caughtPause) return;
    if (!this.paused) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(15);
      this.game.bus.emit('crime', { kind: 'flash-sweep-moving-catch', heat: 15, position: this.game.player.position.clone() });
      this.game.hud.toast('MOVING BEAM!', '10 s gone - wait for the pause');
      this.playSound('error_004', 0.5);
      if (this.timeLeft <= 0) this.end(false);
      return;
    }
    this.caughtPause = true;
    this.catches++;
    this.spotRing?.setColor(0x3cdc5a);
    this.game.hud.toast(`CLEAN CATCH ${this.catches}/${NEED}`, this.paused ? 'Caught on the pause' : '');
    this.playSound('confirmation_001', 0.5);
    if (this.catches >= NEED) this.end(true);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    if (!this.live) {
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) < 36) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-flash-sweep-start', x: CX, y: 1, z: CZ, r: 4, priority: 4,
          label: `Start the sweep - ${PAY.petty} dollars, ${NEED} catches pays ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    const d = Math.min(dt, 0.05);
    this.timeLeft -= d;
    this.phaseT -= d;
    if (this.paused) {
      if (this.phaseT <= 0) {
        this.paused = false;
        this.fromX = SPOTS[this.spotIdx];
        this.phaseT = MOVE_S;
      }
    } else {
      const t = 1 - Math.max(0, this.phaseT) / MOVE_S;
      const next = SPOTS[(this.spotIdx + 1) % NEED];
      this.headX = this.fromX + (next - this.fromX) * t;
      if (this.phaseT <= 0) {
        this.spotIdx = (this.spotIdx + 1) % NEED;
        this.headX = SPOTS[this.spotIdx];
        this.paused = true;
        this.caughtPause = false;
        this.phaseT = PAUSE_S;
        this.spotRing?.set(SPOTS[this.spotIdx], 0.06, CZ, 2);
        this.spotRing?.setColor(SODIUM);
      }
    }
    if (this.head) this.head.position.set(this.headX, RAIL_Y - 0.35, CZ);
    if (this.beam) {
      this.beam.position.set(this.headX, (RAIL_Y - 0.35) / 2, CZ);
      this.beam.scale.y = RAIL_Y - 0.35;
    }
    if (this.lampMat) this.lampMat.emissiveIntensity = this.paused ? 1.7 + Math.sin(this.game.time * 10) * 0.7 : 1.15;
    if (this.beamMat) this.beamMat.opacity = this.paused ? 0.32 : 0.13;
    const sx = SPOTS[this.spotIdx];
    if (!this.game.player.vehicle && !this.game.dead && (p.x - sx) * (p.x - sx) + (p.z - CZ) * (p.z - CZ) < 12.25) {
      (this.game as any).interact?.offer({
        id: 'rust-docks-flash-sweep-catch', x: sx, y: 1, z: CZ, r: 3.5, priority: 6,
        label: this.paused ? `CATCH THE LIGHT! ${this.catches + 1}/${NEED} - paused` : `Catch the light - moving beam, -10 s`,
        act: () => this.tryCatch(),
      });
    }
    this.setHud(`SWEEP ${this.catches}/${NEED} - ${Math.ceil(this.timeLeft)}s  ${this.paused ? 'PAUSED - CATCH NOW' : 'Beam moving...'}`);
    if (this.timeLeft <= 0) this.end(this.catches >= NEED);
    this.game.frameBlips.push(this.blip);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      geo.toNonIndexed();
      const n = geo.attributes.position.count;
      const col = new Float32Array(n * 3);
      _c.set(hex);
      for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      if (rx || ry || rz) geo.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
      geo.translate(x, y, z);
      parts.push(geo);
    };
    // Two lamp masts, feet, and the strip rail the sweep head rides on.
    for (const mx of [-529, -505]) {
      add(new THREE.BoxGeometry(0.35, 5, 0.35), RUST, mx, 2.5, CZ);
      add(new THREE.BoxGeometry(1.2, 0.3, 1.2), 0x4a3220, mx, 0.15, CZ);
      add(new THREE.BoxGeometry(0.5, 0.5, 0.5), TEAL, mx, 4.4, CZ + 0.28);
    }
    add(new THREE.BoxGeometry(24.6, 0.3, 0.3), 0x3a3f45, CX, RAIL_Y, CZ);
    add(new THREE.BoxGeometry(24.6, 0.12, 0.12), TEAL, CX, RAIL_Y - 0.26, CZ);
    add(new THREE.BoxGeometry(3.4, 0.14, 0.14), 0x565d66, -527.2, 4.15, CZ, 0, 0, 0.55);
    add(new THREE.BoxGeometry(3.4, 0.14, 0.14), 0x565d66, -506.8, 4.15, CZ, 0, 0, -0.55);
    // Centre front-lamp housing with teal trim.
    add(new THREE.BoxGeometry(1.6, 0.5, 0.5), 0x22262b, CX, RAIL_Y - 0.35, CZ + 0.15);
    add(new THREE.BoxGeometry(1.7, 0.1, 0.55), TEAL, CX, RAIL_Y + 0.06, CZ + 0.15);
    // Ground strip rail and one marker sleeper under each catch spot.
    add(new THREE.BoxGeometry(24, 0.12, 0.35), TEAL, CX, 0.06, CZ);
    for (const sx of SPOTS) add(new THREE.BoxGeometry(0.5, 0.1, 0.9), RUST, sx, 0.05, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.45 }));
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildHead() {
    this.lampMat = mats.unique({ color: 0x332211, emissive: SODIUM, emissiveIntensity: 1.1, roughness: 0.4, metalness: 0.3 });
    this.head = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.45, 0.45), this.lampMat);
    this.head.position.set(CX, RAIL_Y - 0.35, CZ);
    this.head.castShadow = false;
    this.group.add(this.head);
    const front = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.2, 0.1), this.lampMat);
    front.position.set(CX, RAIL_Y - 0.35, CZ + 0.45);
    front.castShadow = false;
    this.group.add(front);
    this.beamMat = mats.uniqueBasic({ color: SODIUM, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
    this.beam = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1, 1.1), this.beamMat);
    this.beam.position.set(CX, (RAIL_Y - 0.35) / 2, CZ);
    this.beam.scale.y = RAIL_Y - 0.35;
    this.beam.visible = false;
    this.beam.castShadow = false;
    this.beam.renderOrder = 2;
    this.group.add(this.beam);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private playSound(file: string, volume: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove();
    this.ring = null;
    this.spotRing?.remove();
    this.spotRing = null;
    this.frontGeo?.dispose();
    this.head?.geometry.dispose();
    this.beam?.geometry.dispose();
    this.lampMat?.dispose();
    this.beamMat?.dispose();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).rustDocksFlashSweep;
  }
}
