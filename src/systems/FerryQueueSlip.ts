import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = -1500, CZ = -1300;
const GY = 4.9;
const DECK = GY - 0.8;                 // pier deck top
const QUEUE_X = CX + 9;
const SLOTS = 6;
const SLOT_DZ = 5.6;
const RUN_LEN = 240;
const BELL_MIN = 7, BELL_MAX = 10;
const WINDOW = 3.4;
const DOCK_X = CX + 21;
const FAR_X = CX + 52;
const STALL_X = CX - 15;

const slotZ = (i: number) => CZ - 14 + i * SLOT_DZ;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class FerryQueueSlip implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = GY;
  private stallY = GY;
  private posts!: InstBatch;
  private gapRing!: InstHandle;
  private playerRing!: InstHandle;
  private ferry = new THREE.Group();
  private bellMesh: THREE.Mesh | null = null;
  private travellers: CharacterModel[] = [];
  private travSlot: number[] = [];
  private travX: number[] = [];
  private travZ: number[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  active = false;
  private runT = 0;
  private boardings = 0;
  private missed = 0;
  private slot = 5;
  private moveAcc = 0;
  private gap = -1;
  private bellIn = BELL_MIN;
  private window = 0;
  private bellSwing = 0;
  private ferryX = DOCK_X;
  private ferryTarget = DOCK_X;
  private ferrySpeed = 6;
  private bellCount = 0;

  constructor(private game: Game) {
    (game as any).ferryQueueSlip = this;
    this.group.name = 'ferry-queue-slip';
    game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    try { const y = game.city.heightAt(STALL_X, CZ); if (Number.isFinite(y)) this.stallY = y; } catch { /* fallback */ }
    this.build();
    this.buildTravellers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'ferry', name: 'FERRY', glyph: 'F', bg: '#14506e',
      rows: () => [
        { t: 'Ferry Queue Slip', s: this.active ? `Boardings ${this.boardings}/4 - ${Math.ceil(this.runT)}s left` : 'Open 08:00-19:00 at the shore stall', c: '#ffd23f' },
        { t: 'Take the gap', s: `${PAY.petty} dollars entry, up to ${PAY.score} dollars`, act: () => this.start() },
      ],
    });
  }

  private build() {
    // pier deck + piles, one merged mesh
    const parts: THREE.BufferGeometry[] = [];
    const deck = new THREE.BoxGeometry(24, 0.5, 34).toNonIndexed(); deck.translate(CX + 11, DECK - 0.25, CZ); parts.push(deck);
    const railL = new THREE.BoxGeometry(24, 0.9, 0.18).toNonIndexed(); railL.translate(CX + 11, DECK + 0.45, CZ - 16.4); parts.push(railL);
    const railR = new THREE.BoxGeometry(24, 0.9, 0.18).toNonIndexed(); railR.translate(CX + 11, DECK + 0.45, CZ + 16.4); parts.push(railR);
    for (let i = 0; i < 5; i++) for (const dz of [-13, 0, 13]) {
      const pile = new THREE.CylinderGeometry(0.35, 0.4, DECK + 1, 8).toNonIndexed();
      pile.translate(CX + 2 + i * 5, (DECK - 1) / 2 + 0.2, CZ + dz); parts.push(pile);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const deckMesh = new THREE.Mesh(geo, mats.look('wood'));
      deckMesh.receiveShadow = true; deckMesh.matrixAutoUpdate = false; deckMesh.updateMatrix();
      this.group.add(deckMesh);
    }
    // queue posts: one inst batch, one per slot, east side of the line
    this.posts = inst.batch('pole', SLOTS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.13, 1.15, 0.13), color: 0x8a8f96 });
    for (let i = 0; i < SLOTS; i++) this.posts.setMatrixAt(i, _m.makeTranslation(QUEUE_X + 1.3, DECK, slotZ(i)));
    this.gapRing = inst.add('ring', { x: QUEUE_X, y: DECK + 0.06, z: slotZ(0), scale: 1.6, color: 0xffd23f, owner: this.group, visible: false });
    this.playerRing = inst.add('ringThin', { x: QUEUE_X, y: DECK + 0.06, z: slotZ(5), scale: 1.4, color: 0x35e0ff, owner: this.group, visible: false });
    this.buildFerry();
    this.buildBell();
    props.add(this.group, 'stall', { x: STALL_X, y: this.stallY, z: CZ, rotY: Math.PI / 2, text: 'FERRY\nQUEUE', color: 0x2f8f9e });
    props.add(this.group, 'lamp', { x: STALL_X - 2.5, y: this.stallY, z: CZ + 3 });
    props.add(this.group, 'floodlight', { x: CX + 2, y: DECK, z: CZ - 16, rotY: Math.PI });
    props.add(this.group, 'crates', { x: STALL_X + 3, y: this.stallY, z: CZ - 4, rotY: 0.4 });
    props.add(this.group, 'bench', { x: STALL_X - 1, y: this.stallY, z: CZ + 6, rotY: Math.PI / 2 });
  }

  private buildFerry() {
    const hullParts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(26, 2.2, 9).toNonIndexed(); hull.translate(0, 1.1, 0); hullParts.push(hull);
    const bow = new THREE.ConeGeometry(4.5, 5, 4).toNonIndexed(); bow.rotateZ(-Math.PI / 2); bow.rotateY(Math.PI / 4); bow.scale(1, 0.55, 1); bow.translate(14.5, 1.1, 0); hullParts.push(bow);
    const deckG = new THREE.BoxGeometry(24, 0.4, 8.4).toNonIndexed(); deckG.translate(0, 2.4, 0); hullParts.push(deckG);
    const hullGeo = mergeGeometries(hullParts, false); hullParts.forEach((g) => g.dispose());
    if (hullGeo) { const h = new THREE.Mesh(hullGeo, mats.std({ color: 0xb8322a, roughness: 0.6 })); h.castShadow = false; this.ferry.add(h); }
    const cabParts: THREE.BufferGeometry[] = [];
    const cab = new THREE.BoxGeometry(9, 2.6, 7.4).toNonIndexed(); cab.translate(-4, 3.7, 0); cabParts.push(cab);
    const wheel = new THREE.BoxGeometry(7, 1.4, 7.8).toNonIndexed(); wheel.translate(-4, 5.7, 0); cabParts.push(wheel);
    const funnel = new THREE.CylinderGeometry(0.7, 0.9, 2.4, 10).toNonIndexed(); funnel.translate(6, 4.6, 0); cabParts.push(funnel);
    const cabGeo = mergeGeometries(cabParts, false); cabParts.forEach((g) => g.dispose());
    if (cabGeo) { const c = new THREE.Mesh(cabGeo, mats.std({ color: 0xe8e4da, roughness: 0.5 })); c.castShadow = false; this.ferry.add(c); }
    const winParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) { const w = new THREE.BoxGeometry(1.1, 1, 0.1).toNonIndexed(); w.translate(-7.5 + i * 1.8, 4.1, 3.75); winParts.push(w); }
    const winGeo = mergeGeometries(winParts, false); winParts.forEach((g) => g.dispose());
    if (winGeo) { const w = new THREE.Mesh(winGeo, mats.basic({ color: 0x9fe8ff })); w.castShadow = false; this.ferry.add(w); }
    this.ferry.position.set(this.ferryX, 2.0, CZ);
    this.group.add(this.ferry);
  }

  private buildBell() {
    const parts: THREE.BufferGeometry[] = [];
    const post = new THREE.BoxGeometry(0.22, 3, 0.22).toNonIndexed(); post.translate(0, 1.5, 0); parts.push(post);
    const arm = new THREE.BoxGeometry(1.4, 0.16, 0.16).toNonIndexed(); arm.translate(0.6, 2.95, 0); parts.push(arm);
    const bell = new THREE.ConeGeometry(0.42, 0.7, 10).toNonIndexed(); bell.translate(1.25, 2.5, 0); parts.push(bell);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.bellMesh = new THREE.Mesh(geo, mats.std({ color: 0xc9972e, roughness: 0.35, metalness: 0.7 }));
      this.bellMesh.position.set(CX + 3, DECK, CZ - 14.5);
      this.bellMesh.castShadow = false;
      this.group.add(this.bellMesh);
    }
  }

  private buildTravellers() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      m.object.position.set(QUEUE_X - 0.7, DECK, slotZ(i * 2 + 1));
      m.object.rotation.y = Math.PI / 2;
      this.group.add(m.object);
      this.travellers.push(m);
      this.travSlot.push(i * 2 + 1);
      this.travX.push(QUEUE_X - 0.7);
      this.travZ.push(slotZ(i * 2 + 1));
    }
  }

  private reshuffle() {
    const free: number[] = [];
    for (let i = 0; i < SLOTS; i++) if (i !== this.gap && i !== this.slot) free.push(i);
    for (let i = free.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; const t = free[i]; free[i] = free[j]; free[j] = t; }
    for (let t = 0; t < this.travellers.length && t < free.length; t++) this.travSlot[t] = free[t];
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.runT = RUN_LEN; this.boardings = 0; this.missed = 0;
    this.slot = 5; this.moveAcc = 0; this.gap = -1; this.window = 0; this.bellIn = 4;
    this.ferryTarget = DOCK_X; this.ferrySpeed = 6; this.bellCount = 0;
    this.reshuffle();
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-queue-slip', text: 'Slip the ferry queue - 4 boardings' });
    this.game.hud.toast('FERRY QUEUE', `A/D walks the queue - slip the gap when the bell rings`);
  }

  stop() { if (!this.active) return; this.active = false; this.window = 0; this.gap = -1; this.setHud(''); this.game.bus.emit('mission', { kind: 'abandon', id: 'ferry-queue-slip' }); }

  private ringBell() {
    this.bellCount++;
    this.gap = (Math.random() * SLOTS) | 0;
    this.window = WINDOW; this.bellSwing = 1;
    this.ferryTarget = DOCK_X; this.ferrySpeed = 14;
    this.reshuffle();
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: new THREE.Vector3(CX + 3, DECK + 2, CZ - 14.5) });
    this.game.hud.toast('FERRY BELL', `Gap at slot ${this.gap + 1} - get there and hold the prompt!`);
    this.gapRing.set(QUEUE_X, DECK + 0.06, slotZ(this.gap), 1.6); this.gapRing.setVisible(true);
  }

  private board() {
    if (!this.active || this.window <= 0 || this.slot !== this.gap) return;
    this.boardings++;
    this.window = 0; this.gap = -1; this.bellIn = BELL_MIN + Math.random() * (BELL_MAX - BELL_MIN);
    this.ferryTarget = FAR_X; this.ferrySpeed = 10;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ferry boarding' });
    this.game.hud.toast('BOARDED', `+${PAY.petty} dollars - ${this.boardings}/4`);
    this.gapRing.setVisible(false);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(QUEUE_X, DECK + 1, slotZ(this.slot)) });
    if (this.boardings >= 4) {
      const clean = this.missed === 0;
      this.game.bus.emit('cash', { amount: clean ? PAY.score : PAY.job, reason: clean ? 'flawless ferry run' : 'ferry queue run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-queue-slip' });
      this.game.hud.toast(clean ? 'FLAWLESS!' : 'QUEUE MASTER', clean ? `+${PAY.score} dollars - no missed bell` : `+${PAY.job} dollars`);
      this.active = false; this.window = 0; this.gap = -1; this.setHud('');
    }
  }

  private missBell() {
    this.missed++; this.window = 0; this.gap = -1;
    this.bellIn = BELL_MIN + Math.random() * (BELL_MAX - BELL_MIN);
    this.ferryTarget = FAR_X; this.ferrySpeed = 10;
    takeUpTo(this.game, PAY.petty, 'missed ferry bell');
    this.game.hud.toast('BELL MISSED', `-${PAY.petty} dollars - queue reshuffled`);
    this.reshuffle();
    this.gapRing.setVisible(false);
  }

  private endRun(fail: boolean) {
    this.active = false; this.window = 0; this.gap = -1; this.setHud('');
    this.game.bus.emit('mission', { kind: fail ? 'fail' : 'abandon', id: 'ferry-queue-slip' });
    if (fail) this.game.hud.toast('OUT OF TIME', `Boarded ${this.boardings}/4`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < 300 * 300;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atStall = onFoot && (p.x - STALL_X) ** 2 + (p.z - CZ) ** 2 < 36;
    const atPier = onFoot && (p.x - QUEUE_X) ** 2 + (p.z - CZ) ** 2 < 144;
    const isOpen = this.open();
    const interact = (this.game as any).interact;

    if (!this.active) {
      this.playerRing.setVisible(false);
      if (atStall && interact?.offer) {
        if (isOpen) interact.offer({ id: 'ferry-queue-start', x: STALL_X, y: this.stallY + 1, z: CZ, r: 5, priority: 4, label: `Join the ferry queue - ${PAY.petty} dollars entry`, act: () => { if (charge(this.game, PAY.petty, 'ferry queue entry')) this.start(); else this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); } });
        else interact.offer({ id: 'ferry-queue-closed', x: STALL_X, y: this.stallY + 1, z: CZ, r: 5, priority: 3, label: 'Ferry queue - opens 08:00', act: () => this.game.hud.toast('FERRY QUEUE', 'Opens 08:00, closes 19:00') });
      }
      this.setHud(atStall && !isOpen ? 'Ferry queue opens 08:00' : '');
      this.ferry.position.set(this.ferryX, 2.0, CZ);
      return;
    }

    this.runT -= d;
    if (this.runT <= 0) { this.endRun(true); return; }

    // A/D (or the phone stick) walks the queue one slot at a time
    const axis = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyA', 'KeyD') : 0;
    if (axis !== 0 && !this.game.player.vehicle) {
      this.moveAcc += axis * d;
      if (this.moveAcc >= 0.3) { this.slot = Math.min(SLOTS - 1, this.slot + 1); this.moveAcc = 0; }
      else if (this.moveAcc <= -0.3) { this.slot = Math.max(0, this.slot - 1); this.moveAcc = 0; }
    }
    this.playerRing.set(QUEUE_X, DECK + 0.06, slotZ(this.slot), 1.4);
    this.playerRing.setVisible(true);
    for (let i = 0; i < SLOTS; i++) {
      _c.setHex(i === this.gap && this.window > 0 ? 0xffd23f : i === this.slot ? 0x35e0ff : 0x8a8f96);
      this.posts.setColorAt(i, _c);
    }

    if (this.window > 0) {
      this.window -= d;
      if (this.window <= 0) this.missBell();
      else if (this.slot === this.gap && atPier && interact?.offer) {
        interact.offer({ id: 'ferry-queue-slip', x: QUEUE_X, y: DECK + 1, z: slotZ(this.gap), r: 11, priority: 8, hold: 0.8, label: `Slip the gap - hold, +${PAY.petty} dollars, ${Math.ceil(this.window)}s`, act: () => this.board() });
      }
    } else {
      this.bellIn -= d;
      if (this.bellIn <= 0) this.ringBell();
    }

    // ferry glides toward its target
    const diff = this.ferryTarget - this.ferryX;
    if (Math.abs(diff) > 0.05) {
      this.ferryX += Math.sign(diff) * Math.min(Math.abs(diff), this.ferrySpeed * d);
      if (Math.abs(this.ferryTarget - this.ferryX) <= 0.1 && this.ferryTarget === FAR_X) { this.ferryTarget = DOCK_X; this.ferrySpeed = 5; }
    }
    this.ferry.position.set(this.ferryX, 2.0, CZ);
    if (this.bellSwing > 0) {
      this.bellSwing = Math.max(0, this.bellSwing - d * 1.4);
      if (this.bellMesh) this.bellMesh.rotation.z = Math.sin(this.game.time * 20) * 0.25 * this.bellSwing;
    } else if (this.bellMesh) this.bellMesh.rotation.z = 0;

    // travellers walk to their reshuffled slots
    for (let i = 0; i < this.travellers.length; i++) {
      const tz = slotZ(this.travSlot[i]);
      if (Math.abs(this.travZ[i] - tz) > 0.05) {
        this.travZ[i] += Math.sign(tz - this.travZ[i]) * Math.min(Math.abs(tz - this.travZ[i]), 3 * d);
        this.travellers[i].object.position.set(QUEUE_X - 0.7, DECK, this.travZ[i]);
        this.travellers[i].object.rotation.y = Math.PI / 2;
        this.travellers[i].locomote(3);
      } else {
        this.travellers[i].object.position.set(QUEUE_X - 0.7, DECK, tz);
        this.travZ[i] = tz;
      }
      this.travellers[i].update(d);
    }

    if (atStall && interact?.offer) interact.offer({ id: 'ferry-queue-quit', x: STALL_X, y: this.stallY + 1, z: CZ, r: 5, priority: 2, label: 'Leave the ferry queue', act: () => this.stop() });
    this.blip.x = QUEUE_X; this.blip.z = slotZ(this.gap >= 0 ? this.gap : this.slot);
    this.game.frameBlips.push(this.blip);
    this.setHud(this.window > 0
      ? (this.slot === this.gap ? `GAP! Hold the prompt - ${Math.ceil(this.window)}s` : `GAP at slot ${this.gap + 1} - you are ${this.slot + 1} - ${Math.ceil(this.window)}s`)
      : `QUEUE ${this.slot + 1}/6 - bell in ${Math.max(1, Math.ceil(this.bellIn))}s - ${this.boardings}/4 boarded`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, boardings: this.boardings, missed: this.missed, slot: this.slot, gap: this.gap, open: this.open(), runT: Math.ceil(this.runT) };
  }

  busy() { return this.active; }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.posts?.dispose();
    this.gapRing?.remove();
    this.playerRing?.remove();
    this.hud?.remove();
    delete (this.game as any).ferryQueueSlip;
  }
}
