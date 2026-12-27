/**
 * S1176 Ticket Scalper Scam - fake tickets, real trouble.
 * The Tidewater Stadium (src/world/Stadium.ts) lives at (674, -506), far from
 * this anchor, so the scam falls back to its own merged kiosk plaza at
 * (-68, 340), on the pavement north of street z = 328, 15:00-22:00. Hold to start a 4-minute scam: sell 4 blipped fake
 * tickets in order, hold 1.5 s at each fan (60 dollars each, +25% while
 * wanted). The price drops 10 dollars every 20 s. A security ped patrols the
 * kiosks - caught within 3 m costs 10 s and +50 heat. Selling all 4 banks
 * PAY.big. One merged kit, one ped, one blip, 1 Hz price check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -68, CZ = 340; // pavement of street z = 328 (12 m off its centre line), east of street x = -82
const NEAR = 400;
const DURATION = 240;
const HOLD_S = 1.5;
const SELL_R = 3.5;
const START_R = 5;
const SPOT_R = 3;
const SPOT_COST = 10;
const START_PRICE = 60;
const MIN_PRICE = 10;
const OPEN_H = 15, CLOSE_H = 22;
const COOLDOWN = 20;
const PRICE_STEP_S = 20;
const PRICE_STEP = 10;

const KIOSKS: readonly (readonly [number, number])[] = [
  [CX - 3, CZ - 2], [CX + 12, CZ - 2], [CX - 3, CZ + 12], [CX + 12, CZ + 12],
];
// Fans wait on the plaza side of each kiosk, in sale order.
const FANS: readonly (readonly [number, number])[] = [
  [CX - 3, CZ + 2], [CX + 12, CZ + 2], [CX - 3, CZ + 13], [CX + 12, CZ + 13],
];
const GUARD_WAYPOINTS: readonly (readonly [number, number])[] = [
  [CX - 3, CZ - 2], [CX + 12, CZ - 2], [CX + 12, CZ + 13], [CX - 3, CZ + 13],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

export class TicketScalperScam implements System {
  static anchor = { x: CX, z: CZ, r: 100 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4d6d', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private price = START_PRICE;
  private shownPrice = START_PRICE;
  private priceAcc = 0;
  private spotCd = 0;
  private cooldown = 0;
  private pollT = 0;
  private stadiumSeen = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).ticketScalperScam = this;
    this.group.name = 'ticket-scalper-scam';
    this.dynGroup.name = 'ticket-scalper-scam-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff4d6d, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state,
      sold: this.idx,
      price: this.price,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      stadiumSeen: this.stadiumSeen,
      guardPatrolling: !!this.guard,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, hex = 0xffffff) => {
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(tint(flat(g), hex));
    };
    // Plaza slab + centre ticket table (kept east of x = -73, north of z = 337).
    part(new THREE.BoxGeometry(10, 0.2, 16), CX + 1, 0.1, CZ + 5, 0, 0x6b7078);
    part(new THREE.BoxGeometry(3.2, 1, 1.4), CX, 0.5, CZ + 5, 0, 0x8a5a2a);
    part(new THREE.BoxGeometry(3.6, 0.15, 1.8), CX, 1.05, CZ + 5, 0, 0xffd23e);
    // Canopy posts + roof over the plaza.
    for (const dx of [-4, 8]) for (const dz of [1, 9]) part(new THREE.CylinderGeometry(0.18, 0.18, 4.4, 8), CX + dx, 2.2, CZ + dz, 0, 0x3a4156);
    part(new THREE.BoxGeometry(12, 0.25, 10), CX + 2, 4.5, CZ + 5, 0, 0x2456d6);
    // Kiosks: body, roof, sign board, service hatch.
    for (const [x, z] of KIOSKS) {
      part(new THREE.BoxGeometry(3, 2.6, 2), x, 1.3, z, 0, 0xc2262c);
      part(new THREE.BoxGeometry(3.4, 0.2, 2.4), x, 2.7, z, 0, 0xffd23e);
      part(new THREE.BoxGeometry(1.4, 0.9, 0.1), x, 1.8, z + (z < CZ ? 1.05 : -1.05), 0, 0xfff3d8);
      part(new THREE.BoxGeometry(2.6, 0.9, 0.15), x, 0.45, z + (z < CZ ? 1.08 : -1.08), 0, 0x7a1a20);
    }
    // Barriers along the plaza edges (south row on the pavement, north row in the alley).
    for (let i = -2; i <= 2; i++) {
      part(new THREE.BoxGeometry(1.6, 0.9, 0.2), CX + 2 + i * 3, 0.45, CZ - 1, 0, 0xff7722);
      part(new THREE.BoxGeometry(1.6, 0.9, 0.2), CX + 2 + i * 3, 0.45, CZ + 16, 0, 0xff7722);
    }
    // Static fan figures (merged, not peds): torso, head, legs in varied colours.
    const fanCols = [0x2e6b4a, 0xd9b24a, 0x4aa3b8, 0xb85a7a];
    FANS.forEach(([x, z], i) => {
      const c = fanCols[i % fanCols.length];
      part(new THREE.BoxGeometry(0.42, 0.62, 0.26), x, 1.05, z, 0, c);
      part(new THREE.SphereGeometry(0.15, 10, 8), x, 1.55, z, 0, 0xe8b88a);
      part(new THREE.BoxGeometry(0.11, 0.55, 0.11), x - 0.13, 0.42, z, 0, 0x232b3a);
      part(new THREE.BoxGeometry(0.11, 0.55, 0.11), x + 0.13, 0.42, z, 0, 0x232b3a);
    });
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // PropKit hero sign + dressing above the canopy (faces south, toward the Show spot).
    props.add(this.group, 'neon', { x: CX + 2, y: 4.2, z: CZ + 9, rotY: Math.PI, text: 'FAKE TICKETS', color: 0xff2d55 });
    props.add(this.group, 'lamp', { x: CX + 8, z: CZ - 1 });
    props.add(this.group, 'crates', { x: CX + 10, z: CZ + 13, rotY: 0.3 });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startScam() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) {
      this.game.hud.toast('KIOSKS CLOSED', `Fake tickets run ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.elapsed = 0;
    this.price = START_PRICE;
    this.shownPrice = START_PRICE;
    this.priceAcc = 0;
    this.spotCd = 0;
    this.dynGroup.visible = true;
    this.spawnGuard();
    this.markFan();
    this.game.bus.emit('crime', { kind: 'ticket-scalper-scam', heat: 40, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(20);
    this.game.bus.emit('mission', { kind: 'start', id: 'ticket-scalper-scam', text: 'Sell 4 fake tickets before the price collapses' });
    this.game.hud.toast('SCALPER SCAM LIVE', `4 fans, 4 minutes - first sale ${START_PRICE} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnGuard() {
    if (this.guard) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.63));
      m.object.position.set(GUARD_WAYPOINTS[0][0], 0, GUARD_WAYPOINTS[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.guard = m;
    } catch { this.guard = null; }
  }

  private markFan() {
    const [x, z] = FANS[this.idx];
    this.ring.set(x, 0.06, z, 3);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private sellTicket() {
    if (this.state !== 'active') return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(this.price * 1.25) : this.price;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'fake ticket sale' });
    this.game.bus.emit('crime', { kind: 'ticket-scalper-scam', heat: 10, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(10);
    this.game.hud.toast(`TICKET SOLD ${this.idx}/4`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= FANS.length) this.finish(true);
    else this.markFan();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'ticket scalper scam complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ticket-scalper-scam', text: `All 4 fake tickets sold - +${PAY.big} dollars` });
      this.game.hud.toast('SCAM BANKED', `All 4 fans conned - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ticket-scalper-scam' });
      this.game.hud.toast('SCAM BUSTED', why || 'Out of time - the fans walked away');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.guard) { this.dynGroup.remove(this.guard.object); this.guard = null; }
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
  }

  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g) return;
    const [tx, tz] = GUARD_WAYPOINTS[this.guardWp];
    const o = g.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.guardWp = (this.guardWp + 1) % GUARD_WAYPOINTS.length; return; }
    const speed = 2.2;
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { g.play('walk', 0); } catch { /* clip loading */ }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(50);
      this.game.hud.toast('SECURITY SPOTTED YOU', `-${SPOT_COST} seconds - +50 heat`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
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
      this.pollT = 1;
      this.stadiumSeen = !!this.game.feature('Stadium');
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;

    if (this.state === 'active') {
      this.elapsed += dt;
      this.timeLeft -= dt;
      // 1 Hz price check: price steps down every 20 s of scam time.
      this.priceAcc += dt;
      if (this.priceAcc >= 1) {
        this.priceAcc = 0;
        const next = Math.max(MIN_PRICE, START_PRICE - Math.floor(this.elapsed / PRICE_STEP_S) * PRICE_STEP);
        if (next !== this.shownPrice) {
          this.shownPrice = next;
          this.game.hud.toast('PRICE DROPPING', `Fake tickets now ${next} dollars`);
        }
        this.price = next;
      }
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the price ran out'); return; }
      const [fx, fz] = FANS[this.idx];
      const wanted = this.game.wanted.level > 0;
      this.setHud(`SCALPER ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left - price ${this.price} dollars${wanted ? ' (wanted +25%)' : ''}`);
      this.blip.x = fx; this.blip.z = fz;
      this.game.frameBlips.push(this.blip);
      if (!camFar) {
        this.updateGuard(dt);
        const inter = (this.game as any).interact;
        if (inter && !this.game.player.vehicle && Math.hypot(p.x - fx, p.z - fz) < SELL_R) {
          inter.offer({
            id: 'ticket-scalper-sell', x: fx, y: 1, z: fz, r: SELL_R, priority: 8, hold: HOLD_S,
            label: `Sell fake ticket ${this.idx + 1}/4 - ${wanted ? Math.round(this.price * 1.25) : this.price} dollars`,
            act: () => this.sellTicket(),
          });
        }
      }
      return;
    }

    if (camFar) { this.setHud(''); return; }
    if (this.cooldown > 0 || !this.hoursOpen()) {
      this.setHud(this.hoursOpen() ? `SCALPER PLAZA - restocking (${Math.ceil(this.cooldown)}s)` : `FAKE TICKETS ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({
          id: 'ticket-scalper-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: this.hoursOpen() ? 'Scalper plaza is restocking' : `Fake tickets ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('KIOSKS CLOSED', `Fake tickets run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud(`SCALPER SCAM - sell 4 fake tickets, finish pays ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'ticket-scalper-start', x: CX, y: 1, z: CZ, r: START_R, priority: 5, hold: 1,
        label: `Start scalper scam - 4 tickets, finish pays ${PAY.big} dollars`,
        act: () => this.startScam(),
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
    delete (this.game as any).ticketScalperScam;
  }
}
