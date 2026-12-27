/**
 * S3572 Underglow Colour Lab - the colour-wheel front.
 * A stone arch with a brass dial stands over a real car in the alley at
 * (61, 61). The dial turns through green, gold and stone-white. Start a
 * 120-second lab for PAY.petty, then hold to set a glow: it only pays
 * PAY.petty while the dial shows the wanted colour. A wrong-colour set
 * costs 10 seconds. Six matches bank PAY.job. The wheel is the match -
 * you wait for the colour, not the car.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { chamferBox } from '../render/PropKitModels';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 61, CZ = 61;
const NEAR = 300;
const LAB_SECS = 120;
const NEED = 6;
const CYCLE = 9; // seconds for one full turn of the dial
const NAMES = ['GREEN', 'GOLD', 'STONE'];
const COLOURS = [0x2fe66a, 0xffc832, 0xe8e0cc];

export class UnderglowColourLab implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private stoneMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 });
  private lampMat = mats.unique({ color: 0x2a2113, emissive: COLOURS[0], emissiveIntensity: 1 });
  private dialMat = mats.uniqueBasic({ color: 0xc9a227 });
  private glowMat = mats.uniqueBasic({ color: COLOURS[0], transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  private dial = new THREE.Group();
  private glowDisc: THREE.Mesh;
  private tuner: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private respawnT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fe66a', size: 9 };
  private disposed = false;
  private running = false;
  private left = 0;
  private matches = 0;
  private want = 0;
  private setCd = 0;
  private angle = 0;
  private dialIdx = -1;
  private lastGlow = -1;

  constructor(private game: Game) {
    (game as any).underglowColourLab = this;
    this.group.name = 'underglow-colour-lab';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.dial.position.set(CX + 0.42, 3.9, CZ);
    this.group.add(this.dial);
    this.glowDisc = new THREE.Mesh(new THREE.PlaneGeometry(4.8, 2.3), this.glowMat);
    this.glowDisc.rotation.x = -Math.PI / 2;
    this.glowDisc.position.set(CX, 0.12, CZ);
    this.glowDisc.renderOrder = 2;
    this.glowDisc.castShadow = false;
    this.group.add(this.glowDisc);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: COLOURS[0], owner: this.group });
    this.spawnCar();
    this.tuner = new CharacterModel(MODELS.man);
    this.tuner.applyLook(randomLook('worker', false, () => 0.31));
    this.tuner.object.position.set(CX + 3.4, 0, CZ + 3.4);
    this.tuner.object.rotation.y = -Math.PI * 0.75;
    this.tuner.whenReady.then(() => this.tuner?.play('idle', 0)).catch(() => {});
    this.group.add(this.tuner.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'glowlab', name: 'COLOUR LAB', glyph: 'L', bg: '#2f7a4a',
        rows: () => [{ t: 'Wheel Match', s: this.running ? `${this.matches}/${NEED} matches, ${Math.ceil(this.left)} s left` : `Lab at (61, 61) - ${PAY.petty} dollars to start`, c: '#2fe66a' }],
      });
    }
  }

  private addPart(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number): void {
    const c = new THREE.Color(color);
    const n = geo.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    geo.translate(x, y, z);
    geo.deleteAttribute('uv'); // Match the vertex-coloured chamfered posts.
    parts.push(geo.index ? geo.toNonIndexed() : geo);
  }

  private build(): void {
    const parts: THREE.BufferGeometry[] = [];
    const stone = 0x8a8378, dark = 0x4a453c, brass = 0xc9a227, iron = 0x39404a;
    // Stone posts either end of the car, brass beam across the top.
    this.addPart(parts, chamferBox(0.55, 4.1, 0.55, 0.04), stone, CX - 3.4, 2.05, CZ);
    this.addPart(parts, chamferBox(0.55, 4.1, 0.55, 0.04), stone, CX + 3.4, 2.05, CZ);
    this.addPart(parts, chamferBox(8.2, 0.5, 0.6, 0.04), brass, CX, 4.3, CZ);
    this.addPart(parts, chamferBox(8.6, 0.28, 0.9, 0.03), dark, CX, 4.02, CZ);
    // Foot pads, dial hub and ground pad under the car.
    this.addPart(parts, new THREE.BoxGeometry(1.1, 0.3, 1.1), dark, CX - 3.4, 0.15, CZ);
    this.addPart(parts, new THREE.BoxGeometry(1.1, 0.3, 1.1), dark, CX + 3.4, 0.15, CZ);
    this.addPart(parts, new THREE.CylinderGeometry(1.05, 1.05, 0.16, 20).rotateZ(Math.PI / 2), iron, CX + 0.3, 3.9, CZ);
    this.addPart(parts, new THREE.BoxGeometry(9.4, 0.1, 4.6), 0x2e2a24, CX, 0.05, CZ);
    this.addPart(parts, new THREE.BoxGeometry(9.6, 0.16, 0.35), brass, CX, 0.08, CZ + 2.45);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, this.stoneMat);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'underglow-lab-arch';
      this.group.add(mesh);
    }
    // Arch lamp bar (breathes on lampMat) and the turning dial face.
    const lampBar = new THREE.Mesh(new THREE.BoxGeometry(5.4, 0.14, 0.14), this.lampMat);
    lampBar.position.set(CX, 3.68, CZ + 0.32); lampBar.castShadow = false;
    this.group.add(lampBar);
    const face = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 0.1, 24).rotateZ(Math.PI / 2), this.lampMat);
    face.castShadow = false;
    this.dial.add(face);
    const pointer = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.62, 0.1), this.dialMat);
    pointer.position.set(0.08, 0.45, 0); pointer.castShadow = false;
    this.dial.add(pointer);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.2, 12).rotateZ(Math.PI / 2), this.dialMat);
    hub.position.x = 0.08; hub.castShadow = false;
    this.dial.add(hub);
    // Six PropKit props, all inside the alley plot, none on the street.
    props.add(this.group, 'neon', { x: CX + 0.55, y: 4.3, z: CZ, rotY: Math.PI / 2, text: 'GLOW', color: 0x2fe66a });
    props.add(this.group, 'lamp', { x: CX + 5.4, z: CZ + 4.4, rotY: -0.4, color: 0x2f7a4a });
    props.add(this.group, 'floodlight', { x: CX - 5.4, z: CZ - 4.4, rotY: 0.5, color: 0xffc832 });
    props.add(this.group, 'desk', { x: CX - 4.6, z: CZ + 4.8, rotY: Math.PI / 4, text: 'WHEEL LAB', color: 0xc9a227 });
    props.add(this.group, 'sign', { x: CX + 5.7, z: CZ - 4.6, rotY: Math.PI / 2, text: 'GLOW\nMATCH', color: 0x2fe66a });
    props.add(this.group, 'cones', { x: CX - 1.5, z: CZ + 6.2, rotY: 0.2, color: 0xf0621c });
  }

  private spawnCar(): void {
    if (this.car && !this.car.destroyed) return;
    const v = this.game.spawnVehicle('sports', new THREE.Vector3(CX, 0.9, CZ), Math.PI / 2, 0x2f7a4a);
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
    this.car = v;
  }

  private dialColour(): number {
    const seg = Math.floor(((this.angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2) / (Math.PI * 2 / 3));
    return seg % 3;
  }

  private startLab(): void {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'wheel match lab')) { this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true; this.left = LAB_SECS; this.matches = 0; this.setCd = 0;
    let w = Math.floor(Math.random() * 3);
    if (w === this.dialColour()) w = (w + 1) % 3;
    this.want = w;
    this.game.bus.emit('mission', { kind: 'start', id: 'underglow-colour-lab', text: 'Wheel Match: 6 colour matches' });
    this.game.hud.toast('WHEEL MATCH', `6 matches in 2 minutes - want ${NAMES[w]}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setGlow(): void {
    if (!this.running || this.disposed) return;
    if (this.setCd > 0) return;
    this.setCd = 0.6;
    if (this.dialColour() === this.want) {
      this.matches++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wheel match glow' });
      this.game.hud.toast('GLOW MATCHED', `+${PAY.petty} dollars - ${this.matches}/${NEED}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      let w = Math.floor(Math.random() * 3);
      if (w === this.want) w = (w + 1) % 3;
      this.want = w;
      if (this.matches >= NEED) this.finish(true);
    } else {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('WRONG COLOUR', `Dial is ${NAMES[this.dialColour()]}, want ${NAMES[this.want]} - minus 10 s`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  private finish(ok: boolean): void {
    if (!this.running) return;
    this.running = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'underglow-colour-lab' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wheel match lab' });
      this.game.hud.toast('WHEEL MATCH BANKED', `+${PAY.job} dollars - six glows matched`);
    } else {
      this.game.hud.toast('TIME UP', `${this.matches}/${NEED} matches - the wheel stops`);
    }
  }

  busy(): boolean { return this.running; }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.running) return;
    if (this.tuner && near && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) this.tuner.update(d);
    // The dial always turns: green, gold, stone-white.
    this.angle += (Math.PI * 2 / CYCLE) * d;
    this.dial.rotation.x = this.angle;
    const idx = this.dialColour();
    if (idx !== this.dialIdx) {
      this.dialIdx = idx;
      this.lampMat.emissive.setHex(COLOURS[idx]);
      this.glowMat.color.setHex(COLOURS[idx]);
      this.lastGlow = idx;
    }
    this.lampMat.emissiveIntensity = 0.85 + Math.sin(this.game.time * 2.6) * 0.45;
    this.ring.setColor(COLOURS[idx]);
    if (!this.car || this.car.destroyed) {
      if (this.game.player.vehicle !== this.car) {
        this.respawnT -= d;
        if (this.respawnT <= 0) { this.respawnT = 5; this.spawnCar(); }
      }
    } else this.respawnT = 0;
    if (this.running) {
      this.left -= d; this.setCd -= d;
      if (this.left <= 0) { this.left = 0; this.finish(false); }
    }
    const p = this.game.player.position;
    const atLab = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 42;
    const interact = (this.game as any).interact;
    if (this.game.dead || this.game.player.vehicle || !interact) { this.setHud(this.running ? `WHEEL MATCH ${this.matches}/${NEED} - want ${NAMES[this.want]}, dial ${NAMES[idx]} - ${Math.ceil(this.left)} s` : ''); return; }
    if (!this.running) {
      if (atLab) interact.offer({ id: 'underglow-lab-start', x: CX, y: 1, z: CZ, r: 6.5, priority: 5,
        label: `Start wheel match - ${PAY.petty} dollars, ${PAY.job} dollars for 6`, act: () => this.startLab() });
      this.setHud(atLab ? 'WHEEL MATCH - dial turns green, gold, stone' : '');
    } else if (atLab) {
      interact.offer({ id: 'underglow-lab-set', x: CX, y: 1, z: CZ, r: 6.5, priority: 6, hold: 1,
        label: `Set glow - want ${NAMES[this.want]}, dial ${NAMES[idx]}`, act: () => this.setGlow() });
      this.setHud(`WHEEL MATCH ${this.matches}/${NEED} - want ${NAMES[this.want]}, dial ${NAMES[idx]} - ${Math.ceil(this.left)} s`);
    } else {
      this.setHud(`WHEEL MATCH ${this.matches}/${NEED} - want ${NAMES[this.want]} - ${Math.ceil(this.left)} s`);
    }
    if (this.running && idx !== this.lastGlow) this.lastGlow = idx;
    if (this.running && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 2500) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, running: this.running, matches: this.matches, want: this.want, dial: this.dialIdx, left: this.running ? Math.ceil(this.left) : 0 };
  }

  dispose(): void {
    this.disposed = true;
    this.running = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.lampMat.dispose(); this.dialMat.dispose(); this.glowMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).underglowColourLab;
  }
}
