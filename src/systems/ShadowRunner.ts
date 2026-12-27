/**
 * S1363 Shadow Runner - stealth: 22:00-05:00, on foot from (0, 0), mark 5
 * shadow checkpoints in order. Three guards patrol the upcoming walls with
 * visible sight cones: walls block their view (physics LOS + our wall list),
 * darkness and crouching shrink their range and slow the alert meter, and a
 * full meter costs 10 s + 50 heat. Throw a noise to pull a guard off his
 * beat. Lamplight still burns the clock. Finish unseen for a ghost bonus.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { alleys } from '../world/Alleys';
import { los } from '../ai/Cover';

const RUN_S = 300;
const COUNT = 5;
const FAST_S = 40;
const HOLD_S = 1;
const LAMP_R = 6.5;
const LAMP_GRID = 32;
const LAMP_OFF = 16;
const LIGHT_PERIOD_S = 25;
const LIGHT_COST_S = 10;
const NEAR = 320;
const PATCH = 45;
const VIEW = 13;
const HALF = 0.55;
const DARK_VIEW_F = 0.62;
const CROUCH_VIEW_F = 0.82;
const GHOST_BONUS = 500;
const NOISE_CD_S = 12;
const CATCH_CD_S = 8;
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();

interface Pt { x: number; z: number }
interface WallRect { x: number; z: number; hw: number; hd: number }
interface Guard {
  model: CharacterModel;
  cone: THREE.Mesh;
  coneMat: THREE.MeshBasicMaterial;
  x: number; z: number; yaw: number;
  cp: number;
  corner: number;
  dwell: number; // seconds left pausing at a corner
  dwellYaw: number;
  scanSpeed: number;
  speed: number;
  alert: number;
  sees: boolean;
  seeT: number;
  catchCd: number;
  noiseT: number; noiseX: number; noiseZ: number;
  baseYaw: number;
}

const RHYTHMS = [
  { speed: 2.6, dwell: 2.6, scan: 1.1 },
  { speed: 3.6, dwell: 1.6, scan: 1.9 },
  { speed: 4.4, dwell: 0.8, scan: 2.7 },
];

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class ShadowRunner implements System {
  static anchor = { x: 0, z: 0, r: 160 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private startRing!: InstHandle;
  private lampOrbs: InstHandle[] = [];
  private wallMesh: THREE.Mesh | null = null;
  private wallGeo: THREE.BufferGeometry | null = null;
  private wallRects: WallRect[] = [];
  private blip: Blip = { x: 0, z: 0, color: '#7dfcd0', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private disposed = false;
  private cps: Pt[] = [];
  private idx = 0;
  private left = 0;
  private legT = 0;
  private lightAcc = 0;
  private lightCheckT = 0;
  private inLight = false;
  private lieLowHidden = false;
  private guards: Guard[] = [];
  private wins = 0;
  private seen = false;
  private noiseCd = 0;
  private noisePing: InstHandle | null = null;
  private noisePingT = 0;

  constructor(private game: Game) {
    (game as any).shadowRunner = this;
    this.group.name = 'shadow-runner';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    for (let i = 0; i < COUNT; i++) {
      this.rings.push(inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 2.6, color: 0x7dfcd0, owner: this.group, visible: false }));
    }
    this.startRing = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 3.4, color: 0x7dfcd0, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#7dfcd0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down in the dark'); });
  }

  private buildDressing(): void {
    const poles: THREE.BufferGeometry[] = [];
    const heads: THREE.BufferGeometry[] = [];
    const walls: THREE.BufferGeometry[] = [];
    const pole = new THREE.CylinderGeometry(0.09, 0.12, 5.2, 6);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const x = LAMP_OFF + i * LAMP_GRID, z = LAMP_OFF + j * LAMP_GRID;
      poles.push(pole.clone().translate(x, 2.6, z));
      heads.push(new THREE.SphereGeometry(0.34, 10, 8).translate(x, 5.35, z));
    }
    // Diagonals only (30/60/120... deg): every wall sits >=14 m from both the
    // x=0 and z=0 carriageways, on the block corners, never across a lane.
    const WALL_ANGLES = [Math.PI / 6, Math.PI / 3, (2 * Math.PI) / 3, (5 * Math.PI) / 6, (7 * Math.PI) / 6, (4 * Math.PI) / 3, (5 * Math.PI) / 3, (11 * Math.PI) / 6];
    for (let i = 0; i < 8; i++) {
      const a = WALL_ANGLES[i];
      const x = Math.cos(a) * 28, z = Math.sin(a) * 28;
      const yaw = -a + Math.PI / 2;
      // Brick-toned barrier wall with a pale coping cap, not a black slab.
      walls.push(coloured(new THREE.BoxGeometry(5, 2.6, 0.35).toNonIndexed(), i % 2 ? 0x6e5c44 : 0x54606c).rotateY(yaw).translate(x, 1.3, z));
      walls.push(coloured(new THREE.BoxGeometry(5.4, 0.28, 0.5).toNonIndexed(), 0xb8a888).rotateY(yaw).translate(x, 2.74, z));
      walls.push(coloured(new THREE.BoxGeometry(5.1, 0.22, 0.42).toNonIndexed(), 0x3d4650).rotateY(yaw).translate(x, 0.4, z));
      this.wallRects.push({ x, z, hw: 2.5, hd: 0.18 });
    }
    const merge = (parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null => {
      const g = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      return g;
    };
    const pg = merge(poles);
    if (pg) { const m = new THREE.Mesh(pg, mats.std({ color: 0x3a3f46, roughness: 0.6, metalness: 0.7 })); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    const hg = merge(heads);
    if (hg) { const m = new THREE.Mesh(hg, mats.basic({ color: 0xffd98a })); m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    const wg = merge(walls);
    if (wg) { const m = new THREE.Mesh(wg, mats.std({ vertexColors: true, roughness: 0.85 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      this.lampOrbs.push(inst.add('orb', { x: LAMP_OFF + i * LAMP_GRID, y: 5.35, z: LAMP_OFF + j * LAMP_GRID, scale: 0.5, color: 0xffd98a, owner: this.group, visible: false }));
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 5; }

  private wanted(): { level: number; addHeat(h: number): void } | undefined {
    return (this.game as any).wanted as { level: number; addHeat(h: number): void } | undefined;
  }

  private inAlley(x: number, z: number): boolean {
    const packed = alleys();
    let examined = 0;
    for (let i = 0; i + 4 < packed.length; i += 5) {
      const x0 = packed[i], z0 = packed[i + 1], x1 = packed[i + 2], z1 = packed[i + 3], w = packed[i + 4];
      const half = w / 2 + 0.5;
      if (x < Math.min(x0, x1) - half || x > Math.max(x0, x1) + half || z < Math.min(z0, z1) - half || z > Math.max(z0, z1) + half) continue;
      if (++examined > 40) break;
      const dx = x1 - x0, dz = z1 - z0, len2 = dx * dx + dz * dz;
      let t = len2 > 0 ? ((x - x0) * dx + (z - z0) * dz) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = x0 + dx * t, pz = z0 + dz * t;
      if ((x - px) * (x - px) + (z - pz) * (z - pz) <= half * half) return true;
    }
    return false;
  }

  private nearLamp(x: number, z: number): boolean {
    const lx = LAMP_OFF + Math.round((x - LAMP_OFF) / LAMP_GRID) * LAMP_GRID;
    const lz = LAMP_OFF + Math.round((z - LAMP_OFF) / LAMP_GRID) * LAMP_GRID;
    const dx = x - lx, dz = z - lz;
    return dx * dx + dz * dz <= LAMP_R * LAMP_R;
  }

  private isDark(x: number, z: number): boolean {
    if (this.lieLowHidden || this.inAlley(x, z)) return true;
    return !this.nearLamp(x, z);
  }

  private makeCheckpoints(): Pt[] {
    const out: Pt[] = [];
    let px = this.game.player.position.x, pz = this.game.player.position.z;
    for (let i = 0; i < COUNT; i++) {
      let best: Pt = { x: px + 40, z: pz };
      for (let tryN = 0; tryN < 28; tryN++) {
        const a = Math.random() * Math.PI * 2;
        const d = 38 + Math.random() * 16;
        const cand: Pt = { x: THREE.MathUtils.clamp(px + Math.cos(a) * d, -430, 430), z: THREE.MathUtils.clamp(pz + Math.sin(a) * d, -430, 430) };
        if (Math.hypot(cand.x - px, cand.z - pz) < 28) continue;
        best = cand;
        if (this.isDark(cand.x, cand.z)) break;
      }
      out.push(best);
      px = best.x; pz = best.z;
    }
    return out;
  }

  private buildWallBatch(): void {
    if (this.wallMesh) { this.group.remove(this.wallMesh); this.wallGeo?.dispose(); }
    this.wallGeo = null; this.wallMesh = null;
    this.wallRects = this.wallRects.filter((w) => Math.hypot(w.x, w.z) < 40);
    if (!this.cps.length) return;
    const parts: THREE.BufferGeometry[] = [];
    for (const cp of this.cps) {
      parts.push(coloured(new THREE.BoxGeometry(3.4, 2.5, 0.3).toNonIndexed(), 0x1b2328).translate(cp.x, 1.25, cp.z - 1.9));
      parts.push(coloured(new THREE.BoxGeometry(1.3, 1.3, 0.08).toNonIndexed(), 0x7dfcd0).translate(cp.x - 0.5, 1.3, cp.z - 1.72));
      parts.push(coloured(new THREE.BoxGeometry(0.5, 0.5, 0.08).toNonIndexed(), 0xffd23f).translate(cp.x + 0.7, 0.9, cp.z - 1.72));
      this.wallRects.push({ x: cp.x, z: cp.z - 1.9, hw: 1.7, hd: 0.15 });
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.wallGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, emissive: 0x0a2e22, emissiveIntensity: 0.55 }));
    mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.wallMesh = mesh;
    this.group.add(mesh);
  }

  /** Does a segment (guard->player) cross one of our walls? Rotated dressing walls test as discs of their half-length. */
  private wallBlocks(gx: number, gz: number, px: number, pz: number): boolean {
    const dx = px - gx, dz = pz - gz;
    const len2 = dx * dx + dz * dz;
    if (len2 < 0.01) return false;
    for (const w of this.wallRects) {
      const t = ((w.x - gx) * dx + (w.z - gz) * dz) / len2;
      if (t <= 0.02 || t >= 0.98) continue;
      const cx = gx + dx * t, cz = gz + dz * t;
      const rx = Math.abs(cx - w.x), rz = Math.abs(cz - w.z);
      const axis = w.hw > w.hd ? rx <= w.hw + 0.15 && rz <= w.hd + 0.25 : rz <= w.hw + 0.15 && rx <= w.hd + 0.25;
      if (axis) return true;
      if (rx * rx + rz * rz <= 1.1) return true; // diagonal dressing wall: near its centre blocks
    }
    return false;
  }

  private cornerOf(g: Guard, i: number): Pt {
    const c = this.cps[g.cp]; if (!c) return { x: 0, z: 0 };
    const o = 14;
    return [{ x: c.x - o, z: c.z - o }, { x: c.x + o, z: c.z - o }, { x: c.x + o, z: c.z + o }, { x: c.x - o, z: c.z + o }][((i % 4) + 4) % 4];
  }

  private spawnGuards(): void {
    this.removeGuards();
    for (let k = 0; k < 3; k++) {
      const model = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
      model.applyLook(randomLook('police', false));
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false }) as THREE.MeshBasicMaterial;
      const cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), coneMat);
      cone.renderOrder = 2;
      const g: Guard = {
        model, cone, coneMat, x: 0, z: 0, yaw: 0, cp: k, corner: k, dwell: 0, dwellYaw: 0,
        scanSpeed: RHYTHMS[k].scan, speed: RHYTHMS[k].speed, alert: 0, sees: false, seeT: 0,
        catchCd: 0, noiseT: 0, noiseX: 0, noiseZ: 0, baseYaw: 0,
      };
      const start = this.cornerOf(g, g.corner);
      g.x = start.x; g.z = start.z;
      model.object.position.set(g.x, 0, g.z);
      model.whenReady.then(() => model.play('walk', 0)).catch(() => {});
      this.group.add(model.object);
      this.group.add(cone);
      this.guards.push(g);
    }
  }

  private removeGuards(): void {
    for (const g of this.guards) {
      this.group.remove(g.model.object);
      this.group.remove(g.cone);
      g.cone.geometry.dispose();
      g.coneMat.dispose();
    }
    this.guards.length = 0;
  }

  private reassignGuards(): void {
    const used = new Set<number>();
    for (const g of this.guards) {
      if (g.cp >= this.idx) used.add(g.cp);
      else {
        let next = this.idx;
        while (next < this.cps.length && used.has(next)) next++;
        if (next < this.cps.length) { g.cp = next; used.add(next); }
      }
      const start = this.cornerOf(g, g.corner);
      g.x = start.x; g.z = start.z; g.dwell = 0; g.noiseT = 0;
      g.model.object.position.set(g.x, 0, g.z);
    }
  }

  private syncMarkers(): void {
    for (let i = 0; i < COUNT; i++) {
      const cp = this.cps[i];
      if (!cp) { this.rings[i].setVisible(false); continue; }
      const done = i < this.idx;
      this.rings[i].set(cp.x, 0.06, cp.z, done ? 3.2 : 2.6);
      this.rings[i].setColor(done ? 0x3cdc5a : i === this.idx ? 0x7dfcd0 : 0x2a6a55);
      this.rings[i].setVisible(true);
    }
    const cur = this.cps[this.idx];
    if (cur) { this.blip.x = cur.x; this.blip.z = cur.z; }
  }

  private start(): void {
    if (this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.openHours()) { this.game.hud.toast('SHADOW RUNNER', 'Runs 22:00-05:00 - stay out of the lamps'); return; }
    this.cps = this.makeCheckpoints();
    this.idx = 0; this.left = RUN_S; this.legT = 0;
    this.lightAcc = 0; this.caughtCdReset(); this.active = true; this.seen = false; this.noiseCd = 0;
    this.buildWallBatch();
    this.spawnGuards();
    this.syncMarkers();
    this.game.bus.emit('mission', { kind: 'start', id: 'shadow-runner', text: `Shadow runner - mark 5 walls in ${RUN_S} seconds` });
    this.game.hud.toast('SHADOW RUNNER', `5 shadow walls, ${RUN_S}s - guards watch the cones, crouch + darkness shrink them, finish +${PAY.big} dollars, unseen +${GHOST_BONUS} more`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private caughtCdReset(): void { for (const g of this.guards) g.catchCd = 0; }

  private markWall(): void {
    if (!this.active) return;
    const fast = this.legT < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'shadow runner wall mark' });
    this.game.hud.toast(`WALL MARKED ${this.idx + 1}/${COUNT}`, `+${pay} dollars${fast ? ' (fast double)' : ''}${this.seen ? '' : ' - unseen so far'}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55 });
    this.idx++; this.legT = 0;
    if (this.idx >= this.cps.length) this.finish();
    else { this.reassignGuards(); this.syncMarkers(); }
  }

  private finish(): void {
    this.active = false; this.wins++;
    this.removeGuards(); this.clearMarkers();
    const ghost = !this.seen;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'shadow runner complete' });
    if (ghost) this.game.bus.emit('cash', { amount: GHOST_BONUS, reason: 'shadow runner ghost bonus' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'shadow-runner' });
    this.game.hud.toast(ghost ? 'GHOST - NEVER SEEN' : 'CITY MARKED', ghost ? `All 5 walls unseen - banked +${PAY.big + GHOST_BONUS} dollars` : `All 5 walls - banked +${PAY.big} dollars`);
    this.setHud('');
  }

  private clearMarkers(): void {
    for (const r of this.rings) r.setVisible(false);
    if (this.wallMesh) { this.group.remove(this.wallMesh); this.wallGeo?.dispose(); this.wallGeo = null; this.wallMesh = null; }
  }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    this.removeGuards(); this.clearMarkers();
    this.setHud('');
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shadow-runner' });
      this.game.hud.toast('SHADOW LOST', why);
    }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private throwNoise(): void {
    if (!this.active || this.noiseCd > 0 || !this.guards.length) return;
    const p = this.game.player.position;
    let best: Guard | null = null; let bd = 40 * 40;
    for (const g of this.guards) { const d = (g.x - p.x) ** 2 + (g.z - p.z) ** 2; if (d < bd) { bd = d; best = g; } }
    if (!best) return;
    const a = Math.random() * Math.PI * 2;
    best.noiseX = p.x + Math.cos(a) * 14; best.noiseZ = p.z + Math.sin(a) * 14;
    best.noiseT = 4;
    this.noiseCd = NOISE_CD_S;
    if (!this.noisePing) this.noisePing = inst.add('ring', { x: 0, y: 0.08, z: 0, scale: 1.2, color: 0xffd23f, owner: this.group, visible: false });
    this.noisePing.set(best.noiseX, 0.08, best.noiseZ, 1.2); this.noisePing.setVisible(true);
    this.noisePingT = 1.2;
    this.game.hud.toast('NOISE THROWN', `A guard (${Math.round(Math.sqrt(bd))}m away) went to check it`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private stepGuard(g: Guard, dt: number, px: number, pz: number): void {
    if (g.catchCd > 0) g.catchCd -= dt;
    // Movement: noise investigation, corner dwell-scan, or patrol walk.
    let moving = false;
    if (g.noiseT > 0) {
      g.noiseT -= dt;
      const dx = g.noiseX - g.x, dz = g.noiseZ - g.z, d = Math.hypot(dx, dz);
      if (d > 1.2) { const s = Math.min(d, 2.4 * dt); g.x += (dx / d) * s; g.z += (dz / d) * s; g.yaw = Math.atan2(dx, dz); moving = true; }
      else g.yaw += Math.sin(this.game.time * g.scanSpeed) * dt * 1.4;
    } else if (g.dwell > 0) {
      g.dwell -= dt;
      g.yaw = g.baseYaw + Math.sin(this.game.time * g.scanSpeed + g.cp) * 0.95;
    } else {
      const target = this.cornerOf(g, g.corner + 1);
      const dx = target.x - g.x, dz = target.z - g.z, d = Math.hypot(dx, dz);
      if (d < 1.2) {
        g.corner++; g.dwell = RHYTHMS[this.guards.indexOf(g) % 3].dwell; g.baseYaw = Math.atan2(target.x - g.x, target.z - g.z);
      } else {
        const s = Math.min(d, g.speed * dt); g.x += (dx / d) * s; g.z += (dz / d) * s;
        g.yaw = Math.atan2(dx, dz); moving = true;
      }
    }
    g.model.object.position.set(g.x, 0, g.z);
    g.model.object.rotation.y = g.yaw;
    if (moving) g.model.locomote(g.speed); else g.model.play('idle', 0.2);
    g.model.update(dt);

    // Sight: throttled cone + LOS + wall check. Darkness/crouch shrink range.
    const crouch = this.game.player.crouch && !this.game.player.aimHold;
    const dark = this.isDark(px, pz);
    const effView = VIEW * (dark ? DARK_VIEW_F : 1) * (crouch ? CROUCH_VIEW_F : 1);
    const dx = px - g.x, dz = pz - g.z, dist = Math.hypot(dx, dz);
    g.seeT -= dt;
    if (g.seeT <= 0) {
      g.seeT = 0.2;
      const off = Math.atan2(dx, dz) - g.yaw;
      const inCone = dist < effView && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
      g.sees = inCone && dist >= 0.5 && !this.wallBlocks(g.x, g.z, px, pz) &&
        los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(px, this.game.player.position.y + (crouch ? 0.5 : 1.1), pz));
      if (g.sees) this.seen = true;
    }
    const rate = g.sees ? (crouch ? 0.55 : 1.5) * (dark ? 0.6 : 1) * (1.3 - dist / effView) : -0.45;
    g.alert = Math.max(0, Math.min(1, g.alert + rate * dt));
    g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
    g.cone.position.set(g.x, 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    const rs = effView / VIEW;
    g.cone.scale.set(rs, 1, rs);
    g.cone.visible = this.active;

    if (g.alert >= 1 && g.catchCd <= 0) {
      g.catchCd = CATCH_CD_S;
      g.alert = 0.5;
      this.left = Math.max(0, this.left - LIGHT_COST_S);
      try { this.wanted()?.addHeat(50); } catch { /* heat is a bonus */ }
      this.game.hud.toast('SPOTTED BY A GUARD', `-${LIGHT_COST_S} s and +50 heat - break line of sight, crouch, go dark`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    }
  }

  private alertBar(): string {
    let max = 0; for (const g of this.guards) if (g.alert > max) max = g.alert;
    const filled = Math.round(max * 8);
    return 'ALERT ' + '▓'.repeat(filled) + '░'.repeat(8 - filled);
  }

  update(dt: number): void {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camFar = cam.x * cam.x + cam.z * cam.z > NEAR * NEAR;
    const inHours = this.openHours();
    this.group.visible = !camFar || this.active;
    for (const o of this.lampOrbs) o.setVisible(!camFar && inHours);
    this.startRing.setVisible(!this.active && inHours && !camFar);
    if (this.noiseCd > 0) this.noiseCd -= dt;
    if (this.noisePingT > 0) {
      this.noisePingT -= dt;
      if (this.noisePing && this.noisePingT <= 0) this.noisePing.setVisible(false);
    }

    if (this.active) {
      const p = this.game.player;
      if (this.game.dead || p.vehicle) { this.end(false, p.vehicle ? 'You left the shadows in a car' : 'You went down in the dark'); return; }
      this.left -= dt; this.legT += dt;
      if (this.left <= 0) { this.end(false, 'The clock ran out - the lamps win'); return; }
      this.lightCheckT += dt;
      if (this.lightCheckT >= 1) {
        this.lightCheckT = 0;
        try { this.lieLowHidden = (this.game as any).lieLow?.debug?.().factor === 2; } catch { this.lieLowHidden = false; }
        const was = this.inLight;
        this.inLight = !this.isDark(p.position.x, p.position.z);
        if (this.inLight) {
          this.lightAcc += 1;
          if (this.lightAcc >= LIGHT_PERIOD_S) {
            this.lightAcc = 0;
            this.left = Math.max(0, this.left - LIGHT_COST_S);
            this.game.hud.toast('LAMPLIGHT', `${LIGHT_PERIOD_S}s in the light - -${LIGHT_COST_S} s off the clock`);
          }
        } else if (was) this.lightAcc = Math.max(0, this.lightAcc - 2);
        if (this.left <= 0) { this.end(false, 'Lamplight burned the clock away'); return; }
      }
      const cur = this.cps[this.idx];
      if (cur) {
        this.game.frameBlips.push(this.blip);
        const dx = p.position.x - cur.x, dz = p.position.z - cur.z;
        if (dx * dx + dz * dz <= 3.5 * 3.5) {
          const interact = (this.game as any).interact;
          if (interact && typeof interact.offer === 'function') {
            interact.offer({
              id: 'shadow-runner-mark', x: cur.x, y: 1, z: cur.z, r: 3.5, priority: 6, hold: HOLD_S,
              label: `Mark the wall ${this.idx + 1}/${COUNT} - ${this.legT < FAST_S ? PAY.petty * 2 : PAY.petty} dollars${this.legT < FAST_S ? ' (fast double)' : ''}`,
              act: () => this.markWall(),
            });
          }
        }
        if (this.noiseCd <= 0 && this.guards.some((g) => Math.hypot(g.x - p.position.x, g.z - p.position.z) < 40)) {
          const interact = (this.game as any).interact;
          if (interact && typeof interact.offer === 'function') {
            interact.offer({
              id: 'shadow-runner-noise', x: p.position.x, y: 1, z: p.position.z, r: 3, priority: 7,
              label: 'Throw a noise - pull a guard off his beat', act: () => this.throwNoise(),
            });
          }
        }
      }
      for (const g of this.guards) this.stepGuard(g, dt, p.position.x, p.position.z);
      const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
      const crouch = p.crouch && !p.aimHold;
      this.setHud(`SHADOW RUNNER ${this.idx + 1}/${COUNT} - ${this.inLight ? 'IN LAMPLIGHT' : 'DARK'}${crouch ? ' - CROUCHED' : ''} - ${mins}:${String(secs).padStart(2, '0')} left${this.legT < FAST_S ? ' - fast double live' : ''} | ${this.alertBar()}${this.seen ? '' : ' - UNSEEN'}`);
      return;
    }
    this.setHud('');
    if (inHours && !this.game.dead && !this.game.player.vehicle && !camFar) {
      const p = this.game.player.position;
      if (p.x * p.x + p.z * p.z <= 25) {
        const interact = (this.game as any).interact;
        if (interact && typeof interact.offer === 'function') {
          interact.offer({
            id: 'shadow-runner-start', x: 0, y: 1, z: 0, r: 5, priority: 5,
            label: `Shadow runner - 5 walls, ${RUN_S}s, finish +${PAY.big} dollars (ghost +${GHOST_BONUS} more)`,
            act: () => this.start(),
          });
        }
      }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    let maxAlert = 0; for (const g of this.guards) if (g.alert > maxAlert) maxAlert = g.alert;
    return {
      active: this.active, visible: this.group.visible, checkpoint: this.idx + 1,
      left: Math.max(0, Math.ceil(this.left)), inLight: this.inLight,
      guards: this.guards.length, alert: Math.round(maxAlert * 100) / 100, seen: this.seen,
      wins: this.wins, hours: this.openHours(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.removeGuards();
    this.clearMarkers();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.startRing?.remove();
    for (const o of this.lampOrbs) o.remove();
    this.lampOrbs.length = 0;
    this.noisePing?.remove(); this.noisePing = null;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).shadowRunner;
  }
}
