/**
 * S727 - Volcano Ember Roast. Coffee roasted on the lava side of the rim:
 * 06:00-18:00 at the rim stall (-369, 205; the real Volcano crater at
 * (-430, 1990) is read via game.feature('Volcano') when present, but the
 * roast pits sit at the show spot so the rim is visible from far).
 * Start a 4-minute roast, work 4 ember pits in order (hold 2 s each, PAY.petty
 * per pit, PAY.gig for a full run). A 40% eruption puff per roasted pit
 * scatters the beans: hold 1 s to gather them or lose that pit's pay.
 * One merged kit mesh, one lava-glow disc (uniqueBasic), one bean-cluster
 * mesh, one inst ring batch, one blip. Phone-friendly: every action is a
 * hold offer.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -369, CZ = 205;
const OPEN = 6, CLOSE = 18;
const NEAR = 600;          // camera gate (m)
const OFFER_R = 5;
const ROAST_S = 240;       // 4-minute roast window
const HOLD_ROAST = 2, HOLD_GATHER = 1;
const GATHER_WINDOW = 12;  // seconds to gather scattered beans before the pit is lost
const PUFF_CHANCE = 0.4;
const PITS: { x: number; z: number }[] = [
  { x: -378, z: 198 }, { x: -362, z: 196 }, { x: -376, z: 213 }, { x: -361, z: 214 },
];
const STALL = { x: -369, z: 205 };

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry) {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

type Phase = 'idle' | 'roast' | 'scattered' | 'done';

export class VolcanoEmberRoast implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private glowMat = mats.uniqueBasic({ color: 0xff6a00, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
  private glow!: THREE.Mesh;
  private beans!: THREE.Mesh;
  private blip: Blip = { x: CX, z: CZ, color: '#ff7a1a', size: 8 };
  private base = 2;
  private phase: Phase = 'idle';
  private pit = 0;
  private roastLeft = 0;
  private scatterLeft = 0;
  private roasted = 0;
  private gathered = 0;
  private lost = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastPitGlow = -1;
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).volcanoEmberRoast = this;
    this.group.name = 'volcano-ember-roast';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* show-spot fallback */ }
    // Volcano is optional (streamed / not yet booted): just note its presence for the HUD flavour.
    void game.feature('Volcano');
    this.build();
    this.rings = inst.batch('ring', PITS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    this.rings.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd9b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.gfx.scene.add(this.group);
  }

  private build() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    // 4 ember pits: basalt ring + dark crater bowl + ember rim stones.
    for (const p of PITS) {
      parts.push(part(new THREE.CylinderGeometry(1.7, 1.9, 0.7, 10), p.x, b + 0.35, p.z, 0, 0, 0, 0x3a2f2a));
      parts.push(part(new THREE.CylinderGeometry(1.35, 1.2, 0.5, 10), p.x, b + 0.55, p.z, 0, 0, 0, 0x1c1210));
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2;
        parts.push(part(new THREE.OctahedronGeometry(0.28, 0), p.x + Math.cos(a) * 1.75, b + 0.75, p.z + Math.sin(a) * 1.75, a, k, 0, 0x2e2320));
      }
    }
    // Roast stall: cart, canopy posts + roof, bean sacks, drum, sign board.
    parts.push(part(new THREE.BoxGeometry(3.4, 1.0, 1.4), STALL.x, b + 0.5, STALL.z, 0, 0.3, 0, 0x6b4a2e));
    parts.push(part(new THREE.BoxGeometry(2.4, 0.18, 1.1), STALL.x, b + 1.12, STALL.z, 0, 0.3, 0, 0x8a6a3a));
    for (const [dx, dz] of [[-1.6, -0.6], [1.6, -0.6], [-1.6, 0.6], [1.6, 0.6]] as const)
      parts.push(part(new THREE.CylinderGeometry(0.07, 0.07, 2.6, 6), STALL.x + dx, b + 1.3, STALL.z + dz, 0, 0, 0, 0x8a8f96));
    parts.push(part(new THREE.BoxGeometry(4.2, 0.14, 1.9), STALL.x, b + 2.62, STALL.z, 0, 0.3, 0, 0xd8b878));
    parts.push(part(new THREE.BoxGeometry(1.1, 1.1, 1.1), STALL.x - 3.2, b + 0.55, STALL.z + 1.5, 0, 0.4, 0, 0x9c7a44));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.9, 0.9), STALL.x + 3.0, b + 0.45, STALL.z - 1.4, 0, -0.3, 0, 0xb08a4a));
    parts.push(part(new THREE.CylinderGeometry(0.55, 0.6, 1.2, 10), STALL.x + 2.2, b + 0.6, STALL.z + 2.0, 0, 0, 0, 0x4a3a2a));
    parts.push(part(new THREE.BoxGeometry(1.8, 0.9, 0.16), STALL.x, b + 2.0, STALL.z - 1.15, 0, 0, 0, 0xe25822));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.05 }));
      kit.name = 'ember-roast-kit'; kit.castShadow = false; kit.receiveShadow = true;
      kit.matrixAutoUpdate = false; kit.updateMatrix();
      this.group.add(kit);
    }
    // Lava glow disc over the live pit (unique material, pulsed in update).
    this.glow = new THREE.Mesh(new THREE.CircleGeometry(1.5, 20), this.glowMat);
    this.glow.name = 'ember-roast-glow'; this.glow.rotation.x = -Math.PI / 2;
    this.glow.renderOrder = 2; this.glow.visible = false;
    this.group.add(this.glow);
    // Bean cluster: one small merged mesh, shown at the pit, flung wide when scattered.
    const beans: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2, r = i === 0 ? 0 : 0.55 + (i % 3) * 0.25;
      beans.push(part(new THREE.SphereGeometry(0.16, 8, 6), Math.cos(a) * r, 0.16, Math.sin(a) * r, 0, i, 0, i % 2 ? 0x3a2412 : 0x5a3a1e));
    }
    const bgeo = mergeGeometries(beans, false);
    beans.forEach((g) => g.dispose());
    if (bgeo) {
      this.beans = new THREE.Mesh(bgeo, mats.std({ vertexColors: true, roughness: 0.8 }));
      this.beans.name = 'ember-roast-beans'; this.beans.castShadow = false; this.beans.visible = false;
      this.group.add(this.beans);
    }
  }

  private raining(): boolean {
    const w = (this.game as any).weather;
    if (!w) return false;
    return w.name === 'rain' || w.name === 'storm' || (typeof w.cur?.rain === 'number' && w.cur.rain > 0.4);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private near(x: number, z: number, r: number) {
    const p = this.game.player.position;
    return (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }

  private startRoast() {
    if (this.phase !== 'idle' || this.disposed) return;
    this.phase = 'roast'; this.pit = 0; this.roasted = 0; this.gathered = 0; this.lost = 0;
    this.roastLeft = ROAST_S; this.scatterLeft = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'volcano-ember-roast', text: 'Ember roast: 4 pits on the rim' });
    this.game.bus.emit('toast', { big: 'EMBER ROAST!', small: `4 pits, ${ROAST_S / 60} minutes - hold at each glowing pit` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private advance() {
    this.pit++;
    if (this.pit >= PITS.length) this.finish(true);
    else this.phase = 'roast';
  }

  private roastPit() {
    if (this.phase !== 'roast') return;
    const puff = Math.random() < PUFF_CHANCE + (this.raining() ? 0.15 : 0);
    if (puff) {
      this.phase = 'scattered'; this.scatterLeft = GATHER_WINDOW;
      this.game.shake = Math.max(this.game.shake, 0.04);
      this.game.bus.emit('toast', { big: 'ERUPTION PUFF!', small: 'Beans scattered - gather them before they cool!' });
    } else {
      this.roasted++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ember roast pit' });
      this.game.bus.emit('toast', { big: `PIT ${this.pit + 1} ROASTED`, small: `+${PAY.petty} dollars` });
      this.advance();
    }
  }

  private gatherBeans() {
    if (this.phase !== 'scattered') return;
    this.gathered++; this.roasted++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ember roast pit (gathered)' });
    this.game.bus.emit('toast', { big: 'BEANS GATHERED!', small: `+${PAY.petty} dollars` });
    this.advance();
  }

  private losePit() {
    this.lost++;
    this.game.bus.emit('toast', { big: 'PIT LOST', small: 'The scattered beans went cold - next pit' });
    this.advance();
  }

  private finish(ok: boolean) {
    const wasActive = this.phase !== 'idle' && this.phase !== 'done';
    this.phase = 'done';
    this.glow.visible = false; if (this.beans) this.beans.visible = false;
    this.rings.visible = false;
    if (ok && wasActive) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ember roast complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'volcano-ember-roast' });
      this.game.bus.emit('toast', { big: 'ROAST COMPLETE!', small: `+${PAY.gig} dollars - lava-side coffee, fresh off the rim` });
    } else if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'volcano-ember-roast' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'volcano-ember-roast' });
      this.game.bus.emit('toast', { big: 'ROAST TIME UP', small: 'The embers cooled before the last pit' });
    }
    this.phase = 'idle';
  }

  private failRoast() { this.finish(false); }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, cam = g.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 <= NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const hour = g.gfx.timeOfDay;
    const open = hour >= OPEN && hour < CLOSE;
    const active = this.phase === 'roast' || this.phase === 'scattered';
    // One blip: the stall while idle, the live pit while roasting.
    if (active && this.pit < PITS.length) { this.blip.x = PITS[this.pit].x; this.blip.z = PITS[this.pit].z; }
    else { this.blip.x = CX; this.blip.z = CZ; }
    this.blip.color = active ? '#ffcc33' : '#ff7a1a';
    g.frameBlips.push(this.blip);

    if (active) {
      this.roastLeft -= dt;
      if (this.roastLeft <= 0) { this.failRoast(); return; }
      if (this.phase === 'scattered') {
        this.scatterLeft -= dt;
        if (this.scatterLeft <= 0) this.losePit();
      }
      this.refreshPitVisuals(dt);
      this.offerWork();
      this.setHud(
        this.phase === 'scattered'
          ? `EMBER ROAST  pit ${Math.min(this.pit + 1, PITS.length)}/4  ·  BEANS SCATTERED - gather in ${Math.max(0, this.scatterLeft).toFixed(0)}s  ·  ${Math.max(0, this.roastLeft).toFixed(0)}s left`
          : `EMBER ROAST  pit ${this.pit + 1}/4  ·  roasted ${this.roasted}  ·  ${Math.max(0, this.roastLeft).toFixed(0)}s left${this.raining() ? '  ·  rain: puff risk up' : ''}`);
      return;
    }

    // Idle: rings off, glow off, stall offer inside hours only.
    this.rings.visible = false; this.glow.visible = false; if (this.beans) this.beans.visible = false;
    if (!open) {
      this.setHud(this.near(STALL.x, STALL.z, 6) ? `Ember roast closed - open ${OPEN}:00-${CLOSE}:00` : '');
      return;
    }
    this.setHud(this.near(STALL.x, STALL.z, 6) ? 'Ember roast - hold at the stall to start, 4 pits pay a gig' : '');
    if (!g.player.vehicle && !g.dead && this.near(STALL.x, STALL.z, OFFER_R)) {
      (g as any).interact?.offer({
        id: 'volcano-ember-roast-start', x: STALL.x, y: 1, z: STALL.z, r: OFFER_R, priority: 4, hold: 1,
        label: `START EMBER ROAST - 4 pits, ${PAY.gig} dollars`,
        act: () => this.startRoast(),
      });
    }
  }

  private refreshPitVisuals(dt: number) {
    const p = PITS[this.pit];
    if (!p) { this.rings.visible = false; this.glow.visible = false; return; }
    this.rings.visible = true;
    for (let i = 0; i < PITS.length; i++) {
      const live = i === this.pit;
      this.tmpM.makeTranslation(PITS[i].x, this.base + 0.08, PITS[i].z);
      this.rings.setMatrixAt(i, this.tmpM);
      this.rings.setColorAt(i, this.tmpC.set(i < this.pit ? 0x3cdc5a : live ? (this.phase === 'scattered' ? 0xff3344 : 0xffcc33) : 0x8a8f96));
    }
    // Lava glow pulses while a pit is live; rain dims it slightly.
    this.glow.visible = true;
    this.glow.position.set(p.x, this.base + 0.62, p.z);
    const pulse = 1 + Math.sin(g_time(this.game) * 6) * 0.18;
    this.glow.scale.setScalar(pulse * (this.phase === 'scattered' ? 1.3 : 1));
    this.glowMat.opacity = (this.phase === 'scattered' ? 0.95 : 0.7 + Math.sin(g_time(this.game) * 6) * 0.2) * (this.raining() ? 0.65 : 1);
    if (this.beans) {
      this.beans.visible = true;
      this.beans.position.set(p.x + (this.phase === 'scattered' ? 1.6 : 0), this.base + 0.6, p.z + (this.phase === 'scattered' ? -1.2 : 0));
      this.beans.rotation.y = this.phase === 'scattered' ? g_time(this.game) * 0.5 : 0;
    }
    void dt;
  }

  private offerWork() {
    const g = this.game;
    if (g.player.vehicle || g.dead || this.pit >= PITS.length) return;
    const p = PITS[this.pit];
    if (!this.near(p.x, p.z, OFFER_R)) return;
    if (this.phase === 'roast') {
      (g as any).interact?.offer({
        id: `volcano-ember-roast-pit-${this.pit}`, x: p.x, y: 1, z: p.z, r: OFFER_R, priority: 5, hold: HOLD_ROAST,
        label: `HOLD TO ROAST PIT ${this.pit + 1}/4 - ${PAY.petty} dollars`,
        act: () => this.roastPit(),
      });
    } else if (this.phase === 'scattered') {
      (g as any).interact?.offer({
        id: `volcano-ember-roast-gather-${this.pit}`, x: p.x, y: 1, z: p.z, r: OFFER_R + 2, priority: 6, hold: HOLD_GATHER,
        label: `HOLD TO GATHER SCATTERED BEANS - ${Math.max(0, this.scatterLeft).toFixed(0)}s`,
        act: () => this.gatherBeans(),
      });
    }
  }

  debug() {
    return {
      active: this.phase === 'roast' || this.phase === 'scattered',
      visible: this.group.visible,
      phase: this.phase, pit: this.pit, roasted: this.roasted, gathered: this.gathered, lost: this.lost,
      roastLeft: +Math.max(0, this.roastLeft).toFixed(1), open: this.game.gfx.timeOfDay >= OPEN && this.game.gfx.timeOfDay < CLOSE,
      volcano: !!this.game.feature('Volcano'),
    };
  }

  busy(): boolean { return this.phase === 'roast' || this.phase === 'scattered'; }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    this.rings?.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.glowMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).volcanoEmberRoast;
  }
}

function g_time(game: Game) { return game.time; }
