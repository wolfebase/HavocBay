import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';

const CX = 152, CZ = 123;
const NEAR = 300;
const GOAL = 6;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class DowntownFoodCartJam implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private disposed = false;
  private active = false;
  private joined = false;
  private serves = 0;
  private left = 0;
  private nextJam: number;
  private shuffleAcc = 0;
  private shuffleTimer = 1;
  private shuffling = false;
  private shufflePhase = 0;
  private peds: CharacterModel[] = [];
  private pedBase: number[] = [];
  private vcMat = mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 });
  private glowMat = mats.basic({ vertexColors: true });
  private grillMat: THREE.MeshStandardMaterial;
  private myGeos: THREE.BufferGeometry[] = [];
  private shown = true;
  private liveShown = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff9d2e', size: 8 };

  constructor(private game: Game) {
    (game as any).downtownFoodCartJam = this;
    this.group.name = 'downtown-food-cart-jam';
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.nextJam = game.time + 20;
    this.grillMat = mats.unique({ color: 0x331a08, emissive: 0xff6a1a, emissiveIntensity: 0.4 });
    this.buildStatic();
    this.buildPeds();
    this.liveGroup.visible = false;
    // At rest: only the CART sign and one ring (3 m across) at (152, 123).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, text: 'CART', color: 0xff9d2e, rotY: Math.PI / 2 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xff9d2e, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private part(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
    return tint(new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z), hex);
  }

  private buildStatic() {
    const vc: THREE.BufferGeometry[] = [];
    const gl: THREE.BufferGeometry[] = [];
    const box = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      arr.push(this.part(w, h, d, x, y, z, hex));
    };
    const cone = (x: number, z: number) => {
      const g = new THREE.CylinderGeometry(0.02, 0.28, 0.55, 10).toNonIndexed().translate(x, 0.28, z);
      vc.push(tint(g, 0xe07820));
    };
    // cart body + grill (one vertex-colour batch)
    box(vc, 3.2, 0.18, 1.3, CX, 0.95, CZ, 0x8a4a28);
    box(vc, 3.2, 0.9, 0.08, CX, 1.5, CZ - 0.62, 0xb0402a);
    box(vc, 3.2, 0.9, 0.08, CX, 1.5, CZ + 0.62, 0xb0402a);
    box(vc, 0.08, 0.9, 1.3, CX - 1.58, 1.5, CZ, 0xb0402a);
    box(vc, 0.08, 0.9, 1.3, CX + 1.58, 1.5, CZ, 0xb0402a);
    box(vc, 2.6, 0.12, 1.0, CX, 2.02, CZ, 0x3a3f46);
    box(vc, 2.6, 0.35, 1.0, CX, 2.18, CZ, 0x22262c);
    box(vc, 0.12, 1.15, 1.24, CX - 1.5, 1.5, CZ, 0x6e6e6e);
    box(vc, 0.12, 1.15, 1.24, CX + 1.5, 1.5, CZ, 0x6e6e6e);
    box(vc, 3.4, 0.1, 1.5, CX, 2.55, CZ, 0xd94f2a);
    box(vc, 0.22, 0.22, 0.22, CX - 1.3, 0.42, CZ - 0.45, 0x222222);
    box(vc, 0.22, 0.22, 0.22, CX - 1.3, 0.42, CZ + 0.45, 0x222222);
    box(vc, 0.22, 0.22, 0.22, CX + 1.3, 0.42, CZ - 0.45, 0x222222);
    box(vc, 0.22, 0.22, 0.22, CX + 1.3, 0.42, CZ + 0.45, 0x222222);
    box(vc, 2.2, 0.06, 0.06, CX, 1.98, CZ - 0.66, 0xffc46a);
    // queue props: rail posts + rails, crates, cones, menu board
    for (const pz of [-4.2, -1.4, 1.4, 4.2]) {
      box(vc, 0.1, 0.95, 0.1, CX - 3.8, 0.48, CZ + pz, 0x4a4e55);
      box(vc, 0.1, 0.08, 2.9, CX - 3.8, 0.95, CZ + pz - 1.4, 0xd94f2a);
    }
    box(vc, 0.7, 0.7, 0.7, CX - 4.6, 0.35, CZ - 5.6, 0x8a5a3a);
    box(vc, 0.55, 0.55, 0.55, CX - 4.6, 0.98, CZ - 5.6, 0x6e4527);
    box(vc, 0.7, 0.7, 0.7, CX + 2.7, 0.35, CZ + 3.2, 0x8a5a3a);
    box(vc, 0.45, 0.45, 0.45, CX + 2.7, 0.93, CZ + 3.2, 0xd8c49a);
    box(vc, 0.08, 1.1, 0.08, CX - 2.2, 0.55, CZ + 6.4, 0x4a4e55);
    box(vc, 0.08, 1.1, 0.08, CX - 3.2, 0.55, CZ + 6.4, 0x4a4e55);
    box(vc, 1.4, 0.9, 0.06, CX - 2.7, 1.25, CZ + 6.4, 0x2e3136);
    cone(CX - 3.8, CZ - 5.4); cone(CX - 3.8, CZ + 5.6); cone(CX + 2.7, CZ - 3.4);
    // lamp posts (heads in vc, bulbs in glow)
    for (const [lx, lz] of [[CX - 3.4, CZ + 4.5], [CX + 2.8, CZ - 3.6]] as const) {
      box(vc, 0.12, 3.1, 0.12, lx, 1.55, lz, 0x2e3136);
      box(vc, 0.34, 0.14, 0.34, lx, 3.2, lz, 0x22262c);
      box(gl, 0.26, 0.1, 0.26, lx, 3.12, lz, 0xffd98a);
    }
    // glow: roof strips + grill front strip
    box(gl, 3.0, 0.06, 0.06, CX, 2.62, CZ - 0.72, 0xff9d2e);
    box(gl, 3.0, 0.06, 0.06, CX, 2.62, CZ + 0.72, 0xff9d2e);
    box(gl, 2.4, 0.08, 0.04, CX, 1.95, CZ - 0.68, 0xff6a1a);
    // Live-run kit only: cart, grill, queue props and lamps show while a jam runs.
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.liveGroup.add(mesh);
    };
    mk(vc, this.vcMat, 'food-cart-standing');
    mk(gl, this.glowMat, 'food-cart-glow');
    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.myGeos.push(lampGeo);
    const lampMesh = new THREE.Mesh(lampGeo, this.grillMat);
    lampMesh.position.set(CX + 1.2, 2.75, CZ);
    this.liveGroup.add(lampMesh);
  }

  private buildPeds() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
      const z = CZ - 3.2 + i * 2.1;
      this.pedBase.push(z);
      m.object.position.set(CX - 2.6, 0, z);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.peds.push(m);
    }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.joined = false;
    this.serves = 0;
    this.left = 60 + Math.floor(Math.random() * 31);
    this.shuffling = false;
    this.shuffleTimer = 0.6;
    this.setLive(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-food-cart-jam', text: 'Serve on the shuffle' });
    this.game.hud.toast('GRILL JAM', 'Serve on the shuffle');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.shuffling = false;
    this.setLive(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'downtown-food-cart-jam' });
  }

  busy(): boolean { return this.active; }

  private setLive(v: boolean) {
    if (v === this.liveShown) return;
    this.liveShown = v;
    this.liveGroup.visible = v;
  }

  private serve() {
    if (!this.active || this.disposed) return;
    this.joined = true;
    this.serves++;
    const p = this.game.player;
    p.health = Math.min(100, p.health + 20);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.serves >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'food cart jam' });
      this.game.hud.toast('JAM DONE', `${PAY.job} dollars - plate served`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-food-cart-jam' });
      this.stop();
      return;
    }
    this.game.hud.toast('PLATE SERVED', `${this.serves}/${GOAL} - 20 HP restored`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > NEAR * NEAR) return;
    if (!this.shown) { this.shown = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;

    if (!this.active && h >= 11 && h < 21 && this.game.time >= this.nextJam) this.start();
    if (this.active) {
      this.left -= d;
      if (this.left <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-food-cart-jam' });
        this.stop();
        this.nextJam = this.game.time + 360;
      }
    }

    if (this.active) {
      this.game.frameBlips.push(this.blip);
      this.shuffleAcc += d;
      if (this.shuffleAcc >= 0.1) {
        this.shuffleAcc = 0;
        this.shuffleTimer -= 0.1;
        if (this.shuffleTimer <= 0) {
          this.shuffling = !this.shuffling;
          if (this.shuffling) {
            this.shuffleTimer = 0.7 + Math.random() * 0.4;
            this.shufflePhase = 0;
            (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.25, position: new THREE.Vector3(CX, 1, CZ) });
          } else {
            this.shuffleTimer = 1.1 + Math.random() * 1.1;
          }
        }
      }
      if (this.shuffling) this.shufflePhase += d * 6;
      const glow = this.shuffling ? 1.6 + Math.sin(this.shufflePhase) * 0.8 : 0.4;
      if (Math.abs(this.grillMat.emissiveIntensity - glow) > 0.05) this.grillMat.emissiveIntensity = glow;
      for (let i = 0; i < this.peds.length; i++) {
        const m = this.peds[i];
        if (this.shuffling) {
          const sway = Math.sin(this.shufflePhase + i * 1.7) * 0.35;
          m.object.position.set(CX - 2.6 + sway * 0.3, 0, this.pedBase[i] + sway * 0.45);
          m.locomote(1.2);
        } else {
          m.locomote(0);
        }
        m.update(d);
      }
      const p = this.game.player;
      if (!p.vehicle && !this.game.dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'downtown-food-cart-jam', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: this.shuffling ? `Serve on the shuffle ${this.serves}/${GOAL}` : `Work the grill (still queue) ${this.serves}/${GOAL}`,
          hold: this.shuffling ? 1 : 10,
          act: () => this.serve(),
        });
        this.setHud(this.shuffling ? `SHUFFLE! Serve now - ${this.serves}/${GOAL}` : `Queue still - ${this.serves}/${GOAL} - ${Math.ceil(this.left)}s`);
      } else {
        this.setHud(this.joined ? `Grill jam - ${this.serves}/${GOAL} - ${Math.ceil(this.left)}s` : '');
      }
    } else {
      this.setHud('');
      if (this.grillMat.emissiveIntensity !== 0.4) this.grillMat.emissiveIntensity = 0.4;
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, shuffling: this.shuffling, serves: this.serves, left: Math.max(0, Math.ceil(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.grillMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).downtownFoodCartJam;
  }
}
