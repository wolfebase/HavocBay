import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -1151;
const CZ = -1087;
const NEAR_Z = -1072.5;
const FAR_Z = -1100.5;
const STEPS = 6;
const RUN_T = 150;
const CYCLE = 4.2;
const STEADY_ON = 2.7;
const NEAR = 300;
const _c = new THREE.Color();

function tinted(geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) =>
  tinted(new THREE.BoxGeometry(w, h, d), x, y, z, hex);
const cone = (r: number, h: number, x: number, y: number, z: number, hex: number) =>
  tinted(new THREE.ConeGeometry(r, h, 8), x, y, z, hex);

export class NorthForestSkyBridge implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private span = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: NEAR_Z, color: '#ffd23f', size: 8 };
  private ring: InstHandle | null = null;
  private lampMat = mats.unique({ color: 0x442200, emissive: 0xffc23e, emissiveIntensity: 1.4 });
  private keeper: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private nearGy = 122.1;
  private farGy = 122.1;
  private live = false;
  private step = 0;
  private steadyCount = 0;
  private bouncySteps = 0;
  private bouncyStreak = 0;
  private left = RUN_T;
  private elapsed = 0;
  private steady = true;
  private amp = 0.012;
  private lastRingKey = '';
  private lastSteadyShown: boolean | null = null;

  constructor(private game: Game) {
    (game as any).northForestSkyBridge = this;
    this.group.name = 'north-forest-sky-bridge';
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const hn = this.game.city.heightAt(CX, NEAR_Z);
      const hf = this.game.city.heightAt(CX, FAR_Z);
      if (Number.isFinite(hn)) this.nearGy = hn;
      if (Number.isFinite(hf)) this.farGy = hf;
    } catch { /* keep 122.1 fallback */ }
    this.build();
    this.refreshRing();
    game.bus.on('playerDied', () => { if (!this.disposed) this.drop('fell'); });
  }

  private nearDeck(): number { return this.nearGy + 2.4; }
  private farDeck(): number { return this.farGy + 1.6; }
  private deckY(t: number): number {
    return this.nearDeck() + (this.farDeck() - this.nearDeck()) * t - Math.sin(Math.PI * t) * 0.55;
  }
  private stepZ(i: number): number { return NEAR_Z - 2.5 - i * 4.3; }
  private stepT(i: number): number { return (NEAR_Z - this.stepZ(i)) / (NEAR_Z - FAR_Z); }

  private merged(parts: THREE.BufferGeometry[], parent: THREE.Object3D) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.userData.noBatch = true;
    parent.add(mesh);
  }

  private build() {
    // Static front: stone bases, timber towers, timber gable front, rocks, pines.
    const front: THREE.BufferGeometry[] = [];
    for (const [tz, gy, deck] of [[NEAR_Z, this.nearGy, this.nearDeck()], [FAR_Z, this.farGy, this.farDeck()]] as const) {
      front.push(box(5.2, 0.5, 5.2, CX, gy + 0.25, tz, 0x7a7d76));
      front.push(box(4.6, 0.4, 4.6, CX, gy + 0.7, tz, 0x8d8f86));
      for (const ox of [-1.9, 1.9]) for (const oz of [-1.9, 1.9])
        front.push(box(0.42, deck - gy + 1.2, 0.42, CX + ox, (gy + deck + 1.2) / 2, tz + oz, 0x7d5530));
      front.push(box(4.6, 0.24, 0.24, CX, deck + 1.5, tz - 1.9, 0x96703e));
      front.push(box(4.6, 0.24, 0.24, CX, deck + 1.5, tz + 1.9, 0x96703e));
      front.push(box(0.24, 0.24, 4.6, CX - 1.9, deck + 1.5, tz, 0x96703e));
      front.push(box(0.24, 0.24, 4.6, CX + 1.9, deck + 1.5, tz, 0x96703e));
      front.push(box(5.0, 0.22, 5.0, CX, deck + 1.78, tz, 0x3d2b1a));
    }
    // Timber front facing the clearing (+z): posts, lintel, gold trim, gable roof.
    const fy = this.nearDeck();
    front.push(box(0.5, fy - this.nearGy + 3.4, 0.5, CX - 2.6, (this.nearGy + fy + 3.4) / 2, NEAR_Z + 3.1, 0x6e4630));
    front.push(box(0.5, fy - this.nearGy + 3.4, 0.5, CX + 2.6, (this.nearGy + fy + 3.4) / 2, NEAR_Z + 3.1, 0x6e4630));
    front.push(box(5.8, 0.5, 0.5, CX, fy + 3.2, NEAR_Z + 3.1, 0x8a5f33));
    front.push(box(5.8, 0.18, 0.18, CX, fy + 2.85, NEAR_Z + 3.35, 0xd4af37));
    front.push(box(5.8, 0.18, 0.18, CX, fy + 3.55, NEAR_Z + 3.35, 0xd4af37));
    front.push(box(6.6, 0.3, 3.4, CX, fy + 3.65, NEAR_Z + 3.1, 0x5a3d22));
    front.push(box(0.35, 1.6, 0.35, CX - 2.6, fy + 1.6, NEAR_Z + 3.1, 0x8a5f33));
    front.push(box(0.35, 1.6, 0.35, CX + 2.6, fy + 1.6, NEAR_Z + 3.1, 0x8a5f33));
    front.push(box(1.2, 1.0, 0.25, CX, fy + 1.5, NEAR_Z + 3.1, 0xb5541f));
    for (let i = 0; i < 5; i++) front.push(box(1.2 + (i % 3) * 0.5, 0.7, 1.0, CX - 4 + i * 2, 122.0, -1086 - i * 2.5, 0x6b6f6a));
    const trees: Array<[number, number]> = [[CX - 6.5, -1076], [CX + 6, -1092], [CX - 6, -1098], [CX + 6.5, -1078]];
    for (const [tx, tz] of trees) {
      front.push(box(0.5, 3.4, 0.5, tx, 123.8, tz, 0x5a3d22));
      front.push(cone(2.1, 4.2, tx, 127.4, tz, 0x1e5c2e));
      front.push(cone(1.5, 3.2, tx, 129.4, tz, 0x2a7a3c));
    }
    this.merged(front, this.group);

    // Swaying span: deck planks + handrails, built local to the near-end pivot.
    const spanParts: THREE.BufferGeometry[] = [];
    const plankCols = [0x8a5f33, 0x96703e, 0x7d5530, 0x9c7746];
    for (let i = 0; i < STEPS; i++) {
      const t = this.stepT(i), ly = this.deckY(t) - this.nearDeck(), lz = this.stepZ(i) - NEAR_Z;
      spanParts.push(box(2.2, 0.12, 2.6, 0, ly, lz, plankCols[i % 4]));
      spanParts.push(box(2.3, 0.1, 0.22, 0, ly - 0.12, lz - 1.2, 0x5a3d22));
      spanParts.push(box(2.3, 0.1, 0.22, 0, ly - 0.12, lz + 1.2, 0x5a3d22));
    }
    for (let i = 0; i <= STEPS; i++) {
      const t = i / STEPS, ly = this.deckY(t) - this.nearDeck(), lz = -4.5 - i * 4.3 + 2.15;
      for (const sx of [-1.15, 1.15]) spanParts.push(box(0.09, 0.95, 0.09, sx, ly + 0.48, lz, 0x6e4630));
    }
    for (const sx of [-1.15, 1.15]) {
      spanParts.push(box(0.07, 0.07, 24, sx, this.deckY(0.5) - this.nearDeck() + 0.95, -14, 0xc9b083));
      spanParts.push(box(0.07, 0.07, 24, sx, this.deckY(0.5) - this.nearDeck() + 0.5, -14, 0xb5541f));
    }
    this.span.position.set(CX, this.nearDeck(), NEAR_Z);
    this.merged(spanParts, this.span);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), this.lampMat);
    lamp.position.set(1.15, this.deckY(0.5) - this.nearDeck() + 1.15, -14);
    lamp.castShadow = false;
    this.span.add(lamp);
    this.group.add(this.span);

    this.ring = inst.add('ring', { x: CX, y: this.nearGy + 0.1, z: NEAR_Z + 1.5, scale: 1.5, color: 0xffd23f, owner: this.group });
    props.add(this.group, 'sign', { x: CX, y: this.nearGy, z: NEAR_Z + 3.1, text: 'SKYBRIDGE', color: 0xd4af37 });
    props.add(this.group, 'lamp', { x: CX - 3.5, y: this.nearGy, z: NEAR_Z + 2.5 });
    props.add(this.group, 'floodlight', { x: CX + 3.5, y: this.farGy, z: FAR_Z - 2.5, rotY: Math.PI });
    props.add(this.group, 'stall', { x: CX + 6, y: this.nearGy, z: NEAR_Z + 6, rotY: -0.3, text: 'TICKETS', color: 0xd4af37 });
    props.add(this.group, 'desk', { x: CX - 3.2, y: this.nearGy, z: NEAR_Z + 4.5, rotY: 0.25, text: 'CROSS' });
    props.add(this.group, 'cones', { x: CX + 4.5, y: this.nearGy, z: NEAR_Z + 9, rotY: 0.3 });

    this.keeper = new CharacterModel(MODELS.man);
    this.keeper.applyLook(randomLook('worker', false, () => 0.31));
    this.keeper.object.position.set(CX - 2.2, this.nearGy, NEAR_Z + 1.5);
    this.keeper.object.rotation.y = Math.PI;
    this.keeper.whenReady.then(() => this.keeper?.play('idle', 0)).catch(() => {});
    this.group.add(this.keeper.object);

    try {
      const gy = this.game.city.heightAt(CX + 8.5, NEAR_Z + 7);
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 8.5, (Number.isFinite(gy) ? gy : this.nearGy) + 0.9, NEAR_Z + 7), -Math.PI / 2, 0xb5541f);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private start() {
    if (this.live || this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'north forest sky-bridge')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the crossing`);
      return;
    }
    this.live = true;
    this.step = 0; this.steadyCount = 0; this.bouncySteps = 0; this.bouncyStreak = 0;
    this.left = RUN_T; this.elapsed = 0; this.steady = true; this.amp = 0.012;
    this.game.bus.emit('mission', { kind: 'start', id: 'north-forest-sky-bridge', text: 'Cross 6 steady steps' });
    this.game.hud.toast('STEADY SPAN', 'Tap to step only while the lamp is gold and steady');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, this.nearGy + 2, NEAR_Z) });
    this.placePlayer();
    this.refreshRing();
  }

  private placePlayer() {
    const p = this.game.player.position;
    p.set(CX, this.deckY(this.stepT(this.step)) + 0.15, this.stepZ(this.step));
    this.game.player.facing = Math.PI;
  }

  private stepSpan() {
    if (!this.live) return;
    if (this.steady) {
      this.steadyCount++; this.bouncyStreak = 0; this.step++;
      this.game.hud.toast('STEADY STEP', `${this.steadyCount}/6 steady - keep your weight centred`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.nearGy + 2, this.stepZ(this.step - 1)) });
      if (this.step >= STEPS) { this.bank(); return; }
      this.placePlayer();
    } else {
      this.bouncySteps++; this.bouncyStreak++;
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('BOUNCY STEP', 'The span bounced - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.nearGy + 2, this.stepZ(this.step)) });
      if (this.bouncyStreak >= 3) { this.drop('balance'); return; }
    }
    this.refreshRing();
  }

  private bank() {
    if (!this.live) return;
    this.live = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'steady span crossing' });
    if (this.bouncySteps === 0) {
      try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ }
      this.game.hud.toast('STEADY SPAN BANKED', `+${PAY.job} dollars - clean, 25 heat cleared`);
    } else {
      this.game.hud.toast('STEADY SPAN BANKED', `+${PAY.job} dollars - ${this.bouncySteps} bouncy step${this.bouncySteps === 1 ? '' : 's'}`);
    }
    this.game.bus.emit('mission', { kind: 'pass', id: 'north-forest-sky-bridge' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.nearGy + 2, FAR_Z) });
    this.setHud('');
    this.refreshRing();
  }

  stop() { if (this.live) this.drop('stopped'); }

  private drop(why: string) {
    if (!this.live) return;
    this.live = false;
    try { this.game.wanted.addHeat(100); } catch { /* wanted optional */ }
    this.game.hud.toast('DROPPED OFF THE SPAN', why === 'timeout' ? 'Time ran out - heat rises' : 'Balance lost - heat rises');
    this.game.bus.emit('mission', { kind: 'fail', id: 'north-forest-sky-bridge' });
    this.setHud('');
    this.refreshRing();
  }

  private refreshRing() {
    if (!this.ring) return;
    const key = this.live ? `live|${this.step}|${this.steady}|${this.steadyCount}` : 'rest';
    if (key === this.lastRingKey) return;
    this.lastRingKey = key;
    if (!this.live) { this.ring.set(CX, this.nearGy + 0.1, NEAR_Z + 1.5, 1.5); this.ring.setColor(0xffd23f); }
    else { this.ring.set(CX, this.deckY(this.stepT(this.step)) + 0.12, this.stepZ(this.step), 1.5); this.ring.setColor(this.steady ? 0x3cdc5a : 0xff5533); }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (!this.live) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.game.frameBlips.push(this.blip);
    if (this.keeper && dx * dx + dz * dz < 120 * 120) this.keeper.update(d);
    const phase = (this.live ? this.elapsed : this.game.time) % CYCLE;
    const steady = phase < STEADY_ON;
    this.amp += ((steady ? 0.012 : 0.045) - this.amp) * Math.min(1, d * 4);
    this.span.rotation.x = Math.sin((this.live ? this.elapsed : this.game.time) * 1.3) * this.amp;
    if (steady !== this.lastSteadyShown) {
      this.lastSteadyShown = steady;
      this.lampMat.emissive.setHex(steady ? 0xffc23e : 0xff4433);
      this.lampMat.emissiveIntensity = steady ? 1.6 : 0.8;
    }
    const p = this.game.player.position;
    if (!this.live) {
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - NEAR_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'north-forest-sky-bridge', x: CX, y: this.nearGy + 1, z: NEAR_Z, r: 4, priority: 4,
          label: `Cross the steady span - ${PAY.petty} dollars, 6 steady steps pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }
    this.elapsed += d;
    this.left -= d;
    if (this.left <= 0) { this.drop('timeout'); return; }
    const nowSteady = (this.elapsed % CYCLE) < STEADY_ON;
    if (nowSteady !== this.steady) { this.steady = nowSteady; this.refreshRing(); }
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - this.stepZ(this.step)) ** 2 > 49) { this.drop('wandered'); return; }
    const z = this.stepZ(this.step);
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - z) ** 2 < 12.25) {
      (this.game as any).interact?.offer({
        id: `north-forest-sky-bridge-step-${this.step}`, x: CX, y: this.deckY(this.stepT(this.step)) + 1, z, r: 3.5, priority: 7,
        label: this.steady ? `Step ${this.step + 1}/${STEPS} - span STEADY` : `Step ${this.step + 1}/${STEPS} - span BOUNCY, -10s`,
        act: () => this.stepSpan(),
      });
    }
    this.setHud(`STEADY SPAN ${this.steadyCount}/${STEPS} - ${this.steady ? 'STEADY' : 'BOUNCY'} - ${Math.ceil(this.left)}s left`);
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, step: this.step, steady: this.steady, steadyCount: this.steadyCount, bouncySteps: this.bouncySteps, left: Math.max(0, Math.ceil(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.hud?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.lampMat.dispose();
    delete (this.game as any).northForestSkyBridge;
  }
}
