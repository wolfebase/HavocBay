import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = 1053, CZ = -110, GY = 4.8;
const NEAR = 300;
const OPEN_FROM = 15, OPEN_TO = 19;
const RUN_S = 240;
const HOLD_S = 2;
const RING_R = 2; // ring outer radius
const COVER_D = 1.4; // shadow centre within this of ring centre counts as covered
const SHADOW_H = 1.7; // height of the "head point" whose shadow we draw

interface RingSpot { x: number; z: number; done: boolean; }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const RING_COL = 0xffd23f, DONE_COL = 0x3cdc5a, LIVE_COL = 0xff7a2a;

export class SilhouetteCover implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private shadow: InstHandle;
  private rings: InstBatch;
  private spots: RingSpot[] = [
    { x: CX - 11, z: CZ - 9, done: false },
    { x: CX + 11, z: CZ - 9, done: false },
    { x: CX - 11, z: CZ + 9, done: false },
    { x: CX + 11, z: CZ + 9, done: false },
  ];
  private watchers: CharacterModel[] = [];
  private ownGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private running = false;
  private left = 0;
  private banked = 0;
  private faults = 0;
  private coveredIdx = -1; // ring currently covered but not banked
  private wasCovered = false;
  private holdCool = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private shX = CX; private shZ = CZ;

  constructor(private game: Game) {
    (game as any).silhouetteCover = this;
    this.group.name = 'silhouette-cover';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.shadow = inst.add('shadow', { x: CX, y: GY + 0.06, z: CZ, scale: 1.3, color: 0x000000, owner: this.group });
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(RING_R, RING_R, RING_R) });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(this.spots[i].x, GY + 0.05, this.spots[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(RING_COL));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // One merged pad: slab + low kerb blocks, concrete tones, plus a dark painted centre square.
    const parts: THREE.BufferGeometry[] = [];
    const slab = new THREE.BoxGeometry(34, 0.3, 34).toNonIndexed();
    slab.translate(CX, GY - 0.15, CZ);
    parts.push(slab);
    for (let i = 0; i < 4; i++) {
      const k = new THREE.BoxGeometry(34, 0.35, 0.5).toNonIndexed();
      const a = i * Math.PI / 2;
      k.translate(CX + Math.sin(a) * 17, GY + 0.02, CZ + Math.cos(a) * 17);
      k.rotateY(a);
      parts.push(k);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.ownGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8b9096, roughness: 0.95 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const pad = new THREE.BoxGeometry(9, 0.08, 9).toNonIndexed();
    pad.translate(CX, GY + 0.04, CZ);
    this.ownGeos.push(pad);
    const padMesh = new THREE.Mesh(pad, mats.std({ color: 0x5a6168, roughness: 0.9 }));
    padMesh.receiveShadow = true; padMesh.matrixAutoUpdate = false; padMesh.updateMatrix();
    this.group.add(padMesh);

    props.add(this.group, 'stall', { x: CX - 14, y: GY, z: CZ + 8, rotY: Math.PI * 0.28, text: 'SHADOW COVER', color: 0xffb02e });
    props.add(this.group, 'lamp', { x: CX + 13, y: GY, z: CZ - 11, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: CX - 13, y: GY, z: CZ - 12, rotY: 0.6, color: 0x9fd8ff });
    props.add(this.group, 'crates', { x: CX + 15, y: GY, z: CZ + 10, rotY: -0.3, color: 0xc98f3d });
    props.add(this.group, 'barrels', { x: CX - 15, y: GY, z: CZ - 6, rotY: 0.4, color: 0x2f8f5b });
    props.add(this.group, 'cones', { x: CX + 8, y: GY, z: CZ + 14, rotY: 0.2, color: 0xff6a2a });

    const spots: Array<[number, number]> = [[CX - 16, CZ - 12], [CX + 16, CZ - 12], [CX - 16, CZ + 12], [CX + 16, CZ + 12]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], GY, spots[i][1]);
      m.object.rotation.y = Math.atan2(CX - spots[i][0], CZ - spots[i][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.watchers.push(m);
      this.group.add(m.object);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private openNow(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_FROM && h < OPEN_TO;
  }

  private start() {
    if (this.running || this.disposed) return;
    if (!this.openNow()) { this.game.hud.toast('SHADOW COVER', 'Open 15:00 to 19:00'); return; }
    if (!charge(this.game, PAY.petty, 'silhouette cover entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true; this.left = RUN_S; this.banked = 0; this.faults = 0;
    this.coveredIdx = -1; this.wasCovered = false; this.holdCool = 0;
    for (const s of this.spots) s.done = false;
    for (let i = 0; i < 4; i++) this.rings.setColorAt(i, _c.setHex(RING_COL));
    this.game.bus.emit('mission', { kind: 'start', id: 'silhouette-cover', text: 'Cover the rings with your shadow' });
    this.game.hud.toast('SHADOW COVER', `Your shadow is the shield - ${RUN_S / 60} minutes`);
  }

  private stop(ok: boolean, reason = '') {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'silhouette-cover' });
    if (ok) this.game.hud.toast('SHADOW COVER CLEAR', reason);
    else if (reason) this.game.hud.toast('SHADOW COVER OVER', reason);
  }

  /** Banks the currently covered ring; called by the hold offer after HOLD_S. */
  private bank() {
    if (!this.running || this.coveredIdx < 0 || this.holdCool > 0) return;
    const s = this.spots[this.coveredIdx];
    if (s.done) return;
    const dx = this.shX - s.x, dz = this.shZ - s.z;
    if (dx * dx + dz * dz > COVER_D * COVER_D) return; // shadow slipped off while holding
    s.done = true; this.banked++; this.coveredIdx = -1; this.wasCovered = false;
    this.holdCool = 0.6;
    this.rings.setColorAt(this.spots.indexOf(s), _c.setHex(DONE_COL));
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'shadow held on ring' });
    this.game.hud.toast(`RING ${this.banked}/4 HELD`, `+${PAY.petty} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.banked >= 4) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'all four rings covered' });
      if (this.faults === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'perfect shadow run' });
        this.stop(true, `All 4 rings, no empty shadow - +${PAY.job + PAY.score} dollars`);
      } else {
        this.stop(true, `All 4 rings - +${PAY.job} dollars (${this.faults} empty shadow${this.faults === 1 ? '' : 's'})`);
      }
    }
  }

  /** Ideal player spot: standing here puts the shadow on the given ring. */
  private idealSpot(s: RingSpot, out: { x: number; z: number }) {
    const sd = this.game.gfx.sunDir;
    const y = Math.max(0.25, sd.y);
    let ox = -sd.x * (SHADOW_H / y), oz = -sd.z * (SHADOW_H / y);
    const len = Math.hypot(ox, oz);
    if (len > 16) { ox *= 16 / len; oz *= 16 / len; }
    out.x = s.x - ox; out.z = s.z - oz;
  }

  private _ideal = { x: 0, z: 0 };

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    // Player's shadow: cast from a head-height point opposite the sun.
    const p = this.game.player.position;
    const sd = this.game.gfx.sunDir;
    const y = Math.max(0.25, sd.y);
    let ox = -sd.x * (SHADOW_H / y), oz = -sd.z * (SHADOW_H / y);
    const len = Math.hypot(ox, oz);
    if (len > 16) { ox *= 16 / len; oz *= 16 / len; }
    this.shX = p.x + ox; this.shZ = p.z + oz;
    const inLot = Math.abs(this.shX - CX) < 20 && Math.abs(this.shZ - CZ) < 20;
    this.shadow.set(this.shX, GY + 0.06, this.shZ, 1.3);
    this.shadow.setVisible(inLot && this.game.gfx.sunDir.y > 0.05);

    // Watchers face the lot centre, idle.
    const camDist2 = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ);
    if (camDist2 < 120 * 120) for (const w of this.watchers) w.update(d);

    if (this.holdCool > 0) this.holdCool -= d;

    if (!this.running) {
      if (this.openNow() && !this.game.player.vehicle && !this.game.dead &&
          (p.x - (CX - 14)) ** 2 + (p.z - (CZ + 8)) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'silhouette-cover-start', x: CX - 14, y: GY + 1, z: CZ + 8, r: 5, priority: 4,
          label: `Shadow Cover - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      } else if (this.openNow()) {
        this.setHud('');
      } else {
        this.setHud('');
      }
      this.game.frameBlips.push(this.blip);
      return;
    }

    // Running.
    this.left -= d;
    if (this.left <= 0) { this.stop(false, `Time up - ${this.banked}/4 rings`); return; }
    if (this.game.dead || this.game.player.vehicle) { this.stop(false, 'Run ended'); return; }

    // Which ring (if any) is covered right now?
    let covered = -1, nearest = -1, nearestD = Infinity;
    for (let i = 0; i < 4; i++) {
      const s = this.spots[i];
      const dd = (this.shX - s.x) ** 2 + (this.shZ - s.z) ** 2;
      if (!s.done && dd < nearestD) { nearestD = dd; nearest = i; }
      if (!s.done && dd <= COVER_D * COVER_D) covered = i;
    }
    if (covered >= 0) {
      if (this.coveredIdx < 0) this.rings.setColorAt(covered, _c.setHex(LIVE_COL));
      this.coveredIdx = covered; this.wasCovered = true;
    } else if (this.wasCovered && this.coveredIdx >= 0) {
      // Stepped off a covered ring without banking it: an empty shadow.
      this.faults++;
      const took = takeUpTo(this.game, PAY.petty, 'empty shadow');
      this.game.hud.toast('EMPTY SHADOW', took > 0 ? `-${took} dollars` : 'Shadow left the ring');
      this.rings.setColorAt(this.coveredIdx, _c.setHex(RING_COL));
      this.coveredIdx = -1; this.wasCovered = false;
    } else {
      this.coveredIdx = -1;
    }

    // Hold offer at the player: holding the prompt keeps the shadow on the ring.
    if (covered >= 0 && this.holdCool <= 0) {
      (this.game as any).interact?.offer({
        id: 'silhouette-cover-hold', x: p.x, y: p.y + 1, z: p.z, r: 3.5, priority: 6, hold: HOLD_S,
        label: `Hold shadow on ring ${covered + 1} - +${PAY.petty} dollars`,
        act: () => this.bank(),
      });
    }

    // HUD: distance to the ideal spot for the nearest undone ring.
    if (covered >= 0) {
      this.setHud(`RING ${covered + 1} COVERED - ${keyHint('E', true)} to hold (${this.banked}/4, ${Math.ceil(this.left)}s)`);
    } else if (nearest >= 0) {
      this.idealSpot(this.spots[nearest], this._ideal);
      const dist = Math.round(Math.hypot(this._ideal.x - p.x, this._ideal.z - p.z));
      this.setHud(`RING ${nearest + 1}: walk ${dist} m to the shadow spot (${this.banked}/4, ${Math.ceil(this.left)}s)`);
    } else {
      this.setHud('');
    }
    this.game.frameBlips.push(this.blip);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      open: this.openNow(),
      banked: this.banked,
      faults: this.faults,
      covered: this.coveredIdx,
      left: Math.max(0, Math.ceil(this.left)),
      shadowX: Math.round(this.shX), shadowZ: Math.round(this.shZ),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.shadow.remove();
    this.rings.dispose();
    this.hud?.remove();
    delete (this.game as any).silhouetteCover;
  }
}
