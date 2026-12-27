/**
 * S987 Floating Market Stall Heist - float, loot, paddle away.
 * Day market (08:00-14:00) alongside Sunset Pier at (154, 600). The night FloatingMarket
 * lives at (341, 766), so this heist builds its own merged stall boats here.
 * An offer starts a 4-minute heist: 4 blipped stall boats in order, hold 1.5 s
 * at each to loot a crate (PAY.petty each, +25% while wanted), finishing pays
 * PAY.gig. A vendor walks up and down the pier - caught within 3 m costs 10 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 154, CZ = 600; // on Sunset Pier: the market boats are moored along its east side
const DECK = 2.0, QUAY = 156.2; // the pier's boards (PIER_Y in src/world/Coast.ts) and the line on which one reaches the boats
const NEAR = 400;
const DURATION = 240;
const HOLD_S = 1.5;
const LOOT_R = 5;
const START_R = 7;
const SPOT_R = 3;
const SPOT_COST = 10;
const OPEN_H = 8, CLOSE_H = 14;
const COOLDOWN = 30;

const STALLS: readonly (readonly [number, number])[] = [
  [164, 612], [164, 648], [164, 594], [164, 630],
];
const PALETTES = [0xd81f2b, 0xff8c1a, 0x35e08a, 0x2ec4ff];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, ry = 0, rx = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class FloatingMarketHeist implements System {
  static anchor = { x: CX, z: CZ, r: 80 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private crates: THREE.Mesh[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private vendor: CharacterModel | null = null;
  private vendorWp = 0;
  private spotCd = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private pollT = 0;
  private marketSeen = false;
  private decks: number[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).floatingMarketHeist = this;
    this.group.name = 'floating-market-heist';
    this.dynGroup.name = 'floating-market-heist-dyn';
    this.dynGroup.visible = false;
    for (const [x, z] of STALLS) {
      let wy = -0.6;
      try { const v = game.city.waterLevel(x, z); if (v !== null && Number.isFinite(v)) wy = v; } catch { /* sea fallback */ }
      this.decks.push(wy + 0.85);
    }
    this.buildStalls();
    this.buildCrates();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: DECK + 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'floating-heist', name: 'CANAL HEIST', glyph: 'C', bg: '#2a6f5a',
          rows: () => [
            { t: 'Floating Market Heist', s: this.state === 'active' ? `Stall ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `08:00-14:00, 4 stalls, finish pays ${PAY.gig} dollars`, c: '#ffd23f' },
            { t: 'Start a heist', s: this.state === 'idle' ? 'Meet on Sunset Pier' : 'Heist live', act: () => this.startHeist() },
          ],
        });
      } catch { /* phone not ready */ }
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible || this.dynGroup.visible,
      state: this.state, looted: this.idx, stalls: STALLS.length,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), marketSeen: this.marketSeen,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildStalls() {
    const parts: THREE.BufferGeometry[] = [];
    STALLS.forEach(([x, z], i) => {
      const deck = this.decks[i], pal = PALETTES[i % PALETTES.length];
      part(parts, new THREE.BoxGeometry(11, 1.2, 6), [0x2a6f5a, 0xc83a4a, 0x2a5aa8, 0xe8a03a][i], x, deck - 0.55, z);
      part(parts, new THREE.BoxGeometry(10.6, 0.16, 5.6), 0xc8a878, x, deck, z);
      part(parts, new THREE.BoxGeometry(6, 1.0, 1.1), 0x6a4a2a, x, deck + 0.5, z - 1.6); // counter
      for (const dx of [-4.2, 4.2]) for (const dz of [-2.6, -0.6])
        part(parts, new THREE.CylinderGeometry(0.06, 0.06, 2.2, 6), 0x3a3a42, x + dx, deck + 1.9, z + dz);
      part(parts, new THREE.BoxGeometry(9.4, 0.1, 2.8), pal, x, deck + 3.05, z - 1.6, 0, -0.12);
      for (let k = 0; k < 5; k++)
        part(parts, new THREE.BoxGeometry(1.88, 0.06, 2.85), k % 2 ? 0xfff3d8 : PALETTES[(i + k + 1) % PALETTES.length], x - 3.8 + k * 1.9, deck + 3.0, z - 1.6, 0, -0.12);
      for (let k = 0; k < 5; k++) // market goods on the counter
        part(parts, new THREE.BoxGeometry(0.55, 0.3, 0.5), PALETTES[(k * 2 + i) % PALETTES.length], x - 2.4 + k * 1.2, deck + 1.18, z - 1.6);
      for (const dx of [-5, 5]) part(parts, new THREE.CylinderGeometry(0.16, 0.2, 1.1, 8), 0x3a2a1a, x + dx, deck - 0.3, z + 2.6);
    });
    // mooring buoys around the market
    for (const [x, z] of [[171, 603], [171, 621], [171, 639], [171, 657]])
      part(parts, new THREE.SphereGeometry(0.45, 10, 8), 0xff7722, x, 0.1, z);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildCrates() {
    STALLS.forEach(([x, z], i) => {
      const geo = new THREE.BoxGeometry(1.2, 0.9, 1.2);
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ color: 0x9a6a2a, roughness: 0.8 }));
      m.position.set(x, this.decks[i] + 0.45, z + 1.4);
      m.castShadow = false; m.visible = false;
      this.dynGroup.add(m);
      this.crates.push(m);
    });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('MARKET CLOSED', `Stall heists run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.spotCd = 0;
    this.vendorWp = 0;
    this.dynGroup.visible = true;
    this.crates.forEach((c) => { c.visible = true; });
    this.spawnVendor();
    this.markStall();
    this.game.bus.emit('crime', { kind: 'floating-market-heist', heat: 60, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(40);
    this.game.bus.emit('mission', { kind: 'start', id: 'floating-market-heist', text: 'Loot 4 floating market stalls' });
    this.game.hud.toast('STALL HEIST!', `Loot 4 crates in 4 minutes - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnVendor() {
    if (this.vendor) return;
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('worker', true, () => 0.41));
      const z = STALLS[0][1];
      m.object.position.set(QUAY - 1, DECK, z + 3);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.vendor = m;
    } catch { this.vendor = null; }
  }

  private markStall() {
    const [x, z] = STALLS[this.idx];
    this.ring.set(QUAY - 1, DECK + 0.06, z, 3);
    this.ring.setVisible(true);
    this.blip.x = QUAY; this.blip.z = z;
  }

  private lootCrate() {
    if (this.state !== 'active') return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.crates[this.idx].visible = false;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'floating market crate' });
    this.game.bus.emit('crime', { kind: 'floating-market-heist', heat: 15, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(10);
    this.game.hud.toast(`CRATE ${this.idx}/4 LOOTED`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= STALLS.length) this.finish(true);
    else this.markStall();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'floating market heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'floating-market-heist' });
      this.game.hud.toast('HEIST BANKED!', `All 4 stalls looted - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'floating-market-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.vendor) { this.dynGroup.remove(this.vendor.object); this.vendor = null; }
    this.crates.forEach((c) => { c.visible = false; });
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
  }

  private updateVendor(dt: number) {
    const v = this.vendor;
    if (!v) return;
    const tz = STALLS[this.vendorWp][1];
    const gx = QUAY - 1, gz = tz + 3;
    const o = v.object;
    const dx = gx - o.position.x, dz = gz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.vendorWp = (this.vendorWp + 1) % STALLS.length; return; }
    const speed = 2.2;
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.position.y = DECK + Math.sin(this.game.time * 3) * 0.03;
    o.rotation.y = Math.atan2(dx, dz);
    try { v.play('walk', 0); } catch { /* clip loading */ }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('CAUGHT BY THE VENDOR', `-${SPOT_COST} seconds - paddle away!`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      this.marketSeen = !!this.game.feature('FloatingMarket');
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the market closed its stalls'); return; }
      const lz = STALLS[this.idx][1];
      const wanted = this.game.wanted.level > 0;
      this.setHud(`STALL ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left${wanted ? ' - wanted +25%' : ''}`);
      this.blip.x = QUAY; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.dynGroup.visible = true;
      this.updateVendor(dt);
      const inter = (this.game as any).interact;
      if (inter && Math.hypot(p.x - QUAY, p.z - lz) < LOOT_R) {
        inter.offer({
          id: 'floating-market-loot', x: QUAY, y: DECK + 1, z: lz, r: LOOT_R, priority: 8,
          vehicleOk: true, hold: HOLD_S,
          label: `Hold to loot crate ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.lootCrate(),
        });
      }
      return;
    }
    if (camFar || !this.hoursOpen()) {
      this.group.visible = false;
      this.setHud(this.hoursOpen() ? '' : `STALL HEISTS ${OPEN_H}:00-${CLOSE_H}:00 - market boats at Sunset Pier`);
      return;
    }
    this.group.visible = true;
    if (this.cooldown > 0) {
      this.setHud(`CANAL MARKET - stalls restocking (${Math.ceil(this.cooldown)}s)`);
      return;
    }
    this.setHud(`FLOATING MARKET HEIST - loot 4 crates, dodge the vendor, bank ${PAY.gig} dollars`);
    const inter = (this.game as any).interact;
    if (inter && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'floating-market-heist-start', x: CX, y: DECK + 1, z: CZ, r: START_R, priority: 7, vehicleOk: true,
        label: `Start stall heist - 4 crates, finish pays ${PAY.gig} dollars`,
        act: () => this.startHeist(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).floatingMarketHeist;
  }
}
