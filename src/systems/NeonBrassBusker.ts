import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 340, CZ = 284;
const NEAR = 300;
const GOAL = 6;
const AUTO_EVERY = 300;
const CYCLE = 4, ACCENT_WIN = 2;

const _m = new THREE.Matrix4();

export class NeonBrassBusker implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private crowdBatch!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private musicians: CharacterModel[] = [];
  private spots: Array<[number, number, number]> = [];
  private speakerMesh: THREE.Mesh | null = null;
  private trimMesh: THREE.Mesh | null = null;
  private tinMesh: THREE.Mesh | null = null;
  private glowMat = mats.unique({ color: 0x201408, emissive: 0xffb02e, emissiveIntensity: 0.4 });
  private nextSet = 0;
  private live = false;
  private timeLeft = 0;
  private elapsed = 0;
  private hits = 0;
  private accent = false;
  private acc = 0;
  private bobT = 0;
  private blip = { x: CX, z: CZ, color: '#ffb02e', size: 8 };

  constructor(private game: Game) {
    (game as any).neonBrassBusker = this;
    this.group.name = 'neon-brass-busker';
    game.gfx.scene.add(this.group);
    this.liveGroup.name = 'neon-brass-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffb02e, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ - 3.4, rotY: 0, text: 'BRASS', color: 0xffb02e });
    props.add(this.liveGroup, 'lamp', { x: CX - 3, z: CZ - 2.8 });
    props.add(this.liveGroup, 'stall', { x: CX + 3.2, z: CZ + 3, rotY: -0.4, text: 'BRASS BAND', color: 0xffb02e });
    this.buildKit();
    this.makeMusicians();
    this.crowdBatch = inst.batch('orb', 6, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.32, 0.32, 0.32) });
    this.crowdBatch.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.nextSet = game.time + 20;
  }

  private part(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0) {
    if (ry) geo.rotateY(ry);
    geo.translate(x, y, z);
    list.push(geo);
  }

  private buildKit() {
    const dark: THREE.BufferGeometry[] = [];
    this.part(dark, new THREE.BoxGeometry(1.1, 1.5, 0.8).toNonIndexed(), CX + 2.4, 0.75, CZ - 1.8);
    this.part(dark, new THREE.BoxGeometry(0.9, 0.9, 0.7).toNonIndexed(), CX + 2.4, 1.95, CZ - 1.8);
    this.part(dark, new THREE.CylinderGeometry(0.28, 0.36, 0.5, 10).toNonIndexed(), CX + 2.4, 2.65, CZ - 1.8);
    const dGeo = mergeGeometries(dark, false);
    dark.forEach((g) => g.dispose());
    if (dGeo) {
      this.speakerMesh = new THREE.Mesh(dGeo, mats.std({ color: 0x1c1e26, roughness: 0.6, metalness: 0.3 }));
      this.speakerMesh.castShadow = false; this.speakerMesh.receiveShadow = true;
      this.speakerMesh.matrixAutoUpdate = false; this.speakerMesh.updateMatrix();
      this.liveGroup.add(this.speakerMesh);
    }
    const trim: THREE.BufferGeometry[] = [];
    this.part(trim, new THREE.BoxGeometry(1.14, 0.08, 0.84).toNonIndexed(), CX + 2.4, 1.52, CZ - 1.8);
    this.part(trim, new THREE.BoxGeometry(0.94, 0.06, 0.74).toNonIndexed(), CX + 2.4, 2.42, CZ - 1.8);
    this.part(trim, new THREE.CylinderGeometry(0.42, 0.42, 0.1, 12).toNonIndexed(), CX + 2.4, 2.95, CZ - 1.8);
    this.part(trim, new THREE.CylinderGeometry(0.34, 0.28, 0.14, 10).toNonIndexed(), CX - 0.4, 0.07, CZ + 0.6);
    this.part(trim, new THREE.CylinderGeometry(0.3, 0.3, 0.03, 10).toNonIndexed(), CX - 0.4, 0.15, CZ + 0.6);
    const tGeo = mergeGeometries(trim, false);
    trim.forEach((g) => g.dispose());
    if (tGeo) {
      this.trimMesh = new THREE.Mesh(tGeo, this.glowMat);
      this.trimMesh.castShadow = false; this.trimMesh.receiveShadow = true;
      this.trimMesh.matrixAutoUpdate = false; this.trimMesh.updateMatrix();
      this.liveGroup.add(this.trimMesh);
    }
    const tin: THREE.BufferGeometry[] = [];
    this.part(tin, new THREE.CylinderGeometry(0.32, 0.26, 0.12, 12).toNonIndexed(), CX - 0.4, 0.06, CZ + 0.6);
    this.part(tin, new THREE.CylinderGeometry(0.1, 0.1, 0.04, 8).toNonIndexed(), CX - 0.5, 0.14, CZ + 0.5);
    this.part(tin, new THREE.CylinderGeometry(0.08, 0.08, 0.04, 8).toNonIndexed(), CX - 0.3, 0.14, CZ + 0.7);
    const tinGeo = mergeGeometries(tin, false);
    tin.forEach((g) => g.dispose());
    if (tinGeo) {
      this.tinMesh = new THREE.Mesh(tinGeo, mats.std({ color: 0xb08d3e, roughness: 0.35, metalness: 0.8 }));
      this.tinMesh.castShadow = false; this.tinMesh.receiveShadow = true;
      this.tinMesh.matrixAutoUpdate = false; this.tinMesh.updateMatrix();
      this.liveGroup.add(this.tinMesh);
    }
  }

  private makeMusicians() {
    const offs: Array<[number, number]> = [[-1.3, -1.6], [-1.3, 1.6], [0.4, -2.1], [0.4, 2.1]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook(i % 2 ? 'casual' : 'worker', i % 2 === 1, () => 0.3 + i * 0.13));
      const x = CX + offs[i][0], z = CZ + offs[i][1];
      m.object.position.set(x, 0, z);
      m.object.rotation.y = Math.atan2(CX + 1.2 - x, CZ - z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.spots.push([x, z, m.object.rotation.y]);
      this.liveGroup.add(m.object);
      this.musicians.push(m);
    }
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.elapsed = 0;
    this.hits = 0;
    this.accent = false;
    this.acc = 0;
    this.liveGroup.visible = true;
    this.crowdBatch.visible = true;
    for (const m of this.musicians) m.play('dance', 0.1);
    this.game.hud.toast('BRASS SET', 'Join on the accent - the ring lights gold');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-brass-busker', text: 'Join the brass band on the accent' });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.crowdBatch.visible = false;
    this.glowMat.emissiveIntensity = 0.4;
    this.ring.setColor(0xffb02e);
    for (const m of this.musicians) if (m.current !== 'idle') m.play('idle', 0.15);
    this.setHud('');
    this.nextSet = this.game.time + AUTO_EVERY;
  }

  busy() { return this.live; }

  private join() {
    if (!this.live || this.disposed) return;
    if (!this.accent) {
      this.timeLeft -= 10;
      this.game.hud.toast('OFF ACCENT', 'Wait for the gold ring - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) { this.finish(false); return; }
      return;
    }
    this.hits++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'brass accent' });
    this.game.hud.toast('ON THE ACCENT', `+${PAY.petty} dollars - ${this.hits}/${GOAL}`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.35, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.hits >= GOAL) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.live) return;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'brass set banked' });
      this.game.hud.toast('SET BANKED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-brass-busker' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.hud.toast('SET OVER', `${this.hits}/${GOAL} accents`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-brass-busker' });
    }
    this.stop();
  }

  private checkAccent() {
    const phase = this.elapsed % CYCLE;
    const now = phase < ACCENT_WIN;
    if (now === this.accent) return;
    this.accent = now;
    this.ring.setColor(now ? 0xffe27a : 0xffb02e);
    this.glowMat.emissiveIntensity = now ? 2.2 : 0.4;
    if (now) (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.25, position: new THREE.Vector3(CX, 1, CZ) });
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
    if (!this.live && this.game.time >= this.nextSet) this.start();
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true;
    if (!this.live) { this.setHud(''); return; }
    this.timeLeft -= d;
    this.elapsed += d;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.game.frameBlips.push(this.blip);
    this.acc += d;
    if (this.acc >= 1) { this.acc -= 1; this.checkAccent(); }
    this.bobT += d;
    const bob = Math.sin(this.bobT * 6) * 0.08;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.4;
      _m.makeTranslation(CX + Math.sin(a) * 3.4, 1.35 + (i % 2 ? bob : -bob), CZ + Math.cos(a) * 3.4);
      this.crowdBatch.setMatrixAt(i, _m);
    }
    this.crowdBatch.instanceMatrix.needsUpdate = true;
    for (const m of this.musicians) m.update(d);
    this.setHud(`BRASS ${this.hits}/${GOAL} - ${Math.ceil(this.timeLeft)}s${this.accent ? ' - ACCENT NOW' : ' - wait for gold'}`);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 20.25) {
      (this.game as any).interact?.offer({
        id: 'neon-brass-busker-join', x: CX, y: 1, z: CZ, r: 4.5, priority: 5, hold: 1,
        label: this.accent ? `Hold to join - +${PAY.petty} dollars` : 'Hold to join - wait for the accent',
        act: () => this.join(),
      });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, hits: this.hits, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), accent: this.accent };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.ring.remove();
    this.crowdBatch.dispose();
    this.speakerMesh?.geometry.dispose();
    this.trimMesh?.geometry.dispose();
    this.tinMesh?.geometry.dispose();
    this.glowMat.dispose();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).neonBrassBusker;
  }
}
