import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 1500, CZ = -1494;
const NEAR = 300;
const OPEN = 9, CLOSE = 18;
const CRATES = 8;
const NEED = 6;
const LIST_S = 9, LEVEL_S = 3;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3(1, 1, 1);
const _v = new THREE.Vector3();
const _c = new THREE.Color();

interface Crate { x: number; z: number; speed: number; roll: number; taken: boolean; moved: boolean }

export class EastForestDeliveryWreck implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private crates: InstBatch;
  private crateData: Crate[] = [];
  private lampMat: THREE.MeshStandardMaterial;
  private lampHead: THREE.Mesh;
  private lampGeo: THREE.BoxGeometry;
  private poleGeo: THREE.CylinderGeometry;
  private ped: CharacterModel | null = null;
  private van: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private live = false;
  private phase: 'tip' | 'list' | 'level' = 'tip';
  private phaseT = 0;
  private left = 0;
  private got = 0;
  private nextAuto = 0;
  private checkAcc = 0;
  private listPulse = 0;
  private ring: ReturnType<typeof inst.add> | null = null;

  constructor(private game: Game) {
    (game as any).eastForestDeliveryWreck = this;
    this.group.name = 'east-forest-delivery-wreck';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x222222, emissive: 0xffcc33, emissiveIntensity: 0.4 });
    this.poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 2.6, 6);
    const pole = new THREE.Mesh(this.poleGeo, mats.std({ color: 0x3a3d42, roughness: 0.7, metalness: 0.5 }));
    pole.position.set(CX + 6, this.gy(CX + 6, CZ + 6) + 1.3, CZ + 6);
    pole.castShadow = false;
    this.lampGeo = new THREE.BoxGeometry(0.7, 0.28, 0.4);
    this.lampHead = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampHead.position.set(CX + 6, this.gy(CX + 6, CZ + 6) + 2.7, CZ + 6);
    this.lampHead.rotation.y = -0.6;
    this.group.add(pole, this.lampHead);
    const signY = this.gy(CX - 7, CZ - 6);
    props.add(this.group, 'sign', { x: CX - 7, y: signY, z: CZ - 6, rotY: 0.5, text: 'DELIVERY\nWRECK', color: 0xff7722 });
    props.add(this.group, 'lamp', { x: CX + 8, y: this.gy(CX + 8, CZ - 4), z: CZ - 4, rotY: -0.4, color: 0xffcc33 });
    props.add(this.group, 'floodlight', { x: CX - 8, y: this.gy(CX - 8, CZ + 7), z: CZ + 7, rotY: 0.8, color: 0xfff2cc });
    props.add(this.group, 'cones', { x: CX + 4, y: this.gy(CX + 4, CZ + 9), z: CZ + 9, rotY: 1.2, color: 0xff5522 });
    this.crates = inst.batch('box', CRATES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9), color: 0xb07a3a });
    for (let i = 0; i < CRATES; i++) this.crateData.push({ x: CX - 1 + (i % 4) * 1.1, z: CZ - 1 - Math.floor(i / 4) * 1.1, speed: 0, roll: i * 0.4, taken: false, moved: true });
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.3));
    this.ped.object.position.set(CX + 3.5, this.gy(CX + 3.5, CZ - 4), CZ - 4);
    this.ped.object.rotation.y = 2.4;
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.ring = inst.add('ring', { x: CX, y: this.gy(CX, CZ) + 0.15, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.refreshCrates(true);
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 46.5;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.phase = 'tip';
    this.phaseT = 0;
    this.left = 60 + Math.random() * 30;
    this.got = 0;
    for (const c of this.crateData) { c.taken = false; c.speed = 0; c.moved = true; }
    const v = this.game.spawnVehicle('delivery', new THREE.Vector3(CX - 2, this.gy(CX - 2, CZ - 3) + 1.2, CZ - 3), 0.6, 0xff7722);
    v.input.handbrake = true;
    this.van = v;
    this.game.bus.emit('toast', { big: 'VAN TIPPING', small: 'Crates roll downhill while it lists' });
    this.game.bus.emit('mission', { kind: 'start', id: 'east-forest-delivery-wreck', text: 'Gather the rolled crates' });
    this.refreshCrates(true);
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.clearVan();
    this.setHud('');
  }

  private clearVan() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) this.game.removeVehicle(this.van);
    this.van = null;
  }

  private finish(ok: boolean) {
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'east forest delivery wreck' });
      this.game.hud.toast('CRATES GATHERED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'east-forest-delivery-wreck' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy(CX, CZ) + 1, CZ) });
    } else {
      this.game.hud.toast('WRECK CLEARED', `${this.got}/${NEED} crates - no pay`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'east-forest-delivery-wreck' });
    }
    this.stop();
  }

  private tipVan() {
    const v = this.van;
    if (!v) return;
    _e.set(0.55, 0.6, 0.12);
    _q.setFromEuler(_e);
    try {
      const t = v.body.translation();
      v.body.setTranslation({ x: t.x, y: t.y + 0.35, z: t.z }, true);
      v.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* physics may already be settling */ }
    this.game.bus.emit('toast', { big: 'VAN IS LISTING', small: 'Grab crates fast - the hill is the sorter' });
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, this.gy(CX, CZ) + 1, CZ) });
  }

  private refreshCrates(force: boolean) {
    for (let i = 0; i < CRATES; i++) {
      const c = this.crateData[i];
      if (!c.moved && !force) continue;
      if (c.taken) { _m.makeTranslation(c.x, -50, c.z); }
      else {
        _e.set(c.roll, i * 0.7, 0.1);
        _q.setFromEuler(_e);
        _m.compose(_v.set(c.x, this.gy(c.x, c.z) + 0.45, c.z), _q, _s);
      }
      this.crates.setMatrixAt(i, _m);
      this.crates.setColorAt(i, _c.setHex(i % 3 === 0 ? 0x2f8f5b : i % 3 === 1 ? 0xb07a3a : 0x3a7bd8));
      c.moved = false;
    }
    this.crates.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    this.checkAcc += d;
    const hour = this.game.gfx.timeOfDay;
    if (this.checkAcc >= 1) {
      this.checkAcc = 0;
      if (!this.live && this.game.time - this.nextAuto >= 360 && hour >= OPEN && hour < CLOSE) { this.nextAuto = this.game.time; this.start(); }
      if (this.live && this.van) {
        try { this.van.body.setLinvel({ x: 0, y: this.van.body.linvel().y, z: 0 }, true); this.van.body.setAngvel({ x: 0, y: 0, z: 0 }, true); } catch { /* gone */ }
      }
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.listPulse += d;
    if (this.lampMat.emissiveIntensity !== (this.live && this.phase === 'list' ? 1.6 + Math.sin(this.listPulse * 6) * 0.8 : 0.35)) {
      this.lampMat.emissiveIntensity = this.live && this.phase === 'list' ? 1.6 + Math.sin(this.listPulse * 6) * 0.8 : 0.35;
    }
    if (!this.live) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    this.phaseT += d;
    this.left -= d;
    if (this.left <= 0) { this.finish(this.got >= NEED); return; }
    if (this.phase === 'tip' && this.phaseT >= 1.5) { this.phase = 'list'; this.phaseT = 0; this.tipVan(); }
    else if (this.phase === 'list' && this.phaseT >= LIST_S) { this.phase = 'level'; this.phaseT = 0; }
    else if (this.phase === 'level' && this.phaseT >= LEVEL_S) { this.phase = 'list'; this.phaseT = 0; }
    if (this.phase === 'list') {
      for (const c of this.crateData) {
        if (c.taken) continue;
        c.speed = Math.min(3.2, c.speed + d * 1.4);
        c.z = Math.min(CZ + 18, c.z + c.speed * d);
        c.roll += d * c.speed * 1.5;
        c.moved = true;
      }
    } else if (this.phase === 'level') {
      for (const c of this.crateData) { if (!c.taken && c.speed > 0) { c.speed = Math.max(0, c.speed - d * 3); c.z = Math.min(CZ + 18, c.z + c.speed * d); c.moved = true; } }
    }
    this.refreshCrates(false);
    if (this.ped && dx * dx + dz * dz < 14400) this.ped.update(d);
    const listing = this.phase === 'list';
    this.setHud(listing ? `VAN LISTING - gather crates ${this.got}/${NEED} - ${Math.ceil(this.left)}s` : `Van level - wait for the list ${this.got}/${NEED} - ${Math.ceil(this.left)}s`);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead) {
      let best = -1, bd = 25;
      for (let i = 0; i < CRATES; i++) {
        const c = this.crateData[i];
        if (c.taken) continue;
        const dd = (p.x - c.x) ** 2 + (p.z - c.z) ** 2;
        if (dd < bd) { bd = dd; best = i; }
      }
      if (best >= 0) {
        const c = this.crateData[best];
        const hold = listing ? 1 : 10;
        (this.game as any).interact?.offer({
          id: 'east-forest-delivery-wreck-crate', x: c.x, y: this.gy(c.x, c.z) + 1, z: c.z, r: 5, priority: 5, hold,
          label: listing ? `Gather crate ${this.got + 1}/${NEED}` : `Wait for the list - crate ${this.got + 1}/${NEED}`,
          act: () => {
            if (!this.live || this.crateData[best].taken) return;
            this.crateData[best].taken = true;
            this.crateData[best].moved = true;
            this.got++;
            this.refreshCrates(false);
            (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(c.x, this.gy(c.x, c.z) + 1, c.z) });
            if (this.got >= NEED) this.finish(true);
          },
        });
      }
    }
  }

  debug() { return { active: this.live, visible: this.group.visible, listing: this.phase === 'list', got: this.got, crates: CRATES, left: Math.max(0, Math.ceil(this.left)) }; }

  dispose() {
    this.disposed = true;
    this.clearVan();
    this.crates.dispose();
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    this.lampGeo.dispose();
    this.poleGeo.dispose();
    this.lampMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.lampGeo && m.geometry !== this.poleGeo) { /* prop meshes own shared geoms */ } });
    this.hud?.remove();
    delete (this.game as any).eastForestDeliveryWreck;
  }
}
