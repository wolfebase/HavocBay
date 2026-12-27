import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1180, CZ = 660;
const NEAR = 300;
const GOAL = 6;
const TIME_LIMIT = 360;
const OPEN_H = 8, CLOSE_H = 17;
const SHARDS = 14;
const MAX_BATCHES = 6;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

const COLOURS: { name: string; hex: number }[] = [
  { name: 'teal', hex: 0x2fd8c8 },
  { name: 'amber', hex: 0xffb62f },
  { name: 'rose', hex: 0xff5a8a },
  { name: 'azure', hex: 0x3aa0ff },
  { name: 'jade', hex: 0x4fd06a },
  { name: 'violet', hex: 0xb07aff },
];

interface Patch {
  batch: InstBatch | null;
  x: number; z: number; y: number;
  colour: number;
  state: 'hidden' | 'fresh' | 'stale';
  age: number;
  freshFor: number;
  staleFor: number;
}

export class BeachGlassSorting implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // stall, sand strip, patches, buckets, foam: run parts only
  private restRing: ReturnType<typeof inst.add> | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 9 };
  private patches: Patch[] = [];
  private bucketBatch: InstBatch | null = null;
  private foam: ReturnType<typeof inst.add> | null = null;
  private waterX = CX - 15;
  private stallX = CX;
  private running = false;
  private buckets = 0;
  private left = TIME_LIMIT;
  private waveTimer = 0;
  private waveInterval = 15;
  private freshFor = 18;
  private lastColour = -1;
  private lastSlot = -1;
  private pulseT = 0;
  private weatherAcc = 0;

  constructor(private game: Game) {
    (game as any).beachGlassSorting = this;
    this.group.name = 'beach-glass-sorting';
    this.group.userData.hero = true;
    this.findWaterline();
    this.stallX = this.waterX + 12;
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud not ready */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return -0.3;
  }
  private isWater(x: number, z: number): boolean {
    try { return (this.game as any).city?.isWater?.(x, z) === true; } catch { return false; }
  }
  private findWaterline(): void {
    // Open water lies to the west of the sand: walk west until isWater, then stall 12 m off the waterline.
    for (let x = CX; x > CX - 140; x -= 2) {
      if (this.isWater(x, CZ)) { this.waterX = x + 2; return; }
    }
    this.waterX = CX - 15;
  }
  private yAt(x: number, z: number): number { return this.ground(x, z) + 0.07; }

  private build(): void {
    const sx = this.stallX, sz = CZ;
    const sy = this.ground(sx, sz);
    // At rest: one GLASS sign and one 3 m ring at 1180, 660 only.
    props.add(this.group, 'sign', { x: CX, y: this.ground(CX, CZ - 2.5), z: CZ - 2.5, text: 'GLASS', color: 0x2fd8c8 });
    this.restRing = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.08, z: CZ, scale: 1.5, color: 0x2fd8c8, owner: this.group });
    // Run parts (hidden until a sort is live): stall, lamp, crates, barrels.
    props.add(this.runGroup, 'stall', { x: sx, y: sy, z: sz, rotY: -Math.PI / 2, text: 'SEA GLASS', color: 0x2fd8c8 });
    props.add(this.runGroup, 'lamp', { x: sx + 3.4, y: this.ground(sx + 3.4, sz), z: sz + 1.5, color: 0xffd27a });
    props.add(this.runGroup, 'crates', { x: sx - 3.6, y: this.ground(sx - 3.6, sz + 1), z: sz + 1, rotY: 0.35, color: 0x8a6a40 });
    props.add(this.runGroup, 'barrels', { x: sx + 3.6, y: this.ground(sx + 3.6, sz - 1.5), z: sz - 1.5, color: 0x2a8f8a });

    // Wet-sand strip between waterline and stall, merged once.
    const sand: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const x = this.waterX + 4 + i * 9;
      const g = new THREE.BoxGeometry(9.4, 0.1, 34).toNonIndexed();
      g.translate(x, this.ground(x, sz) + 0.03, sz);
      sand.push(g);
    }
    const sandGeo = mergeGeometries(sand, false);
    sand.forEach((g) => g.dispose());
    if (sandGeo) {
      this.geos.push(sandGeo);
      const mesh = new THREE.Mesh(sandGeo, mats.std({ color: 0xd9c9a0, roughness: 1 }));
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }

    // Six glass batches: one per patch slot, shards scattered on spawn only.
    const base = new THREE.Matrix4().makeScale(0.22, 0.12, 0.22);
    for (let i = 0; i < MAX_BATCHES; i++) {
      const px = this.waterX + 8 + (i % 3) * 14;
      const pz = sz - 16 + Math.floor(i / 3) * 32 + (i % 3) * 3;
      const batch = inst.batch('sphere', SHARDS, { owner: this.runGroup, base, color: COLOURS[i].hex });
      batch.visible = false;
      this.patches.push({ batch, x: px, z: pz, y: this.yAt(px, pz), colour: i, state: 'hidden', age: 0, freshFor: this.freshFor, staleFor: 30 });
    }
    // Six bucket rims at the stall, coloured as buckets are filled.
    this.bucketBatch = inst.batch('box', GOAL, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.55, 0.5, 0.55) });
    for (let i = 0; i < GOAL; i++) {
      const bx = sx + 2.2 + i * 0.95, bz = sz + 3.1;
      _m.makeTranslation(bx, this.ground(bx, bz) + 0.3, bz);
      this.bucketBatch.setMatrixAt(i, _m);
      this.bucketBatch.setColorAt(i, _c.setHex(0x9aa3ad));
    }

    this.foam = inst.add('disc', { x: this.waterX - 1, y: this.ground(this.waterX - 1, sz) + 0.15, z: sz, color: 0xdff6ff, owner: this.runGroup });
    this.foam.setTRS(this.waterX - 1, this.ground(this.waterX - 1, sz) + 0.15, sz, 44, 1, 0.9);
  }

  busy(): boolean { return this.running; }

  private open(): boolean {
    try { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; } catch { return true; }
  }
  private playSound(): void {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.stallX, 1, CZ) }); } catch { /* no audio */ }
  }
  private weatherTune(): void {
    // G1: weather sets the rhythm - wind and rain bring waves sooner and fresher glass fades faster.
    try {
      const w = (this.game as any).weather;
      const wind = typeof w?.cur?.wind === 'number' ? w.cur.wind : 0.15;
      const rain = typeof w?.cur?.rain === 'number' ? w.cur.rain : 0;
      this.waveInterval = 15 - wind * 4 - rain * 2;
      this.freshFor = 18 - rain * 3 - wind * 2;
    } catch { this.waveInterval = 15; this.freshFor = 18; }
    if (this.waveInterval < 9) this.waveInterval = 9;
    if (this.freshFor < 11) this.freshFor = 11;
  }

  start(): void {
    if (this.running) return;
    if (!this.open()) { this.game.hud.toast('GLASS STALL CLOSED', `Opens ${OPEN_H}:00 - ${CLOSE_H}:00`); return; }
    this.running = true; this.buckets = 0; this.left = TIME_LIMIT;
    this.runGroup.visible = true;
    this.weatherTune();
    this.waveTimer = 1.5;
    this.lastColour = -1; this.lastSlot = -1;
    for (const p of this.patches) { p.state = 'hidden'; if (p.batch) p.batch.visible = false; }
    if (this.bucketBatch) for (let i = 0; i < GOAL; i++) this.bucketBatch.setColorAt(i, _c.setHex(0x9aa3ad));
    this.game.bus.emit('mission', { kind: 'start', id: 'beach-glass-sorting', text: 'Sort 6 buckets of fresh sea glass' });
    this.game.hud.toast('SEA GLASS', 'Catch each fresh wave colour before it goes stale');
    this.playSound();
  }

  private placePatch(slot: number, colourIdx: number): void {
    const p = this.patches[slot]; if (!p || !p.batch) return;
    p.colour = colourIdx;
    const cx = p.x + (Math.random() - 0.5) * 6, cz = p.z + (Math.random() - 0.5) * 6;
    for (let i = 0; i < SHARDS; i++) {
      const x = cx + (Math.random() - 0.5) * 4.2, z = cz + (Math.random() - 0.5) * 4.2;
      if (this.isWater(x, z)) continue;
      _m.makeRotationY(Math.random() * Math.PI);
      _m.setPosition(x, this.yAt(x, z), z);
      p.batch.setMatrixAt(i, _m);
      p.batch.setColorAt(i, _c.setHex(COLOURS[colourIdx].hex));
    }
    p.batch.count = SHARDS;
    p.batch.visible = true;
  }

  private spawnWave(): void {
    let slot = -1;
    for (let tries = 0; tries < 8; tries++) {
      const cand = Math.floor(Math.random() * MAX_BATCHES);
      if (cand !== this.lastSlot && this.patches[cand]?.state === 'hidden') { slot = cand; break; }
    }
    if (slot < 0) {
      // Every patch is in play: reuse the oldest stale one.
      let oldest = -1;
      for (let i = 0; i < MAX_BATCHES; i++) if (this.patches[i].state === 'stale' && (oldest < 0 || this.patches[i].age > this.patches[oldest].age)) oldest = i;
      if (oldest < 0) return;
      slot = oldest;
    }
    let ci = Math.floor(Math.random() * COLOURS.length);
    if (ci === this.lastColour) ci = (ci + 1) % COLOURS.length;
    this.lastColour = ci; this.lastSlot = slot;
    const p = this.patches[slot];
    p.state = 'fresh'; p.age = 0; p.freshFor = this.freshFor; p.staleFor = 30;
    this.placePatch(slot, ci);
    this.blip.x = p.x; this.blip.z = p.z; this.blip.color = `#${COLOURS[ci].hex.toString(16).padStart(6, '0')}`;
    this.game.hud.toast(`FRESH WAVE: ${COLOURS[ci].name.toUpperCase()}`, 'Collect only this colour now');
  }

  private collect(slot: number): void {
    const p = this.patches[slot];
    if (!this.running || !p || p.state === 'hidden') return;
    const wasFresh = p.state === 'fresh';
    p.state = 'hidden'; p.age = 0;
    if (p.batch) p.batch.visible = false;
    if (wasFresh) {
      this.buckets++;
      if (this.bucketBatch && this.buckets <= GOAL) this.bucketBatch.setColorAt(this.buckets - 1, _c.setHex(COLOURS[p.colour].hex));
      this.playSound();
      this.game.hud.toast('BUCKET SORTED', `${this.buckets} of ${GOAL} - ${COLOURS[p.colour].name} glass`);
      if (this.buckets >= GOAL) { this.win(); return; }
      this.waveTimer = 2.5;
    } else {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('STALE GLASS - JUNK', 'That colour went stale - 10 seconds lost');
      if (this.left <= 0) this.fail();
    }
  }

  private win(): void {
    this.running = false;
    this.runGroup.visible = false;
    for (const p of this.patches) { p.state = 'hidden'; if (p.batch) p.batch.visible = false; }
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'beach glass sorting' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'beach-glass-sorting' });
    this.game.hud.toast('GLASS SORTED', `+${PAY.gig} dollars`);
    this.setHud('');
  }
  private fail(): void {
    if (!this.running) return;
    this.running = false;
    this.runGroup.visible = false;
    for (const p of this.patches) { p.state = 'hidden'; if (p.batch) p.batch.visible = false; }
    this.game.bus.emit('mission', { kind: 'fail', id: 'beach-glass-sorting' });
    this.game.hud.toast('TIDE TOOK THE GLASS', 'Start again at the stall');
    this.setHud('');
  }
  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.runGroup.visible = false;
    for (const p of this.patches) { p.state = 'hidden'; if (p.batch) p.batch.visible = false; }
    this.setHud('');
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    this.pulseT += d;
    if (this.foam) {
      const off = Math.sin(this.pulseT * 0.9) * 1.4;
      this.foam.setTRS(this.waterX - 1 + off, this.ground(this.waterX - 1 + off, CZ) + 0.15, CZ, 44, 1, 0.9);
    }

    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(this.running ? `GLASS ${this.buckets}/${GOAL} - ${Math.ceil(this.left)}s` : ''); return; }

    const nearStall = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (!this.running) {
      if (nearStall && !this.game.player.vehicle && this.open()) {
        (this.game as any).interact?.offer({
          id: 'beach-glass-sorting', x: CX, y: 1, z: CZ, r: 4.5, priority: 3,
          label: `Sort 6 buckets - ${PAY.gig} dollars`, act: () => this.start(),
        });
        this.setHud('SEA GLASS - sort 6 buckets of fresh glass');
      } else {
        this.setHud('');
      }
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.fail(); return; }

    this.weatherAcc += d;
    if (this.weatherAcc >= 1) { this.weatherAcc = 0; this.weatherTune(); }

    // 1 Hz wave check, only while a sort is live.
    this.waveTimer -= d;
    if (this.waveTimer <= 0) { this.spawnWave(); this.waveTimer = this.waveInterval; }

    let freshName = '';
    for (let i = 0; i < this.patches.length; i++) {
      const patch = this.patches[i];
      if (patch.state === 'hidden') continue;
      patch.age += d;
      if (patch.state === 'fresh') {
        freshName = COLOURS[patch.colour].name;
        if (patch.age >= patch.freshFor) {
          patch.state = 'stale'; patch.age = 0; patch.staleFor = 30;
          this.left = Math.max(0, this.left - 10);
          this.game.hud.toast('WAVE MISSED', `The ${COLOURS[patch.colour].name} glass went stale - 10 seconds lost`);
          if (this.left <= 0) { this.fail(); return; }
        }
      } else if (patch.age >= patch.staleFor) {
        patch.state = 'hidden';
        if (patch.batch) patch.batch.visible = false;
        continue;
      }
      if (patch.state === 'fresh') { this.blip.x = patch.x; this.blip.z = patch.z; this.game.frameBlips.push(this.blip); }
      const pd = (p.x - patch.x) ** 2 + (p.z - patch.z) ** 2;
      if (pd < 25 && !this.game.player.vehicle) {
        const fresh = patch.state === 'fresh';
        (this.game as any).interact?.offer({
          id: `beach-glass-${i}`, x: patch.x, y: 1, z: patch.z, r: 5, priority: 4,
          label: fresh ? `Collect ${COLOURS[patch.colour].name} glass` : `Collect stale ${COLOURS[patch.colour].name} glass`,
          act: () => this.collect(i),
        });
      }
    }
    this.setHud(freshName ? `GLASS ${this.buckets}/${GOAL} - ${Math.ceil(this.left)}s - collect ${freshName}` : `GLASS ${this.buckets}/${GOAL} - ${Math.ceil(this.left)}s - wait for a wave`);
  }

  debug() {
    const fresh = this.patches.find((p) => p.state === 'fresh');
    return { active: this.running, visible: this.group.visible, buckets: this.buckets, left: Math.ceil(this.left), fresh: fresh ? COLOURS[fresh.colour].name : '', open: this.open(), waterX: this.waterX, stallX: this.stallX };
  }

  dispose(): void {
    this.disposed = true;
    this.running = false;
    for (const p of this.patches) p.batch?.dispose();
    this.patches.length = 0;
    this.bucketBatch?.dispose(); this.bucketBatch = null;
    this.foam?.remove(); this.foam = null;
    this.restRing?.remove(); this.restRing = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    delete (this.game as any).beachGlassSorting;
  }
}
