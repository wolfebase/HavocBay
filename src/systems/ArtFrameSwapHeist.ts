import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 224, CZ = 152;
const NEAR = 300;
const HEIST_TIME = 120;
const NEED = 6;
const FRAME_Z = 151.8;
const WALL_Z = 150.9;
const SWEEP_SPEED = 1.6;
const LIT_HALF = 1.6;

const _col = new THREE.Color();

interface FrameDef { dx: number; name: string; real: number; fake: number; }
const DEFS: FrameDef[] = [
  { dx: -12.5, name: 'Crimson Tide', real: 0xd84a3a, fake: 0x9a8f7a },
  { dx: -7.5, name: 'Blue Hour', real: 0x2a8fd8, fake: 0x8a8578 },
  { dx: -2.5, name: 'Gold Field', real: 0xe8b93a, fake: 0xa89a72 },
  { dx: 2.5, name: 'Verdant', real: 0x3ac97a, fake: 0x7d8a7a },
  { dx: 7.5, name: 'Amber Coast', real: 0xff8a2a, fake: 0x8f8570 },
  { dx: 12.5, name: 'Night Market', real: 0x8a5ae8, fake: 0x7a7f8a },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class ArtFrameSwapHeist implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private swapped: boolean[] = DEFS.map(() => false);
  private canvasRange: { start: number; count: number }[] = [];
  private geo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x332200, emissive: 0xffb830, emissiveIntensity: 1.6, roughness: 0.4, transparent: true, opacity: 0.55 });
  private beam: THREE.Mesh;
  private head: THREE.Mesh;
  private car: Vehicle | null = null;
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb830', size: 9 };
  private sweepX = CX + DEFS[0].dx;
  private sweepDir = 1;
  private swaps = 0;
  private timeLeft = HEIST_TIME;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ringX = -999;
  private ringZ = -999;

  private setRing(x: number, z: number) {
    if (x === this.ringX && z === this.ringZ) return;
    this.ringX = x; this.ringZ = z;
    this.ring.set(x, 0.06, z, 2.5);
    this.ring.setVisible(true);
  }

  constructor(private game: Game) {
    (game as any).artFrameSwapHeist = this;
    this.group.name = 'art-frame-swap-heist';
    this.game.gfx.scene.add(this.group);
    this.buildGallery();
    this.beam = new THREE.Mesh(new THREE.BoxGeometry(1.7, 3.2, 0.06), this.lampMat);
    this.beam.position.set(this.sweepX, 2.3, FRAME_Z + 0.12);
    this.beam.matrixAutoUpdate = false;
    this.head = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.28, 0.55), this.lampMat);
    this.head.position.set(this.sweepX, 5.05, FRAME_Z + 0.3);
    this.head.matrixAutoUpdate = false;
    this.beam.updateMatrix();
    this.head.updateMatrix();
    this.group.add(this.beam, this.head);
    props.add(this.group, 'neon', { x: CX, y: 4.05, z: FRAME_Z + 0.25, text: 'FRAMES', color: 0xffb830 });
    props.add(this.group, 'floodlight', { x: 218, z: 153.8 });
    props.add(this.group, 'lamp', { x: 238, z: 153.5 });
    props.add(this.group, 'stall', { x: 212, z: 153.6, text: 'FAKE FRAMES', color: 0xffb830 });
    props.add(this.group, 'sign', { x: 236, z: 153.5, text: 'SWAP\nIN THE LIGHT', color: 0xffb830 });
    props.add(this.group, 'cones', { x: 228, z: 154.2 });
    if ('sedan' in VEHICLE_SPECS) {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(238.25, 0.9, CZ), Math.PI, 0xd8a02a);
      this.car.input.handbrake = true;
    }
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: 154, scale: 2.5, color: 0xffb830, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('Caught - the heist is over'); });
  }

  private part(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(x, y, z);
    parts.push(tint(g.toNonIndexed(), hex));
  }

  private buildGallery() {
    const parts: THREE.BufferGeometry[] = [];
    const STEEL = 0xb8bcc2, DARK = 0x2b3138, GLASS = 0x7fb8cc, AMBER = 0xffb830, GOLD = 0xc9a227;
    this.part(parts, 32, 4.6, 0.3, CX, 2.3, WALL_Z, DARK);
    this.part(parts, 32.6, 0.35, 1.2, CX, 0.17, 151.4, 0x3a3f46);
    this.part(parts, 33, 0.35, 1.6, CX, 4.75, 151.4, STEEL);
    this.part(parts, 32, 0.12, 0.1, CX, 4.55, 151.58, AMBER);
    this.part(parts, 32, 0.12, 0.1, CX, 0.45, 151.58, AMBER);
    for (const px of [208, 216, 224, 232, 240]) this.part(parts, 0.35, 4.6, 0.5, px, 2.3, 151.4, STEEL);
    for (const px of [210, 212, 220, 228, 236, 238]) this.part(parts, 1.7, 3.6, 0.08, px, 2.2, 151.52, GLASS);
    this.part(parts, 32, 0.8, 0.08, CX, 4.0, 151.52, GLASS);
    this.part(parts, 30, 0.4, 0.4, CX, 5.05, 151.4, 0x3a3f46);
    for (const d of DEFS) {
      const fx = CX + d.dx, fy = 2.3, fz = WALL_Z + 0.22;
      this.part(parts, 1.6, 0.1, 0.08, fx, fy + 0.55, fz, GOLD);
      this.part(parts, 1.6, 0.1, 0.08, fx, fy - 0.55, fz, GOLD);
      this.part(parts, 0.1, 1.2, 0.08, fx - 0.75, fy, fz, GOLD);
      this.part(parts, 0.1, 1.2, 0.08, fx + 0.75, fy, fz, GOLD);
      let start = 0;
      for (const p of parts) start += p.getAttribute('position').count;
      const cv = new THREE.BoxGeometry(1.4, 1.0, 0.04);
      cv.translate(fx, fy, fz - 0.02);
      const cvn = cv.toNonIndexed();
      const count = cvn.getAttribute('position').count;
      parts.push(tint(cvn, d.real));
      this.canvasRange.push({ start, count });
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geo = merged;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private paint(i: number, hex: number) {
    if (!this.geo) return;
    const attr = this.geo.getAttribute('color') as THREE.BufferAttribute | undefined;
    if (!attr) return;
    const r = this.canvasRange[i];
    if (!r) return;
    _col.setHex(hex);
    const a = attr.array as Float32Array;
    for (let v = r.start; v < r.start + r.count; v++) { a[v * 3] = _col.r; a[v * 3 + 1] = _col.g; a[v * 3 + 2] = _col.b; }
    attr.needsUpdate = true;
  }

  private resetFrames() {
    for (let i = 0; i < DEFS.length; i++) { this.swapped[i] = false; this.paint(i, DEFS[i].real); }
  }

  private start() {
    if (this.active) return;
    this.active = true;
    this.swaps = 0;
    this.timeLeft = HEIST_TIME;
    this.resetFrames();
    this.game.bus.emit('mission', { kind: 'start', id: 'art-frame-swap-heist', text: `Swap ${NEED} frames in the light - 120 seconds` });
    this.game.hud.toast('FRAME SWAP HEIST', `Swap ${NEED} frames while the light finds them`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private lit(i: number): boolean {
    return Math.abs(this.sweepX - (CX + DEFS[i].dx)) < LIT_HALF;
  }

  private swap(i: number) {
    if (!this.active || this.swapped[i]) return;
    const isLit = this.lit(i);
    this.swapped[i] = true;
    this.paint(i, DEFS[i].fake);
    this.swaps++;
    if (isLit) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: `swapped ${DEFS[i].name}` });
      this.game.hud.toast(`${DEFS[i].name} SWAPPED`, `Lit - +${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(40);
      this.game.hud.toast(`${DEFS[i].name} SWAPPED IN THE DARK`, '-10 seconds - the gallery is watching');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
    }
    if (this.swaps >= NEED) this.finish();
  }

  private finish() {
    this.active = false;
    this.resetFrames();
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'frame swap heist complete' });
    this.game.wanted.addHeat(60);
    this.game.bus.emit('mission', { kind: 'pass', id: 'art-frame-swap-heist' });
    this.game.hud.toast('HEIST BANKED', `6 swaps - +${PAY.heist} dollars`);
  }

  private fail(why: string) {
    if (!this.active) return;
    this.active = false;
    this.resetFrames();
    this.game.bus.emit('mission', { kind: 'fail', id: 'art-frame-swap-heist' });
    this.game.hud.toast('HEIST FAILED', why);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      this.group.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true;
    const lo = CX + DEFS[0].dx, hi = CX + DEFS[DEFS.length - 1].dx;
    this.sweepX += this.sweepDir * SWEEP_SPEED * d;
    if (this.sweepX > hi) { this.sweepX = hi; this.sweepDir = -1; }
    if (this.sweepX < lo) { this.sweepX = lo; this.sweepDir = 1; }
    this.beam.position.x = this.sweepX;
    this.head.position.x = this.sweepX;
    this.beam.updateMatrix();
    this.head.updateMatrix();
    this.lampMat.emissiveIntensity = this.active ? 2 + Math.sin(this.game.time * 4) * 0.4 : 1.4 + Math.sin(this.game.time * 2) * 0.25;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (!this.active) {
      this.setRing(CX, 154);
      this.setHud((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64 ? 'FRAME SWAP - swap frames while the light finds them' : '');
      if (onFoot && interact && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25) {
        interact.offer({ id: 'art-frame-swap-start', x: CX, y: 1, z: 154, r: 4.5, priority: 5, hold: 1, label: `Start frame swap - ${NEED} swaps, ${PAY.heist} dollars`, act: () => this.start() });
      }
      return;
    }
    let litIdx = -1;
    for (let i = 0; i < DEFS.length; i++) if (this.lit(i)) { litIdx = i; break; }
    const target = litIdx >= 0 && !this.swapped[litIdx] ? litIdx : this.swapped.findIndex((s) => !s);
    if (target >= 0) {
      this.blip.x = CX + DEFS[target].dx; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      this.setRing(CX + DEFS[target].dx, 153.8);
    }
    if (onFoot && interact) {
      for (let i = 0; i < DEFS.length; i++) {
        if (this.swapped[i]) continue;
        const fx = CX + DEFS[i].dx;
        if ((p.x - fx) ** 2 + (p.z - FRAME_Z) ** 2 < 20.25) {
          interact.offer({ id: `art-frame-swap-${i}`, x: fx, y: 1, z: FRAME_Z + 1.5, r: 4.5, priority: 6, hold: 1, label: this.lit(i) ? `Swap ${DEFS[i].name} - LIT, +${PAY.petty} dollars` : `Swap ${DEFS[i].name} - dark: -10s and heat`, act: () => this.swap(i) });
        }
      }
    }
    this.setHud(`SWAP ${this.swaps}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s left - wait for the light`);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) this.fail('Out of time - the gallery locked up');
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, swaps: this.swaps, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), frames: DEFS.length, sweepX: Math.round(this.sweepX * 10) / 10 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.geo?.dispose();
    this.beam.geometry.dispose();
    this.head.geometry.dispose();
    this.lampMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).artFrameSwapHeist;
  }
}
