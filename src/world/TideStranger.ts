/**
 * S3623 — The Tide Stranger, rebuilt around the lantern post at 123, 540
 * (Sunset Shore sand, ground y 0). The lantern is the bargain: the three
 * trades only count while it glows. At 06:00-07:00 the stranger stands
 * before the post; clean trades in the glow keep their reward, a trade in
 * the dim costs 10 s of lingering mist. After a trade the stranger
 * vanishes in sea mist. One merged post, five PropKit props, one parked
 * car, one CharacterModel stranger.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { charge } from '../core/Wallet';

const CX = 123, CZ = 540, START = 6, END = 7, LEAVE_AFTER = 600, MAX_DIST = 300;
const MIST_N = 120, CORAL = 0xff6b5e, TURQ = 0x2fd8c8, GLOW_CYCLE = 4.5, GLOW_ON = 3.2;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) => {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); return tint(flat(g), hex);
};
const cyl = (rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number) => {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); g.translate(x, y, z); return tint(flat(g), hex);
};

export class TideStranger implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private glowMat = mats.unique({ color: 0x3a1c08, emissive: CORAL, emissiveIntensity: 0.2, roughness: 0.5, transparent: true, opacity: 0.96 });
  private glowHead!: THREE.Mesh;
  private ring!: THREE.Mesh;
  private ringHandle!: InstHandle;
  private mist!: THREE.Points;
  private mistMat!: THREE.PointsMaterial;
  private mistPos = new Float32Array(MIST_N * 3);
  private mistVel = new Float32Array(MIST_N * 3);
  private mistLife = new Float32Array(MIST_N);
  private mistT = -1;
  private stranger = new CharacterModel(MODELS.man);
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private doneToday = false;
  private lastTod = -1;
  private spawnedAt = 0;
  private glowT = 0;
  private glow = false;
  private lastRingGlow = false;
  private linger = -1; // >0: a dim trade is paid, stranger lingers this many seconds
  private trades = 0;
  private lureUntil = 0;
  private keyUntil = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).tideStranger = this;
    this.group.name = 'tide-stranger';
    game.gfx.scene.add(this.group);
    this.buildPost();
    props.add(this.group, 'sign', { x: CX - 2.5, z: CZ - 2.5, rotY: Math.PI, text: 'DAWN', color: CORAL });
    props.add(this.group, 'lamp', { x: CX + 3, z: CZ + 3, color: TURQ });
    props.add(this.group, 'desk', { x: CX + 2, z: CZ - 1.5, rotY: -Math.PI / 2, text: 'TIDE TRADES', color: CORAL });
    props.add(this.group, 'barrels', { x: CX - 3, z: CZ + 4, color: TURQ });
    props.add(this.group, 'cones', { x: CX + 5, z: CZ - 8, rotY: Math.PI / 2, color: CORAL });
    this.ringHandle = inst.add('ring', { x: CX, y: 0.05, z: CZ - 1.5, scale: 3, color: CORAL, owner: this.group });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.mistPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.mistMat = new THREE.PointsMaterial({ color: 0xcfe8e2, size: 2.6, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    this.mist = new THREE.Points(geo, this.mistMat);
    this.mist.name = 'tide-stranger-mist'; this.mist.frustumCulled = false; this.mist.renderOrder = 9; this.mist.visible = false;
    game.gfx.scene.add(this.mist);
    this.stranger.applyLook(randomLook('beach', false, () => 0.37));
    this.stranger.object.position.set(CX, 0, CZ - 1.5);
    this.stranger.object.rotation.y = Math.PI;
    this.stranger.object.visible = false;
    this.stranger.whenReady.then(() => { if (!this.disposed) this.stranger.play('idle', 0); }).catch(() => {});
    this.group.add(this.stranger.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.car = game.spawnVehicle('sedan', new THREE.Vector3(CX + 8, 0.9, CZ - 5), -0.25, 0x2fd8c8);
    this.car.input.handbrake = true;
  }

  private buildPost() {
    const p: THREE.BufferGeometry[] = [];
    const wood = 0x6b4a2e, woodDark = 0x4a3220, stone = 0x8d8a82, coralDark = 0xc94f42;
    p.push(cyl(0.16, 0.2, 4.4, 8, CX, 2.2, CZ, wood));
    p.push(cyl(0.22, 0.3, 0.5, 8, CX, 0.25, CZ, woodDark));
    p.push(box(1.6, 0.14, 0.14, CX, 4.1, CZ, woodDark));
    p.push(box(0.14, 0.5, 0.14, CX - 0.75, 4.3, CZ, woodDark));
    p.push(box(0.14, 0.5, 0.14, CX + 0.75, 4.3, CZ, woodDark));
    p.push(box(0.9, 0.12, 0.9, CX, 4.55, CZ, wood));
    p.push(box(0.7, 0.12, 0.7, CX, 3.55, CZ, woodDark));
    for (const s of [-1, 1]) {
      p.push(box(0.06, 0.9, 0.06, CX + s * 0.34, 4.05, CZ + 0.3, woodDark));
      p.push(box(0.06, 0.9, 0.06, CX + s * 0.34, 4.05, CZ - 0.3, woodDark));
    }
    p.push(box(0.72, 0.1, 0.72, CX, 4.5, CZ, TURQ)); // turquoise trim under the roof
    p.push(box(1.4, 0.18, 1.4, CX, 0.09, CZ, stone));
    p.push(box(0.9, 0.14, 0.9, CX + 2, 0.07, CZ - 1.5, stone)); // suitcase stand slab
    p.push(box(0.52, 0.36, 0.22, CX + 2, 0.32, CZ - 1.5, 0x7a4a26, 0, 0.3, 0)); // suitcase
    p.push(box(0.54, 0.05, 0.24, CX + 2, 0.52, CZ - 1.5, 0x4a2c14, 0, 0.3, 0));
    p.push(box(0.08, 0.1, 0.24, CX + 2, 0.56, CZ - 1.5, CORAL, 0, 0.3, 0));
    p.push(box(1.2, 0.3, 0.08, CX - 2.5, 0.15, CZ - 2.5, wood, 0, Math.PI, 0)); // sign foot
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const headGeo = new THREE.BoxGeometry(0.5, 0.62, 0.5);
    this.glowHead = new THREE.Mesh(headGeo, this.glowMat);
    this.glowHead.position.set(CX, 4.05, CZ);
    this.glowHead.matrixAutoUpdate = false; this.glowHead.updateMatrix();
    this.group.add(this.glowHead);
    const ringGeo = new THREE.RingGeometry(2.6, 3.1, 40).rotateX(-Math.PI / 2);
    this.ring = new THREE.Mesh(ringGeo, this.glowMat);
    this.ring.position.set(CX, 0.06, CZ - 1.5);
    this.group.add(this.ring);
  }

  busy() { return this.active; }

  stop() { if (this.active) this.vanish(true); }

  private spawn() {
    this.active = true; this.linger = -1; this.glowT = 0; this.spawnedAt = this.game.time;
    this.stranger.object.visible = true;
    this.game.hud.toast('THE TIDE STRANGER', 'The lantern glows at the post - trade in the glow');
  }

  private vanish(mist: boolean) {
    this.active = false; this.doneToday = true; this.linger = -1;
    this.stranger.object.visible = false; this.setHud('');
    if (mist) this.burstMist();
  }

  private burstMist() {
    for (let i = 0; i < MIST_N; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.random() * 0.5;
      this.mistPos[i * 3] = CX + Math.cos(a) * r; this.mistPos[i * 3 + 1] = 0.3 + Math.random() * 1.4; this.mistPos[i * 3 + 2] = CZ - 1.5 + Math.sin(a) * r;
      this.mistVel[i * 3] = Math.cos(a) * (0.7 + Math.random()); this.mistVel[i * 3 + 1] = 0.4 + Math.random() * 0.5; this.mistVel[i * 3 + 2] = Math.sin(a) * (0.7 + Math.random());
      this.mistLife[i] = 1;
    }
    this.mist.geometry.attributes.position.needsUpdate = true;
    this.mist.visible = true; this.mistT = 0;
  }

  private takeTrade(kind: 'lure' | 'key' | 'away') {
    if (!this.active || this.disposed) return;
    if (kind === 'away') { this.trades++; this.game.hud.toast('THE STRANGER VANISHES', 'The tide keeps its secrets'); this.vanish(true); return; }
    const price = kind === 'lure' ? 100 : 5;
    if (!charge(this.game, price, kind === 'lure' ? 'golden lure' : 'fish for the stranger')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${price} dollars needed`); return;
    }
    this.trades++;
    if (!this.glow) { // dim: the bargain fails, the stranger lingers 10 s in the mist
      this.linger = 10;
      this.game.hud.toast('MIST TRADE', 'The lantern was dim - no bargain, 10 s in the mist');
      return;
    }
    if (kind === 'lure') { this.lureUntil = this.game.time + 600; this.game.hud.toast('GOLDEN LURE', 'Your first catch in 10 minutes pays double'); }
    else { this.keyUntil = this.game.time + 600; this.game.hud.toast('BRASS KEY', 'A tide-locked shed blips for 10 minutes'); }
    this.vanish(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const tod = this.game.gfx.timeOfDay;
    if (this.lastTod >= 0 && tod < this.lastTod) this.doneToday = false;
    this.lastTod = tod;
    const cam = this.game.gfx.camera.position;
    const dcx = cam.x - CX, dcz = cam.z - CZ;
    const near = dcx * dcx + dcz * dcz < MAX_DIST * MAX_DIST;
    this.group.visible = near;
    this.mist.visible = this.mist.visible && near;
    if (!near) { this.setHud(''); return; }
    const inWindow = tod >= START && tod < END;
    const d = Math.min(dt, 0.05);
    this.glowT += d;
    const flick = (this.glowT % GLOW_CYCLE) < GLOW_ON;
    this.glow = inWindow && flick;
    const target = this.glow ? 1.7 + Math.sin(this.glowT * 9) * 0.35 : inWindow ? 0.25 : 0.12;
    this.glowMat.emissiveIntensity += (target - this.glowMat.emissiveIntensity) * Math.min(1, d * 8);
    this.ring.scale.setScalar(this.glow ? 1 + Math.sin(this.glowT * 3) * 0.05 : 0.85);
    this.ringHandle.setVisible(this.glow);
    if (this.glow !== this.lastRingGlow) { this.lastRingGlow = this.glow; this.ringHandle.setColor(this.glow ? CORAL : TURQ); }
    const p = this.game.player;
    if (inWindow && !this.active && !this.doneToday && this.mistT < 0) this.spawn();
    if (this.active) {
      if (!inWindow || this.game.time - this.spawnedAt > LEAVE_AFTER) { this.doneToday = true; this.vanish(true); }
      else {
        this.stranger.update(d);
        const dist = Math.hypot(p.position.x - CX, p.position.z - (CZ - 1.5));
        if (this.linger > 0) {
          this.linger -= d;
          this.setHud(`DIM TRADE - the stranger lingers ${Math.ceil(this.linger)}s`);
          if (this.linger <= 0) { this.game.hud.toast('THE STRANGER VANISHES', 'The mist takes the bargain'); this.vanish(true); }
        } else if (dist < 20) {
          this.setHud(this.glow ? 'LANTERN GLOWING - trade with the stranger' : 'LANTERN DIM - wait for the glow');
        } else this.setHud('');
        if (dist < 6 && !p.vehicle && !this.game.dead) {
          const act = (k: 'lure' | 'key' | 'away') => () => this.takeTrade(k);
          (this.game as any).interact?.offer({ id: 'tide-lure', x: CX, y: 1, z: CZ - 1.5, r: 6, priority: 5, label: `Golden lure - 100 dollars${this.glow ? '' : ' (dim)' }`, act: act('lure') });
          (this.game as any).interact?.offer({ id: 'tide-key', x: CX, y: 1, z: CZ - 1.5, r: 6, priority: 5, label: `A fish - 5 dollars (brass key)${this.glow ? '' : ' (dim)' }`, act: act('key') });
          (this.game as any).interact?.offer({ id: 'tide-away', x: CX, y: 1, z: CZ - 1.5, r: 6, priority: 5, label: 'Walk away', act: act('away') });
        }
        this.game.frameBlips.push({ x: CX, z: CZ - 1.5, color: '#ffd98a', size: 10 });
      }
    } else this.setHud('');
    if (this.keyUntil > 0 && this.game.time < this.keyUntil) this.game.frameBlips.push({ x: 41, z: 560, color: '#ffd98a', size: 8 });
    if (this.mistT >= 0) {
      this.mistT += d;
      for (let i = 0; i < MIST_N; i++) {
        this.mistLife[i] = Math.max(0, this.mistLife[i] - d * 0.8);
        this.mistPos[i * 3] += this.mistVel[i * 3] * d; this.mistPos[i * 3 + 1] += this.mistVel[i * 3 + 1] * d; this.mistPos[i * 3 + 2] += this.mistVel[i * 3 + 2] * d;
      }
      this.mist.geometry.attributes.position.needsUpdate = true;
      this.mistMat.opacity = Math.max(0, 0.85 * (1 - this.mistT / 1.4));
      if (this.mistT > 1.4) { this.mistT = -1; this.mist.visible = false; this.mistMat.opacity = 0; }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, glow: this.glow,
      x: CX, z: CZ, y: 0, trades: this.trades, doneToday: this.doneToday,
      linger: Math.max(0, this.linger), tod: +this.game.gfx.timeOfDay.toFixed(2),
      lureActive: this.game.time < this.lureUntil, keyActive: this.game.time < this.keyUntil,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.mist);
    this.mist.geometry.dispose(); this.mistMat.dispose();
    this.ringHandle.remove();
    this.stranger.object.removeFromParent();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.ring && m !== this.glowHead) m.geometry.dispose(); });
    this.ring.geometry.dispose(); this.glowHead.geometry.dispose();
    this.glowMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).tideStranger;
  }
}
