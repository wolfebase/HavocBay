import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

// Neon Exchange - a dark exchange front on the pavement east of street
// x = 164 (176, -65), ground y 0. The fun is: the scroll is the price -
// a trade only lands while the ticker scrolls your price past the booth,
// so you chase the number and not the bell. One 150-second session for
// PAY.petty: tap to trade while your price is in the window, an off-ticker
// trade costs 10 s, and a bad trade into the street lane raises heat.
// 6 clean trades bank PAY.job. The price scrolls across the board face
// every 4 s. At rest: the merged front, the EXCHANGE sign, one small ring
// and the parked kerb car. Run dressing joins only during a session.
const CX = 176, CZ = -65;
const NEAR = 300;
const ROUND_S = 150, NEED = 6, PAST_COST = 10, CYCLE_S = 4, WINDOW = 1.1, LANE_X = 171.5;
const CYAN = 0x35e0ff, PINK = 0xff3b8d, WARM = 0xffe6b8, DARK = 0x11151d;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); if (n.hasAttribute('uv')) n.deleteAttribute('uv'); return n; }
  if (g.hasAttribute('uv')) g.deleteAttribute('uv');
  return g;
}

export class NeonExchange implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private swaps = 0;
  private price = 104;
  private scroll = 0; // 0..1 across the board, left to right
  private glowMat: THREE.MeshStandardMaterial | null = null;
  private ticker: THREE.Mesh | null = null;
  private ring: InstHandle | null = null;
  private car: Vehicle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };

  constructor(private game: Game) {
    (game as any).neonExchange = this;
    this.group.name = 'neon-exchange';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: CYAN, owner: this.group });
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'neonexchange', name: 'NEON X', glyph: 'N', bg: '#0e5a6e',
        rows: () => [{ t: 'Neon Exchange', s: this.active ? `${this.swaps}/${NEED} clean trades - ${Math.ceil(this.timeLeft)}s left` : `Price ${this.price} - trade on the ticker, ${PAY.petty} in`, act: () => this.start() }],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // One strong shape, always up: cyan booth + ticker board merged into a
    // single vertex-coloured mesh (local +x runs along world z, +z is the
    // front toward the road, mesh turned -90 degrees about Y).
    const parts: THREE.BufferGeometry[] = [];
    const box = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number) => {
      parts.push(tint(flat(new THREE.BoxGeometry(w, h, d)), hex).translate(x, y, z));
    };
    box(0x17384a, 4.6, 1.1, 1.3, 0, 0.55, 0.55); // booth counter
    box(CYAN, 4.7, 0.1, 1.4, 0, 1.15, 0.55); // counter lip
    box(0x39404c, 4.8, 0.14, 1.9, 0, 0.07, 0.45); // foot
    box(0x1c2b38, 4.8, 2.7, 0.16, 0, 1.45, -0.55); // back wall
    box(CYAN, 4.85, 0.1, 0.2, 0, 2.85, -0.55); // wall trim
    box(0x2a2f38, 0.22, 3.1, 0.22, -2.3, 1.55, 0.9); // posts
    box(0x2a2f38, 0.22, 3.1, 0.22, 2.3, 1.55, 0.9);
    box(0x2a2f38, 0.22, 3.1, 0.22, -2.3, 1.55, -0.55);
    box(0x2a2f38, 0.22, 3.1, 0.22, 2.3, 1.55, -0.55);
    box(PINK, 5.5, 0.16, 2.3, 0, 3.12, 0.15); // canopy
    box(0x11151d, 6.4, 1.7, 0.16, 0, 4.45, 0); // ticker board
    box(PINK, 6.5, 0.13, 0.22, 0, 5.36, 0.02);
    box(CYAN, 6.5, 0.13, 0.22, 0, 3.54, 0.02);
    box(0x0a0d13, 6.2, 0.75, 0.08, 0, 4.45, 0.12); // dark ticker rail
    box(WARM, 0.08, 0.85, 0.08, -WINDOW, 4.45, 0.16); // window posts
    box(WARM, 0.08, 0.85, 0.08, WINDOW, 4.45, 0.16);
    box(CYAN, 6.2, 0.06, 0.06, 0, 3.95, 0.16); // rail lines
    box(CYAN, 6.2, 0.06, 0.06, 0, 4.95, 0.16);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }));
      mesh.position.set(CX, 0, CZ);
      mesh.rotation.y = -Math.PI / 2;
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // The one moving thing: the scrolling ticker bar and the booth lamp
    // share a single unique emissive material, so they pulse together.
    this.glowMat = mats.unique({ color: 0x111111, emissive: CYAN, emissiveIntensity: 1.6, roughness: 0.4 });
    const barGeo = new THREE.BoxGeometry(0.32, 0.7, 0.1);
    this.geos.push(barGeo);
    this.ticker = new THREE.Mesh(barGeo, this.glowMat);
    this.ticker.position.set(CX - 0.12, 4.45, CZ);
    this.ticker.castShadow = false;
    this.group.add(this.ticker);
    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.glowMat);
    lamp.position.set(CX, 3.45, CZ - 0.55);
    lamp.castShadow = false;
    this.group.add(lamp);
    props.add(this.group, 'neon', { x: CX, y: 5.95, z: CZ, rotY: -Math.PI / 2, text: 'EXCHANGE', color: PINK });
    // Run-only dressing on the pavement, clear of the x = 164 lanes (x >= 174).
    this.runGroup.name = 'neon-exchange-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    props.add(this.runGroup, 'lamp', { x: CX - 2, z: CZ + 3 });
    props.add(this.runGroup, 'floodlight', { x: CX + 3, z: CZ + 3, rotY: -Math.PI / 2 });
    props.add(this.runGroup, 'stall', { x: CX + 2.5, z: CZ - 3, rotY: -Math.PI / 2, text: 'TICKER\nTRADES', color: PINK });
  }

  private spawnCar() {
    try {
      if (this.car || typeof this.game.spawnVehicle !== 'function') return;
      // Parked at the kerb on the pavement (x 175), never in the x = 164 lanes.
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(175, 0.9, CZ - 6), Math.PI / 2, CYAN);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private onBoard(): boolean { return Math.abs(this.tickerOffset()) < WINDOW; }

  private tickerOffset(): number { return 3.1 - this.scroll * 6.2; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'neon exchange session')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.active = true;
    this.runGroup.visible = true;
    this.timeLeft = ROUND_S;
    this.swaps = 0;
    this.price = 96 + Math.floor(Math.random() * 10);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-exchange', text: 'Ticker Trade - 6 clean trades' });
    this.game.hud.toast('TICKER TRADE', `Trade only while your price is on the ticker - ${PAY.job} banked at ${NEED}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'neon-exchange' });
    this.game.hud.toast(ok ? 'SESSION BANKED' : 'SESSION OVER', why);
  }

  private doSwap() {
    if (!this.active || this.disposed) return;
    if (this.onBoard()) {
      this.swaps++;
      this.game.hud.toast('CLEAN TRADE', `${this.swaps}/${NEED} - price ${this.price} on the ticker`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.swaps >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'ticker trade session' });
        this.stop(true, `6 clean trades - banked +${PAY.job} dollars`);
      }
    } else {
      this.timeLeft -= PAST_COST;
      // A bad trade stepped into the driving lane draws the cops.
      if (this.game.player.position.x < LANE_X) {
        this.game.wanted.addHeat(60);
        this.game.hud.toast('LANE TRADE', `Off-ticker in the lane - heat up, ${PAST_COST}s lost`);
      } else {
        this.game.hud.toast('SCROLLED PAST', `Too late - ${PAST_COST}s lost`);
      }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) this.stop(false, `Time up - ${this.swaps}/${NEED} clean trades`);
    }
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // The scroll always runs when near: a new price enters every cycle.
    this.scroll += dt / CYCLE_S;
    if (this.scroll >= 1) {
      this.scroll -= 1;
      this.price = Math.max(78, Math.min(128, this.price + Math.round((Math.random() * 2 - 1) * 11)));
    }
    if (this.ticker) this.ticker.position.z = CZ + this.tickerOffset();
    if (this.glowMat) {
      this.glowMat.emissive.setHex(this.onBoard() ? CYAN : PINK);
      this.glowMat.emissiveIntensity = 1.15 + Math.sin(this.game.time * 4) * 0.45;
    }
    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (!this.active) {
      if (near && !this.game.dead && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'neon-exchange-start', x: CX, y: 1, z: CZ, r: 7, priority: 3,
          label: `Ticker Trade - ${PAY.petty} in, ${NEED} clean trades bank ${PAY.job}`,
          act: () => this.start(),
        });
        this.setHud(`NEON EXCHANGE - price ${this.price} ${this.onBoard() ? 'ON THE TICKER' : 'scrolling past'} - trade on the scroll`);
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.stop(false, `Time up - ${this.swaps}/${NEED} clean trades`); return; }
    if (near && !this.game.dead && !this.game.player.vehicle) {
      (this.game as any).interact?.offer({
        id: 'neon-exchange-swap', x: CX, y: 1, z: CZ, r: 7, priority: 4,
        label: this.onBoard() ? `TRADE NOW - your price ${this.price} is on the ticker` : `TRADE - price ${this.price} off the ticker, costs ${PAST_COST}s`,
        act: () => this.doSwap(),
      });
    }
    this.game.frameBlips.push(this.blip);
    this.setHud(`TRADE ${this.swaps}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.onBoard() ? 'ON THE TICKER' : 'OFF TICKER'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, onBoard: this.onBoard(), price: this.price, swaps: this.swaps, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    this.ring?.remove(); this.ring = null;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.glowMat?.dispose(); this.glowMat = null;
    delete (this.game as any).neonExchange;
  }
}
