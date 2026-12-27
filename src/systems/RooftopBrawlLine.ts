/**
 * S1175 - Rooftop Brawl Line: three waves, one rooftop, no mercy.
 * Cover.ts / PlayerCover.ts have no public rooftop API (findCover is
 * car/wall based, PlayerCover is V-to-cover), so the cover points here
 * are local rings on a merged rooftop kit (R1) at the fall-back
 * (375, -550), 19:00-02:00. An interact.offer (R4, on foot) starts a
 * 4-minute brawl: hold 1 s at a cover point to bait a wave (R9,
 * 2 / 3 / 4 fighters), then tap-strike each fighter down. A wave
 * cleared under 40 s pays double; a fighter landing a hit costs 10 s,
 * and a roof guard ped patrolling within 3 m costs 10 s and +50 heat.
 * Finish pays PAY.big. Perf: at most 4 fighter peds + 1 guard, one
 * merged kit, one blip, skip outside hours / in a vehicle.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { BeltGround } from '../world/BeltGround';

const CX = 375, CZ = -550;
const NEAR = 320;
const ROOF_Y = 6;
const ROUND_SECONDS = 240;
const WAVES = [2, 3, 4];
const FAST_WAVE = 40;
const STRIKE_RANGE = 3.0, HIT_RANGE = 1.9, CATCH_RADIUS = 3;
const DECK_HALF = 15;

const CONCRETE = 0x6d7076, DARK = 0x2a2c30, RUST = 0x8a4a2a, RED = 0xd83a2a,
  AMBER = 0xf2b705, TEAL = 0x2a7f7f, WHITE = 0xe8e6de, GREY = 0x7a7f85, ROOF = 0x3a3d42;

interface Fighter { m: CharacterModel | null; alive: boolean; hp: number; hitCd: number; x: number; z: number; }
const SPAWNS: { x: number; z: number }[] = [
  { x: CX - 13, z: CZ - 13 }, { x: CX + 13, z: CZ - 13 }, { x: CX - 13, z: CZ + 13 }, { x: CX + 13, z: CZ + 13 },
];
const COVERS: { x: number; z: number }[] = [
  { x: CX - 8, z: CZ - 8 }, { x: CX + 8, z: CZ - 8 }, { x: CX + 8, z: CZ + 8 }, { x: CX - 8, z: CZ + 8 },
];
const GUARD_WAY: { x: number; z: number }[] = [
  { x: CX - 12, z: CZ }, { x: CX + 12, z: CZ }, { x: CX + 12, z: CZ + 12 }, { x: CX - 12, z: CZ + 12 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  list.push(tint(g.translate(x, y, z).toNonIndexed(), hex));
}
function clampDeck(x: number, z: number): { x: number; z: number } {
  return { x: Math.max(CX - DECK_HALF + 1, Math.min(CX + DECK_HALF - 1, x)), z: Math.max(CZ - DECK_HALF + 1, Math.min(CZ + DECK_HALF - 1, z)) };
}

export class RooftopBrawlLine implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  static spot = [371, 2, -521, 375, 2, -552];
  private belt: BeltGround | null = null;
  private group = new THREE.Group();
  private coverRings: InstHandle[] = [];
  private beacon!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a1a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'bait' | 'fight' = 'bait';
  private wave = 0; // 0-based, 0..2
  private timeLeft = 0;
  private waveStart = 0;
  private fighters: Fighter[] = [];
  private guard: CharacterModel | null = null;
  private guardIdx = 0;
  private guardCd = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).rooftopBrawlLine = this;
    this.group.name = 'rooftop-brawl-line';
    game.gfx.scene.add(this.group);
    this.buildKit();
    for (const c of COVERS) this.coverRings.push(inst.add('ring', { x: c.x, y: ROOF_Y + 0.07, z: c.z, scale: 2.2, color: AMBER, owner: this.group, visible: false }));
    this.beacon = inst.add('beam', { x: CX, y: ROOF_Y, z: CZ, sx: 1.4, sy: 16, sz: 1.4, color: RED, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down on the roof'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'rooftop-brawl', name: 'ROOFTOP', glyph: 'R', bg: '#8a2a1c',
        rows: () => [
          { t: 'Rooftop Brawl Line', s: this.active ? `Wave ${this.wave + 1}/3 - ${Math.ceil(this.timeLeft)}s left` : '19:00-02:00, 3 waves, finish pays big', c: '#ff8a5a' },
          { t: 'Start a brawl', s: this.active ? 'Brawl live' : `Finish pays ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    this.buildGloveRack();
    this.belt = new BeltGround(game.gfx.scene, { name: 'ROOF ARENA', x0: 353, x1: 397, z0: -572, z1: -532, gate: ['s', 368], path: [[368, -505.6]], floor: 'paving', edge: 'fence', trees: [[349, -570], [349, -534], [349, -552], [366, -576]], tree: 'tall', people: [[357, -533, 2.4], [357, -535, 0], [357, -541, 2.1], [354, -535, 2.7]] });
  }

  private buildGloveRack() {
    const gy = (() => { try { const v = this.game.city.heightAt(356, -538); return Number.isFinite(v) ? v : 0; } catch { return 0; } })();
    const parts: THREE.BufferGeometry[] = [];
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const o = g.index ? g.toNonIndexed() : g; if (o !== g) g.dispose();
      o.deleteAttribute('uv');
      const n = o.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      o.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(o);
    };
    for (const sx of [-1.1, 1.1]) paint(new THREE.BoxGeometry(0.14, 1.7, 0.14).translate(356 + sx, gy + 0.85, -538), 0x6b4a33);
    paint(new THREE.BoxGeometry(2.6, 0.12, 0.12).translate(356, gy + 1.7, -538), 0x6b4a33);
    for (let i = 0; i < 4; i++) {
      const x = 354.6 + i * 0.85;
      paint(new THREE.CylinderGeometry(0.015, 0.015, 0.2, 6).translate(x, gy + 1.56, -538), 0xefe4cc); // lace over the beam
      paint(new THREE.CylinderGeometry(0.11, 0.1, 0.2, 14).translate(x, gy + 1.4, -538), 0xefe4cc); // cuff
      paint(new THREE.SphereGeometry(0.2, 18, 12).scale(0.95, 1.15, 0.8).translate(x, gy + 1.14, -538), i % 2 ? 0x2a5fa8 : 0xb3302a); // glove
      paint(new THREE.CapsuleGeometry(0.06, 0.14, 4, 10).rotateZ(0.35).translate(x + (i % 2 ? -0.19 : 0.19), gy + 1.2, -537.94), i % 2 ? 0x2a5fa8 : 0xb3302a); // thumb
    }
    paint(new THREE.CylinderGeometry(0.08, 0.08, 1.2, 8).translate(358.4, gy + 0.6, -538), 0x6b4a33);
    paint(new THREE.CylinderGeometry(0.4, 0.4, 0.06, 18).rotateX(Math.PI / 2).translate(358.4, gy + 1.25, -538), 0xd8a94a);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
    mesh.name = 'roof-arena-glove-rack'; mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private ground(): number { try { const v = this.game.city.heightAt(CX, CZ); if (Number.isFinite(v)) return v; } catch { /* fallback */ } return 0; }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }
  private cover(): { x: number; z: number } { return COVERS[this.wave % COVERS.length]; }

  private buildKit() {
    const gy = this.ground();
    const parts: THREE.BufferGeometry[] = [];
    // Raised deck + parapet so the roof reads from street level.
    part(parts, new THREE.BoxGeometry(34, 1.2, 34), ROOF, CX, gy + ROOF_Y - 0.6, CZ);
    part(parts, new THREE.BoxGeometry(34, 0.25, 34), CONCRETE, CX, gy + ROOF_Y + 0.05, CZ);
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      part(parts, new THREE.BoxGeometry(1.2, ROOF_Y, 1.2), DARK, CX + sx * 15, gy + ROOF_Y / 2, CZ + sz * 15);
    for (const s of [-1, 1]) {
      part(parts, new THREE.BoxGeometry(34, 1.1, 0.35), GREY, CX, gy + ROOF_Y + 0.6, CZ + s * 16.6);
      part(parts, new THREE.BoxGeometry(0.35, 1.1, 34), GREY, CX + s * 16.6, gy + ROOF_Y + 0.6, CZ);
    }
    // HVAC boxes, water tank, antenna, crates - all merged into one mesh.
    for (let i = 0; i < 4; i++) {
      const x = CX - 12 + i * 8, z = CZ - 12;
      part(parts, new THREE.BoxGeometry(3.4, 1.8, 2.6), i % 2 ? TEAL : RUST, x, gy + ROOF_Y + 0.95, z);
      part(parts, new THREE.BoxGeometry(3.8, 0.25, 3.0), DARK, x, gy + ROOF_Y + 1.95, z);
    }
    part(parts, new THREE.CylinderGeometry(1.6, 1.6, 2.6, 14), WHITE, CX + 11, gy + ROOF_Y + 1.3, CZ + 11);
    part(parts, new THREE.CylinderGeometry(1.75, 1.75, 0.3, 14), DARK, CX + 11, gy + ROOF_Y + 2.65, CZ + 11);
    part(parts, new THREE.CylinderGeometry(0.12, 0.18, 7, 6), DARK, CX - 11, gy + ROOF_Y + 3.5, CZ + 11);
    part(parts, new THREE.BoxGeometry(1.6, 0.15, 0.15), RED, CX - 11, gy + ROOF_Y + 6.9, CZ + 11);
    part(parts, new THREE.BoxGeometry(0.15, 1.6, 0.15), RED, CX - 11, gy + ROOF_Y + 6.9, CZ + 11);
    for (let i = 0; i < 5; i++) part(parts, new THREE.BoxGeometry(1.1, 0.9, 1.1), AMBER, CX - 4 + i * 2.2, gy + ROOF_Y + 0.5, CZ + 13.5);
    // Brawl banner board on the parapet.
    part(parts, new THREE.BoxGeometry(8, 1.6, 0.2), RED, CX, gy + ROOF_Y + 2.6, CZ - 16.6);
    part(parts, new THREE.BoxGeometry(8.4, 0.3, 0.24), AMBER, CX, gy + ROOF_Y + 3.6, CZ - 16.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'rooftop-brawl-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private spawnFighter(slot: number, spawn: { x: number; z: number }) {
    const f = this.fighters[slot];
    if (f?.m) { try { this.group.remove(f.m.object); } catch { /* gone */ } }
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('gang', true, () => 0.31 + slot * 0.13)); } catch { /* default look */ }
    m.object.position.set(spawn.x, this.ground() + ROOF_Y, spawn.z);
    m.object.rotation.y = Math.atan2(CX - spawn.x, CZ - spawn.z);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.fighters[slot] = { m, alive: true, hp: 3, hitCd: 1.5, x: spawn.x, z: spawn.z };
  }

  private spawnGuard() {
    if (this.guard) { try { this.group.remove(this.guard.object); } catch { /* gone */ } }
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('police', false, () => 0.57)); } catch { /* default look */ }
    m.object.position.set(GUARD_WAY[0].x, this.ground() + ROOF_Y, GUARD_WAY[0].z);
    m.whenReady.then(() => { try { m.play('walk', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.guard = m; this.guardIdx = 1; this.guardCd = 0;
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (this.game.player.vehicle) { this.game.hud.toast('ROOFTOP BRAWL', 'Leave the vehicle - this fight is on foot'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 18) { this.game.hud.toast('ROOFTOP BRAWL', 'Go to the roof ring first'); return; }
    if (!this.openHours()) { this.game.hud.toast('ROOFTOP CLOSED', 'Brawls run 19:00-02:00'); return; }
    this.active = true; this.phase = 'bait'; this.wave = 0; this.timeLeft = ROUND_SECONDS;
    this.fighters = [];
    this.spawnGuard();
    this.game.bus.emit('mission', { kind: 'start', id: 'rooftop-brawl-line', text: 'Clear 3 waves on the roof - bait at a cover point' });
    this.game.hud.toast('ROOFTOP BRAWL!', `3 waves - hold at a cover ring to bait - finish pays ${PAY.big} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private baitWave() {
    this.phase = 'fight';
    this.waveStart = this.game.time;
    const n = WAVES[this.wave];
    for (let i = 0; i < n; i++) this.spawnFighter(i, SPAWNS[i % SPAWNS.length]);
    this.game.hud.toast(`WAVE ${this.wave + 1} INCOMING!`, `${n} rivals - tap-strike them down`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_000.ogg', { volume: 0.45 }); } catch { /* optional */ }
  }

  private strike(i: number) {
    const f = this.fighters[i]; if (!f?.alive) return;
    f.hp--;
    this.game.shake = Math.max(this.game.shake, 0.03);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactPunch_medium_000.ogg', { volume: 0.6 }); } catch { /* optional */ }
    if (f.hp <= 0) {
      f.alive = false;
      try { f.m?.play('punch', 0, true); } catch { /* clip optional */ }
      setTimeout(() => { if (!this.disposed && f.m) { try { this.group.remove(f.m.object); } catch { /* gone */ } } }, 900);
      this.game.hud.toast('RIVAL DOWN!', `Wave ${this.wave + 1}: ${this.fighters.filter((x) => x.alive).length} left`);
      if (this.fighters.every((x) => !x.alive)) this.clearWave();
    } else {
      this.game.hud.toast('HIT LANDED!', `Rival ${i + 1} - ${f.hp} hit${f.hp === 1 ? '' : 's'} left`);
    }
  }

  private clearWave() {
    const dtWave = this.game.time - this.waveStart;
    const fast = dtWave < FAST_WAVE;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `rooftop wave ${this.wave + 1} cleared` });
    this.game.hud.toast(`WAVE ${this.wave + 1} CLEARED!`, `+${pay} dollars${fast ? ` - under ${FAST_WAVE} s, DOUBLE!` : ''}`);
    this.wave++;
    if (this.wave >= WAVES.length) { this.end(true); return; }
    this.phase = 'bait';
  }

  private end(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    for (const f of this.fighters) if (f.m) { try { this.group.remove(f.m.object); } catch { /* gone */ } }
    this.fighters = [];
    if (this.guard) { try { this.group.remove(this.guard.object); } catch { /* gone */ } this.guard = null; }
    for (const r of this.coverRings) r.setVisible(false);
    this.beacon.setVisible(false);
    this.setHud('');
    if (ok) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'rooftop brawl line complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rooftop-brawl-line', text: `3 waves cleared - +${PAY.big} dollars` });
      this.game.hud.toast('ROOFTOP BRAWL WON!', `All 3 waves down - +${PAY.big} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rooftop-brawl-line', text: why || 'Brawl over' });
      this.game.hud.toast('BRAWL OVER', why || 'No crown on this roof');
    }
  }

  private updateGuard(dt: number) {
    const g = this.guard; if (!g) return;
    try { g.update(dt); } catch { /* not ready */ }
    if (this.guardCd > 0) this.guardCd -= dt;
    const t = GUARD_WAY[this.guardIdx % GUARD_WAY.length];
    const dx = t.x - g.object.position.x, dz = t.z - g.object.position.z, d = Math.hypot(dx, dz);
    if (d > 0.8) {
      const step = Math.min(d, 3.2 * dt);
      g.object.position.x += (dx / d) * step; g.object.position.z += (dz / d) * step;
      g.object.position.y = this.ground() + ROOF_Y;
      g.object.rotation.y = Math.atan2(dx, dz);
      try { g.play('walk', 0.1); } catch { /* not ready */ }
    } else { this.guardIdx++; try { g.play('idle', 0.1); } catch { /* not ready */ } }
    const p = this.game.player.position;
    if (this.guardCd <= 0 && Math.hypot(p.x - g.object.position.x, p.z - g.object.position.z) < CATCH_RADIUS) {
      this.guardCd = 15;
      this.timeLeft -= 10;
      try { this.game.wanted?.addHeat?.(50); } catch { /* optional */ }
      this.game.hud.toast('ROOF GUARD SPOTTED YOU!', '-10 seconds and +50 heat - keep moving');
    }
  }

  private updateFighters(dt: number) {
    const p = this.game.player.position;
    let nearest = -1, nd = Infinity;
    for (let i = 0; i < this.fighters.length; i++) {
      const f = this.fighters[i]; if (!f.alive || !f.m) continue;
      try { f.m.update(dt); } catch { /* not ready */ }
      if (f.hitCd > 0) f.hitCd -= dt;
      const dx = p.x - f.x, dz = p.z - f.z, d = Math.hypot(dx, dz);
      if (d < nd) { nd = d; nearest = i; }
      if (d > 1.4) {
        const step = Math.min(d - 1.4, 3.6 * dt);
        f.x += (dx / d) * step; f.z += (dz / d) * step;
        const c = clampDeck(f.x, f.z); f.x = c.x; f.z = c.z;
        f.m.object.position.set(f.x, this.ground() + ROOF_Y, f.z);
        f.m.object.rotation.y = Math.atan2(dx, dz);
        try { f.m.play('walk', 0.1); } catch { /* not ready */ }
      } else {
        try { f.m.play('punch', 0.1); } catch { /* not ready */ }
        if (f.hitCd <= 0 && d < HIT_RANGE) {
          f.hitCd = 4.5;
          this.timeLeft -= 10;
          this.game.shake = Math.max(this.game.shake, 0.05);
          this.game.hud.toast('RIVAL LANDED A HIT!', '-10 seconds - strike back!');
          try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactPunch_heavy_000.ogg', { volume: 0.6 }); } catch { /* optional */ }
        }
      }
    }
    if (nearest >= 0 && nd < STRIKE_RANGE && !this.game.player.vehicle && !this.game.dead) {
      const f = this.fighters[nearest];
      (this.game as any).interact?.offer({
        id: `rooftop-strike-${nearest}`, x: f.x, y: 1, z: f.z, r: STRIKE_RANGE, priority: 6,
        label: `Strike rival - ${f.hp} hit${f.hp === 1 ? '' : 's'} left`, act: () => this.strike(nearest),
      });
    }
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    const interact = (this.game as any).interact;

    if (!this.active) {
      const open = this.openHours();
      for (let i = 0; i < this.coverRings.length; i++) {
        this.coverRings[i].set(COVERS[i].x, ROOF_Y + 0.07, COVERS[i].z, 2.2 + Math.sin(this.game.time * 3 + i) * 0.25);
        this.coverRings[i].setVisible(camNear);
      }
      this.beacon.set(CX, ROOF_Y, CZ, 1.4); this.beacon.setVisible(camNear && open);
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = open ? '#ff5a1a' : '#888888'; this.blip.size = 10; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 324) {
        interact?.offer({
          id: 'rooftop-brawl-start', x: CX, y: 1, z: CZ, r: 18, priority: 4,
          label: open ? `Rooftop Brawl - 3 waves, finish pays ${PAY.big} dollars` : 'Rooftop Brawls closed - open 19:00-02:00',
          act: () => this.start(),
        });
      }
      this.setHud(camNear ? `ROOFTOP BRAWL - 3 waves, ${PAY.petty} dollars a wave (double under ${FAST_WAVE} s), finish ${PAY.big} dollars - wins ${this.wins}` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, `Out of time - wave ${this.wave + 1} of 3`); return; }
    if (this.game.dead) { this.end(false, 'You went down on the roof'); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 80) { this.end(false, 'You left the roof'); return; }

    const c = this.cover();
    for (let i = 0; i < this.coverRings.length; i++) {
      const on = this.phase === 'bait' && COVERS[i].x === c.x && COVERS[i].z === c.z;
      this.coverRings[i].set(COVERS[i].x, ROOF_Y + 0.07, COVERS[i].z, on ? 2.6 + Math.sin(this.game.time * 6) * 0.4 : 2.2);
      this.coverRings[i].setVisible(on);
    }
    this.beacon.set(c.x, ROOF_Y, c.z, 1.4); this.beacon.setVisible(this.phase === 'bait');
    this.blip.x = this.phase === 'bait' ? c.x : CX; this.blip.z = this.phase === 'bait' ? c.z : CZ;
    this.blip.color = '#ff5a1a'; this.blip.size = 11; this.game.frameBlips.push(this.blip);

    if (this.phase === 'bait') {
      if (!this.game.player.vehicle && Math.hypot(p.x - c.x, p.z - c.z) < 3.5) {
        interact?.offer({
          id: `rooftop-bait-${this.wave}`, x: c.x, y: 1, z: c.z, r: 3.5, priority: 5, hold: 1,
          label: `Hold at cover - bait wave ${this.wave + 1} (${WAVES[this.wave]} rivals)`, act: () => this.baitWave(),
        });
      }
    } else if (Math.hypot(cam.x - CX, cam.z - CZ) < 170) {
      this.updateFighters(dt);
    }
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 170) this.updateGuard(dt);
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    const inCover = (this.game as any).cover?.inCover === true;
    this.setHud(`ROOFTOP BRAWL - WAVE ${this.wave + 1}/3 - ${this.phase === 'bait' ? 'HOLD AT THE COVER RING' : `${this.fighters.filter((f) => f.alive).length} RIVALS LEFT`} - ${mins}:${String(secs).padStart(2, '0')}${inCover ? ' - IN COVER' : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, phase: this.active ? this.phase : 'idle',
      wave: this.wave + 1, fighters: this.fighters.filter((f) => f.alive).length,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins, open: this.openHours(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-rooftop-brawl') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-rooftop-brawl', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.disposed = true;
    this.active = false;
    for (const f of this.fighters) if (f.m) { try { this.group.remove(f.m.object); } catch { /* gone */ } }
    this.fighters = [];
    if (this.guard) { try { this.group.remove(this.guard.object); } catch { /* gone */ } }
    this.guard = null;
    try { for (const r of this.coverRings) r.remove(); this.beacon.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).rooftopBrawlLine;
  }
}
