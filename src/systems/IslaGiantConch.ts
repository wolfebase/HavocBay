/**
 * S3807 - The Giant Conch, tide-kiss rebuild. The tide is the choir master:
 * the shell only sings while the water line kisses it. Pay PAY.petty for a
 * 120-second call, hold to blow (1 s) only on a kiss: 6 kisses pay PAY.job,
 * a dry blow costs 10 s. Wind narrows the kiss window.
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

const CX = -600, CZ = 1850, GY = 5.7;
const NEAR = 300;
const DURATION = 120;
const NEED = 6;
const TIDE_PERIOD = 14; // seconds per full tide cycle
const KISS_MIN = 0.15; // tide level (sin, -1..1) above which the water kisses the shell
const KISS_MIN_WINDY = 0.45;
const WINDY = 7;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return tint(n, hex);
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

export class IslaGiantConch implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private shell: THREE.Mesh | null = null;
  private glowMat: THREE.MeshStandardMaterial | null = null;
  private ring: InstHandle | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 10 };
  private live = false;
  private timeLeft = 0;
  private kisses = 0;
  private dry = 0;
  private tide = 0;
  private kissing = false;
  private shownKissing = false;
  private blowT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).islaGiantConch = this;
    this.group.name = 'isla-giant-conch';
    this.game.gfx.scene.add(this.group);
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    const mat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.1 });
    this.glowMat = mats.unique({ color: 0x062a33, emissive: 0x2fd8ff, emissiveIntensity: 0.3 });
    this.buildShell(mat);
    this.buildStandAndLamp(mat);
    this.ring = inst.add('ring', { x: CX, y: GY + 0.08, z: CZ, scale: 2.4, color: 0x3a6a7a, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: GY + 4.2, z: CZ, text: 'CONCH', color: 0x2fd8ff });
    props.add(this.liveGroup, 'lamp', { x: CX - 5, z: CZ + 5 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 5, z: CZ - 5, rotY: Math.PI });
    props.add(this.liveGroup, 'stall', { x: CX - 9, z: CZ + 6, rotY: 0.5, text: 'CONCH CALLS', color: 0x2fd8ff });
    props.add(this.liveGroup, 'cones', { x: CX + 7, z: CZ + 7 });
    props.add(this.liveGroup, 'barrier', { x: CX - 7, z: CZ - 6, rotY: 0.4 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, kissing: this.kissing, kisses: this.kisses, dry: this.dry, tide: Math.round(this.tide * 100) / 100, timeLeft: this.live ? Math.ceil(this.timeLeft) : 0 };
  }

  private buildShell(mat: THREE.Material) {
    const p: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 8; i++) {
      const r = 1.5 - i * 0.15;
      const y = 0.55 + i * 0.38;
      p.push(part(new THREE.CylinderGeometry(r, r + 0.12, 0.42, 14), 0, y, 0, i % 2 ? 0xe8d9b0 : 0xf2e4c0, 0, 0, 0.14));
      p.push(part(new THREE.TorusGeometry(r + 0.08, 0.09, 8, 18), 0.06, y, 0, i % 2 ? 0xff7a4d : 0x2fd8ff, Math.PI / 2, 0, 0.14));
    }
    p.push(part(new THREE.CylinderGeometry(0.12, 0.3, 1.3, 10), 0.45, 3.7, 0, 0xd8b878, 0, 0, -0.45));
    p.push(part(new THREE.SphereGeometry(0.26, 10, 8), 0.78, 4.2, 0, 0xff7a4d));
    p.push(part(new THREE.ConeGeometry(1.0, 1.3, 14), -1.55, 1.55, 0, 0xd98a4a, 0, 0, Math.PI / 2));
    p.push(part(new THREE.TorusGeometry(0.98, 0.16, 10, 18), -2.15, 1.55, 0, 0x8a4a22, 0, Math.PI / 2, 0));
    const mesh = merged(p, mat);
    if (mesh) { mesh.position.set(CX, GY + 0.4, CZ); this.shell = mesh; this.liveGroup.add(mesh); }
    // Glowing mouth disc - shares the tide-kiss lamp material.
    if (this.glowMat) {
      const mouth = new THREE.Mesh(new THREE.CircleGeometry(0.88, 18), this.glowMat);
      mouth.position.set(CX - 2.2, GY + 1.95, CZ);
      mouth.rotation.y = -Math.PI / 2;
      this.liveGroup.add(mouth);
    }
  }

  private buildStandAndLamp(mat: THREE.Material) {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.CylinderGeometry(1.7, 1.9, 0.3, 14), CX, GY + 0.15, CZ, 0x5a4630));
    for (const [dx, dz] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]] as const)
      p.push(part(new THREE.BoxGeometry(0.28, 0.6, 0.28), CX + dx, GY + 0.45, CZ + dz, 0x6e5638, 0, 0, dx > 0 ? 0.18 : -0.18));
    for (let i = 0; i < 3; i++)
      p.push(part(new THREE.TorusGeometry(1.55 - i * 0.05, 0.05, 6, 16), CX, GY + 0.75 + i * 0.25, CZ, 0x8a6a3a, Math.PI / 2, 0, 0.1));
    // Tide-kiss lamp pole at the shell's west edge; its head uses the glow material.
    p.push(part(new THREE.CylinderGeometry(0.09, 0.12, 3.2, 8), CX - 3.4, GY + 1.6, CZ + 2.2, 0x4a5548));
    p.push(part(new THREE.BoxGeometry(0.7, 0.14, 0.14), CX - 3.1, GY + 3.15, CZ + 2.2, 0x4a5548));
    const mesh = merged(p, mat);
    if (mesh) this.liveGroup.add(mesh);
    if (this.glowMat) {
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 10), this.glowMat);
      head.position.set(CX - 2.75, GY + 3.15, CZ + 2.2);
      this.liveGroup.add(head);
    }
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'giant conch call')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.live = true;
    this.liveGroup.visible = true;
    this.spawnCar();
    this.timeLeft = DURATION;
    this.kisses = 0; this.dry = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'isla-giant-conch', text: 'Blow the conch only on a tide kiss' });
    this.game.hud.toast('THE GIANT CONCH', `Watch the tide kiss the shell - ${NEED} kisses in ${DURATION / 60} minutes`);
  }

  private spawnCar() {
    this.removeCar();
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 11, GY + 0.9, CZ - 7), -0.4, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (!this.car) return;
    const v = this.car; this.car = null;
    if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
  }

  private setLiveVisual(on: boolean) {
    this.liveGroup.visible = on;
    if (!on) { this.ring?.set(CX, GY + 0.08, CZ, 2.4); this.ring?.setColor(0x3a6a7a); this.shownKissing = false; if (this.glowMat) this.glowMat.emissiveIntensity = 0.3; if (this.shell) this.shell.scale.setScalar(1); }
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.setLiveVisual(false);
    this.removeCar();
    this.game.bus.emit('mission', { kind: 'fail', id: 'isla-giant-conch' });
    this.game.hud.toast('CALL FIZZLED', `${this.kisses} of ${NEED} kisses`);
    this.setHud('');
  }

  private blow() {
    if (!this.live || this.disposed) return;
    if (this.kissing) {
      this.kisses++;
      this.blowT = 1.2;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'tide kiss blow' });
      this.game.hud.toast('KISS!', `+${PAY.petty} dollars - ${this.kisses} of ${NEED}`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, GY + 2, CZ) }); } catch { /* optional */ }
      if (this.kisses >= NEED) this.finish();
    } else {
      this.dry++;
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('DRY BLOW', 'The shell was dry - 10 s lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, GY + 2, CZ) }); } catch { /* optional */ }
    }
  }

  private finish() {
    this.live = false;
    this.setLiveVisual(false);
    this.removeCar();
    const clean = this.dry === 0;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'giant conch - 6 tide kisses' });
    if (clean) this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
    this.game.bus.emit('mission', { kind: 'pass', id: 'isla-giant-conch' });
    this.game.hud.toast(clean ? 'CLEAN CALL' : 'CALL BANKED', clean ? `+${PAY.job} dollars, 25 heat cleared` : `+${PAY.job} dollars, dry blows spoiled the heat`);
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
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) return;
    this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    // The tide: a slow sine, narrowed by wind. Kissing is a level, not a timer.
    const wind = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    const windy = wind ? Math.hypot(wind.x, wind.z) > WINDY : false;
    this.tide = Math.sin((this.game.time * Math.PI * 2) / TIDE_PERIOD);
    this.kissing = this.tide > (windy ? KISS_MIN_WINDY : KISS_MIN);
    if (this.live) {
      if (this.kissing !== this.shownKissing) {
        this.shownKissing = this.kissing;
        this.ring?.setColor(this.kissing ? 0x2fd8ff : 0x3a6a7a);
      }
      this.ring?.set(CX, GY + 0.08, CZ, 2 + 0.9 * (this.tide * 0.5 + 0.5));
      if (this.glowMat) this.glowMat.emissiveIntensity = this.kissing ? 1.6 + 0.4 * Math.sin(this.game.time * 6) : 0.25 + 0.35 * Math.max(0, this.tide);
      if (this.shell) {
        const pulse = this.blowT > 0 ? 1 + 0.05 * Math.sin(this.blowT * 18) : 1 + 0.01 * Math.sin(this.game.time * 1.3);
        this.shell.scale.setScalar(pulse);
      }
      if (this.blowT > 0) this.blowT -= d;
    }
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    const atShell = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.live) {
      if (interact && !this.game.player.vehicle && !this.game.dead && atShell)
        interact.offer({ id: 'isla-giant-conch-start', x: CX, y: GY + 1, z: CZ, r: 5, priority: 4, hold: 1, label: `Blow the Giant Conch - ${PAY.petty} dollars, ${PAY.job} for ${NEED} tide kisses`, act: () => this.start() });
      this.setHud(atShell ? (this.kissing ? 'The tide is kissing the shell - blow it!' : `Blow the Giant Conch - ${PAY.petty} dollars entry`) : '');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(); return; }
    if (interact && !this.game.player.vehicle && !this.game.dead && atShell)
      interact.offer({ id: 'isla-giant-conch-blow', x: CX, y: GY + 1, z: CZ, r: 5, priority: 8, hold: 1, label: this.kissing ? `Blow on the kiss - +${PAY.petty} dollars` : `Dry shell - wait for the tide (dry blow: -10s)`, act: () => this.blow() });
    this.setHud(`CONCH ${this.kisses}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s - ${this.kissing ? 'KISS NOW!' : 'wait for tide'}`);
  }

  dispose() {
    this.disposed = true;
    if (this.live) { this.live = false; this.setHud(''); }
    this.removeCar();
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.glowMat?.dispose(); this.glowMat = null;
    this.hud?.remove();
    delete (this.game as any).islaGiantConch;
  }
}
