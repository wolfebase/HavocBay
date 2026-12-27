import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

// The fun is: the gate is a pendulum - a yacht only sails through while the
// gate swings open, so you wait for the swing, not the horn. Open sand at
// 580, -440, ground y 0. Gate swings in the z plane on a top pivot; a sail
// counts only in the open window (10 Hz check, live only). Closed-gate
// sail costs 10 s. 6 clean sails pay PAY.job.
const CX = 580, CZ = -440;
const NEAR = 300;
const YACHT_X = 580, YACHT_Z = -452;
const MARSHAL_X = 574.5, MARSHAL_Z = -436.5;
const SAND = 0xd9b98a, CORAL = 0xff6a5a, TURQ = 0x2fd8c8, DARK = 0x2b3438, STEEL = 0x8a94a0;
const OPEN_AT = 0.34; // |pendulum angle| above this = gate is open

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SunsetEastYachtGate implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private ring!: ReturnType<typeof inst.add>;
  private pivot = new THREE.Group();
  private gantryGeo: THREE.BufferGeometry | null = null;
  private panelGeo: THREE.BufferGeometry | null = null;
  private marshal: CharacterModel | null = null;
  private yacht: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff6a5a', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private nextAuto = 0;
  private phase = 0;
  private angle = 0;
  private open = false; // refreshed at 10 Hz only while live
  private checkAcc = 0;
  private sails = 0;
  private paid = false;
  private sailT = -1; // >=0 while a clean sail is being celebrated
  private gustAmp = 1;
  private ringOpenShown = false;

  constructor(private game: Game) {
    (game as any).sunsetEastYachtGate = this;
    this.group.name = 'sunset-east-yacht-gate';
    this.live.name = 'sunset-east-yacht-gate-live';
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    this.nextAuto = this.game.time + 20;

    props.add(this.group, 'neon', { x: CX, y: 4.6, z: CZ, text: 'GATE', color: CORAL });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: CORAL, owner: this.group });

    this.buildGantry();
    this.buildPanel();

    props.add(this.live, 'lamp', { x: 574.5, z: -444.5, color: SAND });
    props.add(this.live, 'floodlight', { x: 585.5, z: -435.5, rotY: Math.PI, color: TURQ });
    props.add(this.live, 'cones', { x: 574.8, z: -448.5, rotY: Math.PI / 2, color: CORAL });

    this.marshal = new CharacterModel(MODELS.man);
    this.marshal.applyLook(randomLook('worker', false, () => 0.53));
    this.marshal.object.position.set(MARSHAL_X, 0, MARSHAL_Z);
    this.marshal.object.rotation.y = Math.PI;
    this.marshal.whenReady.then(() => { if (!this.disposed) this.marshal?.play('idle', 0); }).catch(() => {});
    this.live.add(this.marshal.object);
    this.live.visible = false;

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private merged(parts: THREE.BufferGeometry[], hexes: number[]): THREE.BufferGeometry | null {
    const all: THREE.BufferGeometry[] = [];
    for (let i = 0; i < parts.length; i++) all.push(tint(parts[i].toNonIndexed(), hexes[i]));
    const geo = mergeGeometries(all, false);
    all.forEach((g) => g.dispose());
    return geo;
  }

  private buildGantry() {
    // One merged mesh: posts, top beam, braces, pivot housing, feet. Channel along z.
    const parts: THREE.BufferGeometry[] = [];
    const hexes: number[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(g); hexes.push(hex); };
    push(new THREE.BoxGeometry(0.55, 5.4, 0.55).translate(CX - 5.5, 2.7, CZ), STEEL);
    push(new THREE.BoxGeometry(0.55, 5.4, 0.55).translate(CX + 5.5, 2.7, CZ), STEEL);
    push(new THREE.BoxGeometry(12.2, 0.7, 0.6).translate(CX, 5.55, CZ), CORAL);
    push(new THREE.BoxGeometry(12.2, 0.22, 0.66).translate(CX, 5.15, CZ), TURQ);
    push(new THREE.BoxGeometry(1.6, 0.5, 1.6).translate(CX, 5.25, CZ), DARK); // pivot housing
    push(new THREE.BoxGeometry(0.4, 0.4, 0.4).translate(CX, 0.2, CZ - 4.6), DARK);
    push(new THREE.BoxGeometry(0.4, 0.4, 0.4).translate(CX, 0.2, CZ + 4.6), DARK);
    push(new THREE.BoxGeometry(1.4, 0.35, 1.4).translate(CX - 5.5, 0.18, CZ), SAND);
    push(new THREE.BoxGeometry(1.4, 0.35, 1.4).translate(CX + 5.5, 0.18, CZ), SAND);
    // diagonal braces (thin boxes rotated in the x-y plane)
    const brace = new THREE.BoxGeometry(0.28, 5.6, 0.28).rotateZ(0.42).translate(CX - 3.4, 2.9, CZ);
    push(brace, STEEL);
    const brace2 = new THREE.BoxGeometry(0.28, 5.6, 0.28).rotateZ(-0.42).translate(CX + 3.4, 2.9, CZ);
    push(brace2, STEEL);
    const geo = this.merged(parts, hexes);
    if (!geo) return;
    this.gantryGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.5 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPanel() {
    // Pendulum gate: hangs below the pivot, swings in the z plane.
    const parts: THREE.BufferGeometry[] = [];
    const hexes: number[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(g); hexes.push(hex); };
    push(new THREE.BoxGeometry(8.6, 3.4, 0.28).translate(0, -1.9, 0), TURQ); // gate leaf
    push(new THREE.BoxGeometry(8.6, 0.5, 0.34).translate(0, -0.45, 0), CORAL); // top trim
    push(new THREE.BoxGeometry(8.6, 0.4, 0.34).translate(0, -3.45, 0), CORAL); // bottom trim
    push(new THREE.BoxGeometry(0.35, 3.4, 0.34).translate(-3.4, -1.9, 0), STEEL);
    push(new THREE.BoxGeometry(0.35, 3.4, 0.34).translate(3.4, -1.9, 0), STEEL);
    push(new THREE.BoxGeometry(0.3, 0.9, 0.3).translate(0, -0.35, 0), DARK); // hanger
    const geo = this.merged(parts, hexes);
    if (!geo) return;
    this.panelGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.pivot.position.set(CX, 5.25, CZ);
    this.pivot.add(mesh);
    this.group.add(this.pivot);
  }

  busy() { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.remain = 60 + Math.random() * 30;
    this.phase = 0; this.angle = 0; this.open = false; this.checkAcc = 0;
    this.sails = 0; this.paid = false; this.sailT = -1; this.gustAmp = 1; this.ringOpenShown = false;
    this.live.visible = true;
    if (this.marshal) { this.marshal.object.position.set(MARSHAL_X, 0, MARSHAL_Z); this.marshal.object.rotation.y = Math.PI; }
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(YACHT_X, 0.9, YACHT_Z), 0, 0x2fd8c8);
      v.input.handbrake = true;
      this.yacht = v;
    } catch { this.yacht = null; }
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-east-yacht-gate', text: 'Sail through the gate only while it swings open' });
    this.game.hud.toast('YACHT GATE!', 'Wait for the swing - sail only while the gate is open');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(); }
  cancel() { this.end(); }
  abort() { this.end(); }

  private end() {
    if (!this.active) return;
    this.active = false;
    this.live.visible = false;
    this.pivot.rotation.x = 0;
    this.ring.setColor(CORAL);
    this.removeYacht();
    this.nextAuto = this.game.time + 360; // every 6 real minutes
    this.setHud('');
  }

  private removeYacht() {
    const v = this.yacht;
    this.yacht = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* already gone */ }
    }
  }

  private sail() {
    if (!this.active) return;
    if (this.sailT >= 0) return; // one sail at a time
    if (this.open) {
      this.sails++;
      this.sailT = 0;
      this.game.hud.toast(`CLEAN SAIL ${Math.min(6, this.sails)}/6`, 'Through the swing - wait for the next one');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.sails >= 6 && !this.paid) {
        this.paid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'yacht gate sails' });
        this.game.hud.toast('GATE BANKED!', `6 clean sails - +${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-east-yacht-gate' });
      }
    } else {
      this.remain = Math.max(0, this.remain - 10);
      this.game.hud.toast('CLOSED GATE!', 'The gate was shut - 10 seconds gone');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
    if (this.remain <= 0) this.end();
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
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;

    if (!this.active) {
      this.pivot.rotation.x = 0;
      if (this.game.time >= this.nextAuto) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 15 && h < 20) this.start();
        else this.nextAuto = this.game.time + 30;
      }
      this.setHud('');
      return;
    }

    this.remain -= d;
    if (this.remain <= 0) { this.end(); return; }

    // Pendulum swing, every frame: gust amplitude from live wind (sampled below).
    this.phase += d * 1.55;
    this.angle = (Math.sin(this.phase) * 0.62 + Math.sin(this.phase * 2.3 + 1.1) * 0.1) * this.gustAmp;
    this.pivot.rotation.x = this.angle;

    // 10 Hz open check only while live; also refresh gust amplitude from weather.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
      if (w) this.gustAmp = Math.max(0.7, Math.min(1.25, 0.85 + Math.hypot(w.x, w.z) * 0.04));
      this.open = Math.abs(this.angle) > OPEN_AT;
      if (this.open !== this.ringOpenShown) {
        this.ringOpenShown = this.open;
        this.ring.setColor(this.open ? 0x2fd8c8 : CORAL);
      }
    }

    if (this.sailT >= 0) {
      this.sailT += d;
      if (this.sailT >= 1.1) this.sailT = -1;
    }

    if (this.marshal && dx * dx + dz * dz < 120 * 120) this.marshal.update(d);

    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600;
    this.setHud(pNear ? `GATE ${Math.min(6, this.sails)}/6 - ${Math.ceil(this.remain)}s - ${this.open ? 'OPEN - SAIL NOW' : 'wait for the swing'}` : '');

    if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'sunset-east-yacht-gate-sail', x: CX, y: 1, z: CZ, r: 6, priority: 5,
        label: this.open ? `Sail through ${Math.min(6, this.sails + 1)}/6 - gate is open` : 'Sail - wait for the gate to swing open',
        act: () => this.sail(),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, sails: this.sails, remain: Math.max(0, Math.ceil(this.remain)), open: this.open, angle: Math.round(this.angle * 100) / 100 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeYacht();
    this.game.gfx.scene.remove(this.group);
    this.gantryGeo?.dispose();
    this.panelGeo?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).sunsetEastYachtGate;
  }
}
