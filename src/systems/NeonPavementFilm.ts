import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

/**
 * NeonPavementFilm - a film crew shoots on the pavement west of street x = 246.
 * The fun is: the chain is the scene. One actor pulls every actor tied to his
 * cue, so you start the lead and the pavement follows. Cue an actor only while
 * his neighbour is already moving; a cold cue costs 10 seconds. Six chains
 * bank the shoot. The set is a dark film front with a cyan FILM sign, one
 * camera crane and cue rail on a merged mesh, and one parked car at the kerb.
 */
const CX = 235, CZ = 205;
const NEAR = 300;
const SHOOT_S = 150;
const NEED = 6;
const MOVE_S = 3; // how long one cued actor stays moving
const COLD_S = 10;
const _scare = new THREE.Vector3();

interface Actor { m: CharacterModel; x: number; z: number; state: number; t: number } // state 0 idle, 1 moving, 2 done

export class NeonPavementFilm implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private restRing!: InstHandle;
  private lampMat = mats.unique({ color: 0x113322, emissive: 0x2fe8ff, emissiveIntensity: 0.4 });
  private lamp!: THREE.Mesh;
  private actors: Actor[] = [];
  private parked: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private live = false;
  private timeLeft = 0;
  private chains = 0;
  private crowdPushed = false;

  constructor(private game: Game) {
    (game as any).neonPavementFilm = this;
    this.group.name = 'neon-pavement-film';
    this.runGroup.name = 'neon-pavement-film-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildSet();
    this.buildProps();
    this.buildActors();
    this.spawnParked();
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private part(hex: number, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (rx || ry || rz) { g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); }
    g.translate(x, y, z);
    const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private merge(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return null;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    return mesh;
  }

  private buildSet() {
    // One merged mesh: dark film front, camera crane, and the cue rail.
    const p: THREE.BufferGeometry[] = [];
    // Film front: dark panel facing the street, cyan trim, warm footlights.
    p.push(this.part(0x14181e, 0.3, 4.6, 18, 232.2, 2.3, CZ));
    p.push(this.part(0x35e0ff, 0.34, 0.18, 18, 232.2, 4.7, CZ));
    p.push(this.part(0xff3d8a, 0.34, 0.12, 18, 232.2, 0.35, CZ));
    for (let i = 0; i < 5; i++) p.push(this.part(0xffd98a, 0.5, 0.12, 0.5, 232.6, 0.12, CZ - 8 + i * 4));
    // Camera crane: mast, boom reaching east over the pavement, camera head.
    p.push(this.part(0x2a2f36, 1.4, 0.4, 1.4, 233.4, 0.2, CZ + 9));
    p.push(this.part(0x3a4149, 0.35, 6, 0.35, 233.4, 3, CZ + 9));
    p.push(this.part(0x2e343c, 0.28, 0.28, 0.28, 233.4, 5.8, CZ + 9));
    p.push(this.part(0x23282e, 4.6, 0.3, 0.3, 235.6, 5.9, CZ + 9, 0, 0, 0.22));
    p.push(this.part(0x16181c, 0.6, 0.45, 0.9, 237.6, 6.2, CZ + 9));
    p.push(this.part(0x35e0ff, 0.62, 0.08, 0.92, 237.6, 6.48, CZ + 9));
    p.push(this.part(0xc23b22, 0.4, 0.2, 0.4, 233.4, 0.55, CZ + 8.4));
    // Cue rail: posts and top rail along the actor line, one cue disc each.
    for (let i = 0; i < NEED; i++) {
      const z = CZ - 10 + i * 4;
      p.push(this.part(0x3a4149, 0.12, 1.7, 0.12, 235.4, 0.85, z));
      p.push(this.part(0x35e0ff, 0.5, 0.1, 0.5, 235.4, 1.75, z));
    }
    p.push(this.part(0x2a2f36, 0.12, 0.12, 21, 235.4, 1.68, CZ));
    const mesh = this.merge(p);
    if (mesh) this.group.add(mesh);
    // Camera lamp: the one pulsing thing, on its own unique emissive material.
    const lg = new THREE.BoxGeometry(0.35, 0.2, 0.35);
    this.myGeos.push(lg);
    this.lamp = new THREE.Mesh(lg, this.lampMat);
    this.lamp.position.set(237.6, 6.0, CZ + 9);
    this.lamp.castShadow = false;
    this.group.add(this.lamp);
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: 232, y: 4.2, z: CZ, rotY: Math.PI / 2, text: 'FILM', color: 0x35e0ff });
    props.add(this.runGroup, 'lamp', { x: 233, z: CZ - 9 });
    props.add(this.runGroup, 'floodlight', { x: 233.5, z: CZ + 9, rotY: Math.PI / 2, color: 0xffd98a });
    props.add(this.runGroup, 'stall', { x: 231, z: CZ + 12, rotY: Math.PI / 2, text: 'FILM CREW', color: 0x35e0ff });
  }

  private buildActors() {
    for (let i = 0; i < NEED; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'casual' : 'worker', i % 2 === 1, () => 0.2 + i * 0.11));
      const a: Actor = { m, x: 234, z: CZ - 10 + i * 4, state: 0, t: 0 };
      m.object.position.set(a.x, 0, a.z);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.runGroup.add(m.object);
      this.actors.push(a);
    }
  }

  private spawnParked() {
    if (!('sedan' in VEHICLE_SPECS)) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(239.5, 0.9, CZ + 11), 0, 0x2fd8ff);
      v.driver = null;
      v.input = { throttle: 0, steer: 0, handbrake: true };
      this.parked = v;
    } catch { this.parked = null; }
  }

  private removeParked() {
    const v = this.parked; this.parked = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* already gone */ }
    }
  }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'film shoot')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.live = true;
    this.runGroup.visible = true;
    this.timeLeft = SHOOT_S;
    this.chains = 0;
    this.crowdPushed = false;
    for (const a of this.actors) { a.state = 0; a.t = 0; a.m.object.position.set(a.x, 0, a.z); }
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-pavement-film', text: 'Cue the chain on the Neon Strip' });
    this.game.hud.toast('ROLLING!', 'Cue the lead, then follow the chain');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.runGroup.visible = false;
    for (const a of this.actors) { a.state = 0; a.t = 0; a.m.object.position.set(a.x, 0, a.z); }
    this.lampMat.emissiveIntensity = 0.4;
    this.setHud('');
  }

  cancel() { this.stop(); }
  abort() { this.stop(); }

  busy(): boolean { return this.live; }

  private cue(i: number) {
    if (!this.live || this.disposed) return;
    const a = this.actors[i];
    if (!a || a.state !== 0) return;
    if (i > 0 && this.actors[i - 1].state !== 1) {
      this.timeLeft -= COLD_S;
      this.game.hud.toast('COLD CUE -10s', 'Cue the neighbour first');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.game.player.position });
      return;
    }
    a.state = 1; a.t = MOVE_S;
    this.chains++;
    this.game.hud.toast(`CHAIN ${this.chains}/${NEED}`, i === 0 ? 'The lead pulls the pavement' : 'The chain spreads');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: this.game.player.position });
    if (!this.crowdPushed && this.chains >= 4) {
      this.crowdPushed = true;
      _scare.set(243.6, 0, CZ);
      (this.game as any).pedestrians?.scare?.(_scare, 18);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('CROWD SPILLS INTO THE LANE', 'Heat is rising');
    }
    if (this.chains >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six chains on the Neon Strip' });
      this.game.hud.toast('SHOOT BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-pavement-film' });
      this.stop();
    }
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
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.live) {
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        this.setHud('FILM CREW - cue the chain');
        (this.game as any).interact?.offer({
          id: 'neon-pavement-film-start', x: CX, y: 1, z: CZ, r: 7, priority: 3,
          label: `Start the shoot - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('WRAP!', `Only ${this.chains}/${NEED} chains cued`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-pavement-film' });
      this.stop();
      return;
    }
    this.lampMat.emissiveIntensity = 0.8 + Math.sin(this.game.time * 6) * 0.6;
    const near = dx * dx + dz * dz < 14400;
    if (near) {
      for (const a of this.actors) {
        if (a.state === 1) {
          a.t -= d;
          const k = 1 - Math.max(0, a.t) / MOVE_S;
          a.m.object.position.set(a.x + Math.sin(k * Math.PI) * 1.2, 0, a.z);
          a.m.locomote(1.6);
          if (a.t <= 0) {
            a.state = 2;
            a.m.object.position.set(a.x, 0, a.z);
            a.m.play('idle', 0);
          }
        }
        a.m.update(d);
      }
    }
    if (!this.game.player.vehicle && !this.game.dead) {
      for (let i = 0; i < this.actors.length; i++) {
        const a = this.actors[i];
        if (a.state !== 0) continue;
        if ((p.x - a.x) ** 2 + (p.z - a.z) ** 2 < 20.25) {
          const hot = i === 0 || this.actors[i - 1].state === 1;
          (this.game as any).interact?.offer({
            id: `neon-pavement-film-cue-${i}`, x: a.x, y: 1, z: a.z, r: 4.5, priority: 4,
            label: hot ? `Cue actor ${i + 1} - ${this.chains}/${NEED}` : `Cue actor ${i + 1} - cold (-10s)`,
            act: () => this.cue(i),
          });
        }
      }
    }
    this.setHud(`CHAIN ${this.chains}/${NEED} - ${Math.ceil(this.timeLeft)}s left`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, chains: this.chains, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), car: this.parked ? 1 : 0 };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.removeParked();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.restRing?.remove();
    this.hud?.remove();
    delete (this.game as any).neonPavementFilm;
  }
}
