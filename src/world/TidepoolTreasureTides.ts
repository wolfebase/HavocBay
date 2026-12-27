/**
 * S848 - Tidepool Treasure Tides: low tide, lucky tide, grab the gold.
 * At the low-tide shore (fallback 328, 205; BeachLife probed via game.feature
 * with ?. only - it is a build function, not a system, so the fallback is the
 * real path), hours 06:00-10:00, an interact offer starts a 4-minute hunt:
 * 5 blipped tidepools in order, hold to work 1 s to dig each for PAY.petty,
 * finishing all 5 pays PAY.gig. 40% of pools get a rising tide (rain pushes
 * it in: 70% and a shorter grace) - hurry the dig or the gold washes away.
 * 20% carry a golden crab and pay double. At most 5 pool meshes, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { terrainHeight } from './Layout';

const CX = 328, CZ = 205;
const OPEN_H = 6, CLOSE_H = 10;
const ROUND_T = 240, POOLS = 5, HOLD_T = 1;
const RISE_P = 0.4, RISE_P_RAIN = 0.7, GRACE = 9, GRACE_RAIN = 6;
const GOLD_P = 0.2, FAR = 600, NEAR = 300;

interface Pool { x: number; z: number; y: number; rising: boolean; golden: boolean; resolved: boolean; water: THREE.Mesh; waterMat: THREE.MeshStandardMaterial; gold: THREE.Mesh; }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function groundY(x: number, z: number): number { try { return terrainHeight(x, z); } catch { return 0; } }

export class TidepoolTreasureTides implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd25a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private visible = false;
  private left = 0;
  private idx = 0;
  private dug = 0;
  private pools: Pool[] = [];
  private graceLeft = 0;
  private crab: THREE.Mesh | null = null;
  private crabGeo: THREE.BufferGeometry | null = null;
  private best = 0;

  constructor(private game: Game) {
    (game as any).tidepoolTreasureTides = this;
    this.group.name = 'tidepool-treasure-tides';
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.buildPools();
    this.buildCrab();
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2.5, color: 0xffd25a, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: 0xffd25a, owner: this.group });
    this.startRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0x3fb6d8, owner: this.group });
    this.ring.setVisible(false); this.beam.setVisible(false); this.startRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-tidepool-tides') ?? '{}').best) || 0; } catch { /* first run */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'Washed out - you went down'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'tidepool-tides', name: 'TIDE TIDE', glyph: 'T', bg: '#0e4a5a',
      rows: () => [
        { t: 'Tidepool Treasure', s: this.active ? `Pool ${this.idx + 1}/${POOLS} - ${Math.ceil(this.left)}s left` : this.open() ? `5 pools, each ${PAY.petty} dollars, finish ${PAY.gig} dollars` : `Low tide ${OPEN_H}:00-${CLOSE_H}:00 only`, c: '#ffd25a' },
        { t: 'Start a hunt', s: this.active ? 'Hunt live - follow the blip' : 'At the low-tide shore', act: () => { if (!this.active && this.open()) this.start(); } },
      ],
    });
  }

  debug() {
    const cur = this.pools[this.idx];
    return {
      active: this.active, visible: this.visible, pools: POOLS, done: this.dug, idx: this.idx,
      left: Math.max(0, Math.ceil(this.left)), open: this.open(), raining: this.raining(),
      rising: this.active && !!cur?.rising, golden: this.active && !!cur?.golden,
      grace: this.active && cur?.rising ? Math.ceil(this.graceLeft) : 0,
      target: this.active && cur ? { x: Math.round(cur.x), z: Math.round(cur.z) } : null,
      x: CX, z: CZ, best: this.best,
    };
  }

  busy(): boolean { return this.active; }

  private raining(): boolean {
    const w: any = (this.game as any).weather;
    if (w?.raining === true) return true;
    if (w?.cur) return w.cur.rain > 0.3 || w.cur.storm > 0.15;
    return w?.name === 'rain' || w?.name === 'storm';
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  /** BeachLife is a build function, not a registered system: probe, never assume. */
  private beachOrigin(): { x: number; z: number } {
    try {
      const b: any = this.game.feature?.('BeachLife');
      const d = typeof b?.debug === 'function' ? b.debug() : null;
      if (d && typeof d.x === 'number' && typeof d.z === 'number') return { x: d.x, z: d.z };
    } catch { /* fallback below */ }
    return { x: CX, z: CZ };
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, rT: number, rB: number, h: number, hex: number, seg = 10) => {
      parts.push(paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex));
    };
    const o = this.beachOrigin();
    const y = groundY(o.x, o.z);
    box(o.x, y + 0.15, o.z + 2.2, 5.4, 0.3, 2.6, 0x7d705c);           // dock plank
    cyl(o.x, y + 1.5, o.z, 0.14, 0.18, 3, 0x6b4a2c);                   // sign post
    box(o.x, y + 3.3, o.z, 2.8, 1.0, 0.12, 0x2b3a42);                   // sign board
    box(o.x, y + 3.85, o.z, 3.0, 0.12, 0.16, 0xc9a227);                 // sign cap
    box(o.x, y + 2.6, o.z, 1.1, 0.3, 0.1, 0xffd25a);                    // tide face
    cyl(o.x + 1.6, y + 0.45, o.z + 1.5, 0.42, 0.46, 0.9, 0xc0392b, 12); // bucket
    cyl(o.x - 1.4, y + 0.7, o.z + 1.2, 0.05, 0.05, 1.4, 0x8a6a46, 6);   // shovel handle
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.08 }));
    mesh.name = 'tidepool-tides-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildPools() {
    const goldGeo = new THREE.SphereGeometry(0.45, 10, 7);
    goldGeo.scale(1, 0.45, 1);
    for (let i = 0; i < POOLS; i++) {
      const waterMat = mats.unique({ color: 0x2fb3c8, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.85, emissive: 0x0e5a6e, emissiveIntensity: 0.5 });
      const water = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 1.9, 0.14, 16), waterMat);
      water.name = `tidepool-water-${i}`;
      water.castShadow = false; water.visible = false;
      const gold = new THREE.Mesh(goldGeo, mats.std({ color: 0xffc93a, roughness: 0.25, metalness: 0.9, emissive: 0x9a6a00, emissiveIntensity: 0.6 }));
      gold.name = `tidepool-gold-${i}`;
      gold.castShadow = false; gold.visible = false;
      this.group.add(water, gold);
      this.pools.push({ x: 0, z: 0, y: 0, rising: false, golden: false, resolved: false, water, waterMat, gold });
    }
    this.pools.forEach((p) => { p.water.geometry.translate(0, 0.07, 0); p.gold.geometry = goldGeo; });
  }

  private buildCrab() {
    const parts = [
      paint(new THREE.SphereGeometry(0.4, 10, 7).scale(1.4, 0.6, 1).translate(0, 0.25, 0), 0xffc93a),
      paint(new THREE.CylinderGeometry(0.09, 0.09, 0.5, 6).translate(-0.55, 0.35, 0), 0xd99a00),
      paint(new THREE.CylinderGeometry(0.09, 0.09, 0.5, 6).translate(0.55, 0.35, 0), 0xd99a00),
    ];
    const merged = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.crabGeo = merged;
    this.crab = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.8 }));
    this.crab.name = 'tidepool-golden-crab';
    this.crab.castShadow = false; this.crab.visible = false;
    this.group.add(this.crab);
  }

  private start() {
    if (this.active) return;
    const o = this.beachOrigin();
    const rain = this.raining();
    const riseP = rain ? RISE_P_RAIN : RISE_P;
    let cx = o.x, cz = o.z, ang = Math.random() * Math.PI * 2;
    const placed: { x: number; z: number }[] = [];
    for (const p of this.pools) {
      for (let tries = 0; tries < 40 && placed.length < POOLS; tries++) {
        ang += 0.7 + Math.random() * 0.7;
        const nx = cx + Math.cos(ang) * (16 + Math.random() * 14);
        const nz = cz + Math.sin(ang) * (16 + Math.random() * 14);
        if (Math.hypot(nx - o.x, nz - o.z) > 55 || Math.hypot(nx - o.x, nz - o.z) < 10) continue;
        if (placed.some((q) => Math.hypot(q.x - nx, q.z - nz) < 20)) continue;
        placed.push({ x: nx, z: nz });
        p.x = nx; p.z = nz; p.y = groundY(nx, nz);
        p.rising = Math.random() < riseP;
        p.golden = Math.random() < GOLD_P;
        p.resolved = false;
        p.water.visible = true; p.gold.visible = false;
        p.water.position.set(nx, p.y, nz);
        p.gold.position.set(nx, p.y + 0.25, nz);
        p.water.scale.set(1, 1, 1);
        cx = nx; cz = nz;
        break;
      }
      if (!placed.includes({ x: p.x, z: p.z }) && p.x === 0) { p.x = o.x + placed.length * 12; p.z = o.z + 8; p.y = groundY(p.x, p.z); p.rising = false; p.golden = false; p.water.visible = true; p.water.position.set(p.x, p.y, p.z); }
    }
    this.idx = 0; this.dug = 0; this.left = ROUND_T; this.active = true;
    this.armGrace();
    this.game.bus.emit('mission', { kind: 'start', id: 'tidepool-treasure-tides', text: `Dig 5 tidepools in 4 minutes${rain ? ' - rain pushes the tide in' : ''}` });
    this.game.bus.emit('toast', { big: 'TIDE TREASURE HUNT', small: `5 pools, each ${PAY.petty} dollars - finish all 5 for ${PAY.gig} dollars${rain ? ' - rain pushes the tide in' : ''}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  private armGrace() {
    const cur = this.pools[this.idx];
    this.graceLeft = cur?.rising ? (this.raining() ? GRACE_RAIN : GRACE) : 0;
  }

  private dig() {
    const cur = this.pools[this.idx];
    if (!cur || !this.active || cur.resolved) return;
    cur.resolved = true;
    this.dug++;
    const pay = cur.golden ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: cur.golden ? 'golden crab tidepool' : 'tidepool treasure' });
    this.game.bus.emit('toast', { big: `POOL ${this.dug}/${POOLS} DUG`, small: `+${pay} dollars${cur.golden ? ' - golden crab, double pay' : ''}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: new THREE.Vector3(cur.x, 1, cur.z) });
    cur.water.visible = false; cur.gold.visible = false;
    this.advance();
  }

  private washAway() {
    const cur = this.pools[this.idx];
    if (!cur) return;
    cur.resolved = true;
    this.game.bus.emit('toast', { big: 'GOLD WASHED AWAY', small: `The rising tide took pool ${this.idx + 1} - no pay` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: new THREE.Vector3(cur.x, 1, cur.z) });
    cur.water.visible = false; cur.gold.visible = false;
    this.advance();
  }

  private advance() {
    this.idx++;
    if (this.idx >= POOLS) { this.finish(); return; }
    this.armGrace();
  }

  private finish() {
    this.active = false;
    this.ring.setVisible(false); this.beam.setVisible(false);
    if (this.crab) this.crab.visible = false;
    if (this.dug >= POOLS) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tidepool treasure hunt complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tidepool-treasure-tides' });
      this.game.bus.emit('toast', { big: 'ALL 5 POOLS DUG', small: `+${PAY.gig} dollars gig pay - the lucky tide delivers` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55 });
      if (this.dug > this.best) { this.best = this.dug; try { localStorage.setItem('havocbay-tidepool-tides', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tidepool-treasure-tides' });
      this.game.bus.emit('toast', { big: 'HUNT OVER', small: `${this.dug}/${POOLS} dug - no gig pay, the tide wins this time` });
    }
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tidepool-treasure-tides' });
      this.game.bus.emit('toast', { big: 'HUNT OVER', small: `${why} - ${this.dug}/${POOLS} dug` });
    }
    this.ring.setVisible(false); this.beam.setVisible(false);
    if (this.crab) this.crab.visible = false;
    for (const p of this.pools) { p.water.visible = false; p.gold.visible = false; }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private near(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - x, p.z - z) < r;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > FAR && !this.active) { this.visible = false; this.group.visible = false; this.setHud(''); return; }
    const open = this.open();
    this.visible = this.active || (open && Math.hypot(cam.x - CX, cam.z - CZ) < NEAR);
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }

    const o = this.beachOrigin();
    if (!this.active) {
      this.ring.setVisible(false); this.beam.setVisible(false);
      if (this.crab) this.crab.visible = false;
      const nearStart = this.near(o.x, o.z, 6);
      this.startRing.set(o.x, groundY(o.x, o.z) + 0.08, o.z, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.startRing.setColor(open ? 0x3fb6d8 : 0x8fa8b8);
      this.startRing.setVisible(nearStart || Math.hypot(this.game.player.position.x - o.x, this.game.player.position.z - o.z) < 40);
      if (nearStart && open) {
        (this.game as any).interact?.offer({
          id: 'tidepool-tides-start', x: o.x, y: 1, z: o.z, r: 4.5, priority: 4,
          label: `Start tide treasure hunt - 5 pools, ${PAY.gig} dollars to finish`,
          act: () => this.start(),
        });
        this.setHud(`TIDE TREASURE - low tide ${OPEN_H}:00-${CLOSE_H}:00, each pool ${PAY.petty} dollars, finish ${PAY.gig} dollars${this.raining() ? ' - rain pushes the tide in' : ''}`);
        return;
      }
      this.setHud(nearStart ? `TIDE TREASURE - low tide only ${OPEN_H}:00-${CLOSE_H}:00` : '');
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.end(false, 'The 4-minute low tide window closed'); return; }
    const cur = this.pools[this.idx];
    if (!cur) { this.end(false, 'No pools left'); return; }

    if (cur.rising) {
      this.graceLeft -= dt;
      if (this.graceLeft <= 0) { this.washAway(); return; }
      const frac = 1 - Math.max(0, this.graceLeft) / (this.raining() ? GRACE_RAIN : GRACE);
      cur.water.scale.set(1.2 + frac * 0.9, 1, 1.2 + frac * 0.9);
      cur.waterMat.opacity = 0.85 + frac * 0.15;
    } else {
      cur.water.scale.set(1 + Math.sin(this.game.time * 2 + this.idx) * 0.04, 1, 1 + Math.sin(this.game.time * 2 + this.idx) * 0.04);
    }
    for (let i = 0; i < this.pools.length; i++) {
      const p = this.pools[i];
      if (p === cur || p.resolved) continue;
      p.water.scale.set(1 + Math.sin(this.game.time * 1.7 + i * 1.3) * 0.03, 1, 1 + Math.sin(this.game.time * 1.7 + i * 1.3) * 0.03);
    }

    const pulse = 2.6 + Math.sin(this.game.time * 4) * 0.35;
    this.ring.set(cur.x, cur.y + 0.08, cur.z, pulse);
    this.ring.setColor(cur.rising ? 0xff5a3a : cur.golden ? 0xffd25a : 0x3fb6d8);
    this.ring.setVisible(true);
    this.beam.setTRS(cur.x, cur.y, cur.z, 1.6, 18, 1.6, 0);
    this.beam.setColor(cur.rising ? 0xff5a3a : cur.golden ? 0xffd25a : 0x3fb6d8);
    this.beam.setVisible(true);
    if (this.crab) {
      this.crab.visible = cur.golden;
      if (cur.golden) {
        this.crab.position.set(cur.x + Math.sin(this.game.time * 2) * 1.1, cur.y, cur.z + Math.cos(this.game.time * 2) * 1.1);
        this.crab.rotation.y = this.game.time * 1.5;
      }
    }
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.blip.color = cur.rising ? '#ff5a3a' : '#ffd25a';
    this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    const dist = Math.hypot(p.x - cur.x, p.z - cur.z);
    if (dist < 4.5 && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'tidepool-tides-dig', x: cur.x, y: 1, z: cur.z, r: 4.5, priority: 5, hold: HOLD_T,
        label: cur.rising ? `Hurry - rising tide ${Math.ceil(this.graceLeft)}s - hold to dig pool ${this.idx + 1}/${POOLS}` : `Dig tidepool ${this.idx + 1}/${POOLS} - hold to work, +${cur.golden ? PAY.petty * 2 : PAY.petty} dollars${cur.golden ? ' (golden crab)' : ''}`,
        act: () => this.dig(),
      });
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`TIDE TREASURE ${this.idx + 1}/${POOLS} - ${mins}:${String(secs).padStart(2, '0')} left${cur.rising ? ` - RISING TIDE ${Math.ceil(this.graceLeft)}s - hurry the dig` : ''}${cur.golden ? ' - GOLDEN CRAB: double pay' : ''}${this.raining() ? ' - RAIN pushes tide in' : ''} - ${Math.round(dist)}m`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring.remove(); this.beam.remove(); this.startRing.remove();
    this.game.gfx.scene.remove(this.group);
    if (this.crabGeo) this.crabGeo.dispose();
    const seen = new Set<THREE.BufferGeometry>();
    this.group.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.isMesh && !seen.has(m.geometry)) { seen.add(m.geometry); if (m.geometry !== this.crabGeo) m.geometry.dispose(); }
      const mat = (m as THREE.Mesh).material as THREE.Material | undefined;
      if (mat && (mat as THREE.MeshStandardMaterial).isMeshStandardMaterial && (mat as any).userData?.unique) { /* unique mats are not tracked */ }
    });
    for (const p of this.pools) p.waterMat.dispose();
    delete (this.game as any).tidepoolTreasureTides;
  }
}
