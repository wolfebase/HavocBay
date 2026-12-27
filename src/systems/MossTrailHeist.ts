// Moss Trail Heist: a map written on the trees. Moss grows on the shaded side, so each
// fork turns only where the moss flips; guess wrong and you are sent back to the start.
// Forest plot (-1480, -2170), open 19:00-23:00. Entry PAY.petty, cache PAY.heist (PAY.score unseen).
// clearing: 46
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = -1480, CZ = -2170, GY = 48.9, NEAR = 300;
const OPEN = 19, CLOSE = 23, DURATION = 240;
const FORKS = 4, FORK_DZ = 12, SIDE = 6.5; // forks at CZ-12, -24, -36, -48; cache CZ-60
const _m = new THREE.Matrix4();
const _eye = new THREE.Vector3(), _you = new THREE.Vector3();

function merged(parts: THREE.BufferGeometry[], mat: THREE.Material, y = GY): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

export class MossTrailHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = GY;
  private moss: InstBatch;
  private mossDirty = true;
  private seq: number[] = [1, -1, 1, -1]; // +1 = moss on east (right), -1 = west (left)
  private stage = -1; // -1 idle, 0..3 at fork, 4 at cache
  private active = false;
  private left = 0;
  private spotted = false;
  private forkAcc = 0;
  private look!: CharacterModel;
  private lookX = CX + 15;
  private lookZ = CZ - 12;
  private lookYaw = Math.PI;
  private lookT = 0;
  private cacheLid!: THREE.Mesh;
  private cacheMat!: THREE.MeshStandardMaterial;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#3cdc5a', size: 8 };
  private cacheRing: { remove(): void } | null = null;

  constructor(private game: Game) {
    (game as any).mossTrailHeist = this;
    try { const h = game.city.heightAt(CX, CZ); if (Number.isFinite(h)) this.gy = h; } catch { /* flat fallback */ }
    this.group.name = 'moss-trail-heist';
    game.gfx.scene.add(this.group);
    this.build();
    this.moss = inst.batch('sphere', FORKS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55) });
    this.cacheRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ - 60, scale: 2.2, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ffc0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.look = new CharacterModel(MODELS['man']);
    this.look.applyLook(randomLook('worker', false, () => 0.31));
    this.look.whenReady.then(() => this.look.play('idle', 0)).catch(() => {});
    this.look.object.position.set(this.lookX, this.gy, this.lookZ);
    this.group.add(this.look.object);
  }

  private build() {
    const g = this.gy;
    props.add(this.group, 'stall', { x: CX, z: CZ + 6, rotY: Math.PI, text: 'MOSS TRAIL', color: 0x3cdc5a });
    props.add(this.group, 'lamp', { x: CX - 4, z: CZ + 8 });
    props.add(this.group, 'floodlight', { x: CX + 4, z: CZ + 8, rotY: Math.PI });
    props.add(this.group, 'neon', { x: CX, y: g + 4.2, z: CZ + 1, text: 'MOSS TRAIL', color: 0x3cdc5a });
    props.add(this.group, 'crates', { x: CX + 5, z: CZ + 4, rotY: -0.3 });
    props.add(this.group, 'barrels', { x: CX - 6, z: CZ + 3, rotY: 0.4 });
    // Dirt trail: spine plus both branches at every fork (merged, one draw call).
    const path: THREE.BufferGeometry[] = [];
    const seg = (x1: number, z1: number, x2: number, z2: number) => {
      const len = Math.hypot(x2 - x1, z2 - z1), a = new THREE.BoxGeometry(2.2, 0.08, len).toNonIndexed();
      a.rotateY(Math.atan2(x2 - x1, z2 - z1));
      a.translate((x1 + x2) / 2, g + 0.04, (z1 + z2) / 2);
      path.push(a);
    };
    seg(CX, CZ + 5, CX, CZ - 60);
    for (let i = 0; i < FORKS; i++) {
      const fz = CZ - 12 - i * FORK_DZ;
      seg(CX, fz, CX - SIDE, fz - 4); seg(CX, fz, CX + SIDE, fz - 4);
    }
    const trail = merged(path, mats.std({ color: 0x6b5233, roughness: 1 }));
    if (trail) this.group.add(trail);
    // Forest dressing: merged trunks and canopies flanking the trail.
    const trunks: THREE.BufferGeometry[] = [], tops: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 14; i++) {
      const side = i % 2 === 0 ? -1 : 1, x = CX + side * (11 + (i % 3) * 3), z = CZ + 4 - i * 4.4;
      const t = new THREE.CylinderGeometry(0.28, 0.42, 4.2, 6).toNonIndexed(); t.translate(x, g + 2.1, z); trunks.push(t);
      const c = new THREE.ConeGeometry(2.4, 5.2, 8).toNonIndexed(); c.translate(x, g + 6.6, z); tops.push(c);
      const c2 = new THREE.ConeGeometry(1.7, 3.6, 8).toNonIndexed(); c2.translate(x, g + 8.6, z); tops.push(c2);
    }
    const tm = merged(trunks, mats.look('wood'));
    if (tm) this.group.add(tm);
    const cm = merged(tops, mats.std({ color: 0x2c5e2e, roughness: 1 }));
    if (cm) this.group.add(cm);
    // Fork marker trees (the moss tells the truth about these).
    for (let i = 0; i < FORKS; i++) {
      const fz = CZ - 12 - i * FORK_DZ;
      const t = new THREE.CylinderGeometry(0.35, 0.5, 4.6, 7).toNonIndexed(); t.translate(CX, g + 2.3, fz); trunks.push(t);
      const c = new THREE.ConeGeometry(2.6, 5.6, 8).toNonIndexed(); c.translate(CX, g + 7.2, fz); tops.push(c);
    }
    const tm2 = merged(trunks, mats.look('wood')); if (tm2) this.group.add(tm2);
    const cm2 = merged(tops, mats.std({ color: 0x2c5e2e, roughness: 1 })); if (cm2) this.group.add(cm2);
    // Cache chest at the end of the trail.
    this.cacheMat = mats.unique({ color: 0x7a4a22, roughness: 0.6, metalness: 0.4, emissive: 0x3cdc5a, emissiveIntensity: 0.15 });
    const chest = new THREE.Group(); chest.position.set(CX, g, CZ - 60); chest.rotation.y = 0.3;
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.9, 1.1), mats.std({ color: 0x5a3416, roughness: 0.7 }));
    base.position.y = 0.45; chest.add(base);
    this.cacheLid = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.35, 1.2), this.cacheMat);
    this.cacheLid.position.y = 1.05; chest.add(this.cacheLid);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.12, 1.24), mats.basic({ color: 0xffd23f }));
    trim.position.y = 0.9; chest.add(trim);
    this.group.add(chest);
    this.myGeos.push(base.geometry, this.cacheLid.geometry, trim.geometry);
  }

  private myGeos: THREE.BufferGeometry[] = [];

  private newSequence() {
    for (let i = 0; i < FORKS; i++) this.seq[i] = Math.random() < 0.5 ? 1 : -1;
    this.mossDirty = true;
  }

  private syncMoss() {
    if (!this.mossDirty) return;
    this.mossDirty = false;
    for (let i = 0; i < FORKS; i++) {
      const fz = CZ - 12 - i * FORK_DZ;
      _m.makeTranslation(CX + this.seq[i] * 1.1, this.gy + 1.1, fz + 0.4);
      this.moss.setMatrixAt(i, _m);
      this.moss.setColorAt(i, this.seq[i] > 0 ? new THREE.Color(0x54ff6e) : new THREE.Color(0x2fae4e));
    }
    this.moss.visible = true;
  }

  private start() {
    if (!this.open() || this.active) return;
    if (!charge(this.game, PAY.petty, 'moss trail entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.active = true; this.stage = 0; this.left = DURATION; this.spotted = false;
    this.newSequence();
    this.game.bus.emit('mission', { kind: 'start', id: 'moss-trail-heist', text: 'Follow the moss to the cache' });
    this.game.hud.toast('MOSS TRAIL', 'Read the green side at each fork');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private end(ok: boolean) {
    const was = this.active;
    this.active = false; this.stage = -1;
    this.cacheLid.rotation.x = 0;
    if (was && ok) {
      const amount = PAY.heist + (this.spotted ? 0 : PAY.score);
      this.game.bus.emit('cash', { amount, reason: this.spotted ? 'moss trail heist' : 'moss trail unseen' });
      this.game.hud.toast(this.spotted ? 'CACHE OPENED' : 'UNSEEN!', `+${amount} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'moss-trail-heist' });
    } else if (was) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'moss-trail-heist' });
    }
    this.setHud('');
  }

  private wrongFork(i: number) {
    const took = takeUpTo(this.game, PAY.petty, 'wrong moss fork');
    this.game.hud.toast('WRONG FORK', took > 0 ? `-${took} dollars - back to the start` : 'Back to the start');
    this.game.player.position.set(CX, this.gy, CZ + 4);
    this.stage = 0;
    void i;
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.syncMoss();
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (onFoot && !this.active && this.open() && (p.x - CX) ** 2 + (p.z - (CZ + 6)) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'moss-trail-entry', x: CX, y: 1, z: CZ + 6, r: 4, priority: 4,
        label: `Read the moss trail - ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    // Lookout patrols the east side and watches the trail.
    this.lookT += dt;
    const lz = CZ - 12 - (Math.sin(this.lookT * 0.35) * 14);
    this.lookYaw = Math.sin(this.lookT * 0.35) > 0 ? Math.PI * 0.75 : Math.PI * 1.25;
    this.lookX = CX + 15; this.lookZ = lz;
    this.look.object.position.set(this.lookX, this.gy, this.lookZ);
    this.look.object.rotation.y = this.lookYaw;
    if (near && dx * dx + dz * dz < 120 * 120) this.look.update(dt);
    if (this.active && onFoot && !this.spotted) {
      const ddx = p.x - this.lookX, ddz = p.z - this.lookZ;
      if (ddx * ddx + ddz * ddz < 196) {
        const off = Math.atan2(ddx, ddz) - this.lookYaw;
        if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < 0.6 &&
          los(this.game, _eye.set(this.lookX, this.gy + 1.6, this.lookZ), _you.set(p.x, p.y + 0.6, p.z))) {
          this.spotted = true;
          try { this.game.wanted.addHeat(40); } catch { /* heat optional */ }
          this.game.hud.toast('SPOTTED!', 'The lookout saw you - heat rising');
        }
      }
    }
    if (!this.active) { if (this.lastHud !== '') this.setHud(''); return; }
    this.left -= dt;
    if (this.left <= 0) { this.game.hud.toast('TRAIL COLD', 'The moss went quiet'); this.end(false); return; }
    // 1 Hz fork check: walking into the side point decides the fork.
    this.forkAcc += dt;
    if (this.forkAcc < 1) { this.cachePulse(dt); return; }
    this.forkAcc = 0;
    const stage = this.stage;
    if (stage >= 0 && stage < FORKS) {
      const fz = CZ - 12 - stage * FORK_DZ;
      const want = this.seq[stage];
      const sideD = (p.x - (CX + want * SIDE)) ** 2 + (p.z - (fz - 4)) ** 2;
      const wrongD = (p.x - (CX - want * SIDE)) ** 2 + (p.z - (fz - 4)) ** 2;
      if (sideD < 16) {
        this.stage = stage + 1;
        this.game.hud.toast('RIGHT FORK', stage + 1 < FORKS ? 'Follow the moss on' : 'The cache is ahead');
        return;
      }
      if (wrongD < 16) { this.wrongFork(stage); return; }
      if (p.z < fz - 7 && Math.abs(p.x - CX) < 4) {
        this.wrongFork(stage); // passed the fork without choosing
        return;
      }
      const label = this.seq[stage] > 0 ? 'moss on the east tree' : 'moss on the west tree';
      this.setHud(`Fork ${stage + 1}/4 - ${label} - ${Math.ceil(this.left)}s`);
    } else if (stage === FORKS) {
      if ((p.x - CX) ** 2 + (p.z - (CZ - 60)) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'moss-trail-cache', x: CX, y: 1.2, z: CZ - 60, r: 4, priority: 7, hold: 1.5,
          label: 'Hold to open the cache',
          act: () => { this.cacheLid.rotation.x = -0.9; this.end(true); },
        });
        this.setHud(`Cache - hold to open - ${Math.ceil(this.left)}s`);
      } else {
        this.setHud(`Cache ahead - ${Math.ceil(this.left)}s`);
      }
    }
    this.cachePulse(dt);
  }

  private cachePulse(dt: number) {
    const t = this.game.time;
    this.cacheMat.emissiveIntensity = this.active ? 0.5 + Math.sin(t * 3) * 0.35 : 0.15;
    this.cacheLid.rotation.x = this.active ? Math.sin(t * 2) * 0.08 : 0;
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      stage: this.stage,
      left: Math.max(0, Math.ceil(this.left)),
      spotted: this.spotted,
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    this.moss.dispose();
    this.cacheRing?.remove();
    for (const g of this.myGeos) g.dispose();
    this.cacheMat?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).mossTrailHeist;
  }
}
