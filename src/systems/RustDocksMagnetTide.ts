/**
 * S4406 - The Rust Docks Magnet Tide at (-629, 220). The quay only lifts while
 * every magnet still hangs, so keep the whole row hanging and never chase one.
 * Six magnets hang from a tide rail; tap to hang one only while a neighbour
 * still hangs (hanging with no neighbour hanging costs 10 s). Sway grows while
 * hung and a magnet that sways too far drops. Six clean hangs bank the tide:
 * PAY.gig and 25 heat cleared. One start offer (PAY.petty), 3-minute tide.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -629, CZ = 220;
const NEAR = 300;
const N = 6;
const X0 = CX - 10, STEP = 4; // magnet centres: -639 .. -619
const TIDE_SECONDS = 180;
const DROP_AMP = 1.05; // sway amplitude past which a hung magnet drops
const _m = new THREE.Matrix4();
const _e = new THREE.Euler();
const _q = new THREE.Quaternion();

interface Magnet {
  x: number;
  hung: boolean;
  amp: number; // sway amplitude, grows while hung
  phase: number; // sway clock, aligned to a neighbour on a clean hang
  group: THREE.Group;
  cable: THREE.Mesh;
  body: THREE.Mesh;
}

export class RustDocksMagnetTide implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private cleans = 0;
  private stepAcc = 0; // 10 Hz step check, only while live
  private elapsed = 0;
  private magnets: Magnet[] = [];
  private wash!: InstHandle;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffaa33, emissiveIntensity: 0.6 });
  private lampMesh!: THREE.Mesh;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private carSpawned = false;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private lastAllHung = false;

  constructor(private game: Game) {
    (game as any).rustDocksMagnetTide = this;
    this.group.name = 'rust-docks-magnet-tide';
    this.game.gfx.scene.add(this.group);
    this.buildRail();
    this.buildMagnets();
    this.buildProps();
    this.wash = inst.add('disc', { x: CX, y: 0.06, z: CZ, sx: 26, sy: 1, sz: 10, color: 0x35e0ff, owner: this.group });
    this.wash.setVisible(false);
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.61));
    this.ped.object.position.set(CX + 2, 0, CZ - 6.5);
    this.ped.object.rotation.y = Math.PI;
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'magnettide', name: 'MAGNET TIDE', glyph: 'M', bg: '#2a6f6a',
        rows: () => [
          { t: 'Rust Docks Magnet Tide', s: this.active ? `${this.cleans}/6 clean hangs - ${Math.ceil(this.timeLeft)}s left` : `Start a tide - ${PAY.petty} dollars, keep all 6 magnets hanging`, c: '#35e0ff' },
          { t: this.active ? 'Hang magnets in step' : 'Start the tide', s: this.active ? 'Hang a magnet while its neighbour still hangs' : 'Six clean hangs pay 300 dollars and clear 25 heat', act: () => { if (!this.active) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildRail() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const gg = g.toNonIndexed();
      gg.applyMatrix4(_m.compose(new THREE.Vector3(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), new THREE.Vector3(1, 1, 1)));
      parts.push(gg);
    };
    // Tide rail along the quay: posts, beam and cross braces, one rust mesh.
    for (let i = 0; i < N; i++) {
      const x = X0 + i * STEP;
      push(new THREE.BoxGeometry(0.55, 8.4, 0.55), x, 4.2, CZ - 3.4);
      push(new THREE.BoxGeometry(0.45, 8.4, 0.45), x, 4.2, CZ + 3.4);
      push(new THREE.BoxGeometry(0.4, 7.6, 0.4), x, 3.8, CZ, Math.PI / 4, 0, 0);
    }
    push(new THREE.BoxGeometry(27, 0.9, 0.7), CX, 8.2, CZ - 3.4);
    push(new THREE.BoxGeometry(27, 0.9, 0.7), CX, 8.2, CZ + 3.4);
    push(new THREE.BoxGeometry(27, 0.7, 0.6), CX, 7.6, CZ);
    // Quay deck strip and kerb, same mesh.
    push(new THREE.BoxGeometry(27, 0.18, 9.6), CX, 0.09, CZ);
    push(new THREE.BoxGeometry(27, 0.5, 0.6), CX, 0.25, CZ - 4.9);
    push(new THREE.BoxGeometry(27, 0.5, 0.6), CX, 0.25, CZ + 4.9);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x7a4a2e, roughness: 0.85, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // Tide lamp: one unique emissive material, on a slim pole at the quay end.
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 4.2, 6), mats.std({ color: 0x555a60, roughness: 0.5, metalness: 0.7 }));
    pole.position.set(CX - 12.6, 2.1, CZ + 4.2);
    this.group.add(pole);
    this.lampMesh = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), this.lampMat);
    this.lampMesh.position.set(CX - 12.6, 4.4, CZ + 4.2);
    this.group.add(this.lampMesh);
  }

  private buildMagnets() {
    const cableGeo = new THREE.CylinderGeometry(0.05, 0.05, 3.4, 6);
    const bodyGeo = new THREE.BoxGeometry(1.15, 0.75, 1.15);
    const headGeo = new THREE.CylinderGeometry(0.3, 0.42, 0.4, 8);
    for (let i = 0; i < N; i++) {
      const x = X0 + i * STEP;
      const g = new THREE.Group();
      g.position.set(x, 7.6, CZ);
      const cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x2b2e33, roughness: 0.6, metalness: 0.6 }));
      cable.position.y = -1.7;
      const body = new THREE.Mesh(bodyGeo, mats.std({ color: 0xb03a1e, roughness: 0.55, metalness: 0.4 }));
      body.position.y = -3.5;
      const head = new THREE.Mesh(headGeo, mats.std({ color: 0x35e0ff, roughness: 0.35, metalness: 0.5, emissive: 0x1a6f7a, emissiveIntensity: 0.7 }));
      head.position.y = -4.15;
      g.add(cable, body, head);
      this.group.add(g);
      this.magnets.push({ x, hung: false, amp: 0, phase: i * 0.7, group: g, cable, body });
    }
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: CX + 12.6, y: 4.2, z: CZ + 4.6, text: 'MAGNET', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 12.6, z: CZ - 4.6 });
    props.add(this.group, 'floodlight', { x: CX - 12.6, z: CZ - 4.6 });
    props.add(this.group, 'crates', { x: CX - 12.4, z: CZ + 3.2, rotY: 0.35 });
    props.add(this.group, 'barrier', { x: CX + 11.4, z: CZ - 4.2, rotY: Math.PI / 2 });
    props.add(this.group, 'barrier', { x: CX + 11.4, z: CZ + 4.2, rotY: Math.PI / 2 });
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'magnet tide')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.active = true;
    this.timeLeft = TIDE_SECONDS;
    this.cleans = 0;
    this.elapsed = 0;
    this.stepAcc = 0;
    for (const m of this.magnets) { m.hung = false; m.amp = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-magnet-tide', text: 'Keep all 6 magnets hanging' });
    this.game.hud.toast('MAGNET TIDE', 'Hang each magnet while a neighbour hangs');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.wash.setVisible(false);
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private hang(i: number) {
    if (!this.active) return;
    const m = this.magnets[i];
    if (m.hung) return;
    const left = i > 0 ? this.magnets[i - 1] : null;
    const right = i < N - 1 ? this.magnets[i + 1] : null;
    const neighbour = (left && left.hung) ? left : (right && right.hung) ? right : null;
    m.hung = true;
    m.amp = 0.12;
    if (neighbour) {
      m.phase = neighbour.phase; // hang into step with the neighbour
      this.cleans++;
      this.game.hud.toast('IN STEP', `${this.cleans}/6 clean hangs`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(m.x, 2, CZ) });
      if (this.cleans >= N) this.bank();
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('DROPPED NEIGHBOUR', 'No neighbour hanging - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(m.x, 2, CZ) });
    }
  }

  private bank() {
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'magnet tide' });
    try {
      const w = this.game.wanted;
      if (w && typeof w.heat === 'number') w.heat = Math.max(0, w.heat - 25);
    } catch { /* wanted optional */ }
    this.game.hud.toast('TIDE BANKED', `${PAY.gig} dollars - 25 heat cleared`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-magnet-tide' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
    this.stop();
  }

  private stepCheck() {
    // 10 Hz while live: sway grows, over-swayed magnets drop.
    for (let i = 0; i < N; i++) {
      const m = this.magnets[i];
      if (!m.hung) continue;
      m.amp += 0.085;
      if (m.amp > DROP_AMP) {
        m.hung = false;
        m.amp = 0;
        this.game.hud.toast('MAGNET DROPPED', 'Hang it again while a neighbour hangs');
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(m.x, 2, CZ) });
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    if (this.active) {
      this.elapsed += d;
      this.timeLeft -= d;
      if (this.timeLeft <= 0) {
        this.game.hud.toast('TIDE SPENT', `Only ${this.cleans}/6 clean hangs`);
        this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-magnet-tide' });
        this.stop();
      }
    }
    if (this.active) {
      this.stepAcc += d;
      if (this.stepAcc >= 0.1) { this.stepAcc = 0; this.stepCheck(); }
      const all = this.magnets.every((m) => m.hung);
      if (all && !this.lastAllHung) this.game.hud.toast('QUAY LIFTS', 'Every magnet hangs - the tide lifts');
      this.lastAllHung = all;
      this.wash.setVisible(all); // the lift wash stays over the quay only while every magnet hangs
      this.lampMat.emissiveIntensity = all ? 2.2 : 1.1 + Math.sin(this.elapsed * 3) * 0.4;
    } else {
      this.lampMat.emissiveIntensity = 0.6 + Math.sin(this.game.time * 1.5) * 0.25;
    }
    // Sway every magnet; hung ones ride high on the rail, dropped ones hang low.
    for (let i = 0; i < N; i++) {
      const m = this.magnets[i];
      const target = m.hung ? 7.6 : 5.2;
      m.group.position.y += (target - m.group.position.y) * Math.min(1, d * 3);
      const amp = m.hung ? m.amp : 0.25;
      m.group.rotation.z = Math.sin(this.game.time * 1.7 + m.phase) * amp * 0.16;
      m.group.rotation.x = Math.cos(this.game.time * 1.3 + m.phase * 0.8) * amp * 0.1;
    }
    if (this.carSpawned && this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      // parked car stays put; nothing to animate
    }
    if (!this.carSpawned && dx * dx + dz * dz < 120 * 120) {
      this.carSpawned = true;
      try {
        this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 19, 0.9, CZ + 6), 0, 0x2a6f6a);
        this.car.input.handbrake = true;
      } catch { this.car = null; }
    }
    if (this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(d);
    this.game.frameBlips.push(this.blip);
    if (!this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if (!this.active) {
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
          (this.game as any).interact?.offer({
            id: 'rust-docks-magnet-tide-start', x: CX, y: 1, z: CZ, r: 7, priority: 3,
            label: `Start magnet tide - ${PAY.petty} dollars`,
            act: () => this.start(),
          });
        }
      } else {
        for (let i = 0; i < N; i++) {
          const m = this.magnets[i];
          if (m.hung) continue;
          if ((p.x - m.x) ** 2 + (p.z - CZ) ** 2 < 16) {
            (this.game as any).interact?.offer({
              id: `rust-docks-magnet-tide-hang-${i}`, x: m.x, y: 1, z: CZ, r: 4, priority: 4,
              label: 'Hang magnet',
              act: () => this.hang(i),
            });
          }
        }
      }
    }
    this.setHud(this.active ? `MAGNET TIDE ${this.cleans}/6 clean - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : '');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, cleans: this.cleans, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), hung: this.magnets.filter((m) => m.hung).length };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.wash?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).rustDocksMagnetTide;
  }
}
