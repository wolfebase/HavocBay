import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Sunset Shore east: a kite flyer on the pavement west of street x = 492.
// The fun is: the line is the knot - a knot only frees while the line is taut,
// so you untangle on the taut pull, not on the slack. A slack pull costs 10 s.
const CX = 480, CZ = 380;
const HAND = { x: 479.5, y: 1.35, z: 380 };
const NEED = 6, AUTO_S = 300, NEAR = 300;
const KNOT_SPOTS: readonly [number, number][] = [
  [479.2, 379.4], [479.9, 380.5], [478.9, 380.4], [480.1, 379.3], [479.4, 380.9], [478.8, 379.1],
];
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _m = new THREE.Matrix4();

export class SunsetEastKiteTangle implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private knots: InstBatch;
  private flyer: CharacterModel;
  private kiteGroup = new THREE.Group();
  private kiteMesh: THREE.Mesh | null = null;
  private lineMesh: THREE.Mesh;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f2e', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private joined = false;
  private freed = 0;
  private timeLeft = 0;
  private cycleT = 0;
  private taut = false;
  private checkAcc = 0;
  private autoT = AUTO_S;
  private kiteY = 7;
  private flyerClip: string | null = null;

  constructor(private game: Game) {
    (game as any).sunsetEastKiteTangle = this;
    this.group.name = 'sunset-east-kite-tangle';
    game.gfx.scene.add(this.group);
    // At rest: only the KITE sign and the ring (3 m across). Flyer, kite
    // and knots are run parts: hidden until a tangle is live.
    props.add(this.group, 'neon', { x: 478.5, y: 3.4, z: 376, rotY: Math.PI / 2, text: 'KITE', color: 0xff9f2e });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xff9f2e, owner: this.group });
    this.knots = inst.batch('orb', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(0.14, 0.14, 0.14), color: 0xff9f2e });
    this.knots.count = 0;
    for (let i = 0; i < NEED; i++) {
      _m.makeTranslation(KNOT_SPOTS[i][0], 0.35, KNOT_SPOTS[i][1]);
      this.knots.setMatrixAt(i, _m);
    }
    this.buildKite();
    this.lineMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 1, 5), mats.basic({ color: 0xfff2cc }));
    this.lineMesh.castShadow = false;
    this.kiteGroup.add(this.lineMesh);
    this.kiteGroup.visible = false;
    this.kiteGroup.name = 'sunset-east-kite';
    this.group.add(this.kiteGroup);
    this.flyer = this.makePed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private makePed(): CharacterModel {
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('beach', false, () => 0.31)); } catch { /* default look */ }
    m.object.position.set(HAND.x, 0, HAND.z);
    m.object.rotation.y = Math.PI * 0.75;
    m.object.visible = false; // run part only
    m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
    this.group.add(m.object);
    return m;
  }

  private paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    const n = g.attributes.position.count;
    const c = new Float32Array(n * 3);
    const col = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    return g;
  }

  private buildKite() {
    const shape = new THREE.Shape();
    shape.moveTo(0, 1.15); shape.lineTo(0.92, 0); shape.lineTo(0, -1.15); shape.lineTo(-0.92, 0); shape.closePath();
    const sail = this.paint(new THREE.ShapeGeometry(shape), 0xff6b35); sail.translate(0, 0, 0);
    const sail2 = this.paint(new THREE.ShapeGeometry(shape), 0x2fd8ff); sail2.scale(0.55, 0.55, 1); sail2.translate(0, 0, -0.02);
    const stickV = this.paint(new THREE.BoxGeometry(0.05, 2.3, 0.05), 0x8a5a3a);
    const stickH = this.paint(new THREE.BoxGeometry(1.84, 0.05, 0.05), 0x8a5a3a);
    const foot = this.paint(new THREE.BoxGeometry(0.1, 0.1, 0.1), 0xffd23f); foot.translate(0, -1.2, 0);
    const tail: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const bow = this.paint(new THREE.BoxGeometry(0.42, 0.06, 0.03), i % 2 ? 0xffd23f : 0x2fd8ff);
      bow.translate(0, -1.7 - i * 0.55, 0);
      tail.push(bow);
      const strand = this.paint(new THREE.BoxGeometry(0.03, 0.55, 0.03), 0xeeeeee);
      strand.translate(0, -1.45 - i * 0.55, 0);
      tail.push(strand);
    }
    const parts = [sail, sail2, stickV, stickH, foot, ...tail];
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.kiteMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }));
    this.kiteMesh.castShadow = false;
    this.kiteMesh.name = 'sunset-east-kite-mesh';
    this.kiteGroup.add(this.kiteMesh);
  }

  private wind(): number {
    const w = (this.game as any).weather?.cur?.wind;
    return typeof w === 'number' && Number.isFinite(w) ? Math.max(0, Math.min(1, w)) : 0.3;
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true;
    this.joined = false;
    this.freed = 0;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.cycleT = 0;
    this.checkAcc = 0;
    this.taut = true;
    this.flyer.object.visible = true;
    this.knots.count = NEED;
    this.kiteGroup.visible = true;
    this.ring.setColor(0xff9f2e);
    this.setFlyerClip('work');
    this.game.hud.toast('KITE TANGLED!', `Free ${NEED} knots on the taut pull - ${PAY.job} dollars banked`);
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-east-kite', text: 'Untangle the kite line on the taut pull' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.joined = false;
    this.taut = false;
    this.flyer.object.visible = false;
    this.knots.count = 0;
    this.kiteGroup.visible = false;
    this.ring.setColor(0xff9f2e);
    this.setFlyerClip('idle');
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  private setFlyerClip(k: string) {
    if (this.flyerClip === k) return;
    this.flyerClip = k;
    try { this.flyer.play(k as never, 0.15); } catch { /* clip optional */ }
  }

  private tryFree() {
    if (this.disposed || !this.live) return;
    this.joined = true;
    if (this.taut) {
      this.freed++;
      this.knots.count = NEED - this.freed;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'kite knot freed on the taut pull' });
      this.game.hud.toast('KNOT FREED!', `+${PAY.petty} dollars - ${this.freed}/${NEED} on the taut pull`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.freed >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'kite tangle banked' });
        this.game.hud.toast('TANGLE BANKED!', `${NEED} knots freed - +${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-east-kite' });
        this.stop();
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('SLACK PULL', 'The knot holds when the line is slack -10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-east-kite' }); this.stop(); }
    }
  }

  private updateKite(dt: number) {
    const t = this.game.time;
    const wind = this.wind();
    const targetY = this.taut ? 12 + wind * 2 : 6.5 + wind * 1.5;
    this.kiteY += (targetY - this.kiteY) * Math.min(1, dt * 2.2);
    const sway = 1 + wind * 2;
    const kx = HAND.x - 4.2 - Math.sin(t * 0.5) * 0.8 * sway;
    const kz = HAND.z - 2.5 + Math.sin(t * 0.34 + 1) * 1.1 * sway;
    if (this.kiteMesh) {
      this.kiteMesh.position.set(kx, this.kiteY, kz);
      this.kiteMesh.rotation.set(Math.sin(t * 0.7) * 0.18, Math.sin(t * 0.4) * 0.5 + 0.6, Math.cos(t * 0.55) * 0.14);
    }
    _dir.set(kx - HAND.x, this.kiteY - HAND.y, kz - HAND.z);
    const len = _dir.length() || 1;
    _dir.divideScalar(len);
    _quat.setFromUnitVectors(_up, _dir);
    this.lineMesh.position.copy(_mid.set((kx + HAND.x) / 2, (this.kiteY + HAND.y) / 2, (kz + HAND.z) / 2));
    this.lineMesh.quaternion.copy(_quat);
    this.lineMesh.scale.set(1, len, 1);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return; // far: at rest only the KITE sign and ring exist, and no tangle starts unseen
    if (!this.live) {
      this.autoT -= d;
      if (this.autoT <= 0) { this.autoT = AUTO_S; this.start(); }
    }
    if (this.live) this.game.frameBlips.push(this.blip);
    if (this.live) {
      // Tension check 10 Hz only while live: wind stretches the taut window.
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        const wind = this.wind();
        const tautDur = 2.6 + wind * 1.4;
        const slackDur = 2.4 - wind * 0.6;
        this.cycleT = (this.cycleT + 0.1) % (tautDur + slackDur);
        this.taut = this.cycleT < tautDur;
        this.ring.setColor(this.taut ? 0x3cdc5a : 0xff9f2e);
      }
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-east-kite' }); this.stop(); return; }
      this.updateKite(d);
      this.setHud(`KITE TANGLE ${this.freed}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.taut ? 'TAUT - FREE NOW' : 'slack - wait for the pull'}`);
    } else {
      this.setHud('');
    }
    if (this.live) { try { this.flyer.update(d); } catch { /* clip optional */ } }
    const p = this.game.player.position;
    if (this.live && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'sunset-east-kite-free', x: CX, y: 1, z: CZ, r: 6, priority: 6, hold: 1,
        label: this.taut ? `Free a knot on the taut pull - hold, +${PAY.petty} dollars (${this.freed}/${NEED})` : `Pull - line is slack, costs 10 seconds (${this.freed}/${NEED})`,
        act: () => this.tryFree(),
      });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.live, visible: this.group.visible, freed: this.freed, need: NEED, taut: this.taut, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), joined: this.joined, kiteVisible: this.kiteGroup.visible };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.kiteGroup.visible = false;
    this.knots.dispose();
    this.ring.remove();
    this.kiteGroup.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.kiteGroup);
    this.hud?.remove();
    delete (this.game as any).sunsetEastKiteTangle;
  }
}
