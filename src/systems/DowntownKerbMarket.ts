import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';

const CX = -94, CZ = 176;
const NEAR = 300;
const GOAL = 6;
const HEAL = 20;
const ACCENT = 0xff9d2e;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class DowntownKerbMarket implements System {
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
  private lampMat: THREE.MeshStandardMaterial;
  private stallGeo: THREE.BufferGeometry | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9d2e', size: 8 };

  constructor(private game: Game) {
    (game as any).downtownKerbMarket = this;
    this.group.name = 'downtown-kerb-market';
    this.group.add(this.liveGroup);
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.nextJam = game.time + 25;
    this.lampMat = mats.unique({ color: 0x331a08, emissive: 0xff9d2e, emissiveIntensity: 0.4 });
    this.buildStall();
    this.buildPeds();
    props.add(this.group, 'neon', { x: CX, y: 2.4, z: CZ, rotY: Math.PI / 2, text: 'MARKET', color: ACCENT });
    props.add(this.liveGroup, 'stall', { x: CX - 1.5, z: CZ, rotY: Math.PI / 2, text: 'KERB MARKET', color: ACCENT });
    props.add(this.liveGroup, 'lamp', { x: CX - 2, z: CZ + 6 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.6, color: ACCENT, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private part(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
    return tint(new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z), hex);
  }

  private buildStall() {
    const parts: THREE.BufferGeometry[] = [
      this.part(0.55, 0.95, 6.4, CX + 0.4, 0.48, CZ, 0x8a4a28),
      this.part(0.12, 0.9, 6.4, CX + 0.15, 1.4, CZ, 0xb0402a),
      this.part(0.12, 0.9, 6.4, CX + 0.65, 1.4, CZ, 0xb0402a),
      this.part(0.12, 0.9, 0.12, CX + 0.4, 1.4, CZ - 3.14, 0xb0402a),
      this.part(0.12, 0.9, 0.12, CX + 0.4, 1.4, CZ + 3.14, 0xb0402a),
      this.part(0.7, 0.12, 6.8, CX + 0.4, 1.95, CZ, 0x3a3f46),
      this.part(0.85, 0.12, 7.1, CX + 0.4, 2.55, CZ, 0xd94f2a),
      this.part(0.12, 1.7, 0.12, CX - 0.6, 0.85, CZ - 3.2, 0x6e6e6e),
      this.part(0.12, 1.7, 0.12, CX + 1.4, 0.85, CZ - 3.2, 0x6e6e6e),
      this.part(0.12, 1.7, 0.12, CX - 0.6, 0.85, CZ + 3.2, 0x6e6e6e),
      this.part(0.12, 1.7, 0.12, CX + 1.4, 0.85, CZ + 3.2, 0x6e6e6e),
      this.part(0.6, 0.45, 0.6, CX + 0.4, 1.2, CZ - 1.8, 0x222222),
      this.part(0.5, 0.3, 0.5, CX + 0.4, 1.12, CZ + 0.6, 0x9fb4c0),
      this.part(0.4, 0.25, 0.4, CX + 0.4, 1.12, CZ + 2.2, 0x7a9a4a),
      this.part(0.4, 0.25, 0.4, CX + 0.4, 1.12, CZ - 0.6, 0xc95a2a),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.stallGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    mesh.receiveShadow = true;
    this.liveGroup.add(mesh);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.lampMat);
    lamp.position.set(CX + 0.4, 2.75, CZ - 1.8);
    this.liveGroup.add(lamp);
  }

  private buildPeds() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
      const z = CZ - 3.2 + i * 2.1;
      this.pedBase.push(z);
      m.object.position.set(CX + 1.6, 0, z);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.peds.push(m);
    }
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 1.2, 0.9, CZ), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.joined = false;
    this.serves = 0;
    this.left = 60 + Math.floor(Math.random() * 31);
    this.shuffling = false;
    this.shuffleTimer = 0.6;
    this.liveGroup.visible = true;
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-kerb-market', text: 'Serve on the shuffle' });
    this.game.hud.toast('KERB MARKET', 'Serve on the shuffle');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.shuffling = false;
    this.liveGroup.visible = false;
    this.removeCar();
    this.setHud('');
    this.nextJam = this.game.time + 360;
    this.game.bus.emit('mission', { kind: 'abandon', id: 'downtown-kerb-market' });
  }

  busy(): boolean { return this.active; }

  private serve() {
    if (!this.active || this.disposed) return;
    this.joined = true;
    this.serves++;
    this.game.player.health = Math.min(100, this.game.player.health + HEAL);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.serves >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'kerb market' });
      this.game.hud.toast('MARKET BANKED', `${PAY.job} dollars - 6 clean serves`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-kerb-market' });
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
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const h = this.game.gfx.timeOfDay;

    if (!this.active && h >= 11 && h < 20 && this.game.time >= this.nextJam) this.start();
    if (this.active) {
      this.left -= d;
      if (this.left <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-kerb-market' });
        this.stop();
      }
    }
    if (!this.active) {
      this.setHud('');
      if (this.lampMat.emissiveIntensity !== 0.4) this.lampMat.emissiveIntensity = 0.4;
      return;
    }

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
    if (Math.abs(this.lampMat.emissiveIntensity - glow) > 0.05) this.lampMat.emissiveIntensity = glow;
    for (let i = 0; i < this.peds.length; i++) {
      const m = this.peds[i];
      const sway = this.shuffling ? Math.sin(this.shufflePhase + i * 1.7) * 0.35 : 0;
      m.object.position.set(CX + 1.6 + sway * 0.3, 0, this.pedBase[i] + sway * 0.45);
      if (this.shuffling) m.locomote(1.2); else m.locomote(0);
      m.update(d);
    }
    const p = this.game.player;
    if (!p.vehicle && !this.game.dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'downtown-kerb-market', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: this.shuffling ? `Serve on the shuffle ${this.serves}/${GOAL}` : `Serve (still queue) ${this.serves}/${GOAL}`,
        hold: this.shuffling ? 1 : 10,
        act: () => this.serve(),
      });
      this.setHud(this.shuffling ? `SHUFFLE! Serve now - ${this.serves}/${GOAL}` : `Queue still - ${this.serves}/${GOAL} - ${Math.ceil(this.left)}s`);
    } else {
      this.setHud(this.joined ? `Kerb market - ${this.serves}/${GOAL} - ${Math.ceil(this.left)}s` : '');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, shuffling: this.shuffling, serves: this.serves, left: Math.max(0, Math.ceil(this.left)), car: !!this.car };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.stallGeo?.dispose();
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).downtownKerbMarket;
  }
}
