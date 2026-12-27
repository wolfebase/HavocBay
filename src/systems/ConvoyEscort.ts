/**
 * S3549 - Convoy Escort, rebuilt as a guarded Rust Docks gate (-369, 33).
 * The beacon is the shield: a checkpoint only clears while the gate beacon
 * is sweeping. One offer starts a 120-second escort; hold to work 1 s at the
 * checkpoint board under the sweep for PAY.petty. A dark checkpoint costs
 * 10 s and raises heat. Six checkpoints bank PAY.gig.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';

const CX = -369, CZ = 33;
const NEAR = 300;
const RUN_LEN = 120;
const NEED = 6;
const HOLD = 1;

export class ConvoyEscort implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private beacon = new THREE.Group(); // sweeping head, rotated in update
  private beaconMat: THREE.MeshStandardMaterial;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private cleared = 0;
  private vans: Vehicle[] = [];
  private cageGeos: THREE.BufferGeometry[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private blip = { x: CX, z: CZ, color: '#ffb02e', size: 10 };

  constructor(private game: Game) {
    (game as any).convoy = this;
    this.group.name = 'convoy-escort';
    this.beaconMat = mats.unique({ color: 0x332211, emissive: 0xffa81e, emissiveIntensity: 1.4, roughness: 0.4, metalness: 0.2 });
    this.buildGate();
    this.buildProps();
    this.beacon.position.set(CX, 5.1, CZ);
    this.beacon.add(this.makeBeaconHead());
    this.group.add(this.beacon);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 6, scale: 3, color: 0x2fd8c8, owner: this.group });
    this.game.gfx.scene.add(this.group);
    const host = typeof document !== 'undefined' ? (document.getElementById('ui') ?? document.body) : null;
    if (host && this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'convoy', name: 'CONVOY', glyph: 'C', bg: '#39434e', rows: () => [{
          t: 'Convoy Escort', s: this.active ? `Checkpoint ${this.cleared}/${NEED} - ${Math.ceil(this.left)}s left` : 'Guarded gate - 120s escort, sweep only',
          act: () => { if (!this.active) this.startRun(); },
        }] });
      } catch { /* phone app optional */ }
    }
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, cleared: this.cleared, left: this.active ? Math.ceil(this.left) : 0, vans: this.vans.length };
  }

  // One merged rusted arch + guard hut + checkpoint board, vertex-coloured.
  private buildGate() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, yaw = 0, rx = 0, rz = 0) => {
      if (yaw) geo.rotateY(yaw);
      if (rx) geo.rotateX(rx);
      if (rz) geo.rotateZ(rz);
      geo.translate(x, y, z);
      parts.push(geo.toNonIndexed());
    };
    const col = (geo: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return geo;
    };
    const RUST = 0x7a4a2a, DARK = 0x2e2a26, TEAL = 0x1f7a74, CONC = 0x6b6f72, GOLD = 0xb8862a;
    // Arch posts + beam + braces (span x, show spot looks along -z at the beam).
    add(col(new THREE.BoxGeometry(0.7, 5.2, 0.7), RUST), CX - 5.2, 2.6, CZ);
    add(col(new THREE.BoxGeometry(0.7, 5.2, 0.7), RUST), CX + 5.2, 2.6, CZ);
    add(col(new THREE.BoxGeometry(11.6, 0.7, 0.8), RUST), CX, 5.45, CZ);
    add(col(new THREE.BoxGeometry(11.6, 0.3, 0.3), TEAL), CX, 5.05, CZ + 0.45);
    add(col(new THREE.BoxGeometry(1.1, 0.5, 0.9), DARK), CX - 5.2, 0.25, CZ);
    add(col(new THREE.BoxGeometry(1.1, 0.5, 0.9), DARK), CX + 5.2, 0.25, CZ);
    add(col(new THREE.BoxGeometry(0.25, 5.6, 0.25), DARK), CX - 4.6, 2.8, CZ + 0.5, 0, 0, 0.35);
    add(col(new THREE.BoxGeometry(0.25, 5.6, 0.25), DARK), CX + 4.6, 2.8, CZ + 0.5, 0, 0, -0.35);
    // Lamp housing under the beam (the breathing light is the beacon head).
    add(col(new THREE.BoxGeometry(1.6, 0.5, 1.2), DARK), CX, 4.85, CZ);
    add(col(new THREE.BoxGeometry(1.2, 0.18, 0.9), GOLD), CX, 4.55, CZ);
    // Guard hut on the west side, window facing the gate.
    add(col(new THREE.BoxGeometry(3.2, 2.4, 2.4), RUST), CX - 9.5, 1.2, CZ + 1);
    add(col(new THREE.BoxGeometry(3.6, 0.25, 2.8), DARK), CX - 9.5, 2.55, CZ + 1);
    add(col(new THREE.BoxGeometry(0.9, 1.1, 0.1), TEAL), CX - 7.85, 1.55, CZ + 1);
    add(col(new THREE.BoxGeometry(0.8, 2.0, 0.1), DARK), CX - 8.6, 1.0, CZ + 2.25);
    add(col(new THREE.BoxGeometry(0.5, 0.5, 0.5), DARK), CX - 9.5, 2.9, CZ + 1);
    // Checkpoint board on the east side, facing +z toward the show spot.
    add(col(new THREE.BoxGeometry(0.18, 2.6, 0.18), DARK), CX + 6.4, 1.3, CZ + 5.6);
    add(col(new THREE.BoxGeometry(0.18, 2.6, 0.18), DARK), CX + 9.4, 1.3, CZ + 5.6);
    add(col(new THREE.BoxGeometry(3.6, 1.5, 0.14), TEAL), CX + 7.9, 2.9, CZ + 5.6);
    add(col(new THREE.BoxGeometry(3.3, 0.25, 0.16), GOLD), CX + 7.9, 2.35, CZ + 5.6);
    // Staging pad + kerbs.
    add(col(new THREE.BoxGeometry(12, 0.12, 10), CONC), CX, 0.06, CZ + 1);
    add(col(new THREE.BoxGeometry(0.6, 0.45, 0.6), CONC), CX - 6, 0.22, CZ + 6.4);
    add(col(new THREE.BoxGeometry(0.6, 0.45, 0.6), CONC), CX + 6, 0.22, CZ + 6.4);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
    mesh.name = 'convoy-gate';
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private makeBeaconHead(): THREE.Group {
    const head = new THREE.Group();
    const barGeo = new THREE.BoxGeometry(3.4, 0.28, 0.28);
    const bar = new THREE.Mesh(barGeo, this.beaconMat);
    bar.castShadow = false;
    head.add(bar);
    const mastGeo = new THREE.CylinderGeometry(0.09, 0.12, 0.7, 8);
    const mast = new THREE.Mesh(mastGeo, this.beaconMat);
    mast.position.y = -0.4;
    head.add(mast);
    this.myGeos.push(barGeo, mastGeo);
    return head;
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: CX, y: 5.45, z: CZ + 0.55, text: 'CONVOY', color: 0x2fd8c8 });
    props.add(this.group, 'lamp', { x: CX - 5.8, z: CZ - 4.5, color: 0xffb02e });
    props.add(this.group, 'floodlight', { x: CX + 6.2, z: CZ - 4.2, color: 0xffe6a0 });
    props.add(this.group, 'sign', { x: CX + 7.9, z: CZ + 6.9, text: 'CHECKPOINT\nSWEEP ONLY', color: 0xffb02e });
    props.add(this.group, 'cones', { x: CX - 4, z: CZ + 8.2, rotY: Math.PI / 2, color: 0xff6a2a });
    props.add(this.group, 'stall', { x: CX - 9.5, z: CZ + 8.5, rotY: Math.PI / 2, text: 'ESCORT DESK', color: 0x2fd8c8 });
  }

  private sweeping() {
    return Math.sin(this.game.time * 1.1) > 0.3;
  }

  private startRun() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.left = RUN_LEN;
    this.cleared = 0;
    const spots: [number, number, number][] = [[CX - 4.2, CZ, Math.PI / 2], [CX + 4.2, CZ, Math.PI / 2]];
    const paints = [0x37414a, 0x59636e];
    for (let i = 0; i < 2; i++) {
      const v = this.game.spawnVehicle('van', new THREE.Vector3(spots[i][0], 0.9, spots[i][1]), spots[i][2], paints[i]);
      v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
      const cageGeo = new THREE.BoxGeometry(1.9, 1.15, 4.2);
      this.cageGeos.push(cageGeo);
      const cage = new THREE.Mesh(cageGeo, mats.std({ color: 0x1c2127, roughness: 0.5, metalness: 0.7 }));
      cage.position.set(0, 2.1, 0.2);
      cage.castShadow = false;
      v.mesh.add(cage);
      this.vans.push(v);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'convoy-escort', text: 'Escort under the sweep' });
    this.game.hud.toast('CONVOY ESCORT', `Hold at the board only while the beacon sweeps - ${NEED} checkpoints`);
    this.setHud(`CONVOY ${this.cleared}/${NEED} - ${Math.ceil(this.left)}s`);
  }

  private clearCheckpoint() {
    if (!this.active) return;
    if (!this.sweeping()) {
      this.left = Math.max(1, this.left - 10);
      try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
      this.game.hud.toast('DARK CHECKPOINT', '-10 s and +15 heat - wait for the sweep');
      this.setHud(`DARK! CONVOY ${this.cleared}/${NEED} - ${Math.ceil(this.left)}s`);
      return;
    }
    this.cleared++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'convoy-checkpoint' });
    this.game.hud.toast('CHECKPOINT CLEAR', `+${PAY.petty} dollars under the sweep`);
    if (this.cleared >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'convoy-escort' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'convoy-escort' });
      this.game.hud.toast('ESCORT BANKED', `+${PAY.gig} dollars - convoy through`);
      this.endRun();
      return;
    }
    this.setHud(`CONVOY ${this.cleared}/${NEED} - ${Math.ceil(this.left)}s`);
  }

  private endRun() {
    if (!this.active) return;
    this.active = false;
    for (const v of this.vans) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.vans = [];
    for (const g of this.cageGeos) g.dispose();
    this.cageGeos = [];
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? 'block' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;

    // One moving thing: the beacon sweeps, its lamp breathes.
    const phase = Math.sin(this.game.time * 1.1);
    this.beacon.rotation.y = phase * 1.25;
    this.beaconMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 2.4) * 0.6 + (phase > 0.3 ? 0.5 : 0);
    this.ring.set(CX, 0.06, CZ + 6, 3);
    this.ring.setColor(this.sweeping() ? 0xffb02e : 0x2fd8c8);

    const p = this.game.player?.position;
    if (!p) return;
    const pd2 = (p.x - CX) ** 2 + (p.z - (CZ + 6)) ** 2;
    const interact = (this.game as any).interact;
    if (!this.active) {
      if (pd2 < 49 && interact && typeof interact.offer === 'function' && !this.game.player.vehicle && !this.game.dead) {
        interact.offer({
          id: 'convoy-gate', x: CX, y: 1.2, z: CZ + 6, r: 7, priority: 4,
          label: `Escort convoy - ${NEED} checkpoints under the sweep`,
          act: () => this.startRun(),
        });
      }
      return;
    }

    this.left -= dt;
    if (this.left <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'convoy-escort' });
      this.game.hud.toast('ESCORT LOST', 'The vans pulled out without you');
      this.endRun();
      return;
    }
    this.game.frameBlips.push(this.blip);
    const sweep = this.sweeping();
    const boardD2 = (p.x - (CX + 7.9)) ** 2 + (p.z - (CZ + 6)) ** 2;
    if (boardD2 < 36 && interact && typeof interact.offer === 'function' && !this.game.player.vehicle && !this.game.dead) {
      interact.offer({
        id: 'convoy-checkpoint', x: CX + 7.9, y: 1.2, z: CZ + 6, r: 6, priority: 5, hold: HOLD,
        label: sweep ? `Clear checkpoint ${this.cleared + 1}/${NEED} - SWEEPING, hold` : `Checkpoint ${this.cleared + 1}/${NEED} - wait for the sweep`,
        act: () => this.clearCheckpoint(),
      });
    }
    this.setHud(`CONVOY ${this.cleared}/${NEED} - ${Math.ceil(this.left)}s${sweep ? ' - SWEEPING' : ''}`);
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.setHud(''); }
    for (const v of this.vans) {
      if (v && !v.destroyed && this.game.player?.vehicle !== v) {
        try { this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.vans = [];
    for (const g of this.cageGeos) g.dispose();
    this.cageGeos = [];
    this.ring.remove();
    this.beaconMat.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).convoy;
  }
}
