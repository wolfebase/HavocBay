// clearing: 48
/**
 * S2646 - Root Tunnel Tag: the farmer sweeps, you vanish.
 * A lamp cone sweeps one root tunnel at a time; hide in a dark tunnel
 * behind the sweep. Entry PAY.petty at the stall, 4 minutes, survive 4
 * sweeps for PAY.job, 4 with no sighting for PAY.score. Caught in the
 * cone adds 30 heat. Flat plot (300, -2330), ground y 77.2, open 19:00-23:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 300, CZ = -2330, GY = 77.2, NEAR = 300;
const VIEW = 14, HALF = 0.55, RUN_TIME = 240, GOAL_SWEEPS = 4;
const LANES: readonly number[] = [-10.5, -3.5, 3.5, 10.5];
const HIDES: readonly (readonly [number, number])[] = [[-8, -10.5], [8, -3.5], [-8, 3.5], [8, 10.5]];
const STALL: readonly [number, number] = [12, 19];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, arr = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0): void {
  const gg = g.toNonIndexed();
  if (rx) gg.rotateX(rx); if (ry) gg.rotateY(ry); if (rz) gg.rotateZ(rz);
  gg.scale(sx, sy, sz); gg.translate(x, y, z);
  list.push(tint(gg, hex));
}
function mergedMesh(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

export class RootTunnelTag implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private farmer: CharacterModel;
  private cone: THREE.Mesh;
  private coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.28, depthWrite: false });
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private cols: RAPIER.Collider[] = [];
  private running = false;
  private timeLeft = RUN_TIME;
  private sweeps = 0;
  private catches = 0;
  private seen = false;
  private alert = 0;
  private sees = false;
  private seeT = 0;
  private fx = -15;
  private fz = LANES[0];
  private dir = 1;
  private lane = 0;
  private hideIdx = -1;
  private lastRingState = -2;

  constructor(private game: Game) {
    (game as any).rootTunnelTag = this;
    this.group.name = 'root-tunnel-tag';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.group.position.set(CX, y, CZ); else this.group.position.set(CX, GY, CZ); } catch { this.group.position.set(CX, GY, CZ); }
    game.gfx.scene.add(this.group);
    this.build();
    this.farmer = new CharacterModel(MODELS.man);
    this.farmer.applyLook(randomLook('worker', false, () => 0.3));
    this.farmer.object.position.set(this.fx, 0, this.fz);
    this.farmer.whenReady.then(() => this.farmer.play('idle', 0)).catch(() => {});
    this.group.add(this.farmer.object);
    this.cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), this.coneMat);
    this.cone.position.set(this.fx, 0.08, this.fz);
    this.group.add(this.cone);
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.8, 1.8, 1.8) });
    for (let i = 0; i < HIDES.length; i++) {
      _m.compose(_p.set(HIDES[i][0], 0.06, HIDES[i][1]), _q.identity(), _s);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _col.setHex(0x3cdc5a));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'root-tunnel-tag', name: 'ROOT TAG', glyph: 'R', bg: '#4a3a12',
        rows: () => [
          { t: 'Root Tunnel Tag', s: this.running ? `${this.sweeps}/4 sweeps - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 19:00-23:00 - entry ${PAY.petty} dollars` : 'Closed - opens 19:00', c: '#ffd23f' },
          { t: 'Start a round', s: this.running ? 'Round live - hide in a ring' : `Survive 4 sweeps for ${PAY.job} dollars, unseen for ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 23; }
  busy(): boolean { return this.running; }

  private build() {
    const walls: THREE.BufferGeometry[] = [];
    const segs: readonly (readonly [number, number, number, number])[] = [
      [0, -14, 32, 0.8], [0, 14, 32, 0.8], [-16, 0, 0.8, 28], [16, 0, 0.8, 28],
      [-9, -7, 14, 0.7], [9, -7, 14, 0.7], [-13, 0, 6, 0.7], [5, 0, 22, 0.7], [-5, 7, 22, 0.7], [13, 7, 6, 0.7],
    ];
    for (const [x, z, w, d] of segs) {
      part(walls, new THREE.BoxGeometry(w, 2.4, d), 0x6b4a26, x, 1.2, z);
      part(walls, new THREE.BoxGeometry(w + 0.3, 0.35, d + 0.3), 0x4a3318, x, 2.55, z);
      part(walls, new THREE.BoxGeometry(0.9, 1.4, 0.9), 0x5a3d1e, x - w / 2 + 0.6, 3.1, z);
      part(walls, new THREE.BoxGeometry(0.9, 1.1, 0.9), 0x7d5226, x + w / 2 - 0.6, 2.95, z);
      try {
        const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, 1.3, d / 2).setTranslation(CX + x, GY + 1.3, CZ + z));
        this.cols.push(c);
      } catch { /* collider optional */ }
    }
    // Ground pad, root bumps and glowing mushrooms along the tunnels.
    const decor: THREE.BufferGeometry[] = [];
    part(decor, new THREE.CylinderGeometry(20, 21, 0.18, 28), 0x4a3d22, 0, 0.09, 0);
    for (let i = 0; i < 14; i++) {
      const x = -15 + (i % 7) * 5 + (i % 2), z = LANES[i % 4] + (i % 3 - 1) * 2.4;
      part(decor, new THREE.SphereGeometry(0.28, 8, 6), 0xffd23f, x, 0.25, z);
      part(decor, new THREE.CylinderGeometry(0.05, 0.05, 0.35, 6), 0xd8cbb0, x, 0.18, z);
    }
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.3;
      part(decor, new THREE.CylinderGeometry(0.22, 0.32, 2.6, 8), 0x5a3d1e, Math.cos(a) * 19, 1.3, Math.sin(a) * 19);
      part(decor, new THREE.SphereGeometry(2.0, 10, 8), 0x2f5a24, Math.cos(a) * 19, 3.8, Math.sin(a) * 19);
    }
    const maze = mergedMesh(walls); if (maze) { maze.userData.hero = true; this.group.add(maze); }
    const pad = mergedMesh(decor); if (pad) this.group.add(pad);
    props.add(this.group, 'stall', { x: STALL[0], z: STALL[1], rotY: 0.4, text: 'ROOT TAG', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 20, z: 18 });
    props.add(this.group, 'floodlight', { x: -18, z: 17, rotY: 0.6 });
    props.add(this.group, 'tent', { x: -19, z: -17, rotY: 0.5, color: 0xffd23f });
  }

  private start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('CLOSED', 'Root Tag opens at 19:00'); return; }
    if (!charge(this.game, PAY.petty, 'root tunnel tag entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.running = true; this.timeLeft = RUN_TIME; this.sweeps = 0; this.catches = 0;
    this.seen = false; this.alert = 0; this.sees = false; this.seeT = 0;
    this.lane = 0; this.dir = 1; this.fx = -15; this.fz = LANES[0];
    this.game.hud.toast('ROOT TUNNEL TAG', 'Survive 4 lamp sweeps - hide in a ring');
    this.game.bus.emit('mission', { kind: 'start', id: 'root-tunnel-tag', text: 'Survive 4 lamp sweeps' });
  }

  private stop(win: boolean) {
    if (!this.running) return;
    this.running = false; this.alert = 0; this.sees = false;
    this.setHud('');
    if (win) {
      const amount = this.seen || this.catches > 0 ? PAY.job : PAY.score;
      this.game.bus.emit('cash', { amount, reason: 'root tunnel tag' });
      this.game.hud.toast(this.seen ? 'SURVIVED THE SWEEPS' : 'UNSEEN', `+${amount} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'root-tunnel-tag' });
    } else {
      this.game.hud.toast('TAG FAILED', this.catches > 0 ? 'Too many sightings' : 'The sweeps outlasted you');
      this.game.bus.emit('mission', { kind: 'fail', id: 'root-tunnel-tag' });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sightCheck() {
    const p = this.game.player.position;
    const px = p.x - CX, pz = p.z - CZ;
    let hide = -1;
    if (!this.game.player.vehicle) {
      const holding = this.game.input.down('KeyE') || this.game.player.crouch;
      for (let i = 0; i < HIDES.length; i++) {
        const dx = px - HIDES[i][0], dz = pz - HIDES[i][1];
        if (dx * dx + dz * dz < 2.9 && holding) { hide = i; break; }
      }
    }
    this.hideIdx = hide;
    if (hide >= 0) { this.sees = false; return; }
    const dx = px - this.fx, dz = pz - this.fz;
    const dist = Math.hypot(dx, dz);
    const yaw = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    const off = Math.atan2(dx, dz) - yaw;
    const inCone = dist < VIEW && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
    this.sees = inCone && los(this.game, _eye.set(CX + this.fx, GY + 1.6, CZ + this.fz), _you.set(p.x, p.y + 0.6, p.z));
    if (this.sees) this.seen = true;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    const near = cdx * cdx + cdz * cdz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.game.frameBlips.push(this.blip);
    const d = Math.min(dt, 0.05);
    const speed = this.running ? 3.4 : 1.3;
    this.fx += this.dir * speed * d;
    if (this.fx > 15 || this.fx < -15) {
      if (this.running) this.sweeps++;
      this.fx = Math.max(-15, Math.min(15, this.fx));
      this.lane = (this.lane + 1) % LANES.length;
      this.fz = LANES[this.lane];
      this.dir = -this.dir;
      if (this.running && this.sweeps >= GOAL_SWEEPS) this.stop(true);
    }
    const yaw = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    this.farmer.object.position.set(this.fx, 0, this.fz);
    this.farmer.object.rotation.y = yaw;
    this.farmer.locomote(speed);
    if (cdx * cdx + cdz * cdz < 14400) this.farmer.update(dt);
    this.cone.position.set(this.fx, 0.08, this.fz);
    this.cone.rotation.y = yaw;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.stop(false); return; }
      if (this.game.player.vehicle) { this.stop(false); return; }
      this.seeT -= d;
      (this.game as any).interact?.line?.('Hide', 1);
      if (this.seeT <= 0) { this.seeT = 0.2; this.sightCheck(); }
      this.alert = Math.max(0, Math.min(1, this.alert + (this.sees ? 1.4 : -0.5) * d));
      if (this.alert >= 1) {
        this.alert = 0; this.catches++; this.seen = true;
        this.game.wanted.addHeat(30);
        this.game.hud.toast('CAUGHT IN THE CONE', '+30 heat');
      }
      const ringState = this.hideIdx >= 0 ? 1 : 0;
      if (ringState !== this.lastRingState) {
        this.lastRingState = ringState;
        for (let i = 0; i < HIDES.length; i++) this.rings.setColorAt(i, _col.setHex(i === this.hideIdx ? 0xffd23f : 0x3cdc5a));
      }
      this.coneMat.color.setHex(this.alert > 0.6 ? 0xff4433 : this.alert > 0.05 ? 0xffc833 : 0x66ff99);
      this.setHud(`Sweeps ${this.sweeps}/4 - ${Math.ceil(this.timeLeft)}s left${this.hideIdx >= 0 ? ' - HIDDEN' : this.sees ? ' - IN THE LIGHT!' : ''}`);
    } else {
      this.coneMat.color.setHex(0x66ff99);
      if (this.lastRingState !== 0) {
        this.lastRingState = 0;
        for (let i = 0; i < HIDES.length; i++) this.rings.setColorAt(i, _col.setHex(0x3cdc5a));
      }
      this.setHud('');
      if (this.open() && !this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        const sx = CX + STALL[0], sz = CZ + STALL[1];
        if ((p.x - sx) ** 2 + (p.z - sz) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'root-tunnel-tag', x: sx, y: GY + 1, z: sz, r: 4, priority: 3,
            label: `Root Tunnel Tag - entry ${PAY.petty} dollars`,
            act: () => this.start(),
          });
        }
      }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, sweeps: this.sweeps, timeLeft: Math.ceil(this.timeLeft), open: this.open(), farmer: { x: CX + this.fx, z: CZ + this.fz }, alert: Math.round(this.alert * 100) / 100 };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.rings.dispose();
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
    this.cone.geometry.dispose();
    this.coneMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).rootTunnelTag;
  }
}
