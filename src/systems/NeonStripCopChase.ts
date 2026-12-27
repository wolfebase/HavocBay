import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { props } from '../render/PropKit';

// Neon Strip pursuit - the tail is the score.
// The target loops the x=161.8 / x=167.8 lanes while the cop closes in behind
// it. A mark only counts while the cop is within 8 m behind the target; a
// wide-gap mark costs 10 s. Six tail marks bank PAY.job and raise heat.
// Cars exist only while a run is live; at rest only the PURSUIT neon and a
// 3 m ring show. Kit: one vertex-colour standing mesh (dark chase front,
// siren mast, tail rail), one merged siren glow mesh, one pink trim mesh -
// three materials in total. PropKit: neon PURSUIT + lamp, floodlight, cones.
const CX = 176, CZ = 287;
const NORTH_LANE = 161.8, SOUTH_LANE = 167.8;
const NEAR = 300;
const NEED = 6;
const RUN_S = 150;
const TAIL_M = 8; // cop must be within this, behind the target, for a mark
const WP: readonly (readonly [number, number])[] = [
  [NORTH_LANE, 262], [SOUTH_LANE, 262], [SOUTH_LANE, 312], [NORTH_LANE, 312],
]; // 0 north, 1 swing east, 2 south, 3 swing west

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(g.toNonIndexed(), hex));
}

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  return geo;
}

export class NeonStripCopChase implements System {
  static anchor = { x: 176, z: 287, r: 50 };
  private group = new THREE.Group();
  private runProps = new THREE.Group();
  private disposed = false;
  private active = false;
  private quarry: Vehicle | null = null;
  private cop: Vehicle | null = null;
  private wp = 0;
  private marks = 0;
  private left = 0;
  private markCd = 0;
  private acc = 0; // 10 Hz steer tick while live
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff3df0', size: 9 };
  private ring: InstHandle;
  private glowMat = mats.unique({ color: 0x2a2a22, emissive: 0xffc23f, emissiveIntensity: 1.2, roughness: 0.4 });
  private trimMat = mats.uniqueBasic({ color: 0xff3df0 });
  private lastGlowHex = 0xffc23f;
  private lastGlowInt = -1;
  private ownMeshes: THREE.Mesh[] = [];

  constructor(private game: Game) {
    (game as any).neonStripCopChase = this;
    this.group.name = 'neon-strip-cop-chase';
    this.runProps.name = 'neon-strip-run-props';
    this.runProps.visible = false;
    this.group.add(this.runProps);
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff3df0, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9ef5;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildKit() {
    const standing: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const trim: THREE.BufferGeometry[] = [];
    const FX = CX - 1.5; // west face of the front, on the pavement by the 164 road
    // Dark chase front: panel, cheeks, plinth, posts and chevron blocks.
    part(standing, new THREE.BoxGeometry(0.3, 3.6, 9), 0x14161d, FX, 1.8, CZ);
    part(standing, new THREE.BoxGeometry(0.9, 0.35, 9.4), 0x232730, FX, 0.18, CZ);
    part(standing, new THREE.BoxGeometry(0.5, 0.3, 9.2), 0x2b3038, FX, 3.75, CZ);
    part(standing, new THREE.BoxGeometry(0.55, 3.6, 0.3), 0x1c2028, FX + 0.15, 1.8, CZ - 4.5);
    part(standing, new THREE.BoxGeometry(0.55, 3.6, 0.3), 0x1c2028, FX + 0.15, 1.8, CZ + 4.5);
    for (let i = 0; i < 5; i++) {
      const z = CZ - 3.6 + i * 1.8;
      part(standing, new THREE.BoxGeometry(0.08, 0.7, 1.3), i % 2 ? 0x35e0ff : 0xff3df0, FX - 0.17, 0.85, z);
      part(standing, new THREE.BoxGeometry(0.08, 0.5, 1.3), i % 2 ? 0xff3df0 : 0x35e0ff, FX - 0.17, 3.15, z);
    }
    // Siren mast behind the front, with its lamp head in the glow mesh.
    part(standing, new THREE.CylinderGeometry(0.09, 0.13, 5.4, 8), 0x3a4048, CX + 2.2, 2.7, CZ - 4.2);
    part(standing, new THREE.BoxGeometry(0.7, 0.16, 0.16), 0x2b3038, CX + 2.2, 5.25, CZ - 4.2);
    part(standing, new THREE.BoxGeometry(0.5, 0.5, 0.5), 0x1c2028, CX + 2.2, 5.0, CZ - 4.2);
    part(standing, new THREE.BoxGeometry(0.8, 0.3, 0.8), 0x2b3038, CX + 2.2, 0.15, CZ - 4.2);
    // Tail rail: cyan bar on posts running the front, pink trim along its top.
    part(standing, new THREE.BoxGeometry(0.12, 0.12, 10.4), 0x35e0ff, FX, 1.25, CZ);
    for (let i = 0; i < 5; i++) part(standing, new THREE.BoxGeometry(0.12, 1.25, 0.12), 0x3a4048, FX, 0.63, CZ - 4.8 + i * 2.4);
    part(standing, new THREE.BoxGeometry(0.4, 0.9, 0.4), 0x2b3038, CX - 1, 0.45, CZ + 5.8);
    part(standing, new THREE.BoxGeometry(0.4, 0.9, 0.4), 0x2b3038, CX + 3, 0.45, CZ - 5.8);
    // Glow: siren head, mast beacon and a warm front lamp (one pulsing material).
    part(glow, new THREE.BoxGeometry(0.5, 0.28, 0.34), 0xff3344, CX + 2.2, 5.32, CZ - 4.35);
    part(glow, new THREE.BoxGeometry(0.5, 0.28, 0.34), 0xff3344, CX + 2.2, 5.32, CZ - 4.05);
    part(glow, new THREE.BoxGeometry(0.2, 0.18, 0.2), 0xffc23f, CX + 2.2, 4.7, CZ - 4.2);
    part(glow, new THREE.BoxGeometry(0.1, 0.5, 8.6), 0xffe9a8, FX - 0.18, 2.5, CZ);
    // Pink trim: front top and bottom edges, rail cap and mast tip.
    part(trim, new THREE.BoxGeometry(0.06, 0.09, 9.1), 0xff3df0, FX - 0.17, 3.92, CZ);
    part(trim, new THREE.BoxGeometry(0.06, 0.09, 9.1), 0xff3df0, FX - 0.17, 0.38, CZ);
    part(trim, new THREE.BoxGeometry(0.16, 0.06, 10.5), 0xff3df0, FX, 1.34, CZ);
    part(trim, new THREE.BoxGeometry(0.26, 0.1, 0.26), 0xff3df0, CX + 2.2, 5.45, CZ - 4.2);
    const standingGeo = merged(standing);
    if (standingGeo) {
      const mesh = new THREE.Mesh(standingGeo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh); this.ownMeshes.push(mesh);
    }
    const glowGeo = merged(glow);
    if (glowGeo) {
      const mesh = new THREE.Mesh(glowGeo, this.glowMat);
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh); this.ownMeshes.push(mesh);
    }
    const trimGeo = merged(trim);
    if (trimGeo) {
      const mesh = new THREE.Mesh(trimGeo, this.trimMat);
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh); this.ownMeshes.push(mesh);
    }
    // Rest of the show: pink PURSUIT neon on the front (always), run props only while live.
    props.add(this.group, 'neon', { x: FX - 0.28, y: 2.55, z: CZ, rotY: -Math.PI / 2, text: 'PURSUIT', color: 0xff3df0 });
    props.add(this.runProps, 'lamp', { x: CX + 2.5, z: CZ + 5.6, rotY: Math.PI / 2, color: 0xffd98a });
    props.add(this.runProps, 'floodlight', { x: CX + 2.5, z: CZ - 5.6, rotY: -Math.PI / 2, color: 0xffe9a8 });
    props.add(this.runProps, 'cones', { x: CX + 1, z: CZ + 6.4, rotY: Math.PI / 2, color: 0xff7a1a });
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'neon strip pursuit')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start a pursuit`);
      return;
    }
    this.quarry = this.game.spawnVehicle('sports', new THREE.Vector3(NORTH_LANE, 0.9, 316), Math.PI, 0xd8121f);
    this.cop = this.game.spawnVehicle('police', new THREE.Vector3(NORTH_LANE, 0.9, 336), Math.PI);
    if (!this.quarry || !this.cop) { this.cleanCars(); return; }
    this.quarry.driver = 'ai'; this.cop.driver = 'ai';
    this.cop.siren = true; this.cop.headlightsOn = true;
    this.quarry.input.handbrake = false; this.cop.input.handbrake = false;
    this.wp = 0; this.marks = 0; this.markCd = 0;
    this.left = RUN_S;
    this.active = true;
    this.runProps.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-cop-chase', text: 'Mark the cop on the target tail' });
    this.game.hud.toast('PURSUIT START', 'Mark only while the cop is on the tail');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop() { this.end(false, 'Pursuit over'); }

  private end(ok: boolean, why: string) {
    if (!this.active && !this.quarry && !this.cop) return;
    this.active = false;
    this.cleanCars();
    this.runProps.visible = false;
    this.setHud('');
    if (ok) this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-cop-chase' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'neon-strip-cop-chase' });
    this.game.hud.toast(ok ? 'PURSUIT BANKED' : 'PURSUIT LOST', why);
  }

  private cleanCars() {
    for (const v of [this.quarry, this.cop]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        v.siren = false; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.quarry = null; this.cop = null;
  }

  private steerTo(v: Vehicle, tx: number, tz: number, target: number): number {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const dist = Math.hypot(dx, dz);
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
    v.input.throttle = Math.abs(off) > 1.9 ? -0.4 : v.speed < target ? 0.9 : v.speed > target + 2 ? -0.35 : 0.3;
    return dist;
  }

  // Tail = cop within TAIL_M behind the target's nose, not just near it.
  private onTail(): boolean {
    const q = this.quarry, c = this.cop;
    if (!q || !c || q.destroyed || c.destroyed) return false;
    const dx = c.position.x - q.position.x, dz = c.position.z - q.position.z;
    if (dx * dx + dz * dz > TAIL_M * TAIL_M) return false;
    return dx * Math.sin(q.yaw) + dz * Math.cos(q.yaw) < 0; // cop on the rear side
  }

  private tickSteer() {
    const q = this.quarry, c = this.cop;
    if (q && !q.destroyed) {
      const w = WP[this.wp];
      if (this.steerTo(q, w[0], w[1], 12) < 6) this.wp = (this.wp + 1) % WP.length;
    }
    if (c && !c.destroyed && q && !q.destroyed) {
      const gap = Math.hypot(c.position.x - q.position.x, c.position.z - q.position.z);
      // Aim at a point 6 m behind the target: the cop closes, then holds the tail.
      this.steerTo(c, q.position.x - Math.sin(q.yaw) * 6, q.position.z - Math.cos(q.yaw) * 6, gap > TAIL_M ? 15 : 12);
    } else if (c && !c.destroyed) {
      c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true;
    }
  }

  private mark() {
    if (!this.active || this.markCd > 0) return;
    this.markCd = 1.5;
    if (!this.onTail()) {
      this.left -= 10;
      this.game.wanted.addHeat(5);
      this.game.hud.toast('WIDE GAP', 'Cop is not on the tail - 10 s lost');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      return;
    }
    this.marks++;
    this.game.wanted.addHeat(15); // a lane mark: the heat follows the cop in
    this.game.hud.toast('TAIL MARK', `${this.marks}/${NEED} - glued to the tail`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    if (this.marks >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon strip tail marks' });
      this.game.wanted.addHeat(30);
      this.end(true, `6 tail marks banked - +${PAY.job} dollars`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.setHud(''); return; }
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    // Siren lamp pulses only while the glow values actually change (quantised).
    const wantHex = this.active ? 0xff3344 : 0xffc23f;
    if (wantHex !== this.lastGlowHex) { this.glowMat.emissive.setHex(wantHex); this.lastGlowHex = wantHex; }
    const pulse = this.active ? 0.7 + Math.sin(this.game.time * 9) * 0.5 : 0.7 + Math.sin(this.game.time * 2) * 0.3;
    const wantInt = Math.round((this.active ? 2.2 + pulse : pulse) * 10) / 10;
    if (wantInt !== this.lastGlowInt) { this.glowMat.emissiveIntensity = wantInt; this.lastGlowInt = wantInt; }
    const p = this.game.player.position;
    const nearFront = !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 7;
    if (!this.active) {
      if (nearFront) {
        (this.game as any).interact?.offer({ id: 'neon-strip-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Start a pursuit - ${PAY.petty} dollars - ${NEED} tail marks`, act: () => this.start() });
        this.setHud('PURSUIT - tap to start');
      } else this.setHud('');
      return;
    }
    this.left -= d;
    this.markCd = Math.max(0, this.markCd - d);
    if (this.left <= 0) { this.end(false, 'The pursuit ran cold'); return; }
    this.acc += d;
    if (this.acc >= 0.1) { this.acc = 0; this.tickSteer(); }
    this.game.frameBlips.push(this.blip);
    if (nearFront) {
      const tail = this.onTail();
      (this.game as any).interact?.offer({ id: 'neon-strip-mark', x: CX, y: 1, z: CZ, r: 7, priority: 5,
        label: tail ? `TAIL MARK now - ${this.marks}/${NEED}` : `Mark the tail - ${this.marks}/${NEED} - wait for the cop`,
        act: () => this.mark() });
    }
    this.setHud(`TAIL MARK ${this.marks}/${NEED} - ${Math.ceil(this.left)}s - ${this.onTail() ? 'TAIL! mark now' : 'cop closing in'}`);
  }

  debug() {
    const q = this.quarry, c = this.cop;
    return { active: this.active, visible: this.group.visible, marks: this.marks, onTail: this.onTail(),
      gap: q && c && !q.destroyed && !c.destroyed ? Math.round(Math.hypot(c.position.x - q.position.x, c.position.z - q.position.z) * 10) / 10 : -1,
      left: Math.max(0, Math.ceil(this.left)), target: !!q, cop: !!c };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.cleanCars();
    this.runProps.visible = false;
    this.ring.remove();
    this.glowMat.dispose();
    this.trimMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    // Only own merged geometries; PropKit shares its geometry with everyone.
    for (const m of this.ownMeshes) m.geometry.dispose();
    this.ownMeshes.length = 0;
    delete (this.game as any).neonStripCopChase;
  }
}
