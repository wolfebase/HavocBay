/**
 * S1519 - Roof Garden Heist: the loot grows on the roof.
 * A stepped garden on the real roof at (139, 57), 20:00-01:00, on foot.
 * Ground start (crate lift, herb and lemon tubs) on the x=164 pavement at (152.8, 57).
 * An offer at the tower foot starts a 4-minute vertical heist: 4 planter
 * crates on 4 roof levels (y 4/8/12/16), one gardener patrolling each
 * level with a sight cone. A crate taken unseen pays PAY.job; all 4
 * clean pays PAY.heist. A spot costs 10 s and +25 heat. Crouching and
 * staying off the patrol's plane keep you unseen.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 139, CZ = 57; // roof centre; ground start is on the pavement at START
const NEAR = 300;
const TIME_LIMIT = 240, HOLD_S = 1.2, SPOT_COST = 10, SPOT_HEAT = 25;
const VIEW = 12, HALF = 0.55;
const START = { x: 152.8, z: 57 }; // pavement west of x=164, back to the house
// Roof levels are built in the constructor from the real roof height at (CX, CZ).
const CRATES = [
  { x: 133, z: 48, level: 0, name: 'ground-roof planter' },
  { x: 145, z: 56, level: 1, name: 'mid terrace planter' },
  { x: 133, z: 56, level: 2, name: 'upper terrace planter' },
  { x: 145, z: 48, level: 3, name: 'top-garden planter' },
];
// patrol rectangle per level (half-extents shrink with height)
const LOOPS: { x: number; z: number }[][] = [0, 1, 2, 3].map((_, i) => {
  const e = 9 - i * 1.5;
  return [
    { x: CX - e, z: CZ - 20 }, { x: CX + e, z: CZ - 20 },
    { x: CX + e, z: CZ - 6 }, { x: CX - e, z: CZ - 6 },
  ];
});

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0, rx = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}
function cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8) {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

interface Gardener {
  model: CharacterModel;
  x: number; z: number; wp: number; yaw: number; y: number; cool: number;
}

const _eye = new THREE.Vector3(), _you = new THREE.Vector3();

export class RoofGardenHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private homeRing: InstHandle;
  private crateRing: InstHandle;
  private crateBatch!: InstBatch;
  private blip: Blip = { x: START.x, z: START.z, color: '#7dff9a', size: 10 };
  private gardeners: Gardener[] = [];
  private cones: THREE.Mesh[] = [];
  private coneMats: THREE.MeshBasicMaterial[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private active = false;
  private taken = 0;
  private left = 0;
  private spotted = false;
  private spottedSinceTake = false;
  private cooldown = 0;
  private coneAcc = 0;
  private disposed = false;
  private roofY = 11.3; // fallback; replaced by the real building height
  private levels = [11.3, 15.3, 19.3, 23.3];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).roofGardenHeist = this;
    this.group.name = 'roof-garden-heist';
    this.game.gfx.scene.add(this.group);
    try {
      const bs: any[] = (this.game as any).city?.buildings ?? [];
      for (const b of bs) {
        if (Math.abs(CX - b.x) < (b.w ?? 0) / 2 && Math.abs(CZ - b.z) < (b.d ?? 0) / 2 && typeof b.h === 'number') { this.roofY = b.h + 0.18; break; }
      }
    } catch { /* fallback roof height */ }
    this.levels = [this.roofY, this.roofY + 4, this.roofY + 8, this.roofY + 12];
    this.buildTower();
    this.buildCrates();
    this.buildGardeners();
    this.homeRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 3, color: 0x7dff9a, owner: this.group });
    this.crateRing = inst.add('ring', { x: CRATES[0].x, y: this.levels[0] + 0.06, z: CRATES[0].z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.crateRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#b8ffbf;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false); });
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 1; }

  /** Stepped tower: 4 roof slabs, planters, ramps, parapets, floodlight dressing. */
  private buildTower() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const y = this.levels[i], half = 11 - i * 1.5;
      box(parts, CX, y - 0.25, CZ, half * 2, 0.5, 22, i % 2 ? 0x6b7a6e : 0x7d8b7a); // slab
      box(parts, CX, y + 0.35, CZ - 11, half * 2, 0.7, 0.4, 0x4a5548); // parapet north
      box(parts, CX, y + 0.35, CZ + 11, half * 2, 0.7, 0.4, 0x4a5548); // parapet south
      box(parts, CX - half, y + 0.35, CZ, 0.4, 0.7, 22, 0x4a5548); // parapets
      box(parts, CX + half, y + 0.35, CZ, 0.4, 0.7, 22, 0x4a5548);
      // planters with shrubs along the slab edges
      for (let k = 0; k < 4; k++) {
        const px = CX - half + 2 + k * ((half * 2 - 4) / 3), pz = CZ - 10 + (k % 2) * 2;
        box(parts, px, y + 0.3, pz, 2.4, 0.6, 1.2, 0xb85a3a);
        box(parts, px, y + 0.62, pz, 2.2, 0.1, 1.0, 0x3a2c1e);
        cyl(parts, px - 0.6, y + 0.95, pz, 0.35, 0.55, 0x2e7a3a, 6);
        cyl(parts, px + 0.6, y + 0.9, pz, 0.3, 0.45, 0x3f9a4a, 6);
      }
      // ramp up to the next level (except the top)
      if (i < 3) {
        const ry = y + 2, rz = CZ - 11;
        box(parts, CX - half + 1.5, ry, rz, 2.2, 0.35, 5.4, 0x8a7a5a, 0, -0.55);
      }
    }
    // Crate lift on the pavement at START: posts, cage and rope, 2.4 m deep.
    for (const dz of [-1, 1]) for (const dx of [-1.1, 1.1]) box(parts, START.x + dx, 1.6, START.z + dz, 0.14, 3.2, 0.14, 0x3f5a47);
    box(parts, START.x, 3.3, START.z, 2.5, 0.14, 2.2, 0xb8924e);
    box(parts, START.x, 1.9, START.z, 1.5, 1.1, 1.4, 0x6b4a33);
    box(parts, START.x, 2.5, START.z, 1.1, 0.12, 1.0, 0x3f9a4a);
    cyl(parts, START.x, 3.0, START.z, 0.03, 1.4, 0x888888, 6);
    // Herb and lemon tubs along the pavement, back to the house.
    for (let k = 0; k < 3; k++) {
      const tz = START.z - 4 + k * 4;
      cyl(parts, START.x, 0.32, tz, 0.45, 0.64, 0xb85a3a, 10);
      cyl(parts, START.x, 0.7, tz, 0.38, 0.12, 0x3a2c1e, 10);
      if (k === 1) {
        cyl(parts, START.x, 1.25, tz, 0.07, 1.1, 0x6b4a33, 6);
        const g = new THREE.SphereGeometry(0.55, 8, 6); g.translate(START.x, 2.0, tz); parts.push(tint(flat(g), 0x3f9a4a));
        for (let j = 0; j < 4; j++) { const lg = new THREE.SphereGeometry(0.09, 6, 5); lg.translate(START.x + Math.cos(j * 1.7) * 0.4, 1.85 + (j % 2) * 0.25, tz + Math.sin(j * 1.7) * 0.4); parts.push(tint(flat(lg), 0xf0c93c)); }
      } else { const g = new THREE.SphereGeometry(0.4, 8, 6); g.translate(START.x, 1.05, tz); parts.push(tint(flat(g), 0x2e7a3a)); }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.group.add(mesh);
    // ground dressing (shared PropKit, one line each)
    props.add(this.group, 'pallets', { x: START.x, z: START.z - 2, rotY: Math.PI / 2, color: 0xc9a86a });
    props.add(this.group, 'crates', { x: START.x, z: START.z + 2, rotY: Math.PI / 2, color: 0xb07a3a });
    props.add(this.group, 'floodlight', { x: START.x, z: START.z - 1, rotY: Math.PI / 2, color: 0xfff2b0 });
    props.add(this.group, 'lamp', { x: START.x, z: START.z + 1, color: 0xffd76a });
  }

  private buildCrates() {
    const _m = new THREE.Matrix4();
    this.crateBatch = inst.batch('box', CRATES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 0.95, 1.15) });
    for (let i = 0; i < CRATES.length; i++) {
      const c = CRATES[i];
      _m.makeTranslation(c.x, this.levels[c.level] + 0.48, c.z);
      this.crateBatch.setMatrixAt(i, _m);
      this.crateBatch.setColorAt(i, new THREE.Color(i % 2 ? 0xffd23f : 0x3f9a4a));
      this.crateBatch.handles[i].setVisible(false);
    }
    this.crateBatch.visible = false;
  }

  private buildGardeners() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.31 + i * 0.17));
      m.whenReady.then(() => { if (!this.disposed) m.play('walk', 0); }).catch(() => {});
      const start = LOOPS[i][0];
      m.object.position.set(start.x, this.levels[i], start.z);
      this.group.add(m.object);
      const mat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
      const geo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      this.myGeos.push(geo);
      const cone = new THREE.Mesh(geo, mat);
      cone.position.set(start.x, this.levels[i] + 0.08, start.z);
      cone.castShadow = false;
      cone.userData.noBatch = true;
      this.group.add(cone);
      this.cones.push(cone); this.coneMats.push(mat);
      this.gardeners.push({ model: m, x: start.x, z: start.z, wp: 1, yaw: 0, y: this.levels[i], cool: 0 });
    }
  }

  private start() {
    if (this.active || !this.hoursOpen() || this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.taken = 0; this.left = TIME_LIMIT;
    this.spotted = false; this.spottedSinceTake = false; this.coneAcc = 0;
    this.crateBatch.visible = true;
    for (let i = 0; i < CRATES.length; i++) this.crateBatch.handles[i].setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'roof-garden-heist', text: 'Lift 4 planter crates across 4 roof levels - stay unseen' });
    this.game.hud.toast('ROOF GARDEN HEIST', `4 crates in ${TIME_LIMIT / 60} minutes - clean run pays ${PAY.heist} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position });
  }

  private takeCrate() {
    if (!this.active || this.taken >= CRATES.length) return;
    const clean = !this.spottedSinceTake;
    if (clean) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'planter crate unseen' });
      this.game.hud.toast(`CRATE ${this.taken + 1}/4 TAKEN`, `+${PAY.job} dollars - unseen`);
    } else {
      this.game.hud.toast(`CRATE ${this.taken + 1}/4 TAKEN`, 'Seen taking it - no pay for this one');
    }
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45 });
    this.crateBatch.handles[this.taken]?.setVisible(false);
    this.spottedSinceTake = false;
    this.taken++;
    if (this.taken >= CRATES.length) this.finish(!this.spotted);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.crateBatch.visible = false;
    this.crateRing.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'roof-garden-heist' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'roof garden heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - the garden sleeps on`);
    } else {
      this.game.hud.toast('HEIST FAILED', this.taken >= CRATES.length ? 'All 4 lifted, but a gardener saw you - no bonus' : 'Out of time - the gardeners won the night');
    }
    this.cooldown = 30;
  }

  private spot(g: Gardener) {
    g.cool = SPOT_COST;
    this.spotted = true; this.spottedSinceTake = true;
    this.left -= SPOT_COST;
    try { (this.game as any).wanted?.addHeat?.(SPOT_HEAT); } catch { /* wanted optional */ }
    this.game.hud.toast('GARDENER SPOTTED YOU', `-${SPOT_COST} s, +${SPOT_HEAT} heat - crouch and break line of sight`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: this.game.player.position });
    if (this.left <= 0) this.finish(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.cooldown = Math.max(0, this.cooldown - dt);
    const p = this.game.player.position;
    const inter = (this.game as any).interact;

    // gardeners patrol their level whether or not a heist runs
    for (let i = 0; i < this.gardeners.length; i++) {
      const g = this.gardeners[i];
      g.cool = Math.max(0, g.cool - dt);
      const wp = LOOPS[i][g.wp];
      const dx = wp.x - g.x, dz = wp.z - g.z, d = Math.hypot(dx, dz);
      if (d < 0.6) g.wp = (g.wp + 1) % LOOPS[i].length;
      else { const sp = 2.2; g.x += (dx / d) * sp * dt; g.z += (dz / d) * sp * dt; g.yaw = Math.atan2(dx, dz); }
      g.model.object.position.set(g.x, g.y, g.z);
      g.model.object.rotation.y = g.yaw;
      g.model.update(dt);
      const cone = this.cones[i];
      if (cone) {
        cone.position.set(g.x, g.y + 0.08, g.z);
        cone.rotation.y = g.yaw;
        cone.visible = this.active;
        this.coneMats[i].color.setHex(g.cool > 0 ? 0xff4433 : 0x66ff99);
      }
    }

    if (!this.active) {
      this.homeRing.setVisible(this.hoursOpen() && this.cooldown <= 0);
      if (this.hoursOpen() && this.cooldown <= 0 && !this.game.player.vehicle && !this.game.dead &&
          Math.hypot(p.x - START.x, p.z - START.z) < 5) {
        this.setHud(`ROOF GARDEN HEIST - 4 crates, 4 roof levels, clean run pays ${PAY.heist} dollars`);
        inter?.offer({
          id: 'roof-garden-start', x: START.x, y: 1, z: START.z, r: 5, priority: 6,
          label: `Start roof garden heist - 4 crates, ${TIME_LIMIT / 60} min, ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      } else {
        this.setHud(this.hoursOpen() && this.cooldown <= 0 ? `Roof garden heist at the tower foot - ${PAY.heist} dollars` :
          this.hoursOpen() ? `Roof garden heist re-opens in ${Math.ceil(this.cooldown)} s` : 'Roof garden heists run 20:00-01:00');
      }
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.finish(false); return; }
    const c = CRATES[this.taken];
    const cy = this.levels[c.level];
    this.blip.x = c.x; this.blip.z = c.z;
    this.game.frameBlips.push(this.blip);
    this.crateRing.set(c.x, cy + 0.06, c.z, 2.2);
    this.crateRing.setVisible(true);
    const distC = Math.hypot(p.x - c.x, p.z - c.z);
    const sameLevel = Math.abs(p.y - cy) < 2.5;
    if (!this.game.player.vehicle) {
      this.setHud(`CRATE ${this.taken + 1}/4 ${c.name} - ${Math.ceil(this.left)} s - ${Math.round(distC)} m${this.spotted ? ' - SPOTTED!' : ''}${this.game.player.crouch ? ' - crouched' : ''}`);
      if (inter && distC < 3.5 && sameLevel) {
        inter.offer({
          id: 'roof-garden-crate', x: c.x, y: cy + 1, z: c.z, r: 3.5, priority: 8, hold: HOLD_S,
          label: `Hold to lift planter crate ${this.taken + 1}/4 - ${PAY.job} dollars unseen`,
          act: () => this.takeCrate(),
        });
      }
    } else {
      this.setHud(`CRATE ${this.taken + 1}/4 - ${Math.ceil(this.left)} s - get on foot`);
    }

    // 1 Hz sight-cone check (G4): same level only, crouch shrinks the view
    this.coneAcc += dt;
    if (this.coneAcc >= 1) {
      this.coneAcc = 0;
      const crouch = this.game.player.crouch && !this.game.player.vehicle;
      for (const g of this.gardeners) {
        if (g.cool > 0 || Math.abs(p.y - g.y) > 2.5) continue;
        const dx = p.x - g.x, dz = p.z - g.z, dist = Math.hypot(dx, dz);
        if (dist > VIEW) continue;
        if (crouch && dist > 5) continue;
        const off = Math.atan2(dx, dz) - g.yaw;
        if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) >= HALF) continue;
        if (los(this.game, _eye.set(g.x, g.y + 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))) this.spot(g);
      }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const cam = this.game.gfx.camera.position;
    return {
      active: this.active,
      visible: this.group.visible && Math.hypot(cam.x - CX, cam.z - CZ) < NEAR,
      taken: this.taken, left: Math.max(0, Math.ceil(this.left)), spotted: this.spotted,
      open: this.hoursOpen(), gardeners: this.gardeners.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.crateBatch?.dispose();
    this.homeRing.remove();
    this.crateRing.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.coneMats) m.dispose();
    this.hud?.remove();
    delete (this.game as any).roofGardenHeist;
  }
}
