import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = -68, CZ = -70;
const NEAR = 300;
const DURATION = 120;
const LIGHT_ON = 4;
const LIGHT_OFF = 4;
const START_R = 6;
const WORK_R = 4.5;
const FACES_NEEDED = 6;
const PANELS = 3;

const ADS: readonly (readonly [string, number])[] = [
  ['TIDE COLA - ICE COLD', 0x00c2a8],
  ['VOLT BURGER - 2 FOR 1', 0xffb300],
  ['NEON NIGHTS CLUB', 0xff2ea6],
  ['HAVOC BAY - YOUR AD', 0xffd23f],
  ['LUX MOTORS - DRIVE IT', 0x35e0ff],
  ['DOC CLINIC - WALK IN', 0x7dff8a],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class BillboardSwapHeist implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private faceParts: { start: number }[] = [];
  private faceMesh: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x1a1200, emissive: 0xffb300, emissiveIntensity: 2 });
  private state: 'idle' | 'active' = 'idle';
  private faces = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private lightOn = true;
  private lightT = LIGHT_ON;
  private lastLightOn: boolean | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private heists = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).billboardSwapHeist = this;
    this.group.name = 'billboard-swap-heist';
    this.runGroup.name = 'billboard-swap-heist-run';
    this.runGroup.visible = false;
    this.build();
    this.buildRunKit();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.runGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.load();
    this.spawnCar();
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'billboards', name: 'BOARDS', glyph: 'B', bg: '#8a6d00',
        rows: () => [
          { t: 'Dark Post Heist', s: this.state === 'active' ? `Faces ${this.faces}/${FACES_NEEDED}, ${Math.ceil(this.timeLeft)}s, light ${this.lightOn ? 'ON' : 'OFF'}` : `Post 6 faces in the dark - ${PAY.heist} dollars`, c: '#ffd23f' },
          { t: 'Start a dark post', s: `120 seconds - entry ${PAY.petty} dollars`, act: () => this.startHeist() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Heist over'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.runGroup.visible,
      state: this.state,
      faces: this.faces,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      lightOn: this.lightOn,
      heists: this.heists,
    };
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Two steel posts, base plates, wide front frame, back and trim: one merged mesh, vertex colours.
    for (const dz of [-4.6, 4.6]) {
      parts.push(tint(new THREE.BoxGeometry(0.7, 7.4, 0.7).toNonIndexed().translate(CX, 3.7, CZ + dz), 0x39434e));
      parts.push(tint(new THREE.BoxGeometry(1.6, 0.35, 1.6).toNonIndexed().translate(CX, 0.18, CZ + dz), 0x2b3a4a));
    }
    parts.push(tint(new THREE.BoxGeometry(0.55, 4.4, 11.4).toNonIndexed().translate(CX, 7.6, CZ), 0x8f98a1));
    parts.push(tint(new THREE.BoxGeometry(0.45, 4.2, 11.0).toNonIndexed().translate(CX + 0.32, 7.6, CZ), 0x5c666f));
    parts.push(tint(new THREE.BoxGeometry(0.8, 0.3, 11.8).toNonIndexed().translate(CX, 9.95, CZ), 0x9aa3ad));
    parts.push(tint(new THREE.BoxGeometry(0.8, 0.3, 11.8).toNonIndexed().translate(CX, 5.25, CZ), 0x6e7882));
    for (const dz of [-3, 3]) {
      const brace = new THREE.CylinderGeometry(0.09, 0.09, 3.6, 6).toNonIndexed();
      brace.rotateX(Math.PI / 4);
      brace.translate(CX + 0.35, 4.4, CZ + dz);
      parts.push(tint(brace, 0x39434e));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0.45 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // 3 face panels, merged into one mesh, facing the street at x = -82 (-x).
    const faceGeos: THREE.BufferGeometry[] = [];
    for (let i = 0; i < PANELS; i++) {
      const g = tint(new THREE.PlaneGeometry(3.4, 3.9).toNonIndexed(), 0x4a545e);
      g.rotateY(-Math.PI / 2);
      g.translate(CX - 0.62, 7.6, CZ - 3.4 + i * 3.4);
      faceGeos.push(g);
      this.faceParts.push({ start: faceGeos.reduce((s, p) => s + p.attributes.position.count, 0) - g.attributes.position.count });
    }
    const faceGeo = mergeGeometries(faceGeos, false);
    faceGeos.forEach((g) => g.dispose());
    if (faceGeo) {
      this.geos.push(faceGeo);
      this.faceMesh = new THREE.Mesh(faceGeo, mats.basic({ vertexColors: true, toneMapped: false }));
      this.faceMesh.castShadow = false;
      this.faceMesh.matrixAutoUpdate = false; this.faceMesh.updateMatrix();
      this.faceMesh.userData.noBatch = true;
      this.group.add(this.faceMesh);
    }
    // Amber FACES neon: the only sign that stays up at rest.
    props.add(this.group, 'neon', { x: CX - 0.7, y: 10.7, z: CZ, rotY: -Math.PI / 2, text: 'FACES', color: 0xffb300 });
  }

  private buildRunKit() {
    // Run-only dressing (hidden at rest). Hoard light + floodlight, lamp, stall, sign, cones.
    props.add(this.runGroup, 'floodlight', { x: -66, z: -63, rotY: Math.PI, color: 0xffb300 });
    props.add(this.runGroup, 'lamp', { x: -71, z: -77, color: 0xffd98a });
    props.add(this.runGroup, 'stall', { x: -65, z: -76, rotY: -Math.PI / 2, text: 'FACES', color: 0xffb300 });
    props.add(this.runGroup, 'sign', { x: -70, z: -64, rotY: -Math.PI / 2, text: 'DARK\nPOST', color: 0xffb300 });
    props.add(this.runGroup, 'cones', { x: -73.5, z: -66, rotY: Math.PI / 2, color: 0xff7722 });
    // Post lamp heads on the one unique emissive material: they cycle with the hoard light.
    const pole = tint(new THREE.BoxGeometry(0.18, 4.6, 0.18).toNonIndexed().translate(-66.6, 2.3, -64.2), 0x39434e);
    const merged = mergeGeometries([pole], false);
    if (merged) {
      this.geos.push(merged);
      const m = new THREE.Mesh(merged, mats.std({ color: 0xffffff, vertexColors: true, roughness: 0.6, metalness: 0.4 }));
      m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      this.runGroup.add(m);
    }
    const hoard = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.45, 0.55), this.lampMat);
    hoard.position.set(-66.6, 4.75, -64.2); hoard.castShadow = false;
    this.runGroup.add(hoard);
    const postLamp = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.35, 0.4), this.lampMat);
    postLamp.position.set(CX - 0.7, 5.6, CZ - 5.4); postLamp.castShadow = false;
    this.runGroup.add(postLamp);
    this.geos.push(hoard.geometry, postLamp.geometry);
  }

  private setFaceColor(i: number, hex: number) {
    const fp = this.faceParts[i];
    if (!fp || !this.faceMesh) return;
    const attr = this.faceMesh.geometry.attributes.color as THREE.BufferAttribute;
    const c = new THREE.Color(hex);
    for (let v = 0; v < 6; v++) attr.setXYZ(fp.start + v, c.r, c.g, c.b);
    attr.needsUpdate = true;
  }

  private spawnCar() {
    if (this.car && !(this.car as any).destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-74.5, 0.9, CZ), Math.PI, 0xffb300);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !(this.car as any).destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try { this.heists = Number(JSON.parse(localStorage.getItem('havocbay-billboard-swap') ?? '{}').heists) || 0; } catch { /* first run */ }
  }

  private save() {
    try { localStorage.setItem('havocbay-billboard-swap', JSON.stringify({ heists: this.heists })); } catch { /* private mode */ }
  }

  private sound(file: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5 }); } catch { /* optional */ }
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0 || this.disposed) return;
    if (this.game.player?.vehicle || this.game.dead) return;
    this.state = 'active';
    this.faces = 0;
    this.timeLeft = DURATION;
    this.lightOn = true;
    this.lightT = LIGHT_ON;
    this.lastLightOn = null;
    this.runGroup.visible = true;
    for (let i = 0; i < PANELS; i++) this.setFaceColor(i, 0x4a545e);
    try {
      this.game.bus.emit('crime', { kind: 'billboard-swap', heat: 15, position: this.game.player.position.clone() });
      this.game.wanted.addHeat(15);
    } catch { /* wanted optional */ }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'dark post entry' });
    this.game.bus.emit('mission', { kind: 'start', id: 'billboard-swap-heist', text: 'Post 6 faces in the dark' });
    this.game.hud.toast('DARK POST', `Entry +${PAY.petty} dollars - post only while the light is off`);
    this.sound('bong_001.ogg');
  }

  private postFace() {
    if (this.state !== 'active') return;
    if (this.lightOn) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try {
        this.game.wanted.addHeat(40);
        this.game.bus.emit('crime', { kind: 'billboard-lit-post', heat: 40, position: this.game.player.position.clone() });
      } catch { /* wanted optional */ }
      this.game.hud.toast('POSTED IN THE LIGHT', '-10 seconds and +40 heat - wait for the dark');
      this.sound('error_004.ogg');
      if (this.timeLeft <= 0) this.finish(false, 'Caught in the light');
      return;
    }
    const panel = this.faces % PANELS;
    this.setFaceColor(panel, ADS[this.faces % ADS.length][1]);
    this.faces++;
    this.game.hud.toast(`FACE ${this.faces}/${FACES_NEEDED} POSTED`, ADS[this.faces - 1 < ADS.length ? this.faces - 1 : 0][0]);
    this.sound('confirmation_001.ogg');
    if (this.faces >= FACES_NEEDED) this.finish(true);
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.runGroup.visible = false;
    this.cooldown = 15;
    if (ok) {
      this.heists++;
      this.save();
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'dark post complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'billboard-swap-heist' });
      this.game.hud.toast('HEIST BANKED', `6 faces posted in the dark - bonus +${PAY.heist} dollars`);
      this.sound('confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'billboard-swap-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time - the faces stayed down');
      this.sound('error_004.ogg');
    }
    for (let i = 0; i < PANELS; i++) this.setFaceColor(i, 0x4a545e);
    this.ring.setVisible(true);
    this.setHud('');
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Heist over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (camFar) {
      this.group.visible = false;
      if (this.state !== 'active') this.runGroup.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true;
    this.spawnCar();
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the faces stayed down'); return; }
      this.lightT -= dt;
      if (this.lightT <= 0) {
        this.lightOn = !this.lightOn;
        this.lightT = this.lightOn ? LIGHT_ON : LIGHT_OFF;
      }
      if (this.lightOn !== this.lastLightOn) {
        this.lastLightOn = this.lightOn;
        this.lampMat.emissiveIntensity = this.lightOn ? 2.2 : 0.05;
        this.ring.set(CX, 0.06, CZ, 3);
        this.ring.setColor(this.lightOn ? 0xff4444 : 0x66ff99);
      }
      this.runGroup.visible = true;
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      this.setHud(this.lightOn
        ? `DARK POST - FACES ${this.faces}/${FACES_NEEDED} - ${Math.ceil(this.timeLeft)}s - LIGHT ON, WAIT`
        : `DARK POST - FACES ${this.faces}/${FACES_NEEDED} - ${Math.ceil(this.timeLeft)}s - LIGHT OFF, POST NOW`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < WORK_R) {
        inter.offer({
          id: 'billboard-dark-post', x: CX, y: 1, z: CZ, r: WORK_R, priority: 8, hold: 1,
          label: this.lightOn ? `Post a face - LIGHT ON (costly)` : `Post a face - LIGHT OFF`,
          act: () => this.postFace(),
        });
      }
      return;
    }
    this.runGroup.visible = false;
    if (this.cooldown > 0) {
      this.ring.set(CX, 0.06, CZ, 3); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      this.setHud(`DARK POST - faces resetting (${Math.ceil(this.cooldown)}s)`);
      return;
    }
    this.ring.set(CX, 0.06, CZ, 3); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
    this.blip.x = CX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    if (Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      this.setHud(`DARK POST - 6 faces in the dark, finish ${PAY.heist} dollars`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle) {
        inter.offer({ id: 'billboard-dark-post-start', x: CX, y: 1, z: CZ, r: START_R, priority: 6, label: `Start dark post - finish ${PAY.heist} dollars`, act: () => this.startHeist() });
      }
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.runGroup);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).billboardSwapHeist;
  }
}
