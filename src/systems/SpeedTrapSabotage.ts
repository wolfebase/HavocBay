import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const ROAD_X = 328, CZ = 205, CX = 339; // road runs along z at x=328; camera post on the pavement 11 m east
const NEAR = 300;
const RUN_TIME = 120, GOAL = 6, FLASH_COST = 10;
const FLASH_DUR = 0.4, CYCLE_T = 4.0; // shutter: 0.4 s flash, then dark - work only in the dark
const WORK_LOCK = 1.2;
const _p = new THREE.Vector3();
const _c = new THREE.Color();

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = _c.setHex(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SpeedTrapSabotage implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private flashOrb: InstHandle | null = null;
  private flashMat = mats.unique({ color: 0x111111, emissive: 0xfff2d0, emissiveIntensity: 0.4 });
  private postGeo: THREE.BufferGeometry | null = null;
  private headGeo: THREE.BufferGeometry | null = null;
  private parked: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b8a', size: 8 };
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private works = 0;
  private cycleT = 0;
  private flashActive = false;
  private workLock = 0;
  private wins = 0;
  private phoneDone = false;

  constructor(private game: Game) {
    (game as any).speedTrapSabotage = this;
    this.group.name = 'speed-trap-sabotage';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xff3b8a, owner: this.group });
    this.ring.setVisible(false);
    this.flashOrb = inst.add('orb', { x: CX - 0.6, y: 4.1, z: CZ, scale: 1.4, color: 0xfff6d8, owner: this.group });
    this.flashOrb.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.spawnParked();
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.finish(false); });
    this.registerPhone();
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function' || this.phoneDone) return;
    this.phoneDone = true;
    phone.registerApp({
      key: 'speed-trap', name: 'SPEED TRAP', glyph: 'T', bg: '#8f1f5a',
      rows: () => [
        { t: 'Speed Trap Sabotage', s: this.running ? `Works ${this.works}/${GOAL} - ${this.flashActive ? 'FLASH' : 'dark'} - ${Math.ceil(this.timeLeft)}s` : `Work between flashes - 6 clean works pay ${PAY.job} dollars`, c: '#ff3b8a' },
        { t: 'Start sabotage', s: this.running ? 'Sabotage live - hold to work while dark' : `120 s round, ${PAY.petty} dollars a clean work`, act: () => this.start() },
      ],
    });
  }

  private build() {
    // Six PropKit props, pavement only (x >= 338, clear of both lanes).
    props.add(this.group, 'neon', { x: 341, y: 3.6, z: CZ, rotY: -Math.PI / 2, text: 'TRAP', color: 0xff3b8a });
    props.add(this.group, 'lamp', { x: 341, z: CZ + 6, color: 0xffe0b0 });
    props.add(this.group, 'floodlight', { x: 340.5, z: CZ - 6, rotY: -Math.PI / 2, color: 0x35e0ff });
    props.add(this.group, 'sign', { x: 341, z: CZ + 4.5, rotY: -Math.PI / 2, text: 'TRAP\nZONE', color: 0xff3b8a });
    props.add(this.group, 'cones', { x: 340.5, z: CZ - 3, rotY: Math.PI / 2, color: 0xff5a1f });
    props.add(this.group, 'crates', { x: 341.5, z: CZ - 9, rotY: 0.25, color: 0xb5792e });
    // Grey camera post: foot, pole, arm, head housing - one merged vertex-coloured mesh.
    const parts: THREE.BufferGeometry[] = [];
    const foot = tinted(new THREE.BoxGeometry(0.7, 0.25, 0.7).toNonIndexed(), 0x3a3d42); foot.translate(CX, 0.12, CZ); parts.push(foot);
    const pole = tinted(new THREE.CylinderGeometry(0.09, 0.11, 4.2, 8).toNonIndexed(), 0x6b7076); pole.translate(CX, 2.1, CZ); parts.push(pole);
    const arm = tinted(new THREE.BoxGeometry(0.9, 0.12, 0.12).toNonIndexed(), 0x6b7076); arm.translate(CX - 0.3, 4.0, CZ); parts.push(arm);
    const housing = tinted(new THREE.BoxGeometry(0.7, 0.45, 0.34).toNonIndexed(), 0x8a8f96); housing.translate(CX - 0.45, 4.1, CZ); parts.push(housing);
    const trim = tinted(new THREE.BoxGeometry(0.74, 0.08, 0.38).toNonIndexed(), 0x35e0ff); trim.translate(CX - 0.45, 3.84, CZ); parts.push(trim);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.postGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Flash head lens + post lamp on ONE unique emissive material (pulsed together).
    const headParts: THREE.BufferGeometry[] = [];
    const lens = new THREE.BoxGeometry(0.06, 0.3, 0.5).toNonIndexed(); lens.translate(CX - 0.82, 4.1, CZ); headParts.push(lens);
    const lamp = new THREE.BoxGeometry(0.16, 0.16, 0.16).toNonIndexed(); lamp.translate(CX, 4.3, CZ); headParts.push(lamp);
    const head = mergeGeometries(headParts, false);
    headParts.forEach((g) => g.dispose());
    if (head) {
      this.headGeo = head;
      const mesh = new THREE.Mesh(head, this.flashMat);
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private spawnParked() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(341, 0.9, 196), 0, 0xff3b8a);
      if (v) { v.driver = null; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.parked = v; }
    } catch { this.parked = null; }
  }

  start() {
    if (this.running || this.disposed || this.game.dead) return;
    this.running = true;
    this.timeLeft = RUN_TIME; this.works = 0; this.workLock = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'speed-trap-sabotage', text: `Work the trap between flashes - ${GOAL} clean works pay ${PAY.job} dollars` });
    this.game.hud.toast('SPEED TRAP SABOTAGE', `Hold to work only while the flash is dark - ${GOAL} clean works in 120 s, ${PAY.job} dollars`);
    this.setHud(`TRAP 0/${GOAL} - dark - 120s`);
  }

  stop() { if (this.running) this.finish(false); }
  cancel() { this.stop(); }
  busy() { return this.running; }

  private work() {
    if (!this.running || this.disposed) return;
    this.workLock = WORK_LOCK;
    if (this.flashActive) {
      this.timeLeft = Math.max(0, this.timeLeft - FLASH_COST);
      this.game.hud.toast('FLASHED!', `Caught working in the flash - ${FLASH_COST} s lost`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.7, position: _p.set(CX, 2, CZ) }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.finish(false);
      return;
    }
    this.works++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'trap work between flashes' });
    this.game.hud.toast(`CLEAN WORK ${this.works}/${GOAL}`, `+${PAY.petty} dollars - flash dark`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _p.set(CX, 1, CZ) }); } catch { /* optional */ }
    if (this.works >= GOAL) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.running) { this.setHud(''); return; }
    this.running = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'speed-trap-sabotage' });
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'speed trap sabotage' });
      this.game.hud.toast('TRAP BEATEN', `${GOAL} clean works - +${PAY.job} dollars`);
    } else {
      this.game.hud.toast('TRAP STILL STANDING', `${this.works}/${GOAL} clean works - no bonus`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    // The shutter: the parked car sits in the frame, so the head fires on its cycle.
    this.cycleT += d;
    this.flashActive = (this.cycleT % CYCLE_T) < FLASH_DUR;
    this.flashMat.emissiveIntensity = this.flashActive ? 3.2 : 0.35 + 0.15 * Math.sin(this.cycleT * 3);
    this.flashOrb?.setVisible(this.flashActive);
    if (this.workLock > 0) this.workLock -= d;
    const p = this.game.player.position;
    const nearPost = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    this.ring?.setVisible(!this.running && nearPost);

    if (this.running) {
      this.game.frameBlips.push(this.blip);
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      this.setHud(`TRAP ${this.works}/${GOAL} - ${this.flashActive ? 'FLASH!' : 'dark'} - ${Math.ceil(this.timeLeft)}s`);
      if (!this.game.dead && !this.game.player.vehicle && nearPost && this.workLock <= 0) {
        (this.game as any).interact?.offer({
          id: 'speed-trap-work', x: CX, y: 1, z: CZ, r: 5, priority: 5, hold: 1,
          label: this.flashActive ? `FLASH - hold anyway? costs ${FLASH_COST}s - ${this.works}/${GOAL}` : `Hold: work the trap ${this.works}/${GOAL} - dark, +${PAY.petty} dollars`,
          act: () => this.work(),
        });
      }
      return;
    }
    if (nearPost && !this.game.dead && !this.game.player.vehicle) {
      (this.game as any).interact?.offer({
        id: 'speed-trap-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
        label: `Start trap sabotage - 6 works between flashes, ${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud(`TRAP - work between flashes, 6 clean works pay ${PAY.job} dollars - wins ${this.wins}`);
    } else if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 8100) {
      this.setHud('TRAP - hold to work only while the flash is dark');
    } else this.setHud('');
  }

  debug() {
    return { active: this.running, visible: this.group.visible, works: this.works, flash: this.flashActive, timeLeft: Math.ceil(this.timeLeft), wins: this.wins, parked: !!this.parked };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) {
      try { this.game.removeVehicle(this.parked); } catch { /* gone */ }
    }
    this.parked = null;
    this.ring?.remove();
    this.flashOrb?.remove();
    this.postGeo?.dispose();
    this.headGeo?.dispose();
    this.flashMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).speedTrapSabotage;
  }
}
