/**
 * Downtown Siren Kerb. At rest only a SIREN neon (gold) and one green ring,
 * 3 m across, at (152, -70) on the pavement 12 m west of street x = 164,
 * ground y 0. The beacon frame, kerb rings, cones, stall and cop car appear
 * only while a crossing is live and disappear when it ends.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 152, CZ = -70;
const NEAR = 300;
const GOAL = 6;
const CROSSING_S = 120;
const SWEEP_PERIOD = 6;
const KERBS: Array<{ name: string; x: number; z: number }> = [
  { name: 'NORTH', x: CX, z: CZ - 6 },
  { name: 'SOUTH', x: CX, z: CZ + 6 },
];
const STREET_X = 167;
const AMBER = 0xffb020, DIM = 0x55606e;
const _fwd = new THREE.Vector3();
const _col = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  _col.setHex(hex);
  for (let i = 0; i < n; i++) { a[i * 3] = _col.r; a[i * 3 + 1] = _col.g; a[i * 3 + 2] = _col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function part(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class DowntownSirenKerb implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private kerbRings: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private lookout: CharacterModel | null = null;
  private cop: Vehicle | null = null;
  private live = false;
  private timeLeft = 0;
  private hits = 0;
  private target = 0;
  private painted = -1;
  private sweepT = 0;
  private copEnd = -112;
  private sweepPivot = new THREE.Group();
  private beaconMat = mats.unique({ color: 0x442200, emissive: AMBER, emissiveIntensity: 1.4, roughness: 0.4 });
  private ownGeos: THREE.BufferGeometry[] = [];
  private blip = { x: CX, z: CZ, color: '#ff3344', size: 8 };

  constructor(private game: Game) {
    (game as any).downtownSirenKerb = this;
    this.group.name = 'downtown-siren-kerb';
    game.gfx.scene.add(this.group);
    this.liveGroup.name = 'downtown-siren-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0x2fbf71, owner: this.group });
    for (const k of KERBS) {
      const h = inst.add('ring', { x: k.x, y: 0.07, z: k.z, scale: 1.7, color: DIM, owner: this.group, visible: false });
      this.kerbRings.push(h);
    }
    props.add(this.group, 'neon', { x: CX, y: 3.2, z: CZ, rotY: Math.PI / 2, text: 'SIREN', color: 0xffc42a });
    this.buildFront();
    props.add(this.liveGroup, 'lamp', { x: 150, z: CZ - 1.2 });
    props.add(this.liveGroup, 'floodlight', { x: 149.5, z: CZ + 6.5, rotY: Math.PI / 2, color: AMBER });
    props.add(this.liveGroup, 'cones', { x: 153, z: CZ - 1.2, rotY: 0.3 });
    props.add(this.liveGroup, 'barrier', { x: 153.5, z: CZ + 6.5, rotY: Math.PI / 2, color: AMBER });
    props.add(this.liveGroup, 'stall', { x: 148.5, z: CZ - 1.4, text: 'KERB', color: AMBER });
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.41));
    m.object.position.set(CX - 1, 0, CZ);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.liveGroup.add(m.object);
    this.lookout = m;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, 0.9, 0.25, 11, 152.8, 0.12, CZ, 0x3a4048);
    part(parts, 0.5, 3.3, 10, 153, 1.65, CZ, 0x3d5a6e);
    part(parts, 0.12, 2.4, 4.2, 153.35, 1.7, CZ - 3, 0xe09a22);
    part(parts, 0.12, 2.4, 4.2, 153.35, 1.7, CZ + 3, 0xe09a22);
    part(parts, 1.1, 0.3, 11, 153, 3.45, CZ, 0x2c3138);
    part(parts, 1.15, 0.12, 11, 153, 3.66, CZ, 0xe09a22);
    part(parts, 0.65, 3.3, 0.5, 153, 1.65, CZ - 5, 0x6b747e);
    part(parts, 0.65, 3.3, 0.5, 153, 1.65, CZ - 1, 0x6b747e);
    part(parts, 0.65, 3.3, 0.5, 153, 1.65, CZ + 1, 0x6b747e);
    part(parts, 0.65, 3.3, 0.5, 153, 1.65, CZ + 5, 0x6b747e);
    part(parts, 0.5, 3.3, 0.4, 153, 1.65, CZ - 5.1, 0xe09a22);
    part(parts, 0.5, 3.3, 0.4, 153, 1.65, CZ + 5.1, 0xe09a22);
    part(parts, 0.15, 0.12, 10, 154.1, 2.35, CZ, 0x9aa3ad);
    for (let i = 0; i < 5; i++) part(parts, 0.12, 0.9, 0.12, 154.1, 1.9, CZ - 5 + i * 2.5, 0x9aa3ad);
    part(parts, 1.6, 0.15, 2.4, 153.8, 0.07, CZ, 0x4a515a);
    const pole = new THREE.CylinderGeometry(0.09, 0.11, 1.0, 8).toNonIndexed();
    pole.translate(153, 4.1, CZ);
    parts.push(tint(pole, 0x8a939d));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.ownGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    const armGeo = new THREE.BoxGeometry(3.6, 0.12, 0.18).toNonIndexed();
    armGeo.translate(1.8, 0, 0);
    tint(armGeo, AMBER);
    this.ownGeos.push(armGeo);
    const arm = new THREE.Mesh(armGeo, mats.std({ color: 0xffffff, vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    arm.castShadow = false;
    this.sweepPivot.add(arm);
    this.sweepPivot.position.set(153, 4.35, CZ);
    this.liveGroup.add(this.sweepPivot);
    const domeGeo = new THREE.SphereGeometry(0.32, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2);
    this.ownGeos.push(domeGeo);
    const dome = new THREE.Mesh(domeGeo, this.beaconMat);
    dome.position.set(153, 4.62, CZ);
    this.liveGroup.add(dome);
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.timeLeft = CROSSING_S;
    this.hits = 0;
    this.target = 0;
    this.painted = -1;
    this.sweepT = 0.7;
    this.liveGroup.visible = true;
    for (const h of this.kerbRings) h.setVisible(true);
    this.paintKerbs();
    this.spawnCop();
    this.game.hud.toast('SIREN CROSSING', 'Call the kerb the siren is turning to');
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-siren-kerb', text: 'Call the turning kerb, 6 times' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    for (const h of this.kerbRings) h.setVisible(false);
    this.clearCop();
    this.setHud('');
  }

  busy() { return this.live; }

  private spawnCop() {
    this.clearCop();
    try {
      this.cop = this.game.spawnVehicle('police', new THREE.Vector3(STREET_X, 0.9, -100), 0);
      if (this.cop) { this.cop.driver = 'ai'; this.cop.input.handbrake = false; this.cop.input.throttle = 0; this.cop.input.steer = 0; }
    } catch { /* street busy: the kerb calls still run */ }
  }

  private clearCop() {
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) {
      try { this.cop.driver = null; this.cop.input.throttle = 0; this.cop.input.steer = 0; this.cop.input.handbrake = true; this.game.removeVehicle(this.cop); } catch { /* gone */ }
    }
    this.cop = null;
  }

  private drive(v: Vehicle | null, tx: number, tz: number, top: number) {
    if (!v || v.destroyed) return;
    const dx = tx - v.position.x, dz = tz - v.position.z;
    v.forward(_fwd);
    const crossY = _fwd.z * dx - _fwd.x * dz;
    v.input.steer = THREE.MathUtils.clamp(-crossY * 0.12, -1, 1);
    v.input.throttle = Math.abs(crossY) > Math.hypot(dx, dz) * 0.85 ? 0.25 : v.speed < top ? 1 : v.speed > top + 1.5 ? -0.3 : 0.3;
    v.input.handbrake = false;
  }

  private paintKerbs() {
    if (this.painted === this.target) return;
    this.painted = this.target;
    for (let i = 0; i < 2; i++) this.kerbRings[i].setColor(i === this.target ? AMBER : DIM);
  }

  private callKerb(i: number) {
    if (!this.live || this.disposed) return;
    if (i !== this.target) {
      this.timeLeft -= 10;
      try { this.game.wanted.addHeat(35); } catch { /* heat optional */ }
      this.game.hud.toast('WRONG KERB', `The siren is turning ${KERBS[this.target].name} - 10 seconds lost`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) this.finish(false);
      return;
    }
    this.hits++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'siren kerb call' });
    this.game.hud.toast('KERB CALLED', `+${PAY.petty} dollars - ${this.hits}/${GOAL} - siren turning`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.hits >= GOAL) { this.finish(true); return; }
    const period = Math.floor(this.sweepT / SWEEP_PERIOD);
    this.sweepT = (this.target === 0 ? period + 0.5 : period + 1) * SWEEP_PERIOD + 0.7;
  }

  private finish(ok: boolean) {
    if (!this.live) return;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'siren crossing banked' });
      this.game.hud.toast('CROSSING BANKED', `+${PAY.job} dollars - 6 good calls`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-siren-kerb' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.hud.toast('CROSSING LOST', `${this.hits}/${GOAL} good calls`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-siren-kerb' });
    }
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      this.setHud('');
      if (this.cop && !this.cop.destroyed) { this.cop.input.throttle = 0; this.cop.input.steer = 0; this.cop.input.handbrake = true; }
      return;
    }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
    if (!this.live) {
      this.setHud(nearPlayer && !this.game.player.vehicle && !this.game.dead ? 'Tap: start the siren crossing - 6 calls pay 120 dollars' : '');
      if (!this.game.player.vehicle && !this.game.dead && nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'downtown-siren-kerb-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: `Start the siren crossing - 6 calls pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.sweepT += d;
    const angle = Math.sin((this.sweepT / SWEEP_PERIOD) * Math.PI * 2) * 1.2;
    this.sweepPivot.rotation.y = angle;
    const next = angle > 0.15 ? 0 : angle < -0.15 ? 1 : this.target;
    if (next !== this.target) {
      this.target = next;
      this.paintKerbs();
      const k = KERBS[this.target];
      if (this.lookout) this.lookout.object.rotation.y = Math.atan2(k.x - CX, k.z - CZ);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.3, position: new THREE.Vector3(CX, 1, CZ) });
    }
    this.beaconMat.emissiveIntensity = 1.4 + Math.sin(this.game.time * 7) * 1.1;
    this.game.frameBlips.push(this.blip);
    if (this.cop && !this.cop.destroyed) {
      this.drive(this.cop, STREET_X, this.copEnd, 13);
      if (Math.abs(this.cop.position.z - this.copEnd) < 5) this.copEnd = this.copEnd < 0 ? -28 : -112;
    }
    if (this.lookout && dx * dx + dz * dz < 14400) this.lookout.update(d);
    this.setHud(`SIREN ${this.hits}/${GOAL} - ${Math.ceil(this.timeLeft)}s - TURNING ${KERBS[this.target].name}`);
    if (!this.game.player.vehicle && !this.game.dead) {
      for (let i = 0; i < 2; i++) {
        const k = KERBS[i];
        if ((p.x - k.x) ** 2 + (p.z - k.z) ** 2 < 12.25) {
          (this.game as any).interact?.offer({
            id: `downtown-siren-kerb-${i}`, x: k.x, y: 1, z: k.z, r: 3.5, priority: 6,
            label: i === this.target ? `Call ${k.name} kerb - turning - +${PAY.petty} dollars` : `Call ${k.name} kerb - not turning`,
            act: () => this.callKerb(i),
          });
        }
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, hits: this.hits, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), target: KERBS[this.target]?.name ?? '', cop: this.cop && !this.cop.destroyed ? 1 : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.clearCop();
    this.ring.remove();
    for (const h of this.kerbRings) h.remove();
    for (const g of this.ownGeos) g.dispose();
    this.beaconMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).downtownSirenKerb;
  }
}
