import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 369, CZ = -422.5;
const NEAR = 300;
const CORAL = 0xff6b5e, TURQ = 0x2fd8c7, SAND = 0xe8d5a8, WHITE = 0xf2ede2;
const SPLASH_CYCLE = 3.4, SPLASH_LEN = 1.3;

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const c = new Float32Array(n * 3);
  const col = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  return paint(g, hex);
}
function cyl(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 10): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
  g.translate(x, y, z);
  return paint(g, hex);
}

export class PalmSouthPoolParty implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c7', size: 8, job: true };
  private ring: InstHandle;
  private water!: InstHandle;
  private splashes: InstHandle[] = [];
  private floats: THREE.Mesh[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private lampMat: THREE.MeshStandardMaterial;
  private lampGlow!: THREE.Mesh;
  private peds: CharacterModel[] = [];
  private car: Vehicle | null = null;
  private live = false;
  private elapsed = 0;
  private duration = 75;
  private bobs = 0;
  private splashing = false;
  private splashAcc = 0;
  private nextStart = 0;
  private ringsShown = false;

  constructor(private game: Game) {
    (game as any).palmSouthPoolParty = this;
    this.group.name = 'palm-south-pool-party';
    game.gfx.scene.add(this.group);
    this.nextStart = game.time + 15;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 7, color: TURQ, owner: this.group });
    this.lampMat = mats.unique({ color: 0xffe9b0, emissive: CORAL, emissiveIntensity: 0.6, roughness: 0.4 });
    this.build();
    const pedSpots: Array<[number, number, number]> = [[CX - 3.6, CZ + 2.4, Math.PI], [CX + 3.6, CZ + 2.4, Math.PI], [CX, CZ + 3.4, Math.PI]];
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('beach', i % 2 === 1, () => 0.25 + i * 0.11));
      m.object.position.set(pedSpots[i][0], 0, pedSpots[i][1]);
      m.object.rotation.y = pedSpots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(362, 0.9, -416.5), Math.PI / 2, TURQ);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(9, 0.12, 6, CX, 0.06, CZ, SAND));
    parts.push(box(7, 0.3, 4.2, CX, 0.15, CZ, TURQ));
    parts.push(box(7.6, 0.45, 0.35, CX, 0.28, CZ - 2.1, CORAL));
    parts.push(box(7.6, 0.45, 0.35, CX, 0.28, CZ + 2.1, CORAL));
    parts.push(box(0.35, 0.45, 4.2, CX - 3.8, 0.28, CZ, CORAL));
    parts.push(box(0.35, 0.45, 4.2, CX + 3.8, 0.28, CZ, CORAL));
    parts.push(box(7.6, 0.08, 0.08, CX, 0.52, CZ - 2.05, WHITE));
    parts.push(box(7.6, 0.08, 0.08, CX, 0.52, CZ + 2.05, WHITE));
    for (const dx of [-3.5, 3.5]) {
      parts.push(cyl(0.07, 1.1, CX + dx, 0.55, CZ, 0x8a6a4a));
    }
    parts.push(box(7.6, 0.09, 0.09, CX, 1.1, CZ, 0x9aa3ab));
    for (const dx of [-3, 0, 3]) parts.push(cyl(0.05, 0.5, CX + dx, 0.85, CZ, CORAL));
    parts.push(cyl(0.08, 3.6, CX + 4.4, 1.8, CZ - 2.4, 0x555c63));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const floatMat = mats.std({ vertexColors: true, roughness: 0.6 });
    const floatCols = [CORAL, TURQ, 0xffd23f];
    for (let i = 0; i < 3; i++) {
      const fp: THREE.BufferGeometry[] = [];
      const ringGeo = new THREE.TorusGeometry(0.55, 0.18, 8, 14).toNonIndexed();
      ringGeo.rotateX(Math.PI / 2);
      fp.push(paint(ringGeo, floatCols[i]));
      fp.push(box(1.1, 0.12, 0.6, 0, 0.08, 0, WHITE));
      fp.push(cyl(0.05, 0.5, 0, 0.32, 0, SAND));
      const fg = mergeGeometries(fp, false);
      fp.forEach((g) => g.dispose());
      if (fg) {
        this.myGeos.push(fg);
        const f = new THREE.Mesh(fg, floatMat);
        f.position.set(CX - 2.2 + i * 2.2, 0.42, CZ);
        f.castShadow = false;
        this.floats.push(f);
        this.group.add(f);
      }
    }
    this.lampGlow = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), this.lampMat);
    this.myGeos.push(this.lampGlow.geometry);
    this.lampGlow.position.set(CX + 4.4, 3.65, CZ - 2.4);
    this.lampGlow.castShadow = false;
    this.group.add(this.lampGlow);
    this.water = inst.add('disc', { x: CX, y: 0.34, z: CZ, sx: 3.4, sz: 2.0, color: TURQ, owner: this.group });
    for (let i = 0; i < 3; i++) {
      const h = inst.add('ring', { x: CX - 2.2 + i * 2.2, y: 0.36, z: CZ, scale: 1, color: WHITE, owner: this.group, visible: false });
      this.splashes.push(h);
    }
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ - 3.2, rotY: 0, text: 'POOL', color: TURQ });
    props.add(this.group, 'lamp', { x: CX - 4.6, z: CZ + 1.6 });
    props.add(this.group, 'floodlight', { x: CX + 4.6, z: CZ + 1.6, rotY: Math.PI, color: CORAL });
    props.add(this.group, 'cones', { x: CX, z: CZ + 3.6, rotY: 0, color: CORAL });
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true;
    this.elapsed = 0;
    this.bobs = 0;
    this.splashing = false;
    this.splashAcc = 0;
    this.duration = 60 + Math.floor(Math.random() * 31);
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-south-pool-party', text: 'Bob on the splash - 6 clean bobs' });
    this.game.hud.toast('POOL PARTY', 'Bob only while the pool splashes');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    for (const m of this.peds) m.whenReady.then(() => m.play('dance', 0.2)).catch(() => {});
  }

  stop() { this.end(false); }

  private end(ok: boolean) {
    if (!this.live) return;
    this.live = false;
    this.splashing = false;
    this.nextStart = this.game.time + 360;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm south pool party' });
      this.game.hud.toast('PARTY BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-south-pool-party' });
    } else {
      this.game.hud.toast('PARTY OVER', '6 clean splash bobs needed');
      this.game.bus.emit('mission', { kind: 'fail', id: 'palm-south-pool-party' });
    }
    this.setHud('');
    for (const m of this.peds) m.whenReady.then(() => m.play('idle', 0.2)).catch(() => {});
  }

  private bob() {
    if (!this.live) return;
    if (this.splashing) {
      this.bobs++;
      this.game.hud.toast('CLEAN BOB', `${this.bobs}/6 on the splash`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.bobs >= 6) this.end(true);
    } else {
      this.elapsed += 10;
      this.game.hud.toast('CALM WATER', 'Lost 10 seconds - wait for the splash');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  busy(): boolean { return this.live; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (!this.live) {
      const h = this.game.gfx.timeOfDay;
      if (h >= 14 && h < 21 && this.game.time >= this.nextStart) {
        this.nextStart = this.game.time + 360;
        this.start();
      }
      if (this.lampMat.emissiveIntensity !== 0.6) this.lampMat.emissiveIntensity = 0.6;
      this.setHud('');
    } else {
      this.elapsed += dt;
      this.splashAcc += dt;
      while (this.splashAcc >= 0.1) {
        this.splashAcc -= 0.1;
        this.splashing = (this.elapsed % SPLASH_CYCLE) < SPLASH_LEN;
        const prog = Math.min(1, (this.elapsed % SPLASH_CYCLE) / SPLASH_LEN);
        for (let i = 0; i < this.splashes.length; i++) {
          const shown = this.splashing;
          if (shown !== this.ringsShown || shown) this.splashes[i].set(CX - 2.2 + i * 2.2, 0.36, CZ, 1 + prog * 2.4);
          this.splashes[i].setVisible(shown);
        }
        this.ringsShown = this.splashing;
      }
      this.lampMat.emissiveIntensity = this.splashing ? 2.2 : 0.35;
      if (this.elapsed >= this.duration) { this.end(false); }
      if (this.live) {
        this.setHud(`POOL PARTY ${this.bobs}/6 - ${Math.ceil(this.duration - this.elapsed)}s - ${this.splashing ? 'SPLASH: BOB NOW' : 'calm - wait'}`);
        this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
          (this.game as any).interact?.offer({
            id: 'palm-south-pool-bob', x: CX, y: 1, z: CZ, r: 8, priority: 3,
            label: this.splashing ? 'Bob on the splash!' : 'Calm water - wait for the splash',
            act: () => this.bob(),
          });
        }
      }
    }
    const phase = this.live ? this.elapsed : this.game.time * 0.5;
    const amp = this.splashing ? 0.14 : 0.03;
    for (let i = 0; i < this.floats.length; i++) {
      const f = this.floats[i];
      f.position.x = CX - 2.2 + i * 2.2 + Math.sin(phase * 0.6 + i * 2.1) * (this.splashing ? 0.5 : 0.15);
      f.position.y = 0.42 + Math.sin(phase * (this.splashing ? 5 : 1.2) + i * 2.1) * amp;
      f.rotation.z = Math.sin(phase * (this.splashing ? 4 : 1) + i) * (this.splashing ? 0.14 : 0.03);
      f.rotation.x = Math.cos(phase * (this.splashing ? 4.4 : 1.1) + i * 1.7) * (this.splashing ? 0.12 : 0.03);
    }
    if (dx * dx + dz * dz < 120 * 120) {
      for (const m of this.peds) m.update(dt);
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, bobs: this.bobs, splashing: this.splashing, duration: this.duration, elapsed: Math.round(this.elapsed) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.water.remove();
    for (const h of this.splashes) h.remove();
    this.hud?.remove();
    delete (this.game as any).palmSouthPoolParty;
  }
}
