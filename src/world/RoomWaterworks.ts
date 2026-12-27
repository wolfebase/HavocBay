import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 525, CZ = -312;
const FRONT_Z = -304;
const VALVE_X = CX - 3.2, VALVE_Z = FRONT_Z + 0.7;
const BASIN_X = CX, BASIN_Z = -301.2;
const PERIOD = 6, PULSE = 1.6, SHIFT_TIME = 120, NEED = 6;

export class RoomWaterworks implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private disposed = false;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2fe0e8', size: 8 };
  private surgeMat = mats.unique({ color: 0x18c8c8, emissive: 0x18d8e0, emissiveIntensity: 1, roughness: 0.2 });
  private wheel = new THREE.Group();
  private float = new THREE.Group();
  private car: { destroyed?: boolean; position: THREE.Vector3 } | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private shift = false;
  private left = 0;
  private clean = 0;
  private lastRing = -1;

  constructor(private game: Game) {
    (game as any).waterworks = this;
    this.group.name = 'waterworks';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const sedan = 'sedan';
    try {
      const v = this.game.spawnVehicle(sedan, new THREE.Vector3(498.5, 0.9, -303), Math.PI, 0x2fd8ff);
      v.input.handbrake = true;
      this.car = v as unknown as typeof this.car;
    } catch { this.car = null; }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'waterworks', name: 'WATERWORKS', glyph: 'W', bg: '#0e7a8a',
      rows: () => [{ t: 'Surge Ride', s: this.shift ? `${this.clean}/${NEED} surges - ${Math.ceil(this.left)}s left` : `Ride 6 surges - ${PAY.petty} dollars in, ${PAY.job} dollars out`, c: '#2fe0e8' }],
    });
  }

  private addBox(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0, rx = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (rx) g.rotateX(rx);
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    list.push(g);
  }

  private mesh(list: THREE.BufferGeometry[], mat: THREE.Material, name: string) {
    const parts = list.map((g) => g.toNonIndexed());
    list.forEach((g) => g.dispose());
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    m.castShadow = false;
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    m.updateMatrix();
    this.group.add(m);
  }

  private build() {
    const stucco: THREE.BufferGeometry[] = [];
    const coral: THREE.BufferGeometry[] = [];
    const steel: THREE.BufferGeometry[] = [];
    this.addBox(stucco, 18, 5.2, 12, CX, 2.6, CZ);
    this.addBox(stucco, 18.6, 0.5, 12.6, CX, 5.45, CZ);
    this.addBox(stucco, 1.6, 2.6, 0.25, CX + 4, 1.3, FRONT_Z + 0.08);
    this.addBox(stucco, 2.4, 0.18, 1.6, CX + 4, 0.09, FRONT_Z + 0.55);
    this.addBox(stucco, 7, 0.25, 3.4, BASIN_X, 0.12, BASIN_Z);
    this.addBox(coral, 18.3, 0.35, 12.3, CX, 4.9, CZ);
    this.addBox(coral, 18.1, 0.28, 0.12, CX, 2.05, FRONT_Z + 0.08);
    this.addBox(coral, 2.2, 0.5, 0.12, VALVE_X, 1.05, FRONT_Z + 0.1);
    for (const wx of [-6.5, -1, 5.5]) this.addBox(steel, 1.5, 1.7, 0.12, CX + wx, 3.3, FRONT_Z + 0.08);
    for (const px of [-7.6, 7.6]) this.addBox(steel, 0.32, 4.6, 0.32, CX + px, 2.3, FRONT_Z + 0.18);
    this.addBox(steel, 15.6, 0.28, 0.28, CX, 0.95, FRONT_Z + 0.18);
    this.addBox(steel, 0.28, 2.1, 0.28, VALVE_X, 1.05, VALVE_Z);
    this.addBox(steel, 7.2, 0.35, 0.3, BASIN_X, 0.4, BASIN_Z - 1.8);
    this.addBox(steel, 7.2, 0.35, 0.3, BASIN_X, 0.4, BASIN_Z + 1.8);
    this.addBox(steel, 0.3, 0.35, 3.6, BASIN_X - 3.6, 0.4, BASIN_Z);
    this.addBox(steel, 0.3, 0.35, 3.6, BASIN_X + 3.6, 0.4, BASIN_Z);
    this.mesh(stucco, mats.std({ color: 0xf2e8d4, roughness: 0.9 }), 'waterworks-front');
    this.mesh(coral, mats.std({ color: 0xff6a4d, roughness: 0.6 }), 'waterworks-coral');
    this.mesh(steel, mats.std({ color: 0x5a6a72, roughness: 0.45, metalness: 0.6 }), 'waterworks-steel');
    const water = new THREE.Mesh(new THREE.BoxGeometry(6.6, 0.1, 2.9), this.surgeMat);
    water.name = 'waterworks-surge';
    water.position.set(BASIN_X, 0.3, BASIN_Z);
    water.matrixAutoUpdate = false;
    water.updateMatrix();
    this.group.add(water);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), this.surgeMat);
    lamp.name = 'waterworks-valve-lamp';
    lamp.position.set(VALVE_X, 2.25, VALVE_Z);
    lamp.matrixAutoUpdate = false;
    lamp.updateMatrix();
    this.group.add(lamp);
    this.wheel.position.set(VALVE_X, 1.65, VALVE_Z + 0.28);
    this.wheel.add(new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.06, 10, 22), mats.std({ color: 0xff6a4d, roughness: 0.5, metalness: 0.3 })));
    for (let i = 0; i < 3; i++) {
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.86, 0.07), mats.std({ color: 0xff6a4d, roughness: 0.5, metalness: 0.3 }));
      spoke.rotation.z = (i * Math.PI) / 3;
      spoke.name = 'waterworks-spoke';
      this.wheel.add(spoke);
    }
    this.group.add(this.wheel);
    const hull = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.3, 0.9), mats.std({ color: 0xff6a4d, roughness: 0.6 }));
    hull.position.y = 0.15;
    const mast = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.9, 0.09), mats.std({ color: 0x5a6a72, roughness: 0.45, metalness: 0.6 }));
    mast.position.y = 0.65;
    this.float.add(hull, mast);
    this.float.position.set(BASIN_X - 3, 0.32, BASIN_Z);
    this.group.add(this.float);
    props.add(this.group, 'neon', { x: CX, y: 4.35, z: FRONT_Z + 0.25, text: 'WATERWORKS', color: 0x2fe0e8, scale: 2.4 });
    props.add(this.group, 'lamp', { x: CX + 6.5, z: -299 });
    props.add(this.group, 'desk', { x: CX + 5.5, z: -302.5, text: 'SURGE LOG', color: 0x2fe0e8 });
    props.add(this.group, 'stall', { x: CX - 7.2, z: -300.5, text: 'SURGE RIDES', color: 0xff6a4d });
    props.add(this.group, 'floodlight', { x: CX - 8.2, z: -302, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 7.6, z: -301 });
    this.ring = inst.add('ring', { x: BASIN_X, y: 0.06, z: BASIN_Z, scale: 2.6, color: 0x2fe0e8, owner: this.group });
  }

  private pulseOn(): boolean { return this.game.time % PERIOD < PULSE; }

  private surgeLevel(): number {
    const ph = this.game.time % PERIOD;
    if (ph < PULSE) return ph / PULSE;
    return Math.max(0, 1 - (ph - PULSE) / (PERIOD - PULSE));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.shift || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'waterworks surge ride')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.shift = true;
    this.left = SHIFT_TIME;
    this.clean = 0;
    this.game.hud.toast('SURGE SHIFT STARTED', 'Ride the pulse - dead water costs 10 seconds');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(VALVE_X, 1, VALVE_Z) });
  }

  private ride() {
    if (!this.shift || this.disposed) return;
    if (this.pulseOn()) {
      this.clean++;
      this.game.hud.toast(`CLEAN SURGE ${this.clean}/${NEED}`, 'The surge carried the float');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(VALVE_X, 1, VALVE_Z) });
      if (this.clean >= NEED) {
        this.shift = false;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'waterworks surge shift' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'waterworks-surge' });
        this.game.hud.toast('SHIFT BANKED', `+${PAY.job} dollars - six clean surges`);
      }
    } else {
      this.left -= 10;
      this.game.hud.toast('DEAD WATER', '-10 seconds - wait for the pulse');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(VALVE_X, 1, VALVE_Z) });
    }
  }

  private endFail() {
    this.shift = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'waterworks-surge' });
    this.game.hud.toast('SHIFT LOST', 'The tide went flat - no pay');
  }

  busy(): boolean { return this.shift; }

  debug() {
    return { active: this.shift, visible: this.group.visible, clean: this.clean, left: Math.ceil(this.left), pulse: this.pulseOn(), x: CX, z: CZ };
  }

  update(dt: number) {
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    if (Math.abs(cam.x - CX) > 300 || Math.abs(cam.z - CZ) > 300) return;
    const playerFar = (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) > 150 * 150;
    if (!playerFar) this.game.frameBlips.push(this.blip);
    const level = this.surgeLevel();
    this.surgeMat.emissiveIntensity = 0.4 + level * 2.4;
    if (this.pulseOn()) this.wheel.rotation.z += dt * 5;
    this.float.position.x = BASIN_X - 3 + level * 6;
    this.float.position.y = 0.32 + level * 0.18 + Math.sin(this.game.time * 3) * 0.03;
    this.float.rotation.x = Math.sin(this.game.time * 3) * 0.05 * level;
    const bucket = Math.round(level * 20);
    if (bucket !== this.lastRing) {
      this.lastRing = bucket;
      this.ring.set(BASIN_X, 0.06, BASIN_Z, 2.6 + level * 0.4);
      this.ring.setColor(this.pulseOn() ? 0x2fe0e8 : 0xff6a4d);
    }
    if (this.shift) {
      this.left -= dt;
      if (this.left <= 0) this.endFail();
      else this.setHud(`SURGE ${this.clean}/${NEED} - ${Math.ceil(this.left)}s${this.pulseOn() ? ' - PULSE!' : ''}`);
      if (this.shift && !this.game.player.vehicle && !this.game.dead) {
        const near = (p.x - VALVE_X) * (p.x - VALVE_X) + (p.z - VALVE_Z) * (p.z - VALVE_Z) < 16;
        if (near) (this.game as any).interact?.offer({ id: 'waterworks-surge-ride', x: VALVE_X, y: 1, z: VALVE_Z, r: 4, priority: 4, label: this.pulseOn() ? 'RIDE THE SURGE!' : 'Ride the surge', act: () => this.ride() });
      }
      return;
    }
    this.setHud('');
    if (this.game.player.vehicle || this.game.dead) return;
    const near = (p.x - VALVE_X) * (p.x - VALVE_X) + (p.z - VALVE_Z) * (p.z - VALVE_Z) < 16;
    if (near) (this.game as any).interact?.offer({ id: 'waterworks-surge-start', x: VALVE_X, y: 1, z: VALVE_Z, r: 4, priority: 4, label: `Ride the surge - ${PAY.petty} dollars in, ${PAY.job} dollars for 6`, act: () => this.start() });
  }

  dispose() {
    this.disposed = true;
    this.shift = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring?.remove();
    this.surgeMat.dispose();
    this.hud?.remove();
    if (this.car && !this.car.destroyed && (this.game as any).player?.vehicle !== this.car) this.game.removeVehicle(this.car as never);
    this.car = null;
    delete (this.game as any).waterworks;
  }
}
