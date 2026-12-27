import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 284, CZ = -68;   // till; whole shop moved +24 m east off the x = 246 road (crates now 27 m off it, z -68 is 14 m off the z = -82 road)
const NEAR = 300;
const RUN_S = 180;
const TURN_S = 8;
const VIEW = 13, HALF = 0.55;
const TILL = { x: 284, z: -68 };
const STALL = { x: 278, z: -68 };
const CRATES: { x: number; z: number; rot: number }[] = [
  { x: 288, z: -71, rot: 0.2 }, { x: 290, z: -65, rot: -0.15 }, { x: 292, z: -70.5, rot: 0.3 },
  { x: 294, z: -65.5, rot: -0.25 }, { x: 296, z: -68, rot: 0.1 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

export class GhostShopkeeper implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: TILL.x, z: TILL.z, color: '#b46bff', size: 9 };
  private crates!: InstBatch;
  private ring!: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private keeper: CharacterModel | null = null;
  private keeperYaw = -Math.PI / 2;
  private coneMat: THREE.MeshBasicMaterial;
  private cone: THREE.Mesh;
  private running = false;
  private timeLeft = 0;
  private looted: boolean[] = [false, false, false, false, false];
  private lootedCount = 0;
  private turnT = 0;
  private gazeAcc = 0;
  private catchCd = 0;
  private lastRingIdx = -1;

  constructor(private game: Game) {
    (game as any).ghostShopkeeper = this;
    this.group.name = 'ghost-shopkeeper';
    this.game.gfx.scene.add(this.group);
    this.coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
    this.cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), this.coneMat);
    this.cone.position.set(TILL.x, 0.08, TILL.z);
    this.cone.renderOrder = 2;
    this.group.add(this.cone);
    this.myGeos.push(this.cone.geometry as THREE.BufferGeometry);
    this.build();
    this.makeKeeper();
    this.refreshCrates();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private merged(parts: { w: number; h: number; d: number; x: number; y: number; z: number }[], mat: THREE.Material): void {
    const geos: THREE.BufferGeometry[] = [];
    for (const p of parts) {
      const g = new THREE.BoxGeometry(p.w, p.h, p.d).toNonIndexed();
      g.translate(p.x, p.y, p.z);
      geos.push(g);
    }
    const geo = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private build(): void {
    this.merged([
      { w: 20, h: 0.08, d: 12, x: 291, y: 0.04, z: -68 },
      { w: 0.4, h: 3.2, d: 14, x: 298, y: 1.6, z: -68 },
      { w: 14, h: 3.2, d: 0.4, x: 291, y: 1.6, z: -62.2 },
      { w: 14, h: 3.2, d: 0.4, x: 291, y: 1.6, z: -73.8 },
      { w: 14, h: 0.3, d: 14, x: 291, y: 3.3, z: -68 },
    ], mats.std({ color: 0x6b6259, roughness: 0.9 }));
    this.merged([
      { w: 1.2, h: 1.05, d: 4, x: 282.2, y: 0.53, z: -68 },
      { w: 1.4, h: 0.12, d: 4.2, x: 282.2, y: 1.1, z: -68 },
      { w: 0.6, h: 2.2, d: 4, x: 297, y: 1.1, z: -71.5 },
      { w: 0.6, h: 2.2, d: 4, x: 297, y: 1.1, z: -64.5 },
      { w: 0.7, h: 0.12, d: 4.2, x: 297, y: 2.25, z: -71.5 },
      { w: 0.7, h: 0.12, d: 4.2, x: 297, y: 2.25, z: -64.5 },
      { w: 4.5, h: 0.15, d: 3, x: 278, y: 3, z: -68 },
      { w: 0.15, h: 3, d: 0.15, x: 276, y: 1.5, z: -69.2 },
      { w: 0.15, h: 3, d: 0.15, x: 276, y: 1.5, z: -66.8 },
      { w: 0.15, h: 3, d: 0.15, x: 280, y: 1.5, z: -69.2 },
      { w: 0.15, h: 3, d: 0.15, x: 280, y: 1.5, z: -66.8 },
    ], mats.std({ color: 0x8a5a3a, roughness: 0.8 }));
    this.crates = inst.batch(prop('crateUnit'), CRATES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1.15, 1.15) });
    this.ring = inst.add('ring', { x: TILL.x, y: 0.06, z: TILL.z, scale: 1.6, color: 0xb46bff, owner: this.group, visible: false });
    props.add(this.group, 'stall', { x: STALL.x, z: STALL.z, rotY: -Math.PI / 2, text: 'GHOST TILL', color: 0xb46bff });
    props.add(this.group, 'lamp', { x: 276, z: -74 });
    props.add(this.group, 'lamp', { x: 276, z: -62 });
    props.add(this.group, 'neon', { x: 286, y: 4.2, z: -68, rotY: -Math.PI / 2, text: 'GHOST', color: 0xb46bff });
    props.add(this.group, 'crates', { x: 273, z: -73, rotY: 0.3, color: 0xb46bff });
    props.add(this.group, 'barrels', { x: 273, z: -63, rotY: -0.2 });
    props.add(this.group, 'bench', { x: 279, z: -73.5, rotY: -0.1 });
  }

  private makeKeeper(): void {
    // Local keeper ped: game.pedestrians may not be present on phone tiers, so never depend on it.
    void (this.game as any).pedestrians?.peds;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.42));
    m.object.position.set(TILL.x, 0, TILL.z);
    m.object.rotation.y = this.keeperYaw;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.keeper = m;
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 23; }
  busy(): boolean { return this.running; }
  start(): void { this.startRun(); }
  stop(pass: boolean): void {
    if (!this.running) return;
    this.running = false;
    this.turnT = 0;
    this.resetCrates();
    this.setHud('');
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'ghost-shopkeeper' });
  }
  cancel(): void { this.stop(false); }

  private resetCrates(): void {
    for (let i = 0; i < CRATES.length; i++) this.looted[i] = false;
    this.lootedCount = 0;
    this.lastRingIdx = -1;
    this.refreshCrates();
  }

  private refreshCrates(): void {
    for (let i = 0; i < CRATES.length; i++) {
      _e.set(0, CRATES[i].rot, 0);
      _q.setFromEuler(_e);
      _v.set(CRATES[i].x, 0.58, CRATES[i].z);
      _m.compose(_v, _q, _s);
      this.crates.setMatrixAt(i, _m);
      this.crates.setColorAt(i, _c.setHex(this.looted[i] ? 0x55555a : 0xc9a24b));
    }
  }

  private refreshRing(): void {
    const idx = this.running ? this.looted.findIndex((l) => !l) : -1;
    if (idx === this.lastRingIdx) return;
    this.lastRingIdx = idx;
    if (idx < 0) { this.ring.setVisible(false); return; }
    this.ring.set(CRATES[idx].x, 0.06, CRATES[idx].z, 1.6);
    this.ring.setColor(this.turnT > 0 ? 0x3cdc5a : 0xb46bff);
    this.ring.setVisible(true);
  }

  private startRun(): void {
    if (this.running || !this.openNow()) return;
    this.running = true;
    this.timeLeft = RUN_S;
    this.turnT = 0;
    this.catchCd = 0;
    this.resetCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-shopkeeper', text: 'Loot 5 crates unseen - pay the till to turn the keeper' });
    this.game.hud.toast('GHOST SHOPKEEPER', `Loot 5 crates in ${RUN_S / 60} minutes - pay ${PAY.petty} dollars at the till to turn him for ${TURN_S} seconds`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private payTill(): void {
    if (!this.running || this.turnT > 0) return;
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed at the till`); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'ghost till distraction' });
    this.turnT = TURN_S;
    this.refreshRing();
    this.game.hud.toast('TILL PAID', `Keeper turned for ${TURN_S} seconds - grab the back-room crates`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private inCone(): boolean {
    const p = this.game.player.position;
    const dx = p.x - TILL.x, dz = p.z - TILL.z;
    if (dx * dx + dz * dz > VIEW * VIEW) return false;
    const off = Math.atan2(dx, dz) - this.keeperYaw;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
  }

  private caught(): void {
    if (!this.running || this.catchCd > 0) return;
    this.catchCd = 2.5;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ }
    this.game.hud.toast('CAUGHT FACING THE KEEPER!', '-10 seconds, +15 heat');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.5 });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'ghost-shopkeeper', text: 'Keeper saw you' });
    if (this.timeLeft <= 0) this.stop(false);
  }

  private loot(i: number): void {
    if (!this.running || this.looted[i]) return;
    if (this.turnT <= 0 && this.inCone()) { this.caught(); return; }
    this.looted[i] = true;
    this.lootedCount++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'ghost shop crate' });
    this.game.hud.toast(`CRATE ${this.lootedCount}/5`, `+${PAY.job} dollars - unseen`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    this.refreshCrates();
    this.refreshRing();
    if (this.lootedCount >= CRATES.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ghost shopkeeper gig' });
      this.game.hud.toast('ALL FIVE UNSEEN', `Gig bonus +${PAY.gig} dollars`);
      this.stop(true);
    }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }

    const open = this.openNow();
    if (this.keeper) {
      this.keeper.object.visible = open || this.running;
      if (this.keeper.object.visible) this.keeper.update(d);
    }
    if (this.turnT > 0) this.turnT -= d;
    if (this.catchCd > 0) this.catchCd -= d;

    const targetYaw = this.turnT > 0 ? Math.PI / 2 : -Math.PI / 2 + Math.sin(this.game.time * 0.6) * 0.25;
    let diff = targetYaw - this.keeperYaw;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    this.keeperYaw += diff * Math.min(1, d * 6);
    if (this.keeper) this.keeper.object.rotation.y = this.keeperYaw;
    this.cone.position.set(TILL.x, 0.08, TILL.z);
    this.cone.rotation.y = this.keeperYaw;
    this.coneMat.color.setHex(this.turnT > 0 ? 0x3cdc5a : 0xff5544);

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.stop(false); return; }
      this.gazeAcc += d;
      if (this.gazeAcc >= 0.2) {
        this.gazeAcc = 0;
        if (this.turnT <= 0 && !this.game.player.vehicle && !this.game.dead && this.inCone()) this.caught();
      }
      const next = this.looted.findIndex((l) => !l);
      if (next >= 0) { this.blip.x = CRATES[next].x; this.blip.z = CRATES[next].z; }
      this.blip.color = this.turnT > 0 ? '#3cdc5a' : '#b46bff';
      this.game.frameBlips.push(this.blip);
      this.setHud(`GHOST ${this.lootedCount}/5 - ${Math.ceil(this.timeLeft)}s - ${this.turnT > 0 ? `KEEPER TURNED ${Math.ceil(this.turnT)}s` : 'KEEPER WATCHING THE TILL'}`);
      this.refreshRing();
    } else {
      if (open) { this.blip.x = TILL.x; this.blip.z = TILL.z; this.blip.color = '#b46bff'; this.game.frameBlips.push(this.blip); }
      this.setHud('');
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!onFoot) return;
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    if (!this.running && open && (p.x - STALL.x) ** 2 + (p.z - STALL.z) ** 2 < 16) {
      interact.offer({ id: 'ghost-shopkeeper-start', x: STALL.x, y: 1, z: STALL.z, r: 4, priority: 3, label: `Ghost shop - loot 5 crates (${PAY.job} dollars each, gig +${PAY.gig})`, act: () => this.startRun() });
    }
    if (this.running && this.turnT <= 0 && (p.x - TILL.x) ** 2 + (p.z - TILL.z) ** 2 < 16) {
      interact.offer({ id: 'ghost-shopkeeper-pay', x: TILL.x, y: 1, z: TILL.z, r: 4, priority: 4, label: `Pay the till - ${PAY.petty} dollars turns the keeper ${TURN_S}s`, act: () => this.payTill() });
    }
    if (this.running) {
      for (let i = 0; i < CRATES.length; i++) {
        if (this.looted[i]) continue;
        if ((p.x - CRATES[i].x) ** 2 + (p.z - CRATES[i].z) ** 2 < 5.3) {
          const idx = i;
          interact.offer({ id: `ghost-shopkeeper-loot-${idx}`, x: CRATES[idx].x, y: 1, z: CRATES[idx].z, r: 2.3, priority: 5, label: this.turnT > 0 ? `Loot crate ${idx + 1} - unseen (+${PAY.job})` : `Loot crate ${idx + 1} - he is watching the till`, act: () => this.loot(idx) });
        }
      }
    }
  }

  debug(): Record<string, unknown> {
    return { active: this.running, visible: this.group.visible, open: this.openNow(), looted: this.lootedCount, timeLeft: Math.ceil(this.timeLeft), turned: this.turnT > 0, keeperYaw: this.keeperYaw };
  }

  dispose(): void {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.coneMat.dispose();
    this.crates.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).ghostShopkeeper;
  }
}
