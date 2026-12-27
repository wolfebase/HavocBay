/**
 * S3373 - The Avenue Load Drop. A crane on the pavement of street z = -328
 * (x 60, z -340) hauls a load that swings on its own pendulum. Six catch
 * rings line the pavement under the swing: stand in the lit ring and hold
 * the catch as the load comes through the bottom of its swing. A catch at
 * the top costs 10 s. Six clean bottom catches in 3 minutes pay PAY.job
 * and clear 25 heat; a dirty drop only refunds PAY.petty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 60, CZ = -340;
const NEAR = 300;
const DURATION = 180;
const NEED = 6;
const HOLD_S = 0.6;
const PIVOT_Y = 11.2;
const CABLE = 9.6; // pivot to load centre: bottom of the swing sits at y ~1.6
const AMP = 0.5; // radians
const OMEGA = 0.95; // rad/s: a ~6.6 s swing, two bottom passes per period
const BOTTOM = 0.22; // |angle| under this counts as the bottom (~0.97 s window per pass)
const RING_X0 = CX - 7.5, RING_STEP = 3;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return tint(n, hex);
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

export class AvenueLoadDrop implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private swing = new THREE.Group();
  private rings: InstBatch | null = null;
  private rigger: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb400', size: 10 };
  private live = false;
  private timeLeft = 0;
  private catches = 0;
  private clean = 0;
  private ringIdx = 0;
  private phase = 0;
  private atBottom = false;
  private checkAcc = 0;
  private disposed = false;
  private dirty = false;

  constructor(private game: Game) {
    (game as any).avenueLoadDrop = this;
    this.group.name = 'avenue-load-drop';
    this.game.gfx.scene.add(this.group);
    this.buildCrane();
    this.buildLoad();
    this.buildRigger();
    this.rings = inst.batch('ring', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1.7, 1.7) });
    this.placeRings();
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 8.4, text: 'DROP', color: 0xffb400 });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ - 8 });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ - 8, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX - 6, z: CZ + 1.5, color: 0xff7722 });
    props.add(this.group, 'cones', { x: CX + 6, z: CZ + 1.5, color: 0xff7722 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'avedrop', name: 'AVENUE DROP', glyph: 'D', bg: '#b8860b',
        rows: () => [
          { t: 'Avenue Load Drop', s: this.live ? `Catch ${this.catches}/${NEED} - ${Math.ceil(this.timeLeft)}s left` : 'Catch 6 loads at the bottom of the swing', c: '#ffb400' },
          { t: this.live ? 'Hold in the lit ring at the bottom' : 'Start a drop', s: this.live ? 'A top catch costs 10 s' : `${PAY.petty} dollars entry, ${PAY.job} for 6 clean`, act: () => { if (!this.live) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, catches: this.catches, clean: this.clean, atBottom: this.atBottom, timeLeft: this.live ? Math.ceil(this.timeLeft) : 0 };
  }

  private buildCrane() {
    const mat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 });
    const p: THREE.BufferGeometry[] = [];
    const mz = CZ - 5.5; // mast footprint, south of the pivot
    // chassis + cab
    p.push(part(new THREE.BoxGeometry(4.6, 0.8, 3.4), CX, 0.7, mz, 0xd8a020));
    p.push(part(new THREE.BoxGeometry(4.6, 0.25, 3.4), CX, 1.22, mz, 0x8a6410));
    p.push(part(new THREE.BoxGeometry(1.6, 1.3, 1.9), CX + 1.3, 2.1, mz + 0.2, 0x22455e));
    p.push(part(new THREE.BoxGeometry(1.7, 0.7, 1.95), CX + 1.3, 2.55, mz + 0.2, 0x9fd8e8));
    for (const [wx, wz] of [[CX - 1.7, mz - 1.1], [CX + 1.7, mz - 1.1], [CX - 1.7, mz + 1.1], [CX + 1.7, mz + 1.1]] as const)
      p.push(part(new THREE.CylinderGeometry(0.55, 0.55, 0.4, 12), wx, 0.55, wz, 0x1c1c1e, Math.PI / 2, 0, 0));
    // outriggers
    for (const dx of [-2.9, 2.9]) for (const dz of [-2.2, 2.2]) {
      p.push(part(new THREE.BoxGeometry(1.5, 0.22, 0.3), CX + dx, 0.45, mz + dz, 0x5a5f66, 0, dx > 0 ? Math.PI / 2 : -Math.PI / 2, 0));
      p.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.5), CX + dx * 1.35, 0.25, mz + dz, 0x3a3e44));
    }
    // mast: two rails + cross braces + foot
    for (const dx of [-0.55, 0.55]) p.push(part(new THREE.BoxGeometry(0.3, PIVOT_Y - 1.4, 0.3), CX + dx, 1.4 + (PIVOT_Y - 1.4) / 2, mz, 0xe8b01e));
    for (let i = 0; i < 5; i++) {
      const y = 2.6 + i * 1.7;
      p.push(part(new THREE.BoxGeometry(1.4, 0.18, 0.18), CX, y, mz, 0xb98a12));
      p.push(part(new THREE.BoxGeometry(1.35, 0.16, 0.16), CX, y + 0.85, mz, 0xb98a12, 0, 0, i % 2 ? 0.7 : -0.7));
    }
    p.push(part(new THREE.BoxGeometry(1.7, 0.5, 1.7), CX, PIVOT_Y - 0.25, mz, 0x8a6410));
    // jib: mast head out to the pivot, counter-jib and counterweight behind
    p.push(part(new THREE.BoxGeometry(0.5, 0.5, 6.4), CX, PIVOT_Y + 0.15, mz + 3.2, 0xe8b01e));
    p.push(part(new THREE.BoxGeometry(0.22, 0.22, 6.4), CX - 0.35, PIVOT_Y - 0.45, mz + 3.2, 0xb98a12));
    p.push(part(new THREE.BoxGeometry(0.22, 0.22, 6.4), CX + 0.35, PIVOT_Y - 0.45, mz + 3.2, 0xb98a12));
    p.push(part(new THREE.BoxGeometry(0.4, 0.4, 3.2), CX, PIVOT_Y + 0.05, mz - 1.6, 0xe8b01e));
    p.push(part(new THREE.BoxGeometry(1.5, 1.3, 0.9), CX, PIVOT_Y - 0.5, mz - 3.2, 0x4a4e55));
    p.push(part(new THREE.BoxGeometry(0.9, 0.9, 0.9), CX, PIVOT_Y + 0.85, mz + 3.05, 0xff7722)); // sheave housing at the pivot
    p.push(part(new THREE.CylinderGeometry(0.42, 0.42, 0.5, 12), CX, PIVOT_Y + 0.85, mz + 3.05, 0x22252a, 0, 0, Math.PI / 2));
    const mesh = merged(p, mat);
    if (mesh) this.group.add(mesh);
  }

  private buildLoad() {
    const mat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 });
    const p: THREE.BufferGeometry[] = [];
    // crate: steel shell, amber hazard band, lid rails, four corner lugs
    p.push(part(new THREE.BoxGeometry(2.3, 1.4, 1.7), 0, 0, 0, 0x6e7f8c));
    p.push(part(new THREE.BoxGeometry(2.34, 0.35, 1.74), 0, 0.28, 0, 0xffb400));
    p.push(part(new THREE.BoxGeometry(2.34, 0.22, 1.74), 0, -0.62, 0, 0x39434c));
    p.push(part(new THREE.BoxGeometry(2.36, 0.18, 0.3), 0, 0.72, 0.6, 0x4a545e));
    p.push(part(new THREE.BoxGeometry(2.36, 0.18, 0.3), 0, 0.72, -0.6, 0x4a545e));
    for (const [dx, dz] of [[-1.0, -0.7], [1.0, -0.7], [-1.0, 0.7], [1.0, 0.7]] as const)
      p.push(part(new THREE.BoxGeometry(0.24, 0.3, 0.24), dx, 0.85, dz, 0x2c333a));
    p.push(part(new THREE.BoxGeometry(0.5, 0.5, 0.5), 0, 1.05, 0, 0xff7722)); // hook block
    const mesh = merged(p, mat);
    if (mesh) mesh.position.y = -CABLE;
    this.swing.add(mesh ?? new THREE.Group());
    // cable: thin dark box from pivot to the load (kept in the swing group so it hangs true)
    const cable = new THREE.Mesh(new THREE.BoxGeometry(0.09, CABLE, 0.09), mats.std({ color: 0x22252a, roughness: 0.5, metalness: 0.6 }));
    cable.position.y = -CABLE / 2; cable.castShadow = false;
    this.swing.add(cable);
    this.geos.push(cable.geometry);
    this.swing.position.set(CX, PIVOT_Y, CZ);
    this.group.add(this.swing);
  }

  private buildRigger() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.41));
      m.object.position.set(CX, 0, CZ - 4);
      m.object.rotation.y = Math.PI; // faces the street / the load track
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.rigger = m;
    } catch { this.rigger = null; }
  }

  private placeRings() {
    if (!this.rings) return;
    for (let i = 0; i < NEED; i++) {
      _m.makeTranslation(RING_X0 + i * RING_STEP, 0.06, CZ);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.set(0x666666));
    }
  }

  private paintRings() {
    if (!this.rings) return;
    for (let i = 0; i < NEED; i++) {
      const col = !this.live ? 0x666666 : i < this.catches ? 0x3cdc5a : i === this.ringIdx ? 0xffb400 : 0x8a6a20;
      this.rings.setColorAt(i, _c.set(col));
    }
  }

  private start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'avenue load drop')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.live = true; this.timeLeft = DURATION; this.catches = 0; this.clean = 0; this.ringIdx = 0; this.dirty = false;
    this.phase = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'avenue-load-drop', text: 'Catch 6 loads at the bottom of the swing' });
    this.game.hud.toast('LOAD DROP', `Catch ${NEED} at the bottom - ${PAY.job} dollars for a clean drop`);
    this.paintRings();
  }

  private catchLoad() {
    if (!this.live) return;
    this.catches++;
    if (this.atBottom) {
      this.clean++;
      this.game.hud.toast('CLEAN CATCH', `${this.clean} of ${NEED} at the bottom`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
    } else {
      this.dirty = true;
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('TOP CATCH', 'Caught high - 10 s lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
    }
    this.ringIdx = this.catches;
    if (this.catches >= NEED) this.finish();
    else this.paintRings();
  }

  private finish() {
    const perfect = this.clean >= NEED;
    this.live = false;
    if (perfect) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'avenue load drop - clean' });
      this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
      this.game.bus.emit('mission', { kind: 'pass', id: 'avenue-load-drop' });
      this.game.hud.toast('CLEAN DROP', `+${PAY.job} dollars, 25 heat cleared`);
    } else {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'avenue load drop - dirty' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'avenue-load-drop' });
      this.game.hud.toast('DROPPED HIGH', `+${PAY.petty} dollars, no bonus`);
    }
    this.paintRings();
    this.setHud('');
  }

  private stop(win: boolean) {
    if (!this.live) return;
    this.live = false;
    if (!win) this.game.bus.emit('mission', { kind: 'fail', id: 'avenue-load-drop' });
    this.paintRings();
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) return;
    // The pendulum always swings, live or idle - the load is the clock.
    this.phase += Math.min(dt, 0.05) * OMEGA;
    this.swing.rotation.z = -AMP * Math.sin(this.phase);
    if (this.rigger && cam.distanceToSquared(this.rigger.object.position) < 120 * 120) this.rigger.update(dt);
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!this.live) {
      if (interact && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ - 4)) ** 2 < 36)
        interact.offer({ id: 'avenue-load-drop-start', x: CX, y: 1, z: CZ - 4, r: 5, priority: 4, hold: 1, label: `Work the crane drop - ${PAY.petty} dollars, ${PAY.job} for a clean drop`, act: () => this.start() });
      this.setHud((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49 ? `Work the crane drop - ${PAY.petty} dollars entry` : '');
      return;
    }
    // Live: swing check at 10 Hz only.
    this.timeLeft -= Math.min(dt, 0.05);
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.atBottom = Math.abs(AMP * Math.sin(this.phase)) < BOTTOM;
      this.setHud(`CATCH ${this.catches}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s left - hold at the bottom`);
    }
    if (this.timeLeft <= 0) { this.stop(false); return; }
    if (interact && !this.game.player.vehicle && !this.game.dead) {
      const rx = RING_X0 + this.ringIdx * RING_STEP;
      if ((p.x - rx) ** 2 + (p.z - CZ) ** 2 < 16)
        interact.offer({ id: 'avenue-load-drop-catch', x: rx, y: 1, z: CZ, r: 4, priority: 8, hold: HOLD_S, label: this.atBottom ? 'CATCH IT - at the bottom!' : 'Hold to catch the load', act: () => this.catchLoad() });
    }
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.rings?.dispose(); this.rings = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const g of this.geos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).avenueLoadDrop;
  }
}
