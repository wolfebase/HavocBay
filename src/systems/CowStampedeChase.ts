/**
 * S1151 - Cow Stampede Chase. Daylight 07:00-17:00 at (1150, -679): an on-foot
 * offer starts a 4-minute chase. Round 4 blipped herd groups in order: stay
 * within 6 m of a group for 15 s to calm it (PAY.petty each, +25% while wanted),
 * PAY.gig for finishing all four. A startle every 25 s sends the active group
 * bolting for 6 s - calming mid-bolt costs 10 s - and a herder ped drives the
 * herd: caught within 3 m costs 10 s. RuralFarm has no runtime herd API (its
 * cows are static merged Kit meshes), so this builds its own 12 merged cow
 * meshes from mats. Perf: 12 cow meshes, one ped, one blip, 1 Hz distance
 * checks, far = no work past 350 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { sampleH } from '../world/Heightfield';
import { dress, type Herd as Beasts } from '../render/AnimalKit';

const CX = 1150, CZ = -679;
const NEAR = 350;
const RUN = 240;
const CALM_NEED = 15;
const CALM_R = 6;
const STARTLE_EVERY = 25;
const BOLT_TIME = 6;
const CATCH_R = 3;
const PENALTY = 10;
const COWS_PER_GROUP = 3;
const GROUPS = [
  { x: 1128, z: -656, name: 'North Pasture' },
  { x: 1174, z: -664, name: 'East Gate' },
  { x: 1170, z: -702, name: 'South Meadow' },
  { x: 1130, z: -706, name: 'West Fence' },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateY(ry); g.translate(x, y, z);
  return tint(g.toNonIndexed(), hex);
}

/** One merged low-poly cow (body, head, muzzle, legs, patches) in local space. */
function cowGeo(dark: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(part(new THREE.BoxGeometry(0.75, 0.75, 1.7), 0, 1.05, 0, 0, 0xf0ece4));
  parts.push(part(new THREE.BoxGeometry(0.42, 0.42, 0.55), 0, 1.3, 1.05, 0, 0xf0ece4));
  parts.push(part(new THREE.BoxGeometry(0.3, 0.2, 0.2), 0, 1.18, 1.36, 0, 0xd8a898));
  for (const [lx, lz] of [[-0.25, -0.65], [0.25, -0.65], [-0.25, 0.6], [0.25, 0.6]])
    parts.push(part(new THREE.BoxGeometry(0.16, 0.7, 0.16), lx, 0.35, lz, 0, 0xe8e2d8));
  for (const [ly, lz] of [[1.05, -0.45], [0.98, 0.05], [1.02, 0.55]])
    parts.push(part(new THREE.BoxGeometry(0.78, 0.4, 0.45), 0, ly, lz, 0, dark));
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo!;
}

interface HerdCow { mesh: THREE.Mesh; off: { x: number; z: number; ph: number; sc: number }; }
interface Herd { x: number; z: number; calm: boolean; cows: HerdCow[]; }

export class CowStampedeChase implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private herd: Beasts | null = null; // real animals (AnimalKit) in place of the boxes; ?animals=0 = boxes
  private homeRing!: InstHandle;
  private targetRing!: InstHandle;
  private boltRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private idx = 0;
  private left = 0;
  private calmT = 0;
  private startleCd = STARTLE_EVERY;
  private boltT = 0;
  private boltDir = { x: 0, z: 1 };
  private catchCd = 0;
  private tickAcc = 0;
  private earned = 0;
  private chases = 0;
  private herder: CharacterModel | null = null;
  private herderA = 0;
  private herds: Herd[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private gy = 0;

  constructor(private game: Game) {
    (game as any).cowStampedeChase = this;
    this.group.name = 'cow-stampede-chase';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.gy = this.ground(CX, CZ);
    this.build();
    this.homeRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.boltRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 3.4, color: 0xff4444, owner: this.group, visible: false });
    this.spawnHerder();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endChase(false, 'You went down'); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* heightfield fallback */ }
    return sampleH(x, z);
  }

  private build() {
    const darks = [0x1e1e1e, 0x6a4a32, 0x4a3a2a];
    for (let gi = 0; gi < GROUPS.length; gi++) {
      const cows: HerdCow[] = [];
      for (let i = 0; i < COWS_PER_GROUP; i++) {
        const geo = cowGeo(darks[(gi + i) % darks.length]);
        this.geos.push(geo);
        const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
        mesh.castShadow = false; mesh.receiveShadow = true;
        this.group.add(mesh);
        cows.push({ mesh, off: { x: (i - 1) * 3.2, z: (i % 2 ? 1.6 : -1.4), ph: i * 1.7 + gi, sc: 0.95 + (i % 2) * 0.08 } });
      }
      this.herds.push({ x: GROUPS[gi].x, z: GROUPS[gi].z, calm: false, cows });
    }
    this.herd = dress(this.herds.flatMap((h) => h.cows.map((c) => c.mesh)), 'cow', { owner: this.group, ground: true });
  }

  private spawnHerder() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.47));
    m.object.position.set(GROUPS[0].x + 6, sampleH(GROUPS[0].x + 6, GROUPS[0].z), GROUPS[0].z);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.herder = m;
  }

  private startChase() {
    if (this.live || this.game.dead || this.game.player.vehicle) return;
    this.live = true; this.idx = 0; this.left = RUN; this.calmT = 0;
    this.startleCd = STARTLE_EVERY; this.boltT = 0; this.catchCd = 0; this.earned = 0; this.tickAcc = 0;
    for (let i = 0; i < this.herds.length; i++) {
      this.herds[i].calm = false;
      this.herds[i].x = GROUPS[i].x; this.herds[i].z = GROUPS[i].z;
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'cow-stampede-chase', text: 'Cow Stampede: calm 4 herds in 4 minutes, beat the startles' });
    this.game.hud.toast('COW STAMPEDE', 'Stay within 6 m of the blipped herd for 15 s to calm it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
  }

  private calmGroup() {
    if (!this.live) return;
    const herd = this.herds[this.idx], g = GROUPS[this.idx];
    const wanted = this.game.wanted?.level ?? 0;
    let pay: number = PAY.petty;
    if (wanted > 0) pay = Math.round(PAY.petty * 1.25);
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'cow stampede: ' + g.name + (wanted > 0 ? ' (wanted bonus)' : '') });
    let note = wanted > 0 ? `wanted ${wanted} stars - +25% bonus` : 'calmed';
    if (this.boltT > 0) { this.left = Math.max(0, this.left - PENALTY); note += ` - calmed mid-bolt, -${PENALTY} seconds`; }
    herd.calm = true;
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'cow-stampede-chase', text: `${g.name}: herd calmed` });
    this.game.hud.toast('HERD CALMED', `${g.name} - +${pay} dollars (${note})`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(g.x, this.ground(g.x, g.z) + 1, g.z) });
    this.idx++; this.calmT = 0;
    if (this.idx >= this.herds.length) this.endChase(true, 'All four herds calmed');
  }

  private endChase(done: boolean, why: string) {
    if (!this.live) return;
    this.live = false;
    this.targetRing.setVisible(false);
    this.boltRing.setVisible(false);
    if (done) {
      this.chases++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'Cow Stampede complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cow-stampede-chase' });
      this.game.hud.toast('STAMPEDE DONE', `All 4 herds calmed - +${PAY.gig} dollars gig payout (kept ${this.earned} on the way)`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cow-stampede-chase' });
      this.game.hud.toast('STAMPEDE OVER', `${why} - kept ${this.earned} dollars`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private driveHerder(dt: number) {
    const m = this.herder;
    if (!m) return;
    const herd = this.herds[Math.min(this.idx, this.herds.length - 1)];
    this.herderA += dt * 0.55;
    const tx = herd.x + Math.cos(this.herderA) * 8, tz = herd.z + Math.sin(this.herderA) * 8;
    const dx = tx - m.object.position.x, dz = tz - m.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.5) {
      const step = Math.min(dist, 3.4 * dt);
      m.object.position.x += (dx / dist) * step;
      m.object.position.z += (dz / dist) * step;
      m.object.position.y = sampleH(m.object.position.x, m.object.position.z);
      m.object.rotation.y = Math.atan2(dx, dz);
      m.play('walk', 0.1);
    } else {
      m.object.rotation.y = Math.atan2(herd.x - m.object.position.x, herd.z - m.object.position.z);
      m.play('idle', 0.1);
    }
    m.update(dt);
  }

  /** Move / bob every cow. Active herd wanders, bolting herd runs from the player. */
  private moveCows(dt: number) {
    const t = this.game.time;
    const p = this.game.player.position;
    for (let hi = 0; hi < this.herds.length; hi++) {
      const herd = this.herds[hi];
      const active = this.live && hi === this.idx && !herd.calm;
      const bolting = active && this.boltT > 0;
      if (bolting) {
        const dx = herd.x - p.x, dz = herd.z - p.z, d = Math.hypot(dx, dz) || 1;
        herd.x += (dx / d) * 7 * dt; herd.z += (dz / d) * 7 * dt;
      }
      for (const c of herd.cows) {
        const wob = active && !bolting ? Math.sin(t * 0.6 + c.off.ph) * 1.2 : 0;
        const spread = bolting ? 3.2 : 1;
        const x = herd.x + c.off.x * spread + wob * 0.3;
        const z = herd.z + c.off.z * spread + Math.cos(t * 0.5 + c.off.ph) * 0.3;
        const bob = herd.calm ? 0 : Math.abs(Math.sin(t * (bolting ? 9 : 2.2) + c.off.ph)) * (bolting ? 0.14 : 0.04);
        const sc = c.off.sc * (bolting ? 1 : 1);
        c.mesh.position.set(x, sampleH(x, z) + bob, z);
        c.mesh.scale.setScalar(sc);
        c.mesh.rotation.y = bolting ? Math.atan2(this.boltDir.x, this.boltDir.z) : Math.sin(t * 0.4 + c.off.ph) * 0.6 + c.off.ph;
      }
    }
  }

  private tick1Hz() {
    if (!this.live) return;
    const p = this.game.player.position;
    const herd = this.herds[this.idx];
    if (!herd) return;
    if ((p.x - herd.x) ** 2 + (p.z - herd.z) ** 2 < CALM_R * CALM_R) this.calmT++;
    else if (this.calmT > 0) this.calmT--;
    if (this.calmT >= CALM_NEED) this.calmGroup();
    if (this.catchCd > 0) this.catchCd--;
    if (this.herder && this.catchCd <= 0) {
      const hx = this.herder.object.position.x, hz = this.herder.object.position.z;
      if ((p.x - hx) ** 2 + (p.z - hz) ** 2 < CATCH_R * CATCH_R) {
        this.catchCd = 5;
        this.left = Math.max(0, this.left - PENALTY);
        this.game.hud.toast('CAUGHT BY THE HERDER', `He shooed you off the herd - -${PENALTY} seconds`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45, position: new THREE.Vector3(hx, this.ground(hx, hz) + 1, hz) });
      }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.homeRing.setVisible(near && !this.live);
    if (!near) { this.setHud(''); return; }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 7 && hour < 17;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atHome = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81;
    if (!this.live) {
      if (open && onFoot && atHome) {
        (this.game as any).interact?.offer({ id: 'cow-stampede-start', x: CX, y: this.gy + 1, z: CZ, r: 9, priority: 4,
          label: `Round the herds - calm 4 groups, finish pays ${PAY.gig} dollars`, act: () => this.startChase() });
      } else if (!open && onFoot && atHome) {
        (this.game as any).interact?.offer({ id: 'cow-stampede-closed', x: CX, y: this.gy + 1, z: CZ, r: 9, priority: 2,
          label: 'Herding runs 07:00-17:00', act: () => this.game.hud.toast('PASTURE CLOSED', 'Herds are calmed 07:00-17:00 - come back in daylight') });
      }
      if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) { this.driveHerder(dt); this.moveCows(dt); }
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.endChase(false, 'The four minutes ran out'); return; }
    if (this.boltT > 0) {
      this.boltT -= dt;
      if (this.boltT <= 0) this.boltT = 0;
    } else {
      this.startleCd -= dt;
      if (this.startleCd <= 0) {
        this.startleCd = STARTLE_EVERY; this.boltT = BOLT_TIME;
        const herd = this.herds[this.idx];
        const dx = herd.x - p.x, dz = herd.z - p.z, d = Math.hypot(dx, dz) || 1;
        this.boltDir = { x: dx / d, z: dz / d };
        this.game.hud.toast('STARTLE!', 'The herd is bolting - calming now costs 10 seconds');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(herd.x, this.ground(herd.x, herd.z) + 1, herd.z) });
      }
    }
    this.tickAcc += dt;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick1Hz(); if (!this.live) return; }
    const herd = this.herds[this.idx];
    if (!herd) return;
    const g = GROUPS[this.idx];
    this.blip.x = herd.x; this.blip.z = herd.z;
    this.game.frameBlips.push(this.blip);
    const calmPct = Math.min(1, this.calmT / CALM_NEED);
    this.targetRing.set(herd.x, sampleH(herd.x, herd.z) + 0.06, herd.z, 2.6 + calmPct * 1.2 + Math.sin(this.game.time * 4) * 0.2);
    this.targetRing.setColor(this.boltT > 0 ? 0xff4444 : calmPct > 0 ? 0x3cdc5a : 0xffd23f);
    this.targetRing.setVisible(true);
    this.boltRing.setVisible(this.boltT > 0);
    if (this.boltT > 0) this.boltRing.set(herd.x, sampleH(herd.x, herd.z) + 0.08, herd.z, 3.2 + Math.sin(this.game.time * 9) * 0.35);
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) { this.driveHerder(dt); this.moveCows(dt); }
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
    this.setHud(`COW STAMPEDE - ${g.name} (${this.idx + 1}/4) - calm ${this.calmT}/${CALM_NEED} s${this.boltT > 0 ? ' - BOLTING!' : ` - startle in ${Math.ceil(this.startleCd)} s`}  ·  ${mm}:${ss} left  ·  earned ${this.earned} dollars`);
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, ground: +this.gy.toFixed(2), herd: this.idx, calm: this.calmT,
      bolting: this.boltT > 0, left: +Math.max(0, this.left).toFixed(1), earned: this.earned, chases: this.chases };
  }

  dispose() {
    this.disposed = true;
    this.herd?.dispose();
    this.live = false;
    if (this.herder) { this.group.remove(this.herder.object); this.herder = null; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.homeRing.remove();
    this.targetRing.remove();
    this.boltRing.remove();
    this.hud?.remove();
    delete (this.game as any).cowStampedeChase;
  }
}
