/**
 * S419 [N5] — Remote Players: real people walking the Bay.
 * Full CharacterModel avatars (<=16, within 80 m) + capsule impostors
 * (<=48, within 1200 m) sampled from game.net at serverNow() - 100 ms.
 * Zero cost in `off` mode; nothing is built until a net mode is active.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { FLAG } from './protocol';
import type { SampleOut, Remote } from './Net';
import { CharacterModel, MODELS } from '../entities/CharacterModel';
import type { Look } from '../entities/CharacterModel';

const FULL_MAX = 16;
const FULL_DIST = 80;
const IMPOSTOR_MAX = 48;
const IMPOSTOR_DIST = 1200;
const SHADOW_DIST = 30;

interface Slot {
  id: number;
  model: CharacterModel | null;
  female: boolean;
  lookKey: string;
  shadowOn: boolean;
  assigned: boolean;
  animState: number;
}

interface Candidate {
  id: number;
  remote: Remote | null;
  x: number; y: number; z: number; yaw: number;
  speed: number; flags: number; anim: number;
  distSq: number;
  top: THREE.ColorRepresentation;
  female: boolean;
}

function lookFemale(look: Record<string, unknown> | null): boolean {
  // Join/welcome payloads may carry `female` in future; missing means man.
  return !!look && look.female === true;
}

function lookTop(look: Record<string, unknown> | null): THREE.ColorRepresentation {
  const t = look?.top;
  return t === undefined || t === null ? 0x8a8f98 : t as THREE.ColorRepresentation;
}

export class RemotePlayers implements System {
  maxFull = FULL_MAX;
  private readonly game: Game;
  private readonly slots: Slot[] = [];
  private readonly candidates: Candidate[] = [];
  private impostor: THREE.InstancedMesh | null = null;
  private readonly sample: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
  private readonly m4 = new THREE.Matrix4();
  private readonly q4 = new THREE.Quaternion();
  private readonly v3 = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly s3 = new THREE.Vector3(1, 1, 1);
  private readonly color = new THREE.Color();
  private active = false;
  private fullCount = 0;
  private impostorCount = 0;

  constructor(game: Game) {
    (game as any).remotePlayers = this;
    this.game = game;
    const net = (game as any).net as any;
    if (!net || net.mode === 'off') return;
    this.active = true;
    // Take over from Net's ghost capsules entirely.
    net.ghostsOff = true;
    for (let i = 0; i < FULL_MAX; i++) {
      this.slots.push({ id: -1, model: null, female: false, lookKey: '', shadowOn: false, assigned: false, animState: -1 });
    }
    for (let i = 0; i < 64; i++) {
      this.candidates.push({ id: -1, remote: null, x: 0, y: 0, z: 0, yaw: 0, speed: 0, flags: 0, anim: 0, distSq: 0, top: 0x8a8f98, female: false });
    }
    const mesh = new THREE.InstancedMesh(
      new THREE.CapsuleGeometry(0.3, 1.2, 3, 8),
      new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 }),
      IMPOSTOR_MAX,
    );
    mesh.frustumCulled = false;
    mesh.name = 'net-remote-impostors';
    mesh.count = 0;
    this.color.set(0x8a8f98);
    for (let i = 0; i < IMPOSTOR_MAX; i++) mesh.setColorAt(i, this.color);
    game.gfx.scene.add(mesh);
    this.impostor = mesh;
    net.on?.('leave', (msg: any) => this.onLeave(msg?.id));
  }

  private onLeave(id: number): void {
    for (const s of this.slots) {
      if (s.id === id) { s.id = -1; s.assigned = false; if (s.model) s.model.setVisible(false); }
    }
  }

  private acquireModel(slot: Slot, female: boolean): CharacterModel {
    if (slot.model && slot.female === female) return slot.model;
    if (slot.model) this.game.gfx.scene.remove(slot.model.object);
    const model = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    this.game.gfx.scene.add(model.object);
    slot.model = model;
    slot.female = female;
    slot.lookKey = '';
    slot.shadowOn = false;
    slot.animState = -1;
    return model;
  }

  private applyShadows(model: CharacterModel, on: boolean): void {
    model.object.traverse((o) => { (o as THREE.Mesh).castShadow = on; });
  }

  update(dt: number): void {
    if (!this.active) return;
    this.lastDt = dt;
    const net = (this.game as any).net as { players?: Map<number, Remote>; sample: (id: number, t: number, out: SampleOut) => boolean; serverNow: () => number } | undefined;
    if (!net?.players || net.players.size === 0) {
      this.impostorCount = 0;
      if (this.impostor) this.impostor.count = 0;
      for (const s of this.slots) { s.assigned = false; if (s.model) s.model.setVisible(false); }
      this.fullCount = 0;
      return;
    }
    const pp = this.game.player?.position;
    const px = pp ? pp.x : 0, pz = pp ? pp.z : 0;
    const now = net.serverNow() - 100;
    let n = 0;
    for (const r of net.players.values()) {
      if (n >= this.candidates.length) break;
      if (!net.sample(r.id, now, this.sample)) continue;
      const c = this.candidates[n++];
      c.id = r.id; c.remote = r;
      c.x = this.sample.x; c.y = this.sample.y; c.z = this.sample.z; c.yaw = this.sample.yaw;
      c.speed = Math.hypot(this.sample.vx, this.sample.vz);
      c.flags = this.sample.flags; c.anim = this.sample.anim;
      const dx = c.x - px, dz = c.z - pz;
      c.distSq = dx * dx + dz * dz;
      c.top = lookTop(r.look as Record<string, unknown> | null);
      c.female = lookFemale(r.look as Record<string, unknown> | null);
    }
    // Nearest first (insertion sort on a small, reused array).
    for (let i = 1; i < n; i++) {
      const tmp = this.candidates[i];
      let j = i - 1;
      while (j >= 0 && this.candidates[j].distSq > tmp.distSq) { this.candidates[j + 1] = this.candidates[j]; j--; }
      this.candidates[j + 1] = tmp;
    }
    // Full avatars: nearest <= maxFull within FULL_DIST.
    let full = 0;
    for (let i = 0; i < n && full < this.maxFull; i++) {
      const c = this.candidates[i];
      if (c.distSq > FULL_DIST * FULL_DIST) break;
      this.assignFull(this.slots[full], c);
      full++;
    }
    for (let i = full; i < this.slots.length; i++) {
      this.slots[i].assigned = false;
      const m = this.slots[i].model;
      if (m) m.setVisible(false);
    }
    this.fullCount = full;
    // Impostors: everyone else within IMPOSTOR_DIST; minimap blip per player.
    let imp = 0;
    const impMesh = this.impostor;
    for (let i = 0; i < n; i++) {
      const c = this.candidates[i];
      if (c.distSq <= IMPOSTOR_DIST * IMPOSTOR_DIST) this.game.frameBlips.push({ x: c.x, z: c.z, color: '#ffffff', size: 6 });
      if (i < full) continue;
      if (!impMesh || c.distSq > IMPOSTOR_DIST * IMPOSTOR_DIST || imp >= IMPOSTOR_MAX) continue;
      this.color.set(c.top as THREE.ColorRepresentation);
      impMesh.setColorAt(imp, this.color);
      this.q4.setFromAxisAngle(this.up, c.yaw);
      this.v3.set(c.x, c.y + 0.95, c.z);
      this.m4.compose(this.v3, this.q4, this.s3);
      impMesh.setMatrixAt(imp, this.m4);
      imp++;
    }
    if (impMesh) {
      impMesh.count = imp;
      impMesh.instanceMatrix.needsUpdate = true;
      if (impMesh.instanceColor) impMesh.instanceColor.needsUpdate = true;
    }
    this.impostorCount = imp;
  }

  private assignFull(slot: Slot, c: Candidate): void {
    const wasId = slot.id;
    slot.id = c.id;
    slot.assigned = true;
    const model = this.acquireModel(slot, c.female);
    const look = c.remote?.look as Record<string, unknown> | null;
    if (look && wasId !== c.id) slot.lookKey = '';
    if (look) {
      let key = '';
      try { key = JSON.stringify(look); } catch { key = ''; }
      if (key && key !== slot.lookKey) {
        slot.lookKey = key;
        try { model.applyLook(look as unknown as Look); } catch { /* bad look payload: keep last look */ }
      }
    }
    const inVehicle = (c.flags & FLAG.VEH) !== 0;
    const passenger = (c.flags & FLAG.PASSENGER) !== 0;
    if (inVehicle && !passenger) { model.setVisible(false); return; }
    model.setVisible(true);
    model.object.position.set(c.x, c.y, c.z);
    model.object.rotation.y = c.yaw;
    const shadow = c.distSq < SHADOW_DIST * SHADOW_DIST;
    if (shadow !== slot.shadowOn) { slot.shadowOn = shadow; this.applyShadows(model, shadow); }
    const dead = (c.flags & FLAG.DEAD) !== 0;
    if (dead) {
      if (slot.animState !== -2) { model.play('die', 0.2, true); slot.animState = -2; }
    } else if (c.anim >= 100) {
      if (slot.animState !== c.anim) {
        slot.animState = c.anim;
        if (c.anim === 101) model.dance(1);
        else if (c.anim === 102) model.play('sit');
        else if (c.anim === 100) model.play('punch');
        else model.play('idle');
      }
    } else if (passenger) {
      if (slot.animState !== -3) { model.play('sit'); slot.animState = -3; }
    } else {
      if (slot.animState >= 100 || slot.animState < -1) slot.animState = -1;
      model.locomote(c.speed);
    }
    model.update(this.lastDt);
  }

  private lastDt = 1 / 60;

  debug(): { active: boolean; visible: boolean; full: number; impostors: number; players: number } {
    return {
      active: this.active,
      visible: this.fullCount > 0 || this.impostorCount > 0,
      full: this.fullCount,
      impostors: this.impostorCount,
      players: (this.game as any).net?.players?.size ?? 0,
    };
  }
}
