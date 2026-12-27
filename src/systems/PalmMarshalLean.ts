import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 344;
const CZ = -480;
const NEAR = 300;
const NEED = 6;
const RED_T = 2.6;
const GREEN_T = 2.2;
const DIM = [0x3a0a0a, 0x3a2a08, 0x0a3a12];
const LIT = [0xff2a22, 0xffb62e, 0x2aff5a];

export class PalmMarshalLean implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private ring: InstHandle | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#2aff5a', size: 9 };
  private boardMesh: THREE.Mesh | null = null;
  private lightMats: THREE.MeshBasicMaterial[] = [];
  private lightMeshes: THREE.Mesh[] = [];
  private shownPhase = '';
  private marshal: CharacterModel | null = null;
  private leanPivot = new THREE.Group();
  private lean = 0;
  private car: Vehicle | null = null;
  private live = false;
  private auto = false;
  private phase: 'idle' | 'red' | 'green' = 'idle';
  private phaseT = 0;
  private remaining = 0;
  private duration = 0;
  private leads = 0;
  private paid = false;
  private penaltyCd = 0;
  private lastStart = -360;
  private tickAcc = 0;
  private lightAcc = 0;
  private hourAcc = 0;

  constructor(private game: Game) {
    (game as any).palmMarshalLean = this;
    this.group.name = 'palm-marshal-lean';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0x2aff5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7dff9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private part(g: THREE.BufferGeometry, x: number, y: number, z: number): THREE.BufferGeometry {
    const c = g.toNonIndexed();
    c.translate(x, y, z);
    return c;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(this.part(new THREE.BoxGeometry(0.22, 3.2, 0.22), 340.5, 1.6, -481.3));
    parts.push(this.part(new THREE.BoxGeometry(0.22, 3.2, 0.22), 340.5, 1.6, -478.7));
    parts.push(this.part(new THREE.BoxGeometry(0.28, 1.9, 3.1), 340.5, 2.05, -480));
    parts.push(this.part(new THREE.BoxGeometry(0.34, 0.22, 3.3), 340.5, 3.12, -480));
    parts.push(this.part(new THREE.BoxGeometry(0.34, 0.22, 3.3), 340.5, 1.12, -480));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.boardMesh = new THREE.Mesh(geo, mats.std({ color: 0x1c2733, roughness: 0.55, metalness: 0.45 }));
      this.boardMesh.castShadow = false;
      this.boardMesh.receiveShadow = true;
      this.boardMesh.matrixAutoUpdate = false;
      this.boardMesh.updateMatrix();
      this.group.add(this.boardMesh);
    }
    for (let i = 0; i < 3; i++) {
      const m = mats.uniqueBasic({ color: DIM[i] });
      this.lightMats.push(m);
      const mesh = new THREE.Mesh(new THREE.CircleGeometry(0.3, 20).rotateY(Math.PI / 2), m);
      mesh.position.set(340.68, 2.55 - i * 0.5, -480);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.lightMeshes.push(mesh);
      this.group.add(mesh);
    }
    props.add(this.group, 'sign', { x: CX, z: CZ + 3.5, rotY: 0, text: 'RACE', color: 0x2fd45a });
    this.marshal = new CharacterModel(MODELS.man);
    this.marshal.applyLook(randomLook('worker', false, () => 0.37));
    this.marshal.whenReady.then(() => { if (!this.disposed) this.marshal?.play('idle', 0); }).catch(() => {});
    this.leanPivot.position.set(CX, 0, CZ);
    this.leanPivot.rotation.y = Math.PI;
    this.marshal.object.position.set(0, 0, 0);
    this.leanPivot.add(this.marshal.object);
    this.group.add(this.leanPivot);
    if (this.boardMesh) this.boardMesh.visible = false;
    for (const m of this.lightMeshes) m.visible = false;
    this.leanPivot.visible = false;
  }

  private setRunVisible(v: boolean) {
    if (this.boardMesh) this.boardMesh.visible = v;
    for (const m of this.lightMeshes) m.visible = v;
    this.leanPivot.visible = v;
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.auto = false;
    this.duration = 60 + Math.random() * 30;
    this.remaining = this.duration;
    this.leads = 0;
    this.paid = false;
    this.penaltyCd = 0;
    this.phase = 'red';
    this.phaseT = RED_T;
    this.shownPhase = '';
    this.setRunVisible(true);
    this.lastStart = this.game.time;
    if (!this.car) {
      try {
        this.car = this.game.spawnVehicle('sports', new THREE.Vector3(350, 0.9, -481), Math.PI / 2, 0xff7a1a);
        this.car.input.handbrake = true;
      } catch { this.car = null; }
    }
    this.game.hud.toast('RACE START', 'Lean with the marshal on green');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  stop() {
    if (!this.live && !this.car) return;
    this.live = false;
    this.phase = 'idle';
    this.phaseT = 0;
    this.lean = 0;
    this.setRunVisible(false);
    this.removeCar();
    this.setPhaseVisual('idle');
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  private removeCar() {
    if (!this.car) return;
    const c = this.car;
    this.car = null;
    if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
  }

  private setPhaseVisual(p: 'idle' | 'red' | 'green') {
    if (p === this.shownPhase) return;
    this.shownPhase = p;
    for (let i = 0; i < 3; i++) {
      const on = p === 'red' ? i === 0 : p === 'green' ? i === 2 : false;
      this.lightMats[i].color.setHex(on ? LIT[i] : DIM[i]);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private leanAttempt() {
    if (!this.live || this.penaltyCd > 0) return;
    if (this.phase === 'green' && this.lean > 0.45) {
      this.leads++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) });
      if (this.leads >= NEED && !this.paid) {
        this.paid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'marshal lean' });
        this.game.hud.toast('PERFECT START', `+${PAY.job} dollars`);
        this.stop();
        return;
      }
      this.game.hud.toast('LEANED', `${this.leads}/${NEED} - watch the board`);
    } else {
      this.remaining = Math.max(0, this.remaining - 10);
      this.penaltyCd = 2;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) });
      this.game.hud.toast('RED LEAN', '10 seconds off the start');
    }
  }

  private offer() {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    const dx = p.x - CX, dz = p.z - CZ;
    if (dx * dx + dz * dz > 36) return;
    const inter = (this.game as any).interact;
    if (!inter) return;
    if (this.live) {
      inter.offer({
        id: 'palm-marshal-lean', x: CX, y: 1, z: CZ, r: 4.5, priority: 6, hold: 1,
        label: this.phase === 'green' ? `LEAN WITH HIM - ${this.leads}/${NEED}` : `RED - wait for green (${this.leads}/${NEED})`,
        act: () => this.leanAttempt(),
      });
    } else {
      inter.offer({
        id: 'palm-marshal-lean', x: CX, y: 1, z: CZ, r: 4.5, priority: 4, hold: 1,
        label: `Start the kerb race - ${PAY.job} dollars`,
        act: () => this.start(),
      });
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;
    this.hourAcc += d;
    if (this.hourAcc >= 1) {
      this.hourAcc = 0;
      const h = this.game.gfx.timeOfDay;
      if (!this.live && h >= 17 && h < 22 && this.game.time - this.lastStart >= 360) {
        this.lastStart = this.game.time;
        this.start();
      }
    }
    if (this.live) {
      this.lightAcc += d;
      while (this.lightAcc >= 0.1) {
        this.lightAcc -= 0.1;
        this.phaseT -= 0.1;
        this.remaining -= 0.1;
        if (this.phaseT <= 0) {
          if (this.phase === 'red') { this.phase = 'green'; this.phaseT = GREEN_T; }
          else { this.phase = 'red'; this.phaseT = RED_T; }
        }
        if (this.remaining <= 0) { this.stop(); break; }
      }
      if (this.live) {
        this.setPhaseVisual(this.phase);
        this.game.frameBlips.push(this.blip);
      }
      this.penaltyCd = Math.max(0, this.penaltyCd - d);
    }
    const target = this.live && this.phase === 'green' ? 0.38 : 0;
    this.lean += (target - this.lean) * Math.min(1, d * 7);
    this.leanPivot.rotation.x = this.lean;
    if (this.marshal && this.leanPivot.visible && dx * dx + dz * dz < 120 * 120) this.marshal.update(d);
    if (this.live) {
      this.setHud(this.phase === 'green' ? `LEAN ON GREEN - ${this.leads}/${NEED} - ${Math.ceil(this.remaining)}s` : `RED - ${this.leads}/${NEED} - ${Math.ceil(this.remaining)}s`);
    } else this.setHud('');
    this.offer();
  }

  debug() {
    return { active: this.live, visible: this.group.visible, phase: this.phase, leads: this.leads, remaining: Math.ceil(this.remaining), lean: Math.round(this.lean * 100) / 100, hasCar: !!this.car };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    this.boardMesh?.geometry.dispose();
    for (const m of this.lightMats) m.dispose();
    for (const mesh of this.lightMeshes) mesh.geometry.dispose();
    this.hud?.remove();
    delete (this.game as any).palmMarshalLean;
  }
}
