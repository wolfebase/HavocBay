// clearing: 24
/** Cactus Water Trade - the price moves while you haggle.
 *  A forest stall (-1040, -1850, open 09:00-18:00). Pay a PAY.petty entry, then haggle in
 *  dialogue: the trader's ask random-walks every second and his patience drains, so the best
 *  deal is the one taken before he walks. Hold E to buy a barrel at the current ask.
 *  Four barrels all under 120 dollars each pays PAY.job, all under 100 pays PAY.score
 *  (barrel costs are refunded on a completed set; a walk-away just loses the entry). */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { prop } from '../render/PropInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge, pay } from '../core/Wallet';

const CX = -1040, CZ = -1850, NEAR = 300, GROUND = 41.8;
const SESSION = 240; // 4 minutes
const SLOT_DX = [-6, -2, 2, 6];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _col = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function boxPart(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); return tint(g, hex);
}
function cylPart(r1: number, r2: number, h: number, seg: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r2, h, seg).toNonIndexed(); g.translate(x, y, z); return tint(g, hex);
}

export class CactusWaterTrade implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7be38b', size: 9 };
  private gy = GROUND;
  private barrels!: InstBatch;
  private ring: InstHandle | null = null;
  private trader: CharacterModel | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private running = false;
  private buyingWindow = false;
  private sessionId = 0;
  private ask = 128;
  private patience = 100;
  private bought: number[] = [];
  private spent = 0;
  private timeLeft = 0;
  private acc = 0;
  private lastRingColor = -1;

  constructor(private game: Game) {
    (game as any).cactusWaterTrade = this;
    this.group.name = 'cactus-water-trade';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'cactus-water', name: 'CACTUS WATER', glyph: 'C', bg: '#2f8f5b',
        rows: () => [{ t: 'Cactus Water Stall', s: this.running ? `Barrels ${this.bought.length}/4 - ask ${this.ask} dollars` : this.isOpen() ? 'Open 09:00-18:00 - haggle' : 'Closed - opens 09:00', c: '#7be38b' },
          { t: 'Haggle at the stall', s: `${PAY.petty} dollars entry`, act: () => this.start() }],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, y: this.gy, z: CZ, text: 'CACTUS WATER', color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: CX - 5.5, y: this.gy, z: CZ + 5, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: CX + 5.5, y: this.gy, z: CZ - 4.5, rotY: 0.6, color: 0x7be38b });
    props.add(this.group, 'crates', { x: CX - 6.5, y: this.gy, z: CZ + 3, rotY: 0.35, color: 0x8a6a40 });

    // sandy pad under the stall and the four barrel slots (one merged mesh)
    const pad = boxPart(18, 0.15, 12, CX, this.gy + 0.07, CZ + 1, 0xd8c08a);
    const geo = mergeGeometries([pad], false); if (geo) { this.geos.push(geo); const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 })); m.receiveShadow = true; this.group.add(m); } else pad.dispose();

    // three saguaro cacti, merged and vertex-coloured
    const parts: THREE.BufferGeometry[] = [];
    const cactus = (x: number, z: number, s: number) => {
      parts.push(cylPart(0.34 * s, 0.4 * s, 2.7 * s, 8, x, this.gy + 1.35 * s, z, 0x3e9e52));
      parts.push(cylPart(0.2 * s, 0.22 * s, 0.9 * s, 6, x - 0.55 * s, this.gy + 1.7 * s, z, 0x47a85a));
      parts.push(cylPart(0.2 * s, 0.22 * s, 1.1 * s, 6, x - 0.55 * s, this.gy + 2.35 * s, z, 0x47a85a));
      parts.push(boxPart(0.55 * s, 0.45 * s, 0.45 * s, x - 0.3 * s, this.gy + 1.85 * s, z, 0x357f42));
      const top = new THREE.SphereGeometry(0.32 * s, 8, 6).toNonIndexed(); top.translate(x, this.gy + 2.82 * s, z); parts.push(tint(top, 0x6fbf6a));
    };
    cactus(CX - 8.5, CZ - 3.5, 1.15); cactus(CX + 8.5, CZ - 3, 0.9); cactus(CX + 7.5, CZ + 6, 1.3);
    const cgeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (cgeo) { this.geos.push(cgeo); const m = new THREE.Mesh(cgeo, mats.std({ vertexColors: true, roughness: 0.85 })); m.castShadow = false; this.group.add(m); }

    // 4 barrel slots in ONE instanced batch (barrelUnit: radius 1, height 1, base at y)
    this.barrels = inst.batch(prop('barrelUnit'), 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 1.15, 0.55) });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(CX + SLOT_DX[i], this.gy, CZ + 3.2);
      this.barrels.setMatrixAt(i, _m);
      this.barrels.setColorAt(i, _col.setHex(0x8a6a40));
    }
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ + 3.2, scale: 4.5, color: 0xffd23f, owner: this.group });
    this.updateRing();

    // the trader, standing behind the stall facing the player side (+z)
    this.trader = new CharacterModel(MODELS.man);
    this.trader.applyLook(randomLook('worker', false, () => 0.31));
    this.trader.object.position.set(CX, this.gy, CZ - 2.4);
    this.trader.object.rotation.y = 0;
    this.trader.whenReady.then(() => this.trader?.play('idle', 0)).catch(() => {});
    this.group.add(this.trader.object);
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  busy(): boolean { return this.running; }

  private updateRing() {
    if (!this.ring) return;
    const col = this.ask < 100 ? 0x3cdc5a : this.ask < 120 ? 0xffd23f : 0xff5a3c;
    if (col !== this.lastRingColor) { this.lastRingColor = col; this.ring.setColor(col); }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start(): void {
    if (this.disposed || this.running) return;
    if (!charge(this.game, PAY.petty, 'cactus water haggling entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.running = true; this.buyingWindow = false;
    this.ask = 118 + Math.round(Math.random() * 24); // 118-142: haggling has room to work
    this.patience = 100; this.bought.length = 0; this.spent = 0; this.timeLeft = SESSION; this.acc = 0;
    this.sessionId++;
    this.updateRing();
    this.game.bus.emit('mission', { kind: 'start', id: 'cactus-water-trade', text: 'Haggle, then buy 4 barrels before the trader walks' });
    this.game.hud.toast('CACTUS WATER', `Entry paid - his ask is ${this.ask} dollars`);
    void this.haggleLoop(this.sessionId);
  }

  /** Haggle loop: dialogue rounds, then a hold-E buy window, until 4 barrels, a walk-away or timeout. */
  private async haggleLoop(id: number): Promise<void> {
    const play = (this.game as any).dialogue?.play as ((lines: unknown[]) => Promise<string | null>) | undefined;
    while (!this.disposed && this.running && id === this.sessionId) {
      if (!play) { this.buyingWindow = true; await new Promise((r) => setTimeout(r, 300)); continue; }
      const pick = await play([
        { who: 'Marisol', text: `Cactus water, straight from the barrel. ${this.ask} dollars a barrel, take it or leave it.` },
        { who: 'player', text: 'That is steep for water.', choice: [
          { label: `Haggle - ask lower than ${this.ask}`, value: 'haggle' },
          { label: 'Sweet talk her', value: 'sweet' },
          { label: 'Counter hard', value: 'counter' },
          { label: 'Wait her out', value: 'wait' },
          { label: 'Buy a barrel at this ask', value: 'buy' },
          { label: 'Walk away', value: 'walk' },
        ] },
      ]);
      if (this.disposed || !this.running || id !== this.sessionId) return;
      if (pick === 'walk') { this.endSession('walked'); return; }
      if (pick === 'buy') {
        this.buyingWindow = true;
        while (!this.disposed && this.running && id === this.sessionId && this.buyingWindow) await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      if (pick === 'haggle') this.ask -= 6 + Math.round(Math.random() * 10);
      else if (pick === 'sweet') { this.ask -= 12 + Math.round(Math.random() * 10); this.patience -= 9; }
      else if (pick === 'counter') { if (Math.random() < 0.55) this.ask -= 18 + Math.round(Math.random() * 12); else { this.ask += 8; this.patience -= 6; } this.patience -= 6; }
      else { this.ask += 4 + Math.round(Math.random() * 6); this.patience -= 5; } // wait: she waits you out
      this.patience -= 4;
      this.ask = Math.max(68, Math.min(175, this.ask));
      this.updateRing();
      if (this.patience <= 0) { this.endSession('walked'); return; }
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: { x: CX, y: this.gy + 1, z: CZ } });
    }
  }

  /** Hold-E buy: charges the live ask and fills the next barrel slot. */
  private buyBarrel() {
    if (!this.running || this.bought.length >= 4) return;
    if (!charge(this.game, this.ask, 'cactus water barrel')) { this.game.hud.toast('NOT ENOUGH CASH', `${this.ask} dollars needed`); return; }
    this.bought.push(this.ask); this.spent += this.ask;
    this.buyingWindow = false;
    const i = this.bought.length - 1;
    if (this.barrels) this.barrels.setColorAt(i, _col.setHex(0x2fd8c8));
    this.game.hud.toast(`BARREL ${this.bought.length}/4`, `Bought for ${this.ask} dollars`);
    // the next barrel starts a fresh ask: a little higher, so each buy earns its haggle
    this.ask = Math.max(68, Math.min(175, this.ask + 8 + Math.round(Math.random() * 8)));
    this.updateRing();
    if (this.bought.length >= 4) this.finish();
  }

  private finish() {
    const allUnder = (limit: number) => this.bought.every((p) => p < limit);
    const bonus = allUnder(100) ? PAY.score : allUnder(120) ? PAY.job : 0;
    pay(this.game, this.spent, 'cactus water barrels refunded');
    if (bonus > 0) pay(this.game, bonus, 'cactus water deal bonus');
    this.game.bus.emit('mission', { kind: bonus > 0 ? 'pass' : 'fail', id: 'cactus-water-trade' });
    this.game.hud.toast(bonus === PAY.score ? 'SCORE DEAL' : bonus > 0 ? 'GOOD DEAL' : 'DEAL DONE', bonus > 0 ? `+${bonus} dollars - barrels refunded` : 'Barrels refunded - haggle lower next time');
    this.endSession('done');
  }

  private endSession(how: string) {
    if (!this.running && how !== 'done') { this.running = false; this.buyingWindow = false; this.setHud(''); return; }
    this.running = false; this.buyingWindow = false; this.sessionId++; this.setHud('');
    for (let i = 0; i < 4; i++) if (this.barrels) this.barrels.setColorAt(i, _col.setHex(0x8a6a40));
    if (how === 'walked') { this.game.bus.emit('mission', { kind: 'fail', id: 'cactus-water-trade' }); this.game.hud.toast('TRADER WALKED', 'Entry lost - haggle faster next time'); }
    else if (how === 'timeout') { this.game.bus.emit('mission', { kind: 'fail', id: 'cactus-water-trade' }); this.game.hud.toast('TOO SLOW', 'The stall closed its books'); }
  }

  stop(): void { if (this.running) this.endSession('done'); else { this.running = false; this.buyingWindow = false; this.setHud(''); } }
  cancel(): void { this.stop(); }
  abort(): void { this.stop(); }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (this.trader && dx * dx + dz * dz < 14400) this.trader.update(dt);
    if (this.isOpen()) this.game.frameBlips.push(this.blip);

    if (this.running) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endSession('timeout'); return; }
      this.acc += dt;
      if (this.acc >= 1) { // 1 Hz: the price walks, patience drains
        this.acc = 0;
        this.ask = Math.max(68, Math.min(175, this.ask + Math.round((Math.random() - 0.42) * 10)));
        this.patience -= 2;
        this.updateRing();
        if (this.patience <= 0) { this.endSession('walked'); return; }
      }
      this.setHud(`BARRELS ${this.bought.length}/4 - ask ${this.ask} dollars - ${Math.ceil(this.timeLeft)}s`);
    } else this.setHud('');

    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle) return;
    if ((p.x - CX) ** 2 + (p.z - (CZ + 3.2)) ** 2 > 36) return;
    const interact = (this.game as any).interact;
    if (!interact) return;
    if (!this.running && this.isOpen()) interact.offer({ id: 'cactus-water-start', x: CX, y: this.gy + 1, z: CZ + 3.2, r: 6, priority: 4, label: `Haggle cactus water - ${PAY.petty} dollars entry` , act: () => this.start() });
    else if (this.running && this.buyingWindow) interact.offer({ id: 'cactus-water-buy', x: CX, y: this.gy + 1, z: CZ + 3.2, r: 6, priority: 5, hold: 1.5, label: `Buy a barrel - ${this.ask} dollars` , act: () => this.buyBarrel() });
  }

  debug() { return { active: this.running, visible: this.group.visible, ask: this.ask, patience: Math.round(this.patience), bought: this.bought.length, open: this.isOpen(), timeLeft: Math.round(this.timeLeft) }; }

  dispose() {
    this.disposed = true; this.sessionId++;
    this.running = false; this.buyingWindow = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.barrels?.dispose();
    this.ring?.remove(); this.ring = null;
    this.hud?.remove();
    delete (this.game as any).cactusWaterTrade;
  }
}
