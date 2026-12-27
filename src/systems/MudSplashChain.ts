import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { keyHintCap } from '../ui/KeyHint';

const CX = -1200, CZ = -1800;
const CANON_X = -1214, CANON_Z = -1800;
const OPEN = 10, CLOSE = 20, RUN_S = 240, NEAR = 300;
const PUMP_S = 2, CHAIN_DELAY = 0.8, CHAIN_R = 3.2, OVERHEAT_SHOTS = 5, OVERHEAT_S = 3;
const SPLAT_N = 320;

interface Ped { m: CharacterModel; x: number; y: number; z: number; splashed: boolean; pending: boolean; }
interface Pending { ped: Ped; t: number; }

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0) {
  if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class MudSplashChain implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 39.3;
  private peds: Ped[] = [];
  private pivot = new THREE.Group();
  private barrel = new THREE.Group();
  private rings!: InstBatch;
  private cannonRing: ReturnType<typeof inst.add> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CANON_X, z: CANON_Z, color: '#a86a2e', size: 8 };
  private sPos!: THREE.BufferAttribute;
  private sVel = new Float32Array(SPLAT_N * 3);
  private sLife = new Float32Array(SPLAT_N);
  private sHead = 0;
  private yaw = Math.PI / 2;
  private active = false;
  private left = 0;
  private splashed = 0;
  private chain = 0; private mult = 1; private bonusPaid = false;
  private paidJob = false; private paidScore = false;
  private shots = 0; private cool = 0;
  private pending: Pending[] = [];
  private proj = { on: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
  private projMesh!: THREE.Mesh;
  private soundCd = 0;

  constructor(private game: Game) {
    (game as any).mudSplashChain = this;
    this.group.name = 'mud-splash-chain';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.build();
    this.buildPeds();
    this.buildPoints();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#d9a85e;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const py = this.ground(-1212, -1813);
    // 20 x 16 m mud pit: sunken rim, wet surface, churned clods, banks
    part(parts, new THREE.BoxGeometry(20, 0.5, 16), 0x5a3d22, -1212, py - 0.25, -1813);
    part(parts, new THREE.BoxGeometry(19, 0.18, 15), 0x6b4a28, -1212, py + 0.05, -1813);
    part(parts, new THREE.BoxGeometry(20.6, 0.7, 0.7), 0x7a5a32, -1212, py + 0.2, -1820.8);
    part(parts, new THREE.BoxGeometry(20.6, 0.7, 0.7), 0x7a5a32, -1212, py + 0.2, -1805.2);
    part(parts, new THREE.BoxGeometry(0.7, 0.7, 16.6), 0x7a5a32, -1222.1, py + 0.2, -1813);
    part(parts, new THREE.BoxGeometry(0.7, 0.7, 16.6), 0x7a5a32, -1201.9, py + 0.2, -1813);
    for (let i = 0; i < 18; i++) {
      const x = -1220 + (i % 6) * 3.4 + ((i * 7) % 3) * 0.4, z = -1818 + Math.floor(i / 6) * 4.5 + ((i * 5) % 2);
      part(parts, new THREE.SphereGeometry(0.32 + (i % 3) * 0.12, 8, 6), i % 2 ? 0x4a3018 : 0x7d5a30, x, py + 0.2, z);
    }
    // grass bank, fence posts, hose coil
    part(parts, new THREE.BoxGeometry(24, 0.25, 3), 0x4d7a33, -1212, py - 0.05, -1822);
    for (let i = 0; i < 8; i++) part(parts, new THREE.BoxGeometry(0.18, 1.1, 0.18), 0x6e4f2c, -1222 + i * 2.9, py + 0.55, -1821);
    for (let i = 0; i < 3; i++) part(parts, new THREE.TorusGeometry(0.45, 0.09, 6, 12), 0x2f4a3a, -1218 + i * 1.2, py + 0.35, -1806.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // cannon: base, pivot, barrel, hose, counterweight
    const cy = this.ground(CANON_X, CANON_Z);
    const cp: THREE.BufferGeometry[] = [];
    part(cp, new THREE.CylinderGeometry(1.15, 1.35, 0.7, 12), 0x4a4f55, CANON_X, cy + 0.35, CANON_Z);
    part(cp, new THREE.CylinderGeometry(0.55, 0.65, 0.9, 10), 0x6b7178, CANON_X, cy + 1.1, CANON_Z);
    part(cp, new THREE.BoxGeometry(2.2, 0.4, 0.8), 0xb0482e, CANON_X - 1.1, cy + 1.5, CANON_Z);
    const cg = mergeGeometries(cp, false); cp.forEach((g) => g.dispose());
    if (cg) { const m = new THREE.Mesh(cg, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 })); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    this.pivot.position.set(CANON_X, cy + 1.55, CANON_Z);
    const bp: THREE.BufferGeometry[] = [];
    part(bp, new THREE.CylinderGeometry(0.32, 0.42, 2.6, 12), 0xb0482e, 0, 0, 1.3, 0, Math.PI / 2);
    part(bp, new THREE.CylinderGeometry(0.45, 0.45, 0.35, 12), 0x8a3520, 0, 0, 2.6, 0, Math.PI / 2);
    part(bp, new THREE.CylinderGeometry(0.16, 0.16, 1.6, 8), 0x2f4a3a, 0.3, -0.3, 0.4, 0, Math.PI / 2.6);
    const bg = mergeGeometries(bp, false); bp.forEach((g) => g.dispose());
    if (bg) { const m = new THREE.Mesh(bg, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 })); this.barrel.add(m); }
    this.barrel.position.set(0, 0, 0);
    this.pivot.add(this.barrel); this.pivot.rotation.y = this.yaw;
    this.group.add(this.pivot);
    this.projMesh = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), mats.std({ color: 0x5a3d22, roughness: 0.9 }));
    this.projMesh.visible = false; this.group.add(this.projMesh);
    // dressing: tent, stall, barrels, lamp on the meadow edge
    props.add(this.group, 'tent', { x: -1220, y: this.ground(-1220, -1791), z: -1791, rotY: 0.3, color: 0xb0482e });
    props.add(this.group, 'stall', { x: -1196, y: this.ground(-1196, -1788), z: -1788, rotY: Math.PI, text: 'MUD DAY', color: 0xa86a2e });
    props.add(this.group, 'barrels', { x: -1218, y: this.ground(-1218, -1789), z: -1789, rotY: 0.5, color: 0x7a5a30 });
    props.add(this.group, 'lamp', { x: -1210, y: this.ground(-1210, -1789), z: -1789, color: 0xffd23f });
    props.add(this.group, 'barrier', { x: -1208, y: this.ground(-1208, -1792), z: -1792, rotY: 0.2, color: 0xd8322a });
    this.cannonRing = inst.add('ring', { x: CANON_X, y: this.ground(CANON_X, CANON_Z) + 0.08, z: CANON_Z, scale: 2.4, color: 0xa86a2e, owner: this.group });
    this.rings = inst.batch('shadow', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9), color: 0x3a2410 });
    for (const h of this.rings.handles) h.setVisible(false);
  }

  private buildPeds() {
    const rows = [-1206, -1202, -1198];
    let i = 0;
    for (const x of rows) for (let k = 0; k < 4; k++, i++) {
      const z = -1806 + k * 4, y = this.ground(x, z);
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.15 + i * 0.13));
      m.object.position.set(x, y, z); m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ m, x, y, z, splashed: false, pending: false });
    }
  }

  private buildPoints() {
    const geo = new THREE.BufferGeometry();
    this.sPos = new THREE.BufferAttribute(new Float32Array(SPLAT_N * 3), 3);
    this.sPos.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < SPLAT_N; i++) this.sPos.setXYZ(i, 0, -100, 0);
    geo.setAttribute('position', this.sPos);
    const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0x5a3d22, size: 0.22, sizeAttenuation: true, depthWrite: false, transparent: true, opacity: 0.95 }));
    pts.frustumCulled = false; pts.renderOrder = 5;
    this.group.add(pts);
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'mud cannon entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.active = true; this.left = RUN_S; this.splashed = 0; this.chain = 0; this.mult = 1;
    this.bonusPaid = false; this.paidJob = false; this.paidScore = false; this.shots = 0; this.cool = 0;
    this.pending.length = 0; this.proj.on = false; this.projMesh.visible = false;
    for (const p of this.peds) { p.splashed = false; p.pending = false; if (p.m.ready) p.m.play('idle', 0); }
    for (const h of this.rings.handles) h.setVisible(false);
    this.game.hud.toast('MUD SPLASH', `Aim with A and D - ${keyHintCap('E', true)} to pump and fire`);
    this.game.bus.emit('mission', { kind: 'start', id: 'mud-splash-chain', text: 'Splash the meadow crowd' });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.pending.length = 0; this.proj.on = false; this.projMesh.visible = false;
    this.setHud(''); this.game.bus.emit('mission', { kind: 'abandon', id: 'mud-splash-chain' });
  }

  busy(): boolean { return this.active; }

  private fire() {
    if (!this.active || this.proj.on || this.cool > 0) return;
    if (this.shots >= OVERHEAT_SHOTS) { this.cool = OVERHEAT_S; this.shots = 0; this.game.hud.toast('CANNON OVERHEATS', 'Cooling down'); return; }
    this.shots++;
    const cy = this.ground(CANON_X, CANON_Z);
    const dx = Math.sin(this.yaw), dz = Math.cos(this.yaw);
    this.proj = { on: true, x: CANON_X + dx * 2.6, y: cy + 1.7, z: CANON_Z + dz * 2.6, vx: dx * 16, vy: 5.2, vz: dz * 16 };
    this.projMesh.visible = true;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', { volume: 0.35, position: _v.set(this.proj.x, this.proj.y, this.proj.z) });
  }

  private burst(x: number, y: number, z: number, n: number) {
    for (let k = 0; k < n; k++) {
      const i = this.sHead; this.sHead = (this.sHead + 1) % SPLAT_N;
      const a = Math.random() * Math.PI * 2, r = 1.5 + Math.random() * 3.5;
      this.sVel[i * 3] = Math.cos(a) * r; this.sVel[i * 3 + 1] = 3.5 + Math.random() * 4; this.sVel[i * 3 + 2] = Math.sin(a) * r;
      this.sPos.setXYZ(i, x, y, z); this.sLife[i] = 0.7 + Math.random() * 0.5;
    }
    this.sPos.needsUpdate = true;
  }

  private splashPed(p: Ped, fromChain: boolean) {
    if (p.splashed) return;
    p.splashed = true; p.pending = false; this.splashed++;
    this.chain++; this.mult = this.chain >= 4 ? 4 : this.chain >= 3 ? 2 : 1;
    if (p.m.ready) p.m.play('hit', 0.05, true);
    this.burst(p.x, p.y + 1.1, p.z, 26);
    const idx = this.peds.indexOf(p);
    if (idx >= 0) { _m.makeTranslation(p.x, p.y + 0.06, p.z); this.rings.setMatrixAt(idx, _m); this.rings.handles[idx].setVisible(true); }
    this.pending.push({ ped: p, t: CHAIN_DELAY });
    if (this.chain >= 4 && !this.bonusPaid) {
      this.bonusPaid = true;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'mud chain bonus' });
      this.game.wanted.addHeat(20);
      this.game.hud.toast(`CHAIN x${this.mult}`, `+${PAY.petty} dollars - a witness saw the mud`);
    }
    if (this.splashed >= 10 && !this.paidJob) { this.paidJob = true; this.game.bus.emit('cash', { amount: PAY.job, reason: 'ten muddy meadow-goers' }); this.game.hud.toast('10 SPLASHED', `+${PAY.job} dollars`); }
    if (this.splashed >= 14 && !this.paidScore) { this.paidScore = true; this.game.bus.emit('cash', { amount: PAY.score, reason: 'fourteen muddy meadow-goers' }); this.game.hud.toast('14 SPLASHED', `+${PAY.score} dollars`); }
    if (this.splashed >= this.peds.length) this.finish(true);
  }

  private finish(win: boolean) {
    if (!this.active) return;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'mud-splash-chain' });
    this.game.hud.toast(win ? 'MEADOW MUDDY' : 'TIME UP', `${this.splashed} of ${this.peds.length} splashed - best chain x${this.mult}`);
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN && hour < CLOSE;
    const p = this.game.player.position;
    const atCannon = !this.game.player.vehicle && !this.game.dead && (p.x - CANON_X) ** 2 + (p.z - CANON_Z) ** 2 < 25;
    this.cannonRing?.setVisible(open && !this.active);
    this.pivot.rotation.y = this.yaw;
    // mud blobs (pooled Points)
    let dirty = false;
    for (let i = 0; i < SPLAT_N; i++) {
      if (this.sLife[i] <= 0) continue;
      this.sLife[i] -= d;
      this.sVel[i * 3 + 1] -= 12 * d;
      const nx = this.sPos.getX(i) + this.sVel[i * 3] * d, ny = this.sPos.getY(i) + this.sVel[i * 3 + 1] * d, nz = this.sPos.getZ(i) + this.sVel[i * 3 + 2] * d;
      if (ny < this.ground(nx, nz) + 0.05) { this.sLife[i] = 0; this.sPos.setY(i, -100); } else this.sPos.setXYZ(i, nx, ny, nz);
      dirty = true;
    }
    if (dirty) this.sPos.needsUpdate = true;
    // peds animate only when the camera is close
    if (dx * dx + dz * dz < 120 * 120) for (const ped of this.peds) ped.m.update(d);
    // offers
    if (open && !this.active && atCannon) {
      (this.game as any).interact?.offer({ id: 'mud-splash-start', x: CANON_X, y: 1, z: CANON_Z, r: 5, priority: 3, label: `Mud cannon - ${PAY.petty} dollars, 4 minutes`, act: () => this.start() });
    } else if (this.active && atCannon && this.cool <= 0) {
      (this.game as any).interact?.offer({ id: 'mud-splash-fire', x: CANON_X, y: 1, z: CANON_Z, r: 5, priority: 3, hold: PUMP_S, label: `Hold to pump and fire - aim A / D`, act: () => this.fire() });
    }
    if (!this.active) { if (!open) this.setHud(''); else if (atCannon) this.setHud('Mud cannon open - aim the first splat'); else this.setHud(''); return; }
    // countdown
    this.left -= d;
    if (this.left <= 0) { this.finish(this.splashed >= 10); return; }
    if (this.cool > 0) this.cool -= d;
    if (atCannon) this.yaw += this.game.input.axis('KeyA', 'KeyD') * 1.5 * d;
    // projectile
    if (this.proj.on) {
      const q = this.proj;
      q.x += q.vx * d; q.y += q.vy * d; q.z += q.vz * d; q.vy -= 13 * d;
      this.projMesh.position.set(q.x, q.y, q.z);
      let hit: Ped | null = null;
      for (const ped of this.peds) {
        if (!ped.splashed && (q.x - ped.x) ** 2 + (q.z - ped.z) ** 2 < 1.2 && Math.abs(q.y - (ped.y + 1)) < 1.4) { hit = ped; break; }
      }
      if (hit) { this.chain = 0; this.mult = 1; this.burst(hit.x, q.y, hit.z, 20); this.splashPed(hit, false); this.proj.on = false; this.projMesh.visible = false; }
      else if (q.y < this.ground(q.x, q.z) + 0.1) { this.burst(q.x, this.ground(q.x, q.z) + 0.3, q.z, 14); this.proj.on = false; this.projMesh.visible = false; }
      else if (Math.hypot(q.x - CANON_X, q.z - CANON_Z) > 34) { this.proj.on = false; this.projMesh.visible = false; }
    }
    // chain reactions
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const pd = this.pending[i]; pd.t -= d;
      if (pd.t > 0) continue;
      this.pending.splice(i, 1);
      const near2: Ped[] = [];
      for (const ped of this.peds) if (!ped.splashed && (ped.x - pd.ped.x) ** 2 + (ped.z - pd.ped.z) ** 2 < CHAIN_R * CHAIN_R) near2.push(ped);
      near2.sort((a, b) => (a.x - pd.ped.x) ** 2 + (a.z - pd.ped.z) ** 2 - ((b.x - pd.ped.x) ** 2 + (b.z - pd.ped.z) ** 2));
      const n = Math.min(near2.length, 1 + (Math.random() < 0.5 ? 1 : 0));
      for (let k = 0; k < n; k++) this.splashPed(near2[k], true);
    }
    this.game.frameBlips.push(this.blip);
    const mm = Math.floor(this.left / 60), ss = Math.floor(this.left % 60);
    this.setHud(`MUD x${this.mult} - ${this.splashed}/14 splashed - ${mm}:${String(ss).padStart(2, '0')}${this.cool > 0 ? ' - COOLING' : ''}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, splashed: this.splashed, mult: this.mult, shots: this.shots, open: this.game.gfx.timeOfDay >= OPEN && this.game.gfx.timeOfDay < CLOSE };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.cannonRing?.remove(); this.rings.dispose();
    this.hud?.remove(); this.setHud('');
    delete (this.game as any).mudSplashChain;
  }
}
