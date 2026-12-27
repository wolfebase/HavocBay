import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 316, CZ = -280;
const NEAR = 300;
const REPEAT = 300; // 5 real minutes between bursts
const MARKERS = 6;
const JET_LEN = 11;

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class NeonNorthWaterMain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private jetGroup = new THREE.Group();
  private pipeMesh: THREE.Mesh | null = null;
  private jetMesh: THREE.Mesh | null = null;
  private jetMat!: THREE.MeshBasicMaterial;
  private batch: InstBatch;
  private ped: CharacterModel;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private elapsed = 0;
  private remaining = 0;
  private nextAt = 15; // first burst soon after boot, then every 5 real minutes
  private checkAcc = 0;
  private hitCd = 0;
  private dried: boolean[] = [];
  private jetOn: boolean[] = [];
  private mz: number[] = [];
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).neonNorthWaterMain = this;
    this.group.name = 'neon-north-water-main';
    game.gfx.scene.add(this.group);
    this.buildPipe();
    this.buildJet();
    props.add(this.group, 'neon', { x: CX - 2.5, y: 3.2, z: CZ - 6, rotY: Math.PI / 2, text: 'WATER', color: 0xff2e9e });
    props.add(this.group, 'lamp', { x: CX + 2, z: CZ + 8, color: 0xffd98a });
    props.add(this.group, 'cones', { x: CX + 2.5, z: CZ - 8, rotY: Math.PI / 2, color: 0xff8a2a });
    this.batch = inst.batch('ring', MARKERS, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 1.3, 1.3) });
    for (let i = 0; i < MARKERS; i++) {
      const z = CZ - 12 + i * 4.8;
      this.mz.push(z);
      this.dried.push(false);
      this.jetOn.push(false);
      this._m.makeTranslation(CX, 0.06, z);
      this.batch.setMatrixAt(i, this._m);
      this.batch.setColorAt(i, this._c.setHex(0x35e0ff));
    }
    this.batch.visible = false;
    this.ped = new CharacterModel(MODELS['man'] ?? MODELS['woman']);
    this.ped.applyLook(randomLook('worker', false, () => 0.47));
    this.ped.object.position.set(CX - 1.6, 0, CZ + 3.2);
    this.ped.object.rotation.y = Math.PI / 2;
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildPipe() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, color: number) => { parts.push(tint(g.toNonIndexed(), color)); };
    const main = new THREE.CylinderGeometry(0.42, 0.42, 7, 10);
    main.rotateZ(Math.PI / 2); main.translate(CX, 0.42, CZ);
    push(main, 0x6b4a33);
    const stub = new THREE.CylinderGeometry(0.32, 0.36, 1.5, 10);
    stub.translate(CX, 1.15, CZ);
    push(stub, 0x8a5a3a);
    const flange = new THREE.CylinderGeometry(0.55, 0.55, 0.18, 10);
    flange.translate(CX, 0.55, CZ);
    push(flange, 0x3a3f46);
    const wheel = new THREE.TorusGeometry(0.34, 0.06, 6, 12);
    wheel.rotateX(Math.PI / 2); wheel.translate(CX, 1.95, CZ);
    push(wheel, 0xff2e9e);
    const valve = new THREE.CylinderGeometry(0.09, 0.09, 0.5, 6);
    valve.translate(CX, 1.7, CZ);
    push(valve, 0x35e0ff);
    const rim = new THREE.TorusGeometry(0.7, 0.08, 6, 16);
    rim.rotateX(Math.PI / 2); rim.translate(CX, 0.12, CZ);
    push(rim, 0xffd98a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.pipeMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.55 }));
    this.pipeMesh.castShadow = false;
    this.pipeMesh.receiveShadow = true;
    this.pipeMesh.matrixAutoUpdate = false;
    this.pipeMesh.updateMatrix();
    this.group.add(this.pipeMesh);
  }

  private buildJet() {
    this.jetMat = mats.uniqueBasic({ color: 0x7ee8ff, transparent: true, opacity: 0.85 });
    const up = new THREE.CylinderGeometry(0.16, 0.3, 3.4, 8);
    up.translate(0, 1.7, 0);
    const fall = new THREE.CylinderGeometry(0.12, 0.34, 3.6, 8);
    fall.rotateX(0.85); fall.translate(0, 3.1, 1.55);
    const geo = mergeGeometries([up.toNonIndexed(), fall.toNonIndexed()], false);
    if (!geo) return;
    this.jetMesh = new THREE.Mesh(geo, this.jetMat);
    this.jetMesh.castShadow = false;
    this.jetMesh.matrixAutoUpdate = false;
    this.jetMesh.updateMatrix();
    this.jetGroup.position.set(CX, 1.6, CZ);
    this.jetGroup.add(this.jetMesh);
    this.jetGroup.visible = false;
    this.group.add(this.jetGroup);
  }

  private start() {
    this.live = true;
    this.elapsed = 0;
    this.remaining = 60 + Math.random() * 30;
    this.hitCd = 0;
    this.checkAcc = 0;
    for (let i = 0; i < MARKERS; i++) { this.dried[i] = false; this.jetOn[i] = false; this.batch.setColorAt(i, this._c.setHex(0x35e0ff)); }
    this.batch.visible = true;
    this.jetGroup.visible = true;
    this.game.hud.toast('WATER MAIN BURST', 'Dry the markers between sweeps');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    (this.game as any).pedestrians?.scare?.(new THREE.Vector3(CX, 0, CZ), 18);
  }

  private stop(reason = 'repaired') {
    this.live = false;
    this.jetGroup.visible = false;
    this.batch.visible = false;
    this.setHud('');
    if (reason === 'repaired') this.game.hud.toast('MAIN REPAIRED', 'The pavement stays dry');
  }

  private dry(i: number) {
    if (this.dried[i] || this.jetOn[i]) return;
    this.dried[i] = true;
    this.batch.setColorAt(i, this._c.setHex(0xff2e9e));
    const done = this.dried.reduce((n, d) => n + (d ? 1 : 0), 0);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'dried a marker' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, this.mz[i]) });
    if (done >= MARKERS) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'all markers dry' });
      this.game.hud.toast('ALL DRY', `+${PAY.job} dollars`);
      this.nextAt = this.game.time + REPEAT;
      this.stop('repaired');
      return;
    }
    this.game.hud.toast(`MARKER DRY ${done}/6`, `+${PAY.petty} dollars`);
  }

  private jetAngle(d: number): number {
    const raining = (this.game as any).weather?.raining === true;
    return Math.sin(this.elapsed * (raining ? 1.15 : 0.85)) * 1.05;
  }

  private segDist(px: number, pz: number): number {
    const a = this.jetAngle(0);
    const tx = CX + Math.sin(a) * JET_LEN;
    const tz = CZ + Math.cos(a) * JET_LEN;
    const dx = tx - CX, dz = tz - CZ;
    const t = Math.max(0, Math.min(1, ((px - CX) * dx + (pz - CZ) * dz) / (dx * dx + dz * dz)));
    const ex = CX + dx * t - px, ez = CZ + dz * t - pz;
    return Math.hypot(ex, ez);
  }

  private check10Hz() {
    for (let i = 0; i < MARKERS; i++) {
      const want = !this.dried[i] && this.segDist(CX, this.mz[i]) < 1.5;
      if (want !== this.jetOn[i]) {
        this.jetOn[i] = want;
        if (want) this.batch.setColorAt(i, this._c.setHex(0xff4444));
        else if (!this.dried[i]) this.batch.setColorAt(i, this._c.setHex(0x35e0ff));
      }
    }
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && this.hitCd <= 0 && this.segDist(p.x, p.z) < 1.15) {
      this.hitCd = 2;
      this.remaining -= 10;
      this.game.hud.toast('JET HIT', '-10s, get clear');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(p.x, 1, p.z) });
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (!this.live && this.game.time >= this.nextAt) this.start();
    if (dx * dx + dz * dz < 14400) this.ped.update(d);
    if (!this.live) { this.setHud(''); return; }
    this.elapsed += d;
    this.remaining -= d;
    if (this.remaining <= 0) { this.nextAt = this.game.time + REPEAT; this.stop('overtime'); return; }
    this.hitCd -= d;
    this.jetGroup.rotation.y = this.jetAngle(d);
    this.jetMat.opacity = 0.65 + Math.sin(this.elapsed * 9) * 0.2;
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.check10Hz(); }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600;
    const done = this.dried.reduce((n, v) => n + (v ? 1 : 0), 0);
    this.setHud(pNear ? `BURST ${done}/6 dry - ${this.jetOn.some(Boolean) ? 'jet sweeping' : 'jet clear'} - ${Math.ceil(this.remaining)}s left` : '');
    if (!this.game.player.vehicle && !this.game.dead) {
      let best = -1, bestD = 9;
      for (let i = 0; i < MARKERS; i++) {
        if (this.dried[i]) continue;
        const dd = (p.x - CX) ** 2 + (p.z - this.mz[i]) ** 2;
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (best >= 0) {
        (this.game as any).interact?.offer({
          id: 'neon-north-water-main-dry', x: CX, y: 1, z: this.mz[best], r: 3, priority: 6, hold: 1,
          label: this.jetOn[best] ? `Marker ${best + 1}/6 - jet on it, wait` : `Dry marker ${best + 1}/6 - hold, +${PAY.petty} dollars`,
          act: () => this.dry(best),
        });
      }
    }
  }

  busy() { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, dried: this.dried.filter(Boolean).length, remaining: Math.max(0, Math.ceil(this.remaining)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.pipeMesh) this.pipeMesh.geometry.dispose();
    if (this.jetMesh) this.jetMesh.geometry.dispose();
    this.jetMat.dispose();
    this.batch.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).neonNorthWaterMain;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
}
