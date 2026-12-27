import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dress, type Herd } from '../render/AnimalKit';

const CX = -152, CZ = 260;
const STALL_X = -152, STALL_Z = 260; // 12 m off the x=-164 road, on its pavement
const NEAR = 300;
const RUN_TIME = 180;
const WHISTLE_RANGE = 55;
const SCARE_RANGE = 9;
// Peds along the same pavement (x=-152), clear of the z=246 road.
const SPOTS: [number, number][] = [[-152, 232], [-152, 262], [-152, 272], [-152, 282], [-152, 292]];
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

interface PedSlot { model: CharacterModel; x: number; z: number; flee: number; gone: boolean; }

export class DogWhistleChase implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle;
  private whistleRing: InstHandle;
  private loot: InstBatch;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ffd23f', size: 9 };
  private dog = new THREE.Group();
  private legs: THREE.Group[] = [];
  private tail: THREE.Group | null = null;
  private dogGeos: THREE.BufferGeometry[] = [];
  private dogX = STALL_X; private dogZ = STALL_Z + 2; private dogYaw = 0;
  private dogMode: 'patrol' | 'toWhistle' | 'sniff' | 'return' = 'patrol';
  private patrolA = 0; private waitT = 0; private catchCd = 0; private whistleCd = 0; private tickAcc = 0;
  private wx = STALL_X; private wz = STALL_Z;
  private active = false;
  private timeLeft = 0;
  private state: number[] = [0, 0, 0, 0, 0]; // 0 untouched 1 dropped 2 collected
  private droppedAt: { x: number; z: number }[] = SPOTS.map(([x, z]) => ({ x, z }));
  private collected = 0;
  private peds: PedSlot[] = [];
  private t = 0;

  constructor(private game: Game) {
    (game as any).dogWhistleChase = this;
    this.group.name = 'dog-whistle-chase';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: Math.PI / 2, text: 'WHISTLE', color: 0xffd23f });
    props.add(this.group, 'neon', { x: STALL_X, y: 4.3, z: STALL_Z + 1.5, rotY: Math.PI / 2, text: 'WHISTLE', color: 0xffd23f });
    props.add(this.group, 'crates', { x: STALL_X + 1, z: STALL_Z + 3.5, rotY: 0.4, color: 0xb07a3a });
    props.add(this.group, 'lamp', { x: STALL_X - 1, z: STALL_Z - 3.5, color: 0xffd98a });
    props.add(this.group, 'bench', { x: STALL_X, z: STALL_Z - 1.5, rotY: Math.PI / 2, color: 0x8a5a3a });
    props.add(this.group, 'cones', { x: STALL_X, z: STALL_Z + 7, rotY: Math.PI / 2, color: 0xd8322a });
    this.buildDog();
    this.group.add(this.dog);
    this.realHerd = dress([this.dog], 'dog', { trial: true, owner: this.group });
    this.ring = inst.add('ring', { x: STALL_X, y: 0.06, z: STALL_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.whistleRing = inst.add('ringThin', { x: STALL_X, y: 0.06, z: STALL_Z, scale: 1, color: 0x35e0ff, owner: this.group });
    this.whistleRing.setVisible(false);
    this.loot = inst.batch('orb', SPOTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.32, 0.32, 0.32), color: 0xffd23f });
    this.loot.count = 0;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private buildDog() {
    const coat = mats.std({ color: 0xc98a3d, roughness: 0.85 });
    const dark = mats.std({ color: 0x7a4f22, roughness: 0.9 });
    const nose = mats.basic({ color: 0x181818 });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D = this.dog) => {
      this.dogGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z); mesh.castShadow = false;
      parent.add(mesh);
      return mesh;
    };
    add(new THREE.SphereGeometry(0.34, 12, 9), coat, 0, 0.62, 0).scale.set(1, 0.85, 1.7);
    const head = add(new THREE.SphereGeometry(0.24, 12, 9), coat, 0, 0.82, 0.55);
    head.scale.set(0.9, 0.9, 1.1);
    add(new THREE.BoxGeometry(0.14, 0.12, 0.22), dark, 0, 0.78, 0.82);
    add(new THREE.SphereGeometry(0.05, 8, 6), nose, 0, 0.8, 0.94);
    const earGeo = new THREE.ConeGeometry(0.09, 0.26, 6);
    const e1 = add(earGeo, dark, -0.14, 1.08, 0.48); e1.rotation.z = 0.25;
    const e2 = add(earGeo, dark, 0.14, 1.08, 0.48); e2.rotation.z = -0.25;
    this.tail = new THREE.Group(); this.tail.position.set(0, 0.78, -0.55); this.dog.add(this.tail);
    const tailGeo = new THREE.CylinderGeometry(0.035, 0.05, 0.42, 6); tailGeo.translate(0, 0.21, 0);
    const tm = new THREE.Mesh(tailGeo, dark); tm.castShadow = false; this.tail.add(tm); this.dogGeos.push(tailGeo);
    const legGeo = new THREE.BoxGeometry(0.11, 0.55, 0.13); legGeo.translate(0, -0.27, 0);
    for (const [lx, lz] of [[-0.18, 0.32], [0.18, 0.32], [-0.18, -0.32], [0.18, -0.32]]) {
      const pivot = new THREE.Group(); pivot.position.set(lx, 0.55, lz); this.dog.add(pivot);
      const lm = new THREE.Mesh(legGeo, dark); lm.castShadow = false; pivot.add(lm); this.legs.push(pivot);
    }
    this.dog.userData.hero = true;
  }

  busy() { return this.active; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 19; }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('WHISTLE CLOSED', 'Open 12:00 to 19:00'); return; }
    this.active = true; this.timeLeft = RUN_TIME; this.collected = 0;
    this.state = [0, 0, 0, 0, 0]; this.dogMode = 'return'; this.whistleCd = 0; this.catchCd = 0;
    this.loot.count = 0;
    this.spawnPeds();
    this.game.bus.emit('mission', { kind: 'start', id: 'dog-whistle-chase', text: 'Whistle 5 times - lure the dog, scare peds, collect their drops' });
    this.game.hud.toast('DOG WHISTLE', 'Whistle near a ped, then slip in to collect');
  }

  private stop(finished: boolean) {
    if (!this.active && !finished) return;
    this.active = false;
    this.clearPeds();
    this.loot.count = 0;
    this.whistleRing.setVisible(false);
    this.game.bus.emit('mission', { kind: finished ? 'pass' : 'fail', id: 'dog-whistle-chase' });
    this.setHud('');
  }

  private spawnPeds() {
    this.clearPeds();
    for (let i = 0; i < SPOTS.length; i++) {
      const [x, z] = SPOTS[i];
      const female = i % 2 === 1;
      const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', female, () => 0.13 + i * 0.17));
      m.object.position.set(x, 0, z); m.object.rotation.y = i * 1.2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ model: m, x, z, flee: 0, gone: false });
    }
  }

  private clearPeds() {
    for (const p of this.peds) if (!p.gone) this.group.remove(p.model.object);
    this.peds.length = 0;
  }

  private whistle() {
    if (!this.active || this.whistleCd > 0 || this.game.player.vehicle) return;
    const p = this.game.player.position;
    const d = Math.hypot(this.dogX - p.x, this.dogZ - p.z);
    if (d > WHISTLE_RANGE) { this.game.hud.toast('TOO FAR', `Dog needs a whistle within ${WHISTLE_RANGE} m - get closer`); return; }
    this.whistleCd = 2; this.wx = p.x; this.wz = p.z; this.dogMode = 'toWhistle';
    this.whistleRing.set(this.wx, 0.06, this.wz, 1.4); this.whistleRing.setColor(0x35e0ff); this.whistleRing.setVisible(true);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(p.x, 1.2, p.z) });
    this.game.hud.toast('WHISTLE!', 'The dog comes to the sound - not to you');
  }

  private collect(i: number) {
    if (!this.active || this.state[i] !== 1) return;
    this.state[i] = 2; this.collected++;
    this.refreshLoot();
    try { this.game.wanted?.addHeat?.(8); } catch { /* heat optional */ }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'dog-scared drop' });
    this.game.hud.toast('DOG-SCARED LOOT', `+${PAY.job} dollars - ${this.collected}/5`);
    if (this.collected >= SPOTS.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'dog whistle gig' });
      this.game.hud.toast('GIG COMPLETE', `All 5 - bonus +${PAY.gig} dollars`);
      this.stop(true);
    }
  }

  private refreshLoot() {
    let n = 0;
    for (let i = 0; i < SPOTS.length; i++) if (this.state[i] === 1) { _m.makeTranslation(this.droppedAt[i].x, 0.45, this.droppedAt[i].z); this.loot.setMatrixAt(n, _m); this.loot.setColorAt(n, _col.setHex(0xffd23f)); n++; }
    this.loot.count = n;
    if (n > 0) this.loot.instanceMatrix.needsUpdate = true;
  }

  private stepDog(dt: number) {
    // Patrol up and down the pavement strip, 6 m either side of the stall.
    let tx = STALL_X, tz = STALL_Z + Math.sin(this.patrolA) * 6;
    let speed = 2.2;
    if (this.active && this.dogMode === 'toWhistle') { tx = this.wx; tz = this.wz; speed = 5.6; }
    else if (this.active && this.dogMode === 'sniff') { tx = this.dogX; tz = this.dogZ; speed = 0; this.waitT -= dt; if (this.waitT <= 0) this.dogMode = 'return'; }
    else if (this.dogMode === 'return') { tx = STALL_X; tz = STALL_Z + 2; speed = 4.2; }
    const dx = tx - this.dogX, dz = tz - this.dogZ, dist = Math.hypot(dx, dz);
    if (speed > 0 && dist > 0.3) {
      const step = Math.min(dist, speed * dt);
      this.dogX += (dx / dist) * step; this.dogZ += (dz / dist) * step;
      this.dogYaw = Math.atan2(dx, dz);
      this.patrolA = Math.asin(Math.max(-1, Math.min(1, (this.dogZ - STALL_Z) / 6)));
      const ph = this.t * 11;
      for (let i = 0; i < 4; i++) this.legs[i].rotation.x = Math.sin(ph + (i % 2 ? Math.PI : 0) + (i < 2 ? 0 : Math.PI * 0.5)) * 0.55;
      if (this.dogMode === 'toWhistle' && dist < 0.5) { this.dogMode = 'sniff'; this.waitT = 3.5; }
      if (this.dogMode === 'return' && dist < 0.5) this.dogMode = 'patrol';
    } else if (this.dogMode === 'patrol') {
      this.patrolA += dt * 0.35;
      for (const l of this.legs) l.rotation.x *= 0.8;
    } else {
      for (const l of this.legs) l.rotation.x *= 0.85;
    }
    if (this.tail) this.tail.rotation.x = -0.6 + Math.sin(this.t * 9) * 0.35;
    this.dog.position.set(this.dogX, 0, this.dogZ);
    this.dog.rotation.y = this.dogYaw;
  }

  private tick1Hz() {
    if (!this.active) return;
    for (let i = 0; i < SPOTS.length; i++) {
      if (this.state[i] !== 0 || this.peds[i]?.gone) continue;
      const ped = this.peds[i];
      if (Math.hypot(this.dogX - ped.x, this.dogZ - ped.z) < SCARE_RANGE) {
        this.state[i] = 1;
        this.droppedAt[i].x = ped.x + (this.dogX > ped.x ? -1 : 1); this.droppedAt[i].z = ped.z;
        ped.flee = 3;
        (this.game as any).pedestrians?.scare?.(new THREE.Vector3(ped.x, 0, ped.z), 22);
        this.refreshLoot();
        this.game.hud.toast('PED SCARED!', 'Drop left behind - slip in and collect');
      }
    }
  }

  private stepPeds(dt: number) {
    for (const p of this.peds) {
      if (p.gone) continue;
      if (p.flee > 0) {
        p.flee -= dt;
        const dx = p.x - this.dogX, dz = p.z - this.dogZ, d = Math.hypot(dx, dz) || 1;
        p.x += (dx / d) * 6 * dt; p.z += (dz / d) * 6 * dt;
        p.model.object.position.set(p.x, 0, p.z);
        p.model.object.rotation.y = Math.atan2(dx, dz);
        p.model.locomote(6);
        p.model.update(dt);
        if (p.flee <= 0) { p.gone = true; this.group.remove(p.model.object); }
      } else {
        p.model.update(dt);
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.t += dt;
    const p = this.game.player.position;
    const pNear = Math.hypot(p.x - STALL_X, p.z - STALL_Z) < 5;
    if (this.whistleCd > 0) this.whistleCd -= dt;
    if (this.catchCd > 0) this.catchCd -= dt;

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.collected}/5 collected`); this.stop(false); }
      this.tickAcc += dt;
      if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick1Hz(); }
      if (Math.hypot(this.dogX - p.x, this.dogZ - p.z) < 1.7 && this.catchCd <= 0 && !this.game.player.vehicle) {
        this.catchCd = 6; this.timeLeft = Math.max(0, this.timeLeft - 10); this.dogMode = 'return';
        try { this.game.wanted?.addHeat?.(10); } catch { /* heat optional */ }
        this.game.hud.toast('DOG GOT YOU', '10 seconds lost - whistle from a distance');
      }
      let target: [number, number] | null = null;
      for (let i = 0; i < SPOTS.length; i++) if (this.state[i] === 1) { target = [this.droppedAt[i].x, this.droppedAt[i].z]; break; }
      if (!target) for (let i = 0; i < SPOTS.length; i++) if (this.state[i] === 0) { target = SPOTS[i]; break; }
      if (target) { this.blip.x = target[0]; this.blip.z = target[1]; this.game.frameBlips.push(this.blip); }
      this.ring.set(this.active ? (target?.[0] ?? STALL_X) : STALL_X, 0.06, this.active ? (target?.[1] ?? STALL_Z) : STALL_Z, 2.4 + Math.sin(this.t * 4) * 0.3);
      this.ring.setVisible(true);
      if (this.dogMode === 'toWhistle' || this.dogMode === 'sniff') this.whistleRing.set(this.wx, 0.06, this.wz, 1.4 + Math.sin(this.t * 6) * 0.25);
      else this.whistleRing.setVisible(false);
      const remain = Math.ceil(this.timeLeft);
      this.setHud(`WHISTLE ${this.collected}/5 - ${remain}s - ${this.dogMode === 'toWhistle' ? 'dog coming to the whistle' : this.state.includes(1) ? 'loot dropped - collect it' : 'whistle near a ped'}`);
      if (!this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({ id: 'dog-whistle', x: p.x, y: 1, z: p.z, r: 3, priority: 4, label: 'Whistle for the dog', act: () => this.whistle() });
        for (let i = 0; i < SPOTS.length; i++) if (this.state[i] === 1 && Math.hypot(p.x - this.droppedAt[i].x, p.z - this.droppedAt[i].z) < 3.5) {
          (this.game as any).interact?.offer({ id: 'dog-whistle-collect', x: this.droppedAt[i].x, y: 1, z: this.droppedAt[i].z, r: 3.5, priority: 5, label: `Collect drop - ${PAY.job} dollars`, act: () => this.collect(i) });
        }
      }
      if (pNear && !this.game.player.vehicle && !this.game.dead) (this.game as any).interact?.offer({ id: 'dog-whistle-end', x: STALL_X, y: 1, z: STALL_Z, r: 5, priority: 3, label: 'End the run', act: () => this.stop(false) });
    } else {
      this.ring.set(STALL_X, 0.06, STALL_Z, 2.4); this.ring.setVisible(this.open());
      if (this.open()) { this.blip.x = STALL_X; this.blip.z = STALL_Z; this.game.frameBlips.push(this.blip); }
      if (pNear && !this.game.player.vehicle && !this.game.dead) {
        if (this.open()) {
          (this.game as any).interact?.offer({ id: 'dog-whistle-start', x: STALL_X, y: 1, z: STALL_Z, r: 5, priority: 3, label: `Start a whistle run - 5 drops, ${PAY.job} dollars each`, act: () => this.start() });
          this.setHud('WHISTLE - lure the dog, scare peds, collect their drops');
        } else this.setHud('');
      } else if (!pNear) this.setHud('');
    }
    this.stepDog(Math.min(dt, 0.05));
    if (this.active) this.stepPeds(Math.min(dt, 0.05));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, collected: this.collected, spots: SPOTS.length, dropped: this.state.filter((s) => s === 1).length, dogMode: this.dogMode, dog: [Math.round(this.dogX), Math.round(this.dogZ)], timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.realHerd?.dispose();
    this.clearPeds();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove(); this.whistleRing.remove(); this.loot.dispose();
    for (const g of this.dogGeos) g.dispose();
    this.hud?.remove(); this.setHud('');
    delete (this.game as any).dogWhistleChase;
  }
}
