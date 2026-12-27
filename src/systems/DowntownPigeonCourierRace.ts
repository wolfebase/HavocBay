import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 12, CZ = -41;
const START_Z = -48, FINISH_Z = -34;
const DASHES_NEEDED = 6;
const PART_CYCLE = 5, PART_LEN = 2.4;

function tint(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class DowntownPigeonCourierRace implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private pedGroup = new THREE.Group();
  private ring!: InstHandle;
  private peds: CharacterModel[] = [];
  private handler: CharacterModel | null = null;
  private vcMat = mats.std({ vertexColors: true, roughness: 0.75 });
  private glowMat = mats.basic({ color: 0xffd23f });
  private signMat = mats.unique({ color: 0x1a1c20, emissive: 0xffd23f, emissiveIntensity: 0.9, roughness: 0.6 });
  private myGeos: THREE.BufferGeometry[] = [];
  private shown = true;
  private pedShown = true; // so the constructor's setIdleProps() hides the crowd until a run starts
  private lastRigZ = NaN;
  private lastFlap = NaN;
  private rig: THREE.Group | null = null;
  private body: THREE.Mesh | null = null;
  private wingL: THREE.Group | null = null;
  private wingR: THREE.Group | null = null;
  private live = false;
  private joined = false;
  private dashes = 0;
  private timeLeft = 0;
  private duration = 75;
  private parted = false;
  private partT = 0;
  private partCheckAcc = 0;
  private penaltyT = 0;
  private burstT = 0;
  private pigeonZ = START_Z;
  private elapsed = 0;
  private nextAuto = 360;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };
  private crowdTargets: { x: number; z: number }[] = [];
  private crowdBunched: { x: number; z: number }[] = [];
  private crowdParted: { x: number; z: number }[] = [];

  constructor(private game: Game) {
    (game as any).downtownPigeonCourierRace = this;
    this.group.name = 'downtown-pigeon-courier-race';
    this.runGroup.name = 'downtown-pigeon-courier-race-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.group.add(this.pedGroup);
    this.game.gfx.scene.add(this.group);
    // At rest: only the RACE sign (facing the street) and one 3 m gold ring at (12, -41).
    props.add(this.group, 'sign', { x: 14.5, z: CZ, rotY: -Math.PI / 2, text: 'RACE', color: 0x2f8f5b });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildPeds();
    this.setIdleProps();
  }

  private setIdleProps() {
    if (this.pedShown === this.live) return;
    this.pedShown = this.live;
    this.pedGroup.visible = this.live;
    this.runGroup.visible = this.live;
  }

  private buildRunRig() {
    // Run-only rig: drop any rig from a previous run before building a fresh one.
    this.runGroup.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.runGroup.clear();
    const vc: THREE.BufferGeometry[] = [];
    const gl: THREE.BufferGeometry[] = [];
    const sg: THREE.BufferGeometry[] = [];
    const box = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry: number, color: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      arr.push(color ? tint(g, color) : g);
    };
    const cyl = (arr: THREE.BufferGeometry[], r: number, h: number, x: number, y: number, z: number, color: number) => {
      const g = new THREE.CylinderGeometry(r, r * 0.85, h, 10).toNonIndexed();
      g.translate(x, y, z);
      arr.push(tint(g, color));
    };
    const steel = 0x5a646e, dark = 0x2e343b, wood = 0x8a5a3a, yellow = 0xffd23f, white = 0xe8e6df;
    for (const px of [10, 15.2]) {
      for (const pz of [-47.5, -41, -34.5]) box(vc, 0.18, 3.2, 0.18, px, 1.6, pz, 0, steel);
      box(vc, 0.12, 0.12, 13.4, px, 3.0, -41, 0, dark);
      box(vc, 0.12, 0.08, 12.8, px, 2.86, -41, 0, yellow);
      box(gl, 0.14, 0.14, 12.8, px, 2.72, -41, 0, 0);
    }
    for (const rx of [11.2, 12.8]) {
      box(vc, 0.1, 0.1, 14, rx, 1.1, -41, 0, steel);
      box(vc, 0.18, 0.06, 14, rx, 0.03, -41, 0, yellow);
    }
    box(vc, 3.2, 0.12, 0.6, CX, 1.18, -41, 0, wood);
    for (const lx of [10.8, 13.2]) box(vc, 0.1, 1.1, 0.1, lx, 0.55, -41, 0, dark);
    box(vc, 5.2, 0.08, 0.8, CX, 0.04, START_Z, 0, yellow);
    box(vc, 5.2, 0.08, 0.8, CX, 0.04, FINISH_Z, 0, yellow);
    box(gl, 4.6, 0.1, 0.1, CX, 0.12, START_Z, 0, 0);
    box(gl, 4.6, 0.1, 0.1, CX, 0.12, FINISH_Z, 0, 0);
    for (const pz of [-45, -42, -39, -36]) {
      box(vc, 0.12, 0.95, 0.12, 9.9, 0.48, pz, 0, dark);
      box(vc, 0.1, 0.08, 3.1, 9.9, 0.95, pz - 1.5, 0, steel);
    }
    cyl(vc, 0.35, 0.12, 10.6, 0.06, -44, 0xd85a3a);
    cyl(vc, 0.35, 0.12, 13.4, 0.06, -38, 0xd85a3a);
    box(vc, 0.7, 0.7, 0.7, 16.2, 0.35, -46, 0.4, wood);
    box(vc, 0.55, 0.55, 0.55, 16.2, 0.98, -46, 0.2, white);
    box(vc, 0.7, 0.7, 0.7, 16.2, 0.35, -36, -0.3, wood);
    box(vc, 4.2, 1.0, 0.1, CX, 3.9, -41, 0, dark);
    box(sg, 3.4, 0.14, 0.06, CX, 4.25, -40.93, 0, 0);
    box(sg, 2.4, 0.14, 0.06, CX, 3.9, -40.93, 0, 0);
    box(sg, 1.4, 0.14, 0.06, CX, 3.55, -40.93, 0, 0);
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
      this.runGroup.add(mesh);
    };
    mk(vc, this.vcMat, 'pigeon-relay-standing');
    mk(gl, this.glowMat, 'pigeon-relay-glow');
    mk(sg, this.signMat, 'pigeon-relay-sign');
  }

  private buildPeds() {
    const bunched: { x: number; z: number }[] = [];
    const parted: { x: number; z: number }[] = [];
    for (let i = 0; i < 5; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.11));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      const side = i % 2 === 0 ? -1.6 : 1.6;
      bunched.push({ x: CX + (i % 2 === 0 ? -0.7 : 0.7), z: -44.5 + i * 1.6 });
      parted.push({ x: CX + side, z: -46 + i * 2.1 });
      this.crowdTargets.push(bunched[i]);
      this.crowdBunched.push(bunched[i]);
      this.crowdParted.push(parted[i]);
      m.object.position.set(bunched[i].x, 0, bunched[i].z);
      this.pedGroup.add(m.object);
      this.peds.push(m);
    }
    const h = new CharacterModel(MODELS.man);
    h.applyLook(randomLook('worker', false, () => 0.42));
    h.whenReady.then(() => h.play('idle', 0)).catch(() => {});
    h.object.position.set(CX + 1.6, 0, CZ);
    h.object.rotation.y = -Math.PI / 2;
    this.pedGroup.add(h.object);
    this.handler = h;
  }

  private buildRig() {
    this.clearRig();
    const rig = new THREE.Group();
    rig.name = 'pigeon-relay-rig';
    const parts: THREE.BufferGeometry[] = [];
    const bodyG = new THREE.SphereGeometry(0.34, 12, 8).toNonIndexed();
    bodyG.scale(1, 0.62, 1.35); bodyG.translate(0, 0.42, 0); parts.push(tint(bodyG, 0x9aa3ad));
    const headG = new THREE.SphereGeometry(0.16, 10, 8).toNonIndexed();
    headG.translate(0, 0.58, 0.42); parts.push(tint(headG, 0x7d8894));
    const beakG = new THREE.ConeGeometry(0.05, 0.18, 8).toNonIndexed();
    beakG.rotateX(Math.PI / 2); beakG.translate(0, 0.56, 0.6); parts.push(tint(beakG, 0xf0a83a));
    const tailG = new THREE.ConeGeometry(0.14, 0.42, 8).toNonIndexed();
    tailG.rotateX(-Math.PI / 2 - 0.35); tailG.scale(1.6, 1, 0.35); tailG.translate(0, 0.44, -0.5); parts.push(tint(tailG, 0x6b7681));
    for (const sx of [-1, 1]) {
      const legG = new THREE.CylinderGeometry(0.02, 0.02, 0.22, 6).toNonIndexed();
      legG.translate(sx * 0.09, 0.11, 0.05); parts.push(tint(legG, 0xd85a3a));
      const eyeG = new THREE.SphereGeometry(0.035, 6, 5).toNonIndexed();
      eyeG.translate(sx * 0.1, 0.62, 0.52); parts.push(tint(eyeG, 0x141414));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.body = new THREE.Mesh(geo, this.vcMat);
      this.body.castShadow = false;
      rig.add(this.body);
    }
    const mkWing = (side: number) => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.24, 0.55, 0);
      const wg = new THREE.SphereGeometry(0.3, 8, 6).toNonIndexed();
      wg.scale(1.5, 0.12, 0.7); wg.translate(side * 0.35, 0, -0.05);
      const wm = new THREE.Mesh(wg, this.vcMat);
      tint(wm.geometry, 0x8b96a1);
      wm.castShadow = false;
      pivot.add(wm);
      rig.add(pivot);
      return pivot;
    };
    this.wingL = mkWing(-1);
    this.wingR = mkWing(1);
    rig.position.set(CX, 0, this.pigeonZ);
    this.lastRigZ = this.pigeonZ;
    this.lastFlap = NaN;
    this.group.add(rig);
    this.rig = rig;
  }

  private clearRig() {
    if (!this.rig) return;
    this.rig.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.group.remove(this.rig);
    this.rig = null; this.body = null; this.wingL = null; this.wingR = null;
    this.lastRigZ = NaN; this.lastFlap = NaN;
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.joined = false;
    this.dashes = 0;
    this.pigeonZ = START_Z;
    this.partT = 0;
    this.parted = false;
    this.partCheckAcc = 0;
    this.penaltyT = 0;
    this.burstT = 0;
    this.elapsed = 0;
    this.duration = 60 + Math.floor(Math.random() * 31);
    this.timeLeft = this.duration;
    this.buildRunRig();
    this.buildRig();
    this.setIdleProps();
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-pigeon-courier-race', text: 'Pigeon relay: dash only while the crowd parts' });
    this.game.hud.toast('PIGEON RELAY', 'Dash only while the crowd parts - 6 dashes win');
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.clearRig();
    this.setIdleProps();
    this.setHud('');
    this.nextAuto = this.game.time + 360;
    this.game.bus.emit('mission', { kind: 'abandon', id: 'downtown-pigeon-courier-race' });
  }

  private finish(won: boolean) {
    this.live = false;
    this.clearRig();
    this.setIdleProps();
    this.setHud('');
    this.nextAuto = this.game.time + 360;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'pigeon courier relay' });
      this.game.hud.toast('RELAY COMPLETE', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-pigeon-courier-race' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.hud.toast('RELAY MISSED', 'The crowd never gave you 6 clean dashes');
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-pigeon-courier-race' });
    }
  }

  private attemptDash() {
    if (!this.live || this.penaltyT > 0) return;
    if (!this.joined) {
      this.joined = true;
      this.game.hud.toast('JOINED THE RELAY', 'Hold to dash - only while the crowd parts');
      return;
    }
    if (this.parted) {
      this.dashes++;
      this.burstT = 1.5;
      this.pigeonZ += 2.5;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, this.pigeonZ) });
      if (this.dashes >= DASHES_NEEDED || this.pigeonZ >= FINISH_Z) {
        this.finish(true);
        return;
      }
      this.game.hud.toast('CLEAN DASH', `${this.dashes}/${DASHES_NEEDED} dashes`);
    } else {
      this.penaltyT = 10;
      this.pigeonZ = Math.max(START_Z, this.pigeonZ - 1);
      this.game.hud.toast('BUNCHED!', '10 seconds lost - wait for the part');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  private updatePeds(dt: number) {
    for (let i = 0; i < this.peds.length; i++) {
      const m = this.peds[i];
      const t = this.crowdTargets[i];
      const dx = t.x - m.object.position.x, dz = t.z - m.object.position.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 0.001) {
        const step = Math.min(1, dt * 2.2 / Math.sqrt(d2));
        m.object.position.x += dx * step;
        m.object.position.z += dz * step;
        m.object.rotation.y = Math.atan2(dx, dz);
        if (m.current !== 'walk') m.play('walk', 0.1);
      } else if (m.current !== 'idle') m.play('idle', 0.1);
      m.update(dt);
    }
    if (this.handler) this.handler.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > 300 * 300) return;
    if (!this.shown) { this.shown = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    if (!this.live) {
      const hour = this.game.gfx.timeOfDay;
      if (hour >= 9 && hour < 18 && this.game.time >= this.nextAuto) this.start();
      if (!this.live) { this.setHud(''); return; }
    }
    if (this.live) {
      this.elapsed += d;
      this.timeLeft = Math.max(0, this.duration - this.elapsed);
      if (this.penaltyT > 0) this.penaltyT = Math.max(0, this.penaltyT - d);
      if (this.burstT > 0) this.burstT -= d;
      this.partCheckAcc += d;
      if (this.partCheckAcc >= 0.1) {
        this.partCheckAcc = 0;
        this.partT += 0.1;
        const was = this.parted;
        this.parted = (this.partT % PART_CYCLE) < PART_LEN;
        if (this.parted !== was) {
          for (let i = 0; i < 5; i++) this.crowdTargets[i] = this.parted ? this.crowdParted[i] : this.crowdBunched[i];
        }
      }
      if (this.rig) {
        const speed = this.burstT > 0 ? 7 : this.parted ? 4.5 : 0.35;
        this.pigeonZ = Math.min(FINISH_Z, this.pigeonZ + speed * d);
        if (this.pigeonZ !== this.lastRigZ) { this.lastRigZ = this.pigeonZ; this.rig.position.set(CX, 0, this.pigeonZ); }
        const flap = this.burstT > 0 || this.parted ? Math.sin(this.elapsed * 28) * 0.95 : Math.sin(this.elapsed * 5) * 0.25;
        if (flap !== this.lastFlap) {
          this.lastFlap = flap;
          if (this.wingL) this.wingL.rotation.z = flap;
          if (this.wingR) this.wingR.rotation.z = -flap;
        }
        if (this.pigeonZ >= FINISH_Z) { this.finish(this.dashes >= DASHES_NEEDED); return; }
      }
      this.game.frameBlips.push(this.blip);
      this.updatePeds(d);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 30) {
        if (this.penaltyT <= 0) {
          (this.game as any).interact?.offer({
            id: 'downtown-pigeon-courier-race-dash', x: CX, y: 1, z: CZ, r: 4.5, priority: 4, hold: 1,
            label: this.joined
              ? (this.parted ? `DASH on the part - ${this.dashes}/${DASHES_NEEDED} - hold to work` : `Wait for the part - ${this.dashes}/${DASHES_NEEDED} - hold to work`)
              : 'Join the pigeon relay - hold to work',
            act: () => this.attemptDash(),
          });
        }
        this.setHud(this.penaltyT > 0
          ? `BUNCHED - ${Math.ceil(this.penaltyT)}s lost  |  ${this.dashes}/${DASHES_NEEDED} dashes`
          : (this.parted ? `PART! DASH NOW - ${this.dashes}/${DASHES_NEEDED}  |  ${Math.ceil(this.timeLeft)}s` : `CROWD BUNCHED - ${this.dashes}/${DASHES_NEEDED}  |  ${Math.ceil(this.timeLeft)}s`));
      } else {
        this.setHud(this.parted ? `PART! ${this.dashes}/${DASHES_NEEDED} dashes - ${Math.ceil(this.timeLeft)}s` : `${this.dashes}/${DASHES_NEEDED} dashes - ${Math.ceil(this.timeLeft)}s`);
      }
      if (this.timeLeft <= 0) this.finish(this.dashes >= DASHES_NEEDED);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, parted: this.parted, dashes: this.dashes, pigeonZ: this.pigeonZ, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.clearRig();
    for (const m of this.peds) this.pedGroup.remove(m.object);
    if (this.handler) this.pedGroup.remove(this.handler.object);
    this.peds.length = 0;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.signMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    delete (this.game as any).downtownPigeonCourierRace;
  }
}
