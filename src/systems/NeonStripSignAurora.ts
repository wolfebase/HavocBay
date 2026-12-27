import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS } from '../entities/Vehicle';

const CX = 176, CZ = -52;
const NEAR = 300;
const SIGNS = 6, SPACING = 3.1, LOCK_NEED = 6, RUN_S = 180;
const PINK = 0xff2d78, CYAN = 0x35e0ff, WARM = 0xffd98a;
const COLORS = [PINK, CYAN, WARM, PINK, CYAN, WARM];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function signZ(i: number): number { return CZ - (SIGNS - 1) * SPACING / 2 + i * SPACING; }

export class NeonStripSignAurora implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private faces: InstBatch | null = null;
  private wash: InstHandle | null = null;
  private ring: InstHandle | null = null;
  private lampMat = mats.unique({ color: 0x11131a, emissive: PINK, emissiveIntensity: 1.2, roughness: 0.4 });
  private structureMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.45 });
  private lampMesh: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private phase: number[] = [];
  private lastLevel: number[] = new Array(SIGNS).fill(-1);
  private lastLamp = -1;
  private lastWash = false;
  private state: 'idle' | 'live' | 'done' = 'idle';
  private locks = 0;
  private timeLeft = RUN_S;
  private checkAcc = 0;
  private ped: CharacterModel | null = null;
  private pedX = CX + 2; private pedZ = CZ - 6;
  private pedTargetX = CX + 2; private pedTargetZ = CZ - 6;
  private lastPedX = NaN; private lastPedZ = NaN;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d78', size: 9, job: true };
  private disposed = false;

  constructor(private game: Game) {
    (game as any).neonStripSignAurora = this;
    this.group.name = 'neon-strip-sign-aurora';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < SIGNS; i++) this.phase.push(i * 1.05 + 0.4);
    this.build();
    this.faces = inst.batch('box', SIGNS, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 1.25, 0.14) });
    for (let i = 0; i < SIGNS; i++) {
      _m.makeTranslation(CX - 0.28, 2.6, signZ(i));
      this.faces.setMatrixAt(i, _m);
      this.faces.setColorAt(i, _c.setHex(COLORS[i]));
    }
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: PINK, owner: this.group });
    this.wash = inst.add('disc', { x: CX, y: 0.06, z: CZ, scale: 7.5, color: PINK, owner: this.group, visible: false });
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.37));
    this.ped.object.position.set(this.pedX, 0, this.pedZ);
    this.ped.object.rotation.y = -Math.PI / 2;
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private spawnCar() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(170.6, 0.9, CZ + 9), Math.PI / 2, 0xff2d78);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private part(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.deleteAttribute('uv');
    g.translate(x, y, z);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    _c.setHex(color);
    for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(g);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Sign row backs, posts and the aurora rail: one merged mesh.
    for (let i = 0; i < SIGNS; i++) {
      const z = signZ(i);
      this.part(parts, 2.5, 1.5, 0.18, CX, 2.6, z, 0x14161f);
      this.part(parts, 2.55, 0.12, 0.24, CX, 3.42, z, COLORS[i]);
      this.part(parts, 2.55, 0.12, 0.24, CX, 1.78, z, COLORS[i]);
      this.part(parts, 0.16, 1.7, 0.16, CX, 0.85, z - 1.05, 0x3a3f47);
      this.part(parts, 0.16, 1.7, 0.16, CX, 0.85, z + 1.05, 0x3a3f47);
    }
    this.part(parts, 0.2, 0.2, SPACING * (SIGNS - 1) + 2.2, CX, 3.75, CZ, 0xff2d78); // aurora rail
    this.part(parts, 0.2, 0.2, SPACING * (SIGNS - 1) + 2.2, CX, 1.45, CZ, 0x35e0ff);
    for (let i = 0; i <= SIGNS; i++) this.part(parts, 0.18, 2.5, 0.18, CX, 1.25, CZ - (SIGNS * SPACING) / 2 + i * SPACING, 0x565e6b);
    this.part(parts, 3.2, 0.16, SPACING * (SIGNS - 1) + 2.4, CX, 0.08, CZ, 0x22242c);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, this.structureMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Aurora lamp: one mesh, one unique emissive material.
    const lampGeo = new THREE.SphereGeometry(0.42, 12, 8).toNonIndexed();
    lampGeo.deleteAttribute('uv');
    this.myGeos.push(lampGeo);
    this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampMesh.position.set(CX, 4.15, CZ);
    this.lampMesh.castShadow = false;
    this.lampMesh.matrixAutoUpdate = false; this.lampMesh.updateMatrix();
    this.group.add(this.lampMesh);
    // PropKit dressing (5 props, on the pavement, lanes stay free).
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: CZ, rotY: -Math.PI / 2, text: 'AURORA', color: PINK });
    props.add(this.group, 'lamp', { x: CX + 3, z: CZ + 7.5 });
    props.add(this.group, 'floodlight', { x: CX + 3, z: CZ - 7.5, rotY: -Math.PI / 2 });
    props.add(this.group, 'stall', { x: CX + 3.5, z: CZ + 8.5, rotY: -Math.PI / 2, text: 'TUNE SHOP', color: PINK });
    props.add(this.group, 'sign', { x: CX + 2.5, z: CZ - 8.5, rotY: -Math.PI / 2, text: 'SIGN\nAURORA', color: CYAN });
  }

  busy(): boolean { return this.state === 'live'; }

  start() {
    if (this.state === 'live') return;
    if (!charge(this.game, PAY.petty, 'neon strip sign aurora')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start`);
      return;
    }
    this.state = 'live'; this.locks = 0; this.timeLeft = RUN_S; this.checkAcc = 0;
    for (let i = 0; i < SIGNS; i++) this.phase[i] = i * 1.15 + 0.3;
    this.lastLevel.fill(-1);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-sign-aurora', text: 'Tune every sign to breathe in step' });
    this.game.hud.toast('AURORA LOCK', `Tune signs against their neighbours - ${LOCK_NEED} clean locks`);
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() {
    if (this.state !== 'live') return;
    this.state = 'idle';
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'neon-strip-sign-aurora' });
  }

  private breath(i: number): number { return 0.5 + 0.5 * Math.sin(this.game.time * 1.4 + this.phase[i]); }

  private neighbour(i: number): number { return i === 0 ? 1 : i === SIGNS - 1 ? SIGNS - 2 : (i % 2 === 0 ? i - 1 : i + 1); }

  private tune(i: number) {
    if (this.state !== 'live') return;
    const n = this.neighbour(i);
    const dark = this.breath(n) < 0.35;
    if (dark) {
      this.timeLeft -= 10;
      this.game.hud.toast(`SIGN ${i + 1} - DARK NEIGHBOUR`, 'Tuned blind - 10 seconds lost');
      this.playSound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.4);
    } else {
      this.game.hud.toast(`SIGN ${i + 1} IN STEP`, `Breathing with sign ${n + 1}`);
      this.playSound('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', 0.5);
    }
    this.phase[i] = this.phase[n];
    this.lastLevel[i] = -1;
  }

  private checkLocks() {
    for (let i = 1; i < SIGNS; i++) {
      const d = Math.abs(Math.atan2(Math.sin(this.phase[i] - this.phase[i - 1]), Math.cos(this.phase[i] - this.phase[i - 1])));
      if (d > 0.35) return;
    }
    this.locks++;
    this.timeLeft = Math.max(this.timeLeft, 20);
    try { this.game.wanted?.addHeat?.(-25); } catch { /* heat optional */ }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'aurora clean lock' });
    this.game.hud.toast(`CLEAN LOCK ${this.locks}/${LOCK_NEED}!`, `+${PAY.petty} dollars - 25 heat cleared`);
    this.playSound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    if (this.locks >= LOCK_NEED) {
      this.state = 'done';
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'aurora banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-sign-aurora', text: `Whole Strip breathing in step - +${PAY.gig} dollars` });
      this.game.hud.toast('AURORA BANKED!', `Whole Strip in step - +${PAY.gig} dollars`);
      this.setHud('');
      return;
    }
    // Re-desync two signs so the next lock is earned, not free.
    const a = Math.floor(Math.random() * SIGNS); let b = Math.floor(Math.random() * SIGNS);
    if (b === a) b = (b + 1) % SIGNS;
    this.phase[a] += 0.95; this.phase[b] -= 0.85;
    this.lastLevel.fill(-1);
  }

  private refreshFaces() {
    if (!this.faces) return;
    for (let i = 0; i < SIGNS; i++) {
      const level = Math.round(this.breath(i) * 7);
      if (level === this.lastLevel[i]) continue;
      this.lastLevel[i] = level;
      const base = _c.setHex(COLORS[i]);
      this.faces.setColorAt(i, _c.multiplyScalar(0.12 + level * 0.15));
      void base;
    }
    this.faces.instanceColor!.needsUpdate = true;
  }

  private playSound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25;
    if (onFoot && this.state === 'idle' && nearStart) {
      (this.game as any).interact?.offer({
        id: 'neon-aurora-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 3,
        label: `Tune the Strip - ${PAY.petty} dollars, 3 minutes, ${LOCK_NEED} locks pay ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (onFoot && this.state === 'live' && nearStart) {
      (this.game as any).interact?.offer({
        id: 'neon-aurora-quit', x: CX, y: 1, z: CZ, r: 4.5, priority: 1, hold: 1,
        label: 'Give up the aurora', act: () => this.stop(),
      });
    }
    if (onFoot && this.state === 'live') {
      for (let i = 0; i < SIGNS; i++) {
        if ((p.x - CX) ** 2 + (p.z - signZ(i)) ** 2 > 12.25) continue;
        const dark = this.breath(this.neighbour(i)) < 0.35;
        (this.game as any).interact?.offer({
          id: `neon-aurora-tune-${i}`, x: CX, y: 1.5, z: signZ(i), r: 3.5, priority: 4,
          label: dark ? `Tune sign ${i + 1} - neighbour dark, costs 10s` : `Tune sign ${i + 1} - neighbour breathing`,
          act: () => this.tune(i),
        });
      }
    }
    // Signs flicker and breathe at every hour, live or not.
    this.refreshFaces();
    let sync = 0;
    for (let i = 0; i < SIGNS; i++) sync += this.breath(i);
    sync /= SIGNS;
    const lamp = this.state === 'live' ? 0.7 + sync * 1.6 : this.state === 'done' ? 2.2 : 0.5 + sync * 0.7;
    const q = Math.round(lamp * 10) / 10;
    if (q !== this.lastLamp) { this.lastLamp = q; this.lampMat.emissiveIntensity = q; }
    const washOn = this.state === 'live';
    if (washOn !== this.lastWash) {
      this.lastWash = washOn;
      this.wash?.setVisible(washOn);
      this.ring?.setColor(this.state === 'done' ? 0x3cdc5a : PINK);
    }
    if (this.ped && dx * dx + dz * dz < 14400) {
      if (this.state === 'live') {
        const target = this.locks % SIGNS;
        this.pedTargetX = CX + 2.2; this.pedTargetZ = signZ(target) + 1.6;
      } else { this.pedTargetX = CX + 2; this.pedTargetZ = CZ - 6; }
      const ddx = this.pedTargetX - this.pedX, ddz = this.pedTargetZ - this.pedZ;
      const dist = Math.hypot(ddx, ddz);
      if (dist > 0.2) {
        const step = Math.min(dist, 2.4 * dt);
        this.pedX += (ddx / dist) * step; this.pedZ += (ddz / dist) * step;
        this.ped.object.position.set(this.pedX, 0, this.pedZ);
        this.ped.object.rotation.y = Math.atan2(ddx, ddz);
        this.ped.locomote(2.4);
      } else if (this.pedX !== this.lastPedX || this.pedZ !== this.lastPedZ) {
        this.ped.object.position.set(this.pedX, 0, this.pedZ);
        this.ped.play('idle', 0.2);
      }
      this.lastPedX = this.pedX; this.lastPedZ = this.pedZ;
      this.ped.update(dt);
    }
    if (this.state === 'live') {
      this.timeLeft -= dt;
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) { // 10 Hz check, only while live
        this.checkAcc = 0;
        if (this.timeLeft <= 0) {
          this.state = 'idle';
          this.setHud('');
          this.game.bus.emit('mission', { kind: 'fail', id: 'neon-strip-sign-aurora' });
          this.game.hud.toast('AURORA FADES', `${this.locks}/${LOCK_NEED} clean locks - start again`);
        } else {
          this.checkLocks();
          if (this.state === 'live') this.setHud(`AURORA ${this.locks}/${LOCK_NEED} locks - ${Math.ceil(this.timeLeft)}s - tune signs in step`);
        }
      }
      this.game.frameBlips.push(this.blip);
    } else if (this.state === 'done') {
      this.setHud('AURORA BANKED - the Strip breathes as one');
      this.game.frameBlips.push(this.blip);
    } else if (onFoot && nearStart) {
      this.setHud(`Tune the Strip - ${PAY.petty} dollars, ${LOCK_NEED} clean locks pay ${PAY.gig} dollars`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.state === 'live', visible: this.group.visible, state: this.state, locks: this.locks, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.myGeos.forEach((g) => g.dispose());
    this.myGeos.length = 0;
    this.lampMat.dispose();
    this.wash?.remove(); this.ring?.remove();
    this.faces?.dispose();
    this.hud?.remove();
    delete (this.game as any).neonStripSignAurora;
  }
}
