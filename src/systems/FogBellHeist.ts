import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 745, CZ = 584;
const NEAR = 300;
const DURATION = 300;
const CARRY_TIME = 10;
const MASK_TIME = 15;
const BELL_X = [729, 740, 751, 762];
const BELL_Z = 582;
const BELL_COLORS = [0xff4a3d, 0xffc832, 0x35e0ff, 0x7dff5a];
const BELL_NAMES = ['RED', 'GOLD', 'TEAL', 'GREEN'];
const STACK_X = 769, STACK_Z = 596;
const DOCK_X = 777, DOCK_Z = 604;
const BOAT_Z = 624; // the sea off the south beach, 1.2 m deep, clear to both sides
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function part(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0): void {
  const g = geo.toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(g);
}

function merged(list: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  if (!list.length) return null;
  const geo = mergeGeometries(list, false);
  list.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

export class FogBellHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private boat = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private orbs!: InstBatch;
  private deliveredBoxes!: InstBatch;
  private rings: InstHandle[] = [];
  private carryMesh: THREE.Mesh | null = null;
  private boatX = 725;
  private boatYaw = 0;
  private boatTargetX = 725;
  private running = false;
  private timeLeft = 0;
  private pattern: number[] = [];
  private progress = 0;
  private mask = 0;
  private cratesLeft = 4;
  private delivered = 0;
  private carrying = false;
  private carryT = 0;
  private spotted = false;
  private patrolT = 0;
  private pulseT = 0;
  private orbsDirty = true;
  private bellPivots: THREE.Group[] = [];
  private bellNear = [false, false, false, false];
  private bellCool = [0, 0, 0, 0];

  constructor(private game: Game) {
    (game as any).fogBellHeist = this;
    this.group.name = 'fog-bell-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
  }

  private gy(x: number, z: number): number {
    try { return this.game.city.heightAt(x, z); } catch { return 3.6; }
  }
  private wy(x: number, z: number): number {
    try { return this.game.city.waterLevel(x, z) ?? -0.6; } catch { return -0.6; }
  }
  private hour(): number { return this.game.gfx.timeOfDay; }
  private open(): boolean { const h = this.hour(); return h >= 20 || h < 2; }
  busy(): boolean { return this.running; }

  private build() {
    // Driftwood frames with rope, bells growing 0.6 -> 1.6 m along the beach.
    const timber: THREE.BufferGeometry[] = [];
    const rope: THREE.BufferGeometry[] = [];
    const DIAM = [0.6, 0.9, 1.2, 1.6];
    const bronzeMat = mats.std({ color: 0x707a4f, roughness: 0.45, metalness: 0.85 });
    const rimMat = mats.std({ color: 0xe0c06a, roughness: 0.25, metalness: 0.9 });
    for (let i = 0; i < 4; i++) {
      const y = this.gy(BELL_X[i], BELL_Z);
      const r = DIAM[i] / 2, h = DIAM[i] * 0.85;
      const tilt = (i % 2 ? 1 : -1) * 0.03;
      part(timber, new THREE.CylinderGeometry(0.11, 0.16, 3.7, 7), BELL_X[i] - 0.75, y + 1.85, BELL_Z, tilt);
      part(timber, new THREE.CylinderGeometry(0.11, 0.16, 3.7, 7), BELL_X[i] + 0.75, y + 1.85, BELL_Z, -tilt);
      part(timber, new THREE.BoxGeometry(2.3, 0.22, 0.22), BELL_X[i], y + 3.55, BELL_Z);
      part(timber, new THREE.CylinderGeometry(0.06, 0.06, 1.6, 6), BELL_X[i] - 0.75, y + 2.6, BELL_Z, 0.7); // diagonal brace
      part(timber, new THREE.CylinderGeometry(0.06, 0.06, 1.6, 6), BELL_X[i] + 0.75, y + 2.6, BELL_Z, -0.7);
      for (const [rx, rz] of [[BELL_X[i] - 0.75, y + 3.5], [BELL_X[i] + 0.75, y + 3.5]] as const) {
        const t = new THREE.TorusGeometry(0.15, 0.035, 6, 12).rotateX(Math.PI / 2).toNonIndexed(); t.translate(rx, rz, BELL_Z); rope.push(t);
      }
      const loop = new THREE.TorusGeometry(0.13, 0.03, 6, 12).rotateX(Math.PI / 2).toNonIndexed(); loop.translate(BELL_X[i], y + 3.42, BELL_Z); rope.push(loop);
      // Bell on a pivot under the beam: swings a little in the wind.
      const pivot = new THREE.Group();
      pivot.position.set(BELL_X[i], y + 3.5, BELL_Z);
      const bellParts: THREE.BufferGeometry[] = [];
      part(bellParts, new THREE.CylinderGeometry(r * 0.55, r, h, 12), 0, -h / 2 - 0.08, 0);
      part(bellParts, new THREE.SphereGeometry(r * 0.45, 10, 6), 0, -0.08, 0);
      const bell = merged(bellParts, bronzeMat);
      if (bell) pivot.add(bell);
      const rimGeo = new THREE.TorusGeometry(r * 0.99, r * 0.07, 8, 18).rotateX(Math.PI / 2);
      const rim = new THREE.Mesh(rimGeo, rimMat);
      rim.position.y = -h - 0.08; rim.castShadow = false;
      pivot.add(rim);
      this.group.add(pivot);
      this.bellPivots.push(pivot);
    }
    const wood = merged(timber, mats.std({ color: 0x8f8a7f, roughness: 0.95 }));
    if (wood) this.group.add(wood);
    const ropes = merged(rope, mats.std({ color: 0xb09a6a, roughness: 0.95 }));
    if (ropes) this.group.add(ropes);
    // Start marker only: the stall and two warm lamps.
    props.add(this.group, 'stall', { x: 753, y: this.gy(753, 588), z: 588, rotY: 0.25, text: 'FOG BELLS', color: 0x9a7b58 });
    props.add(this.group, 'lamp', { x: 749, y: this.gy(749, 584), z: 584, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: 759, y: this.gy(759, 585), z: 585, color: 0xffd98a });
    // One bell batch (R3): orbs above the bells, ground rings.
    this.orbs = inst.batch('orb', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35), color: 0xffffff });
    for (let i = 0; i < 4; i++) {
      const h = inst.add('ring', { x: BELL_X[i], y: this.gy(BELL_X[i], BELL_Z) + 0.06, z: BELL_Z, scale: 1.6, color: BELL_COLORS[i], owner: this.group });
      this.rings.push(h);
    }
    // Delivered crates: instanced boxes on the dock.
    this.deliveredBoxes = inst.batch(prop('crateUnit'), 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1.1, 1.1), color: 0xd8a24a });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(DOCK_X - 2.2 + i * 1.5, this.gy(DOCK_X, DOCK_Z) + 0.6, DOCK_Z - 1);
      this.deliveredBoxes.setMatrixAt(i, _m);
      this.deliveredBoxes.handles[i].setVisible(false);
    }
    // One patrol boat, built once.
    const hull: THREE.BufferGeometry[] = [];
    const paint: THREE.BufferGeometry[] = [];
    part(hull, new THREE.BoxGeometry(3.2, 1.1, 8.5), 0, 0.55, 0);
    part(hull, new THREE.CylinderGeometry(1.6, 1.6, 1.1, 4), 0, 0.55, 4.6, Math.PI / 4);
    part(paint, new THREE.BoxGeometry(2.2, 1.0, 3.2), 0, 1.6, -0.6);
    part(paint, new THREE.BoxGeometry(0.18, 3.2, 0.18), 0, 3.0, -1.6);
    part(paint, new THREE.BoxGeometry(1.4, 0.5, 0.1), 0, 2.6, -1.6);
    const hullMesh = merged(hull, mats.std({ color: 0x22303a, roughness: 0.6, metalness: 0.4 }));
    if (hullMesh) this.boat.add(hullMesh);
    const paintMesh = merged(paint, mats.std({ color: 0x35e0ff, roughness: 0.5, metalness: 0.3 }));
    if (paintMesh) this.boat.add(paintMesh);
    const lampMesh = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 6), mats.basic({ color: 0xffd98a }));
    lampMesh.position.set(0, 4.7, -1.6);
    lampMesh.castShadow = false;
    this.boat.add(lampMesh);
    this.boat.position.set(this.boatX, this.wy(this.boatX, BOAT_Z) + 0.1, BOAT_Z);
    this.group.add(this.boat);
    // Carried crate (hidden until a move starts).
    const cg = new THREE.BoxGeometry(1.1, 1.1, 1.1);
    this.carryMesh = new THREE.Mesh(cg, mats.std({ color: 0xd8a24a, roughness: 0.85 }));
    this.carryMesh.castShadow = false;
    this.carryMesh.visible = false;
    this.group.add(this.carryMesh);
    this.refreshOrbs();
  }

  private refreshOrbs() {
    this.orbsDirty = false;
    this.orbs.visible = this.running;
    for (let i = 0; i < 4; i++) {
      const next = this.running && i === this.pattern[this.progress];
      const pulse = next && this.pulseT > 0.5;
      _m.makeScale(pulse ? 1.7 : 1, pulse ? 1.7 : 1, pulse ? 1.7 : 1);
      _m.setPosition(BELL_X[i], this.gy(BELL_X[i], BELL_Z) + 3.9, BELL_Z);
      this.orbs.setMatrixAt(i, _m);
      this.orbs.setColorAt(i, _c.setHex(next ? 0xffffff : BELL_COLORS[i]));
      this.rings[i]?.setVisible(this.running && next);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private bellSound(ok: boolean) {
    try {
      (this.game as any).audio?.play(ok ? '/assets/audio/kenney-interface-sounds/bong_001.ogg' : '/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 4, CZ) });
    } catch { /* audio optional */ }
  }

  private start() {
    if (this.running || this.disposed) return;
    if (!this.open()) {
      this.game.hud.toast('BELLS ASLEEP', 'The fog bells open 20:00 to 02:00');
      return;
    }
    try { (this.game as any).weather?.setWeather('fog'); } catch { /* weather optional */ }
    this.running = true;
    this.timeLeft = DURATION;
    this.cratesLeft = 4;
    this.delivered = 0;
    this.carrying = false;
    this.spotted = false;
    this.mask = 0;
    this.progress = 0;
    this.newPattern();
    this.boatTargetX = 725;
    this.game.bus.emit('mission', { kind: 'start', id: 'fog-bell-heist', text: 'Ring the pattern, move the crates' });
    this.game.hud.toast('FOG BELL HEIST', `Ring ${BELL_NAMES.map((n) => n[0]).join('-')} in order - move 4 crates`);
    this.orbsDirty = true;
    this.refreshOrbs();
  }

  private newPattern() {
    this.pattern = [0, 1, 2, 3];
    for (let i = 3; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.pattern[i]; this.pattern[i] = this.pattern[j]; this.pattern[j] = t;
    }
    this.progress = 0;
  }

  private ring(i: number) {
    if (!this.running || this.disposed) return;
    if (i === this.pattern[this.progress]) {
      this.progress++;
      this.bellSound(true);
      this.game.hud.toast('RIGHT RING', this.progress < 4 ? `Next: ${BELL_NAMES[this.pattern[this.progress]]}` : 'Radar masked - move now');
      if (this.progress >= 4) {
        this.mask = MASK_TIME;
        this.newPattern();
        this.boatTargetX = 685; // patrol chases the last ring, far west
      }
      this.orbsDirty = true;
    } else {
      this.bellSound(false);
      this.progress = 0;
      this.mask = 0;
      try { this.game.wanted?.addHeat(10); } catch { /* wanted optional */ }
      this.boatTargetX = BELL_X[i];
      this.game.hud.toast('WRONG RING', 'Patrol is coming - 10 heat');
      this.orbsDirty = true;
    }
  }

  private moveCrate() {
    if (!this.running || this.disposed || this.carrying || this.cratesLeft <= 0) return;
    this.carrying = true;
    this.carryT = CARRY_TIME;
    this.spotted = false;
    this.cratesLeft--;
    if (this.carryMesh) this.carryMesh.visible = true;
    this.game.hud.toast('CARRYING CRATE', `${CARRY_TIME}s - ring the pattern to mask the patrol`);
  }

  private finish(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.carrying = false;
    if (this.carryMesh) this.carryMesh.visible = false;
    this.setHud('');
    for (const h of this.rings) h.setVisible(false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'fog bell heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'fog-bell-heist' });
      this.game.hud.toast('HEIST DONE', `+${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'fog-bell-heist' });
      this.game.hud.toast('HEIST FAILED', 'The fog swallowed the crates');
    }
    this.orbsDirty = true;
    this.refreshOrbs();
  }

  stop() { this.finish(false); }
  cancel() { this.finish(false); }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    // Bells swing gently; a soft ring when somebody walks past.
    const pp = this.game.player.position;
    for (let i = 0; i < 4; i++) {
      const pv = this.bellPivots[i];
      if (pv) pv.rotation.x = Math.sin(this.game.time * 0.8 + i * 1.3) * 0.07;
      this.bellCool[i] = Math.max(0, this.bellCool[i] - d);
      const near = (pp.x - BELL_X[i]) ** 2 + (pp.z - BELL_Z) ** 2 < 9;
      if (near && !this.bellNear[i] && this.bellCool[i] <= 0) {
        this.bellCool[i] = 4;
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.25, position: new THREE.Vector3(BELL_X[i], 3, BELL_Z) }); } catch { /* audio optional */ }
      }
      this.bellNear[i] = near;
    }
    // Patrol boat: always glides the shore; in a heist it steers to its target.
    const speed = this.running && this.mask > 0 ? 3.2 : 5.5;
    const step = speed * d;
    const delta = this.boatTargetX - this.boatX;
    if (Math.abs(delta) > 1.2) {
      this.boatX += Math.sign(delta) * Math.min(step, Math.abs(delta));
    } else if (!this.running) {
      this.boatTargetX = this.boatX > 765 ? 705 : 765;
    }
    this.boatYaw += ((delta >= 0 ? Math.PI / 2 : -Math.PI / 2) - this.boatYaw) * Math.min(1, d * 2);
    this.boat.position.set(this.boatX, this.wy(this.boatX, BOAT_Z) + 0.1, BOAT_Z);
    this.boat.rotation.y = this.boatYaw;
    if (this.running) {
      this.timeLeft -= d;
      this.mask = Math.max(0, this.mask - d);
      if (this.timeLeft <= 0) { this.finish(false); return; }
      this.pulseT -= d;
      if (this.pulseT <= 0) { this.pulseT = 0.5; this.orbsDirty = true; }
      if (this.orbsDirty) this.refreshOrbs();
      if (this.carrying) {
        this.carryT -= d;
        const p = this.game.player.position;
        if (this.carryMesh) {
          this.carryMesh.position.set(p.x + Math.sin(this.game.player.facing) * 1.3, p.y + 1.1, p.z + Math.cos(this.game.player.facing) * 1.3);
          this.carryMesh.rotation.y = this.game.player.facing;
        }
        if (this.carryT <= 0) {
          this.carrying = false;
          this.delivered++;
          const idx = this.delivered - 1;
          if (idx >= 0 && idx < 4) this.deliveredBoxes.handles[idx]?.setVisible(true);
          if (this.carryMesh) this.carryMesh.visible = false;
          this.game.hud.toast('CRATE ON THE DOCK', `${this.delivered}/4 delivered`);
          if (this.delivered >= 4) { this.finish(true); return; }
        }
      }
      // Patrol detection: 1 Hz, only in a heist.
      this.patrolT += d;
      if (this.patrolT >= 1) {
        this.patrolT = 0;
        const p = this.game.player.position;
        const pd = Math.hypot(p.x - this.boatX, p.z - BOAT_Z);
        if (this.carrying && !this.spotted && this.mask <= 0 && pd < 16) {
          this.spotted = true;
          this.carrying = false;
          this.cratesLeft++; // crate dropped, back on the stack
          this.carryT = 0;
          if (this.carryMesh) this.carryMesh.visible = false;
          try { this.game.wanted?.addHeat(10); } catch { /* wanted optional */ }
          this.boatTargetX = p.x;
          this.game.hud.toast('SPOTTED', 'Patrol saw the crate - 10 heat');
        }
      }
      const next = this.progress < this.pattern.length ? BELL_NAMES[this.pattern[this.progress]] : '-';
      const m = Math.floor(this.timeLeft / 60), s = Math.floor(this.timeLeft % 60);
      this.setHud(`${this.mask > 0 ? 'MASKED ' : ''}Ring ${next} ${this.progress}/4 - crates ${this.delivered}/4 - ${m}:${s < 10 ? '0' : ''}${s}${this.carrying ? ` - carry ${Math.ceil(this.carryT)}s` : ''}`);
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
      if (this.open()) {
        const p = this.game.player.position;
        if (Math.hypot(p.x - CX, p.z - CZ) < 60) this.game.frameBlips.push(this.blip);
      }
    }
    // Offers (R4): one start at the stall, one ring per bell, one move at the stack.
    const p = this.game.player.position;
    const near = (x: number, z: number, r: number) => (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r;
    if (!this.running && this.open() && !this.game.dead && near(753, 588, 36)) {
      (this.game as any).interact?.offer({ id: 'fog-bell-start', x: 753, y: 1, z: 588, r: 6, priority: 3, vehicleOk: true, label: `Start Fog Bell Heist - ${PAY.heist} dollars`, act: () => this.start() });
    }
    if (this.running && !this.game.dead) {
      for (let i = 0; i < 4; i++) {
        if (near(BELL_X[i], BELL_Z, 12.25)) {
          (this.game as any).interact?.offer({ id: `fog-bell-ring-${i}`, x: BELL_X[i], y: 2, z: BELL_Z, r: 3.5, priority: 4, vehicleOk: true, label: `Ring ${BELL_NAMES[i]} bell`, act: () => this.ring(i) });
        }
      }
      if (!this.carrying && this.cratesLeft > 0 && near(STACK_X, STACK_Z, 12.25)) {
        (this.game as any).interact?.offer({ id: 'fog-bell-move', x: STACK_X, y: 1, z: STACK_Z, r: 3.5, priority: 4, vehicleOk: true, label: 'Carry a crate (10 s)', act: () => this.moveCrate() });
      }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, crates: this.delivered, pattern: this.progress, masked: this.mask > 0, boatX: Math.round(this.boatX) };
  }

  dispose() {
    this.disposed = true;
    if (this.running) this.finish(false);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.orbs?.dispose();
    this.deliveredBoxes?.dispose();
    for (const h of this.rings) h.remove();
    this.rings = [];
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).fogBellHeist;
  }
}
