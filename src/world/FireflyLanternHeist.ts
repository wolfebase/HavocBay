/**
 * S1138 - Firefly Lantern Heist. Pools around (164, 164) and the start
 * shrine on the pavement at (192, 176), 21:00-04:00 in the dark,
 * start on foot for a 4-minute heist: jar 4 glow pools in order (hold 1.5 s
 * each, PAY.petty each, +25% while wanted), finishing pays PAY.heist.
 * A moth swarm every 25 s scatters a pool (a jar mid-swarm costs 10 s) and
 * a lantern keeper patrols the pools - caught within 3 m costs 10 s.
 * Perf: one merged dressing mesh, one inst glow batch (24 orbs), one moth
 * batch, one keeper ped, one blip, one ring. Far / closed hours = no work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 164, CZ = 164;
const SX = 192, SZ = 176; // shrine / start, 12 m south of street z=164, 28 m east of street x=164
const HEIST_TIME = 240, HOLD = 1.5, FAR = 350, SWARM_PERIOD = 25, SWARM_LEN = 4;
const PER_POOL = 6, GLOWS = 4 * PER_POOL, MOTHS = 14;
// Measured from CX, CZ (164, 164): all on pavements / plaza, none in houses or lanes.
const POOLS: { dx: number; dz: number; label: string }[] = [
  { dx: -12, dz: -24, label: 'West Pavement Pool' }, // (152, 140)
  { dx: 30, dz: -24, label: 'Plaza Pool' }, // (194, 140)
  { dx: -12, dz: 32, label: 'South Pavement Pool' }, // (152, 196)
  { dx: 12, dz: 40, label: 'East Pavement Pool' }, // (176, 204)
];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

export class FireflyLanternHeist implements System {
  static anchor = { x: SX, z: SZ, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // marsh pads, bushes, reeds, lanterns: run only
  private glows: InstBatch | null = null;
  private jarFlies: InstBatch | null = null;
  private branch: THREE.Group | null = null;
  private jarMat: THREE.Material | null = null;
  private moths: InstBatch | null = null;
  private rings: InstHandle[] = [];
  private keeper: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#aaff66', size: 9 };
  private disposed = false;
  private visible = false;
  private gy = 0;
  private poolY: number[] = [0, 0, 0, 0];
  private active = false;
  private stage = 0;
  private timeLeft = HEIST_TIME;
  private jared: boolean[] = [false, false, false, false];
  private swarmCd = SWARM_PERIOD;
  private swarmT = 0;
  private swarmPool = -1;
  private catchCd = 0;
  private wins = 0;
  private keeperWp = 0;
  private keeperWait = 0;
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).fireflyLanternHeist = this;
    this.group.name = 'firefly-lantern-heist';
    this.group.userData.noBatch = true;
    this.runGroup.name = 'firefly-lantern-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.poolY = POOLS.map((p) => this.ground(CX + p.dx, CZ + p.dz));
    this.gy = this.ground(SX, SZ);
    this.buildDressing();
    this.buildKeeper();
    this.glows = inst.batch('orb', GLOWS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 0.28, 0.28), color: 0xaaff66 });
    this.moths = inst.batch('orb', MOTHS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.12, 0.12, 0.12), color: 0xffffff });
    this.jarFlies = inst.batch('orb', 25, { owner: this.group, base: new THREE.Matrix4().makeScale(0.05, 0.05, 0.05), color: 0xaaff66 });
    this.moths.visible = false;
    for (let i = 0; i < POOLS.length; i++) {
      const r = inst.add('ring', { x: CX + POOLS[i].dx, y: this.poolY[i] + 0.12, z: CZ + POOLS[i].dz, scale: 3, color: 0xaaff66, owner: this.group });
      r.setVisible(false);
      this.rings.push(r);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#d8ffb0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'firefly', name: 'FIREFLY', glyph: 'F', bg: '#2a6b1e',
        rows: () => [
          { t: 'Firefly Lantern Heist', s: this.active ? `Pool ${this.stage + 1}/4 - ${Math.ceil(this.timeLeft)} s left` : (this.open() ? 'Open - start at the lantern shrine' : 'Runs 21:00-04:00, in the dark'), c: '#aaff66' },
          { t: 'Jar 4 glow pools', s: `Each +${PAY.petty} dollars, finish +${PAY.heist} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, stage: this.stage, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      swarming: this.swarming(), swarmPool: this.swarmPool, jared: this.jared.join(''), wins: this.wins,
      hours: this.open() ? 'open' : 'closed', night: +this.game.gfx.night.toFixed(2), x: SX, z: SZ };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  /** Hours 21:00-04:00; when a weather system exists also require real darkness (gfx.night). */
  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    if (!(h >= 21 || h < 4)) return false;
    const wx = (this.game as any).weather;
    if (wx) return this.game.gfx.night > 0.2;
    return true;
  }
  private swarming(): boolean { return this.swarmT > 0; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5, x = CX, z = CZ) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(x, this.gy + 2, z) });
  }
  private poolPos(i: number) { return { x: CX + POOLS[i].dx, y: this.poolY[i], z: CZ + POOLS[i].dz }; }

  private buildDressing() {
    const p: THREE.BufferGeometry[] = []; // shrine only: mossy stone, ferns, stepping stones
    const cy = this.ground(SX, SZ);
    part(p, new THREE.CylinderGeometry(0.55, 0.65, 0.3, 12), 0x6b6f6a, SX, cy + 0.15, SZ); // mossy stone
    part(p, new THREE.SphereGeometry(0.5, 10, 6).scale(1, 0.25, 1), 0x4a6b3a, SX, cy + 0.32, SZ); // moss cap
    for (let k = 0; k < 8; k++) { // low ring of flat stepping stones, within 2.2 m
      const a = (k / 8) * Math.PI * 2;
      part(p, new THREE.CylinderGeometry(0.35, 0.38, 0.08, 9), 0x7a7e76, SX + Math.cos(a) * 1.4, cy + 0.04, SZ + Math.sin(a) * 1.4);
    }
    for (let k = 0; k < 6; k++) { // ferns at the jar's feet
      const a = k * 1.05 + 0.4;
      part(p, new THREE.ConeGeometry(0.22, 0.7, 6), 0x2f6b2a, SX + Math.cos(a) * 0.95, cy + 0.35, SZ + Math.sin(a) * 0.95, a);
    }
    this.buildJar(cy);
    const q: THREE.BufferGeometry[] = []; // run only: pads, lanterns, bushes, reeds
    for (let i = 0; i < POOLS.length; i++) {
      const { x, y, z } = this.poolPos(i);
      part(q, new THREE.CylinderGeometry(3.4, 3.8, 0.35, 14), 0x2a4a26, x, y + 0.17, z); // marsh pad
      part(q, new THREE.BoxGeometry(0.22, 2.6, 0.22), 0x5a4630, x + 3.6, y + 1.3, z + 2.4);
      part(q, new THREE.BoxGeometry(0.55, 0.55, 0.55), 0xffe98a, x + 3.6, y + 2.85, z + 2.4);
      part(q, new THREE.ConeGeometry(0.5, 0.4, 8), 0x39424a, x + 3.6, y + 3.3, z + 2.4);
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2 + i * 0.7;
        const bx = x + Math.cos(a) * 4.6, bz = z + Math.sin(a) * 4.6;
        part(q, new THREE.SphereGeometry(0.9 + ((k * 37 + i * 11) % 10) / 14, 7, 5), 0x2f6b2a, bx, y + 0.6, bz);
        part(q, new THREE.CylinderGeometry(0.05, 0.07, 1.6, 5), 0x4a7a2a, x + Math.cos(a + 0.3) * 3.9, y + 0.8, z + Math.sin(a + 0.3) * 3.9);
      }
    }
    for (const [parts, parent] of [[p, this.group], [q, this.runGroup]] as const) {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      parent.add(mesh);
    }
  }

  private buildJar(cy: number) {
    // Glass jar 1.3 m on the stone: rounded shoulders, cork lid, rope.
    const glass = mats.unique({ color: 0xcfe8d0, roughness: 0.12, metalness: 0.1, transparent: true, opacity: 0.38 });
    this.jarMat = glass;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.34, 1.0, 14), glass);
    body.position.set(SX, cy + 0.8, SZ); body.matrixAutoUpdate = false; body.updateMatrix(); this.group.add(body);
    const shoulder = new THREE.Mesh(new THREE.SphereGeometry(0.3, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), glass);
    shoulder.position.set(SX, cy + 1.3, SZ); shoulder.matrixAutoUpdate = false; shoulder.updateMatrix(); this.group.add(shoulder);
    const cork = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.15, 0.14, 10), mats.std({ color: 0xc9a86a, roughness: 0.9 }));
    cork.position.set(SX, cy + 1.38, SZ); cork.matrixAutoUpdate = false; cork.updateMatrix(); this.group.add(cork);
    const rope = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.02, 5, 12), mats.std({ color: 0x9a8a6a, roughness: 0.9 }));
    rope.rotation.x = Math.PI / 2; rope.position.set(SX, cy + 1.33, SZ); rope.matrixAutoUpdate = false; rope.updateMatrix(); this.group.add(rope);
    // By day the jar holds a branch with leaves (shown when not dark).
    const bp: THREE.BufferGeometry[] = [];
    const stem = new THREE.CylinderGeometry(0.03, 0.04, 0.9, 6).toNonIndexed(); stem.translate(SX, cy + 0.9, SZ); bp.push(tint(flat(stem), 0x6b4a33));
    for (let k = 0; k < 6; k++) { const leaf = new THREE.SphereGeometry(0.13, 7, 5).scale(1, 0.3, 0.5).toNonIndexed(); leaf.rotateY(k * 1.05); leaf.translate(SX + Math.cos(k * 1.05) * 0.14, cy + 1.15 + (k % 3) * 0.12, SZ + Math.sin(k * 1.05) * 0.14); bp.push(tint(flat(leaf), 0x3f7a33)); }
    const bgeo = mergeGeometries(bp, false);
    this.branch = new THREE.Group();
    if (bgeo) { this.branch.add(new THREE.Mesh(bgeo, mats.std({ vertexColors: true, roughness: 0.85 }))); }
    this.group.add(this.branch); // children are in world coords
  }

  private updateJarFlies(t: number) {
    if (!this.jarFlies) return;
    const dark = this.game.gfx.night > 0.15;
    this.jarFlies.visible = dark;
    if (!dark) return;
    const gy = this.gy;
    for (let k = 0; k < 25; k++) { // one slow turning matrix per point, inside the jar
      const a = k * 2.399 + t * 0.35 + Math.sin(t * 0.7 + k) * 0.3;
      const r = 0.18 + 0.1 * Math.sin(t * 0.9 + k * 1.7);
      this.tmpM.makeTranslation(SX + Math.cos(a) * r, gy + 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(t * 0.6 + k * 2.1)), SZ + Math.sin(a) * r);
      this.jarFlies.setMatrixAt(k, this.tmpM);
      this.jarFlies.setColorAt(k, this.tmpC.setHex(k % 2 ? 0xd8ff9a : 0xaaff66));
    }
    if (this.branch) this.branch.visible = false;
  }

  private buildKeeper() {
    try {
      const ped = new CharacterModel(MODELS.man);
      ped.applyLook(randomLook('worker', false, () => 0.35));
      const p0 = this.poolPos(0);
      ped.object.position.set(p0.x, p0.y, p0.z);
      ped.whenReady.then(() => ped.play('idle', 0)).catch(() => {});
      this.group.add(ped.object);
      this.keeper = ped;
    } catch { /* keeper optional */ }
  }

  private start() {
    const g = this.game;
    if (this.active || g.player.vehicle || g.dead) return;
    if (!this.open()) { g.hud.toast('FIREFLIES ASLEEP', 'The heist runs 21:00-04:00, in the dark'); return; }
    this.active = true; this.runGroup.visible = true; this.stage = 0; this.timeLeft = HEIST_TIME;
    this.jared = [false, false, false, false];
    this.swarmCd = SWARM_PERIOD; this.swarmT = 0; this.swarmPool = -1; this.catchCd = 0;
    g.bus.emit('mission', { kind: 'start', id: 'firefly-lantern-heist', text: 'Jar 4 glow pools before dawn' });
    g.bus.emit('toast', { big: 'HEIST STARTED!', small: '4 glow pools, 4 minutes - hold at each one' });
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private jar() {
    const g = this.game;
    if (!this.active || this.stage >= POOLS.length || this.jared[this.stage]) return;
    const i = this.stage;
    const wantedBonus = g.wanted.level > 0;
    const pay = wantedBonus ? Math.round(PAY.petty * 1.25) : PAY.petty;
    const midSwarm = this.swarming() && this.swarmPool === i;
    g.bus.emit('cash', { amount: pay, reason: 'firefly jar' });
    g.wanted?.addHeat(25);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5, this.poolPos(i).x, this.poolPos(i).z);
    this.jared[i] = true;
    this.stage++;
    if (midSwarm) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      g.bus.emit('toast', { big: 'JARED MID-SWARM!', small: `+${pay} dollars - but the moths cost 10 seconds` });
    } else {
      g.bus.emit('toast', { big: `POOL ${i + 1} JARED!`, small: `+${pay} dollars${wantedBonus ? ' (wanted bonus)' : ''}${i + 1 < POOLS.length ? ' - next: ' + POOLS[i + 1].label : ''}`.trim() });
    }
    if (this.stage >= POOLS.length) this.finish(true);
  }

  private finish(ok: boolean) {
    const g = this.game;
    if (!this.active && !ok) return;
    this.active = false;
    this.runGroup.visible = false;
    if (this.glows) this.glows.visible = false;
    if (this.keeper) this.keeper.object.visible = false;
    this.swarmT = 0; this.swarmPool = -1;
    this.setHud('');
    if (this.moths) this.moths.visible = false;
    for (const r of this.rings) r.setVisible(false);
    if (ok) {
      this.wins++;
      g.bus.emit('cash', { amount: PAY.heist, reason: 'firefly lantern heist' });
      g.wanted?.addHeat(150);
      g.bus.emit('mission', { kind: 'pass', id: 'firefly-lantern-heist', text: 'All 4 pools jarred - light sold' });
      g.bus.emit('toast', { big: 'ALL POOLS JARED!', small: `The light is yours - +${PAY.heist} dollars` });
      g.shake += 0.04;
      this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'firefly-lantern-heist' });
      g.bus.emit('toast', { big: 'HEIST FAILED', small: 'The fireflies scattered - try again after dark' });
    }
  }

  private updateGlows(t: number) {
    if (!this.glows) return;
    for (let i = 0; i < POOLS.length; i++) {
      const { x, y, z } = this.poolPos(i);
      for (let k = 0; k < PER_POOL; k++) {
        const idx = i * PER_POOL + k;
        const a = idx * 2.399 + t * (0.25 + (k % 3) * 0.12);
        const r = 1.1 + ((idx * 53) % 10) / 10 * 1.7;
        const yy = y + 0.5 + Math.sin(t * 1.6 + idx * 1.7) * 0.35 + Math.sin(t * 0.7 + idx) * 0.2;
        this.tmpM.makeTranslation(x + Math.cos(a) * r, yy, z + Math.sin(a) * r);
        this.glows.setMatrixAt(idx, this.tmpM);
        if (this.jared[i]) this.glows.setColorAt(idx, this.tmpC.set(0x335522));
        else if (this.swarming() && this.swarmPool === i) this.glows.setColorAt(idx, this.tmpC.set(Math.sin(t * 18) > 0 ? 0xffffff : 0xaaff66));
        else this.glows.setColorAt(idx, this.tmpC.set((idx % 2) ? 0xaaff66 : 0xccff88));
      }
    }
  }

  private updateMoths(t: number) {
    if (!this.moths) return;
    const i = this.swarmPool >= 0 ? this.swarmPool : this.stage;
    const { x, y, z } = this.poolPos(i);
    for (let k = 0; k < MOTHS; k++) {
      const a = t * 3.2 + (k / MOTHS) * Math.PI * 2;
      const r = 2.2 + (k % 3) * 0.9;
      this.tmpM.makeTranslation(x + Math.cos(a) * r, y + 1 + Math.sin(t * 5 + k) * 0.7, z + Math.sin(a) * r);
      this.moths.setMatrixAt(k, this.tmpM);
      this.moths.setColorAt(k, this.tmpC.set(0xfff2c0));
    }
  }

  private updateKeeper(dt: number) {
    const k = this.keeper;
    if (!k) return;
    const target = this.active ? this.poolPos(this.stage) : this.poolPos(this.keeperWp);
    let tx = target.x + 2.2, tz = target.z + 2.2;
    if (!this.active) { tx = target.x; tz = target.z; }
    const pos = k.object.position;
    const dx = tx - pos.x, dz = tz - pos.z;
    const d = Math.hypot(dx, dz);
    if (this.keeperWait > 0) {
      this.keeperWait -= dt;
      if (this.keeperWait <= 0 && !this.active) this.keeperWp = (this.keeperWp + 1) % POOLS.length;
      return;
    }
    if (d < 0.8) {
      if (!this.active) { this.keeperWait = 2.5; k.whenReady.then(() => k.play('idle', 0.2)).catch(() => {}); }
      return;
    }
    const speed = this.active ? 2.6 : 1.6;
    pos.x += (dx / d) * speed * dt;
    pos.z += (dz / d) * speed * dt;
    pos.y = this.ground(pos.x, pos.z);
    k.object.rotation.y = Math.atan2(dx, dz);
    k.whenReady.then(() => k.play('walk', 0.15)).catch(() => {});
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    if (camDist > FAR && !this.active) {
      this.visible = false; this.group.visible = false; this.setHud('');
      if (this.glows) this.glows.visible = false;
      if (this.moths) this.moths.visible = false;
      return;
    }
    this.visible = true; this.group.visible = true;
    this.runGroup.visible = this.active;
    if (this.glows) this.glows.visible = this.active && this.open();
    if (this.keeper) this.keeper.object.visible = this.active;
    const t = this.game.time;
    if (this.branch) this.branch.visible = this.game.gfx.night <= 0.15;
    if (camDist < 130) this.updateJarFlies(t);
    if (this.active && this.open() && camDist < 220) this.updateGlows(t);
    if (this.keeper && this.active && camDist < 220) { this.keeper.update(dt); this.updateKeeper(dt); }
    if (!this.active) {
      if (!this.open()) {
        this.setHud(camDist < 260 ? 'FIREFLY HEIST - runs 21:00-04:00, in the dark' : '');
        if (camDist < 260) { this.blip.x = SX; this.blip.z = SZ; this.blip.color = '#557755'; this.game.frameBlips.push(this.blip); }
        return;
      }
      const p = this.game.player;
      if (!p.vehicle && !this.game.dead && Math.hypot(p.position.x - SX, p.position.z - SZ) < 6) {
        (this.game as any).interact?.offer({
          id: 'firefly-lantern-start', x: SX, y: this.gy + 1, z: SZ, r: 6, priority: 4,
          label: `Start the firefly heist - 4 pools, finish +${PAY.heist} dollars`, act: () => this.start(),
        });
        this.setHud(`FIREFLY HEIST - each pool +${PAY.petty} dollars, finish +${PAY.heist} dollars`);
      } else {
        this.setHud('');
        if (camDist < 260) { this.blip.x = SX; this.blip.z = SZ; this.blip.color = '#aaff66'; this.game.frameBlips.push(this.blip); }
      }
      return;
    }
    // Active heist.
    const g = this.game, p = g.player;
    if (g.dead || p.vehicle) { this.finish(false); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    // Moth swarm every 25 s for 4 s, scattering the current pool.
    if (!this.swarming()) {
      this.swarmCd -= dt;
      if (this.swarmCd <= 0) {
        this.swarmT = SWARM_LEN; this.swarmPool = this.stage; this.swarmCd = SWARM_PERIOD;
        if (this.moths) this.moths.visible = true;
        g.bus.emit('toast', { big: 'MOTH SWARM!', small: `Moths scattered the ${POOLS[this.stage].label} - jar it now and lose 10 seconds` });
        this.play('/assets/audio/kenney-impact-sounds/impactGeneric_medium_000.ogg', 0.5, this.poolPos(this.stage).x, this.poolPos(this.stage).z);
      }
    } else {
      this.swarmT -= dt;
      this.updateMoths(t);
      if (this.swarmT <= 0) { this.swarmT = 0; this.swarmPool = -1; if (this.moths) this.moths.visible = false; }
    }
    // Keeper catch: within 3 m costs 10 s (8 s grace between catches).
    this.catchCd = Math.max(0, this.catchCd - dt);
    if (this.keeper && this.catchCd <= 0) {
      const kp = this.keeper.object.position;
      if (Math.hypot(p.position.x - kp.x, p.position.z - kp.z) < 3) {
        this.catchCd = 8; this.timeLeft = Math.max(0, this.timeLeft - 10);
        g.wanted?.addHeat(40); g.shake += 0.05;
        g.bus.emit('toast', { big: 'KEEPER SPOTTED YOU!', small: 'He radioed it in - 10 seconds lost' });
        this.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', 0.5, kp.x, kp.z);
        kp.x += 2.5; kp.z += 2.5;
      }
    }
    const s = this.poolPos(this.stage);
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#aaff66';
    g.frameBlips.push(this.blip);
    for (let i = 0; i < POOLS.length; i++) {
      const pp = this.poolPos(i);
      this.rings[i].set(pp.x, pp.y + 0.12, pp.z, i === this.stage ? 3 + Math.sin(t * 4) * 0.3 : 2.6);
      this.rings[i].setColor(this.jared[i] ? 0x335522 : i === this.stage ? (this.swarming() && this.swarmPool === i ? 0xffffff : 0xaaff66) : 0x6b9a4a);
      this.rings[i].setVisible(true);
    }
    if (!p.vehicle && Math.hypot(p.position.x - s.x, p.position.z - s.z) < 5) {
      (g as any).interact?.offer({
        id: 'firefly-lantern-jar', x: s.x, y: s.y + 1, z: s.z, r: 5, priority: 5, hold: HOLD,
        label: `Jar ${POOLS[this.stage].label} ${this.stage + 1}/4 - hold, +${PAY.petty} dollars${g.wanted.level > 0 ? ' (wanted +25%)' : ''}`,
        act: () => this.jar(),
      });
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
    this.setHud(`FIREFLY HEIST ${mins}:${String(secs).padStart(2, '0')} - POOL ${this.stage + 1}/4 ${POOLS[this.stage].label} - ${Math.round(Math.hypot(p.position.x - s.x, p.position.z - s.z))} m away${this.swarming() ? ' - MOTH SWARM!' : ` - swarm in ${Math.ceil(this.swarmCd)} s`}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.keeper?.object.parent) this.keeper.object.parent.remove(this.keeper.object);
    this.keeper = null;
    this.glows?.dispose(); this.glows = null;
    this.moths?.dispose(); this.moths = null;
    this.jarFlies?.dispose(); this.jarFlies = null;
    this.jarMat?.dispose();
    for (const r of this.rings) r.remove();
    this.rings = [];
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    delete (this.game as any).fireflyLanternHeist;
  }
}
