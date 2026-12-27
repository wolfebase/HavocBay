/**
 * S3619 - Tidepool Shuffle, deep pool is the shine. Sunset Shore sand at
 * (-38, 562), ground y 0, 08:00-18:00, on foot. Four shallow coral pools sit
 * behind a round deep-pool tank; the deep pool is the last dip - a shell only
 * shines if it is dipped deep while the tide is in, so save the deep dip for
 * last, not first. Dipping a carried shell in a shallow pool, or deep while
 * the tide is out, costs 10 s. The tide comes in within 20 s of a start and
 * alternates in/out; 4 shells dipped deep while the tide is in pay PAY.job,
 * plus wash bonuses for pools skipped through a wash. Rain soaks shine
 * faster. One boardwalk + tank + rack mesh, 5 pool discs, 6 crabs, 1 blip,
 * camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -38, CZ = 562, NEAR = 300, RUN_SECONDS = 240, NEED = 4;
const WASH_SECONDS = 45, BONUS_PAY = PAY.petty;
const POOLS_X = [-50, -44, -32, -26];   // shallow source pools, z = CZ + 6
const POOL_Z = CZ + 6, POOL_R = 3;
const DEEP_R = 5.2;                     // deep tank at (CX, CZ)
const TIDE_IN = 30, TIDE_OUT = 25;     // seconds; first tide-in after 20 s
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Crab { mesh: THREE.Mesh; x: number; z: number; yaw: number; turnT: number; dashT: number; }

export class TidepoolShuffle implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = RUN_SECONDS;
  private delivered = 0;
  private shine = 100;
  private carried = -1;
  private done: boolean[] = [false, false, false, false];
  private order: number[] = [0, 1, 2, 3];
  private visitedCycle: boolean[] = [false, false, false, false];
  private bonus: boolean[] = [false, false, false, false];
  private carriedBonus = false;
  private lastPicked = -1;
  private washT = WASH_SECONDS; private washes = 0; private bonusesBanked = 0;
  private tideIn = false; private tideT = 20;   // starts out; tide comes in in 20 s
  private acc1Hz = 0;
  private wrongDipCd = 0; private stealCd = 0;
  private shells: THREE.Mesh[] = [];
  private carriedMesh: THREE.Mesh | null = null;
  private crabs: Crab[] = [];
  private poolBatch: InstBatch | null = null;
  private rimBatch: InstBatch | null = null;
  private startRing!: InstHandle;
  private deepRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7ff2ff', size: 9 };
  private geo: THREE.BufferGeometry | null = null;
  private woodGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private shellGeo: THREE.BufferGeometry | null = null;
  private crabGeo: THREE.BufferGeometry | null = null;
  private shellMat: THREE.MeshBasicMaterial | null = null;
  private glowMat: THREE.MeshStandardMaterial | null = null;   // deep glow + shell lamps, pulsed
  private car: Vehicle | null = null;
  private runs = 0; private wins = 0; private steals = 0;

  constructor(private game: Game) {
    (game as any).tidepoolShuffle = this;
    this.group.name = 'tidepool-shuffle';
    this.game.gfx.scene.add(this.group);
    this.build();
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-19, 0.9, 555), -0.35, 0x0e9aa8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdf3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tidepool', name: 'TIDE POOLS', glyph: 'P', bg: '#0e7d8c',
        rows: () => [
          { t: 'Tidepool Shuffle', s: this.active ? `${this.delivered}/${NEED} shells - ${Math.ceil(this.timeLeft)}s - tide ${this.tideIn ? 'IN' : 'OUT'} ${Math.ceil(this.tideT)}s - shine ${Math.round(this.shine)}%` : '08:00-18:00, dip 4 shells deep while the tide is in', c: '#7ff2ff' },
          { t: this.active ? 'Deep pool last, tide in only' : 'Start a shuffle', s: this.active ? `Skip a pool, bank its ${BONUS_PAY} dollar wash bonus after the wash (${Math.ceil(this.washT)}s)` : `${PAY.job} dollars for 4 deep dips`, act: () => { if (!this.active) this.start(); } },
          { t: 'Shuffles', s: `${this.runs} played - ${this.wins} wins - ${this.steals} crab steals`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }
  busy(): boolean { return this.active; }

  private build() {
    // PropKit: sign + stall + desk + lamp + cones (5 calls, shell rack is built below).
    props.add(this.group, 'sign', { x: CX - 9, z: CZ - 9, rotY: 0.25, text: 'SHELLS', color: 0x0e9aa8 });
    props.add(this.group, 'stall', { x: CX - 13, z: CZ - 10, rotY: 0.15, text: 'SHELL POOLS', color: 0x0e9aa8 });
    props.add(this.group, 'desk', { x: CX + 6, z: CZ - 10, rotY: -0.3, text: 'DIPS' });
    props.add(this.group, 'lamp', { x: CX + 2, z: CZ - 8.5 });
    props.add(this.group, 'cones', { x: CX - 16, z: CZ - 7, rotY: Math.PI / 2 });
    // One merged mesh (2 materials below + glow): boardwalk planks on the dry
    // edge, rock ring + glass rim of the round deep tank, shell rack posts.
    const woodParts: THREE.BufferGeometry[] = [], rockParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 10; i++) {   // dry-edge boardwalk, z CZ-9..CZ-7
      const g = new THREE.BoxGeometry(2.1, 0.18, 2.4).toNonIndexed();
      g.translate(CX - 10 + i * 2.2, 0.09, CZ - 8); woodParts.push(g);
    }
    for (let i = 0; i < 4; i++) {   // shell rack: posts + top rail at the boardwalk east end
      const g = new THREE.BoxGeometry(0.18, 1.5, 0.18).toNonIndexed();
      g.translate(CX + 9.5 + (i % 2) * 2.4, 0.75, CZ - 8 + (i > 1 ? 1.4 : -1.4)); woodParts.push(g);
    }
    const rail = new THREE.BoxGeometry(3.2, 0.16, 0.16).toNonIndexed(); rail.translate(CX + 10.7, 1.5, CZ - 8); woodParts.push(rail);
    for (let i = 0; i < 14; i++) {   // rock ring around the deep tank
      const a = (i / 14) * Math.PI * 2 + 0.15;
      const g = new THREE.CylinderGeometry(0.6, 0.75, 0.55, 6).toNonIndexed();
      g.translate(CX + Math.cos(a) * (DEEP_R + 0.25), 0.27, CZ + Math.sin(a) * (DEEP_R + 0.25)); rockParts.push(g);
    }
    const rim = new THREE.TorusGeometry(DEEP_R + 0.1, 0.16, 6, 24).toNonIndexed();   // glass rim
    rim.rotateX(Math.PI / 2); rim.translate(CX, 0.62, CZ); rockParts.push(rim);
    for (let i = 0; i < 6; i++) {   // shallow pool rock nubs
      const a = (i / 6) * Math.PI * 2;
      const g = new THREE.CylinderGeometry(0.45, 0.55, 0.3, 6).toNonIndexed();
      g.translate(POOLS_X[0] + Math.cos(a) * (POOL_R + 0.2), 0.15, POOL_Z + Math.sin(a) * (POOL_R + 0.2)); rockParts.push(g);
    }
    const woodGeo = mergeGeometries(woodParts, false); woodParts.forEach((g) => g.dispose());
    if (woodGeo) { this.woodGeo = woodGeo; const m = new THREE.Mesh(woodGeo, mats.std({ color: 0x9a6b3f, roughness: 0.85 })); m.receiveShadow = true; this.group.add(m); }
    const rockGeo = mergeGeometries(rockParts, false); rockParts.forEach((g) => g.dispose());
    if (rockGeo) { this.geo = rockGeo; const m = new THREE.Mesh(rockGeo, mats.std({ color: 0x8d8578, roughness: 0.95 })); m.castShadow = false; m.receiveShadow = true; this.group.add(m); }
    // Pool water: 4 shallow coral discs + the deep turquoise disc.
    this.poolBatch = inst.batch('disc', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    POOLS_X.forEach((x, i) => { _m.makeScale(POOL_R, 1, POOL_R); _m.setPosition(x, 0.07, POOL_Z); this.poolBatch!.setMatrixAt(i, _m); this.poolBatch!.setColorAt(i, _c.set(0x2fb8c9)); });
    _m.makeScale(DEEP_R, 1, DEEP_R); _m.setPosition(CX, 0.07, CZ); this.poolBatch!.setMatrixAt(4, _m); this.poolBatch!.setColorAt(4, _c.set(0x1b8fd1));
    this.rimBatch = inst.batch('ring', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    POOLS_X.forEach((x, i) => { _m.makeScale(POOL_R + 0.5, 1, POOL_R + 0.5); _m.setPosition(x, 0.08, POOL_Z); this.rimBatch!.setMatrixAt(i, _m); this.rimBatch!.setColorAt(i, _c.set(0x7ff2ff)); });
    _m.makeScale(DEEP_R + 0.5, 1, DEEP_R + 0.5); _m.setPosition(CX, 0.08, CZ); this.rimBatch!.setMatrixAt(4, _m); this.rimBatch!.setColorAt(4, _c.set(0xffd23f));
    this.startRing = inst.add('ring', { x: CX, y: 0.09, z: CZ - 8, scale: 3, color: 0x7ff2ff, owner: this.group });
    this.deepRing = inst.add('ring', { x: CX, y: 0.09, z: CZ, scale: DEEP_R + 1, color: 0xffd23f, owner: this.group });
    this.deepRing.setVisible(false);
    // One unique emissive material: deep-pool glow disc + 4 shell lamps pulse together.
    this.glowMat = mats.unique({ color: 0x08384a, emissive: 0x2fd8ff, emissiveIntensity: 1 });
    const glow = new THREE.Mesh(new THREE.CircleGeometry(DEEP_R - 0.5, 28).rotateX(-Math.PI / 2), this.glowMat);
    glow.position.set(CX, 0.12, CZ); this.group.add(glow);
    const lampParts: THREE.BufferGeometry[] = [];
    for (const x of POOLS_X) { const s = new THREE.SphereGeometry(0.22, 8, 6).toNonIndexed(); s.translate(x, 0.55, POOL_Z); lampParts.push(s); }
    const lampGeo = mergeGeometries(lampParts, false); lampParts.forEach((g) => g.dispose());
    if (lampGeo) { this.lampGeo = lampGeo; const lamps = new THREE.Mesh(lampGeo, this.glowMat); this.group.add(lamps); }
    // Glowing shells waiting in the shallow pools, one on the rack.
    this.shellGeo = new THREE.IcosahedronGeometry(0.38, 0);
    this.shellMat = mats.uniqueBasic({ color: 0xff9fe0 });
    for (const x of POOLS_X) {
      const m = new THREE.Mesh(this.shellGeo, this.shellMat);
      m.position.set(x, 0.45, POOL_Z); m.castShadow = false;
      this.group.add(m); this.shells.push(m);
    }
    this.carriedMesh = new THREE.Mesh(this.shellGeo, this.shellMat);
    this.carriedMesh.visible = false; this.carriedMesh.castShadow = false;
    this.group.add(this.carriedMesh);
    // Crabs: one merged geometry, 6 shared-material meshes wandering the sand.
    this.crabGeo = this.buildCrabGeo();
    const crabMat = mats.std({ color: 0xc94f2e, roughness: 0.7 });
    for (let i = 0; i < 6; i++) {
      const mesh = new THREE.Mesh(this.crabGeo, crabMat);
      mesh.castShadow = false;
      const x = -52 + i * 6 + Math.random() * 3, z = CZ - 5 + Math.random() * 10;
      mesh.position.set(x, 0.18, z);
      this.group.add(mesh);
      this.crabs.push({ mesh, x, z, yaw: Math.random() * Math.PI * 2, turnT: 1 + Math.random() * 2, dashT: 0 });
    }
  }

  private buildCrabGeo(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.SphereGeometry(0.42, 10, 6).toNonIndexed(); body.scale(1, 0.55, 1.3); parts.push(body);
    for (const s of [-1, 1]) {
      const claw = new THREE.SphereGeometry(0.2, 8, 6).toNonIndexed(); claw.scale(1, 0.8, 1); claw.translate(s * 0.62, 0.08, 0.42); parts.push(claw);
      const leg = new THREE.BoxGeometry(0.5, 0.1, 0.12).toNonIndexed(); leg.translate(s * 0.6, -0.05, -0.15); parts.push(leg);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    return geo ?? new THREE.SphereGeometry(0.4, 8, 6);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private shuffleOrder() {
    const pool: number[] = [];
    for (let i = 0; i < NEED; i++) if (!this.done[i]) pool.push(i);
    for (let i = pool.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; const t = pool[i]; pool[i] = pool[j]; pool[j] = t; }
    this.order = pool;
  }

  private refreshRims() {
    if (!this.rimBatch) return;
    for (let i = 0; i < NEED; i++) {
      this.rimBatch.setColorAt(i, _c.set(this.done[i] ? 0x445566 : this.bonus[i] ? 0xffd23f : this.visitedCycle[i] ? 0x2f7a8c : 0x7ff2ff));
    }
  }

  private doWash() {
    if (!this.active) return;
    let armed = 0;
    for (let i = 0; i < NEED; i++) {
      if (this.done[i] || i === this.carried) continue;
      this.bonus[i] = !this.visitedCycle[i];
      if (this.bonus[i]) armed++;
    }
    this.visitedCycle = [false, false, false, false];
    this.lastPicked = -1;
    this.shuffleOrder();
    this.washT = WASH_SECONDS; this.washes++; this.refreshRims();
    this.game.hud.toast('TIDE WASH', armed ? `${armed} skipped pool${armed > 1 ? 's' : ''} armed - come back for the bonus` : 'Order reshuffled - no pool was skipped');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setTide(inTide: boolean) {
    this.tideIn = inTide; this.tideT = inTide ? TIDE_IN : TIDE_OUT;
    this.game.hud.toast(inTide ? 'TIDE IN' : 'TIDE OUT', inTide ? 'Deep dips shine now - dip deep, last' : 'Deep dips cost 10 s until the tide returns');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('TIDE POOLS CLOSED', 'Opens 08:00-18:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park the car - shuffle on the sand'); return; }
    this.active = true; this.runs++; this.timeLeft = RUN_SECONDS;
    this.delivered = 0; this.carried = -1; this.shine = 100; this.acc1Hz = 0; this.wrongDipCd = 0; this.stealCd = 0;
    this.done = [false, false, false, false];
    this.visitedCycle = [false, false, false, false]; this.bonus = [false, false, false, false];
    this.carriedBonus = false; this.lastPicked = -1; this.washT = WASH_SECONDS; this.bonusesBanked = 0;
    this.tideIn = false; this.tideT = 20;   // tide comes in within 20 s of the start
    this.shuffleOrder(); this.refreshRims();
    this.shells.forEach((m, i) => { m.visible = true; m.position.set(POOLS_X[i], 0.45, POOL_Z); });
    if (this.carriedMesh) this.carriedMesh.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'tidepool-shuffle', text: `Carry ${NEED} shells, dip deep last - tide in only` });
    this.game.hud.toast('TIDE POOL SHUFFLE', 'Wait for the tide, carry a shell, dip DEEP last - shallow costs 10 s');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { if (this.active) this.end(false, 'Shuffle called off'); }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.carried = -1; this.carriedBonus = false; this.refreshRims(); this.setHud('');
    if (this.carriedMesh) this.carriedMesh.visible = false;
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tidepool shuffle' });
      this.game.hud.toast('SHUFFLE COMPLETE', `${PAY.job} dollars - all ${NEED} shells dipped deep, tide in`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'tidepool-shuffle' });
      (this.game as any).wanted?.addHeat?.(-15);
    } else {
      this.game.hud.toast('SHUFFLE OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'tidepool-shuffle' });
    }
    this.shells.forEach((m, i) => { m.visible = !this.done[i]; });
  }

  private dropShell(why: string, cost: boolean) {
    if (this.carried < 0) return;
    const idx = this.carried;
    this.carried = -1; this.carriedBonus = false;
    this.refreshRims();
    if (this.carriedMesh) this.carriedMesh.visible = false;
    this.shells[idx].visible = true; this.shells[idx].position.set(POOLS_X[idx], 0.45, POOL_Z);
    this.shine = 100;
    if (cost) this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast(why, cost ? '-10 seconds - shell back in its pool' : 'Shell back in its pool');
  }

  private tick1Hz() {
    if (!this.active) return;
    this.wrongDipCd -= 1; this.stealCd -= 1;
    const p = this.game.player.position;
    const w = (this.game as any).weather;
    const wetAmt = typeof w?.wet === 'number' ? w.wet : 0;
    const raining = wetAmt > 0.3 || w?.name === 'rain' || w?.name === 'storm';
    if (this.carried >= 0) {
      // Shallow dip: standing in another shallow pool while carrying (deep is last only).
      if (this.wrongDipCd <= 0) {
        for (let i = 0; i < POOLS_X.length; i++) {
          if (i !== this.carried && (p.x - POOLS_X[i]) ** 2 + (p.z - POOL_Z) ** 2 < POOL_R * POOL_R) {
            this.wrongDipCd = 2;
            this.dropShell(this.tideIn ? 'DIPPED TOO SOON' : 'SHALLOW DIP, TIDE OUT', true);
            this.game.bus.emit('mission', { kind: 'objective', id: 'tidepool-shuffle', text: 'Shallow first? No - deep pool last only' });
            return;
          }
        }
      }
      let onWet = false;
      for (const x of POOLS_X) if ((p.x - x) ** 2 + (p.z - POOL_Z) ** 2 < (POOL_R + 0.4) * (POOL_R + 0.4)) { onWet = true; break; }
      if (!onWet && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < (DEEP_R + 0.4) * (DEEP_R + 0.4)) onWet = true;
      if (onWet) this.shine -= 14 + (raining ? 6 : 0);
      else if (raining) this.shine -= 4;
      if (this.shine <= 0) { this.shine = 0; this.dropShell('SHINE LOST', true); }
    }
    if (this.carried >= 0 && this.stealCd <= 0) {
      for (const cr of this.crabs) {
        if ((cr.x - p.x) ** 2 + (cr.z - p.z) ** 2 < 2.4 * 2.4) {
          this.stealCd = 8; this.steals++; cr.dashT = 2.2;
          this.dropShell('CRAB STEAL!', true);
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_008.ogg', { volume: 0.5, position: new THREE.Vector3(cr.x, 1, cr.z) });
          return;
        }
      }
    }
  }

  private stepCrabs(dt: number) {
    for (const cr of this.crabs) {
      cr.turnT -= dt;
      if (cr.dashT > 0) { cr.dashT -= dt; cr.yaw += dt * 3; }
      else if (cr.turnT <= 0) { cr.turnT = 1 + Math.random() * 2.5; cr.yaw += (Math.random() - 0.5) * 2.2; }
      const speed = cr.dashT > 0 ? 5 : 1.1;
      cr.x += Math.sin(cr.yaw) * speed * dt; cr.z += Math.cos(cr.yaw) * speed * dt;
      if (cr.x < -56 || cr.x > -20 || cr.z < CZ - 10 || cr.z > CZ + 10) { cr.yaw += Math.PI; cr.x += Math.sin(cr.yaw) * 2; cr.z += Math.cos(cr.yaw) * 2; }
      cr.mesh.position.set(cr.x, 0.18, cr.z);
      cr.mesh.rotation.y = cr.yaw;
    }
  }

  private targetPos(): { x: number; z: number } {
    if (this.carried >= 0) return { x: CX, z: CZ };
    for (const i of this.order) if (!this.done[i]) return { x: POOLS_X[i], z: POOL_Z };
    return { x: CX, z: CZ - 8 };
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    // One pulse for the deep glow + shell lamps (unique emissive material).
    if (this.glowMat) this.glowMat.emissiveIntensity = this.tideIn ? 1.6 + Math.sin(this.game.time * 4) * 0.6 : 0.7 + Math.sin(this.game.time * 2) * 0.25;
    this.stepCrabs(Math.min(dt, 0.05));
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      this.deepRing.setVisible(false);
      this.startRing.setVisible(this.openHours() && onFoot);
      if (this.openHours() && onFoot && (p.x - CX) ** 2 + (p.z - (CZ - 8)) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'tidepool-start', x: CX, y: 1, z: CZ - 8, r: 6, priority: 3,
          label: `Tidepool Shuffle - ${NEED} shells, deep last, tide in, ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`TIDE POOLS 08:00-18:00 - carry ${NEED} shells, dip deep LAST, tide in only`);
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, `Time up - ${this.delivered}/${NEED} shells dipped`); return; }
    this.washT -= dt;
    if (this.washT <= 0) { this.doWash(); if (!this.active) return; }
    this.tideT -= dt;
    if (this.tideT <= 0) this.setTide(!this.tideIn);
    this.acc1Hz += dt;
    if (this.acc1Hz >= 1) { this.acc1Hz = 0; this.tick1Hz(); if (!this.active) return; }
    const t = this.targetPos();
    this.blip.x = t.x; this.blip.z = t.z;
    this.game.frameBlips.push(this.blip);
    this.deepRing.setVisible(this.carried >= 0);
    this.startRing.setVisible(false);
    if (this.carried >= 0 && this.carriedMesh) {
      this.carriedMesh.visible = true;
      this.carriedMesh.position.set(p.x + Math.sin(this.game.player.facing) * 0.7, 1.1, p.z + Math.cos(this.game.player.facing) * 0.7);
      const s = 0.8 + (this.shine / 100) * 0.45;
      this.carriedMesh.scale.set(s, s, s);
      this.carriedMesh.rotation.y += dt * 2.5;
    } else if (this.carriedMesh) this.carriedMesh.visible = false;
    if (onFoot && this.carried < 0) {
      for (let i = 0; i < NEED; i++) {
        if (this.done[i]) continue;
        if ((p.x - POOLS_X[i]) ** 2 + (p.z - POOL_Z) ** 2 < 16) {
          const repeat = i === this.lastPicked;
          const label = repeat ? `Pick shell ${this.delivered + 1}/${NEED} - same pool twice: no bonus` : this.bonus[i] ? `Pick shell ${this.delivered + 1}/${NEED} - wash bonus +${BONUS_PAY} on dip` : `Pick shell ${this.delivered + 1}/${NEED} - dry edges only`;
          (this.game as any).interact?.offer({
            id: `tidepool-pick-${i}`, x: POOLS_X[i], y: 1, z: POOL_Z, r: 4, priority: 4,
            label,
            act: () => {
              if (!this.active || this.carried >= 0 || this.done[i]) return;
              this.carried = i; this.shine = 100; this.shells[i].visible = false;
              this.visitedCycle[i] = true;
              this.carriedBonus = !repeat && this.bonus[i];
              if (repeat) this.bonus[i] = false;
              this.lastPicked = i; this.refreshRims();
              this.game.hud.toast(this.carriedBonus ? 'WASH BONUS CARRIED' : 'SHELL CARRIED', this.carriedBonus ? `Dip deep last and bank +${BONUS_PAY} dollars - shine fades on wet sand` : repeat ? 'Same pool twice in a row - bonus lost, dip deep last' : 'Shine fades on wet sand - hug the dry edges, dip DEEP last');
            },
          });
          break;
        }
      }
    } else if (onFoot && this.carried >= 0 && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 30) {
      (this.game as any).interact?.offer({
        id: 'tidepool-dip', x: CX, y: 1, z: CZ, r: 5.5, priority: 5,
        label: !this.tideIn ? `Dip deep - tide OUT, costs 10s, ${Math.ceil(this.tideT)}s to tide in` : this.carriedBonus ? `Dip deep - wash bonus +${BONUS_PAY}, shine ${Math.round(this.shine)}%` : `Dip shell deep - tide in, shine ${Math.round(this.shine)}%`,
        act: () => {
          if (!this.active || this.carried < 0) return;
          if (!this.tideIn) { this.dropShell('DEEP DIP, TIDE OUT', true); return; }
          const idx = this.carried; this.carried = -1; this.done[idx] = true; this.delivered++;
          if (this.carriedMesh) this.carriedMesh.visible = false;
          if (this.carriedBonus) {
            this.carriedBonus = false; this.bonus[idx] = false; this.bonusesBanked++;
            this.game.bus.emit('cash', { amount: BONUS_PAY, reason: 'tidepool wash bonus' });
            this.game.hud.toast('WASH BONUS BANKED!', `+${BONUS_PAY} dollars - ${this.delivered}/${NEED} dipped deep`);
          } else {
            this.game.hud.toast('DIPPED DEEP!', `${this.delivered}/${NEED} - shine kept ${Math.round(this.shine)}%`);
          }
          this.refreshRims();
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 1, CZ) });
          if (this.delivered >= NEED) this.end(true, '');
        },
      });
    }
    const w = (this.game as any).weather;
    const wetNote = w?.wet > 0.3 ? ' - RAIN: shine fading faster' : '';
    const carryNote = this.carried >= 0 ? ` - carrying${this.carriedBonus ? ' bonus' : ''} shell, shine ${Math.round(this.shine)}%` : ' - pick a glowing shell, skip one for the wash bonus';
    this.setHud(`TIDE POOLS ${this.delivered}/${NEED} - ${Math.ceil(this.timeLeft)}s - tide ${this.tideIn ? 'IN' : 'OUT'} ${Math.ceil(this.tideT)}s${carryNote}${wetNote}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, delivered: this.delivered, need: NEED,
      carried: this.carried, shine: Math.round(this.shine), timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.openHours(), crabs: this.crabs.length, tideIn: this.tideIn, tideT: Math.max(0, Math.ceil(this.tideT)),
      runs: this.runs, wins: this.wins, steals: this.steals,
      order: [...this.order], bonusArmed: [...this.bonus], visitedCycle: [...this.visitedCycle], washes: this.washes, washIn: Math.max(0, Math.ceil(this.washT)), bonusesBanked: this.bonusesBanked, lastPicked: this.lastPicked,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.poolBatch?.dispose(); this.poolBatch = null;
    this.rimBatch?.dispose(); this.rimBatch = null;
    this.startRing.remove(); this.deepRing.remove();
    this.geo?.dispose(); this.geo = null;
    this.woodGeo?.dispose(); this.woodGeo = null;
    this.lampGeo?.dispose(); this.lampGeo = null;
    this.shellGeo?.dispose(); this.shellGeo = null;
    this.crabGeo?.dispose(); this.crabGeo = null;
    this.shellMat?.dispose(); this.shellMat = null;
    this.glowMat?.dispose(); this.glowMat = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).tidepoolShuffle;
  }
}
