import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { props } from '../render/PropKit';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 123;
const CZ = -82;
const DEPOT_X = 123;
const DEPOT_Z = -71;
const NEAR = 280;
const SHIFT_S = 180;
const GUST_MIN = 14;
const GUST_MAX = 20;
const DRIFT_M = 3;
const SWEEPS = 2;
const OPEN_H = 8;
const CLOSE_H = 17;
const PILE_SPOTS: { x: number; z: number }[] = [
  { x: 93, z: -70 }, { x: 108, z: -94 }, { x: 138, z: -70 }, { x: 153, z: -94 }, { x: 118, z: -94 },
];
const LEAF_COLORS = [0xd98a2b, 0xc2571f, 0xe0b13a, 0xa85a1e, 0xd96f2a];

interface Pile {
  x: number;
  z: number;
  prog: number; // 0 untouched, 1 half-swept, 2 cleared
  dirty: boolean;
  sinceGust: boolean; // cleared before the next gust -> petty bonus
}

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class LeafSweeperJob implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private piles: Pile[] = [];
  private pileBatch!: InstBatch;
  private ring: ReturnType<typeof inst.add> | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#e8a33d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private earned = 0;
  private cleared = 0;
  private gustIn = GUST_MIN;
  private gustWarned = false;
  private hzAcc = 0;
  private localWindAng = 0.6;
  private windX = 1;
  private windZ = 0.5;
  private windSpeed = 4;
  private sinceGustFlag = true;
  private best = 0;

  constructor(private game: Game) {
    (game as any).leafSweeperJob = this;
    this.group.name = 'leaf-sweeper-job';
    this.game.gfx.scene.add(this.group);
    this.buildSweeper();
    this.buildPiles();
    this.ring = inst.add('ring', { x: DEPOT_X, y: 0.06, z: DEPOT_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(localStorage.getItem('havocbay-leaf-sweeper-best') || 0) || 0; } catch { /* first run */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  busy() { return this.active; }

  private buildSweeper() {
    props.add(this.group, 'sweeper', { x: DEPOT_X, z: DEPOT_Z, rotY: Math.PI / 2, text: 'LEAF CREW', color: 0x2f9a5a });
    props.add(this.group, 'cart', { x: DEPOT_X - 3.4, z: DEPOT_Z + 2.6, rotY: 0.15, color: 0x2f9a5a });
    props.add(this.group, 'trolley', { x: DEPOT_X - 1.3, z: DEPOT_Z + 2.7, rotY: -0.12, color: 0xe08a2b });
    props.add(this.group, 'lamp', { x: DEPOT_X + 1.6, z: DEPOT_Z + 2.6, rotY: 0 });
    props.add(this.group, 'sign', { x: DEPOT_X + 3.8, z: DEPOT_Z + 2.6, rotY: Math.PI, text: 'LEAF\nDEPOT', color: 0x2f9a5a });
  }

  private buildPiles() {
    this.pileBatch = inst.batch('sphere', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(2.3, 0.55, 2.3) });
    this.piles = PILE_SPOTS.map((s, i) => {
      this.pileBatch.setColorAt(i, _c.setHex(LEAF_COLORS[i]));
      return { x: s.x, z: s.z, prog: 0, dirty: true, sinceGust: true };
    });
    this.syncPiles();
  }

  private syncPiles() {
    for (let i = 0; i < this.piles.length; i++) {
      const p = this.piles[i];
      if (!p.dirty) continue;
      const scale = p.prog === 2 ? 0 : p.prog === 1 ? 0.62 : 1;
      _m.makeScale(scale, scale, scale);
      _m.setPosition(p.x, 0.35 * scale, p.z);
      this.pileBatch.setMatrixAt(i, _m);
      this.pileBatch.setColorAt(i, _c.setHex(p.prog === 1 ? 0xb85a1e : LEAF_COLORS[i]));
      p.dirty = false;
    }
  }

  private openNow() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private readWind() {
    const w = (this.game as any).weather;
    if (w && w.wind && Number.isFinite(w.wind.x) && Number.isFinite(w.wind.z)) {
      this.windX = w.wind.x;
      this.windZ = w.wind.z;
      this.windSpeed = Math.hypot(this.windX, this.windZ);
    } else {
      this.localWindAng += 0.02;
      this.windSpeed = 4 + Math.sin(this.game.time * 0.11) * 2;
      this.windX = Math.cos(this.localWindAng) * this.windSpeed;
      this.windZ = Math.sin(this.localWindAng) * this.windSpeed;
    }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.openNow()) { this.game.hud.toast('LEAF CREW CLOSED', 'Back 08:00-17:00'); return; }
    if (this.game.player.vehicle) return;
    this.active = true;
    this.timeLeft = SHIFT_S;
    this.earned = 0;
    this.cleared = 0;
    this.gustIn = GUST_MIN + Math.random() * 4;
    this.gustWarned = false;
    this.sinceGustFlag = true;
    this.piles = PILE_SPOTS.map((s, i) => ({ x: s.x, z: s.z, prog: 0, dirty: true, sinceGust: true }));
    for (let i = 0; i < 5; i++) this.pileBatch.setColorAt(i, _c.setHex(LEAF_COLORS[i]));
    this.syncPiles();
    this.game.bus.emit('mission', { kind: 'start', id: 'leaf-sweeper', text: 'Sweep 5 leaf piles before the gusts scatter them' });
    this.game.hud.toast('LEAF SHIFT', 'Sweep the downhill edge first - gusts move piles');
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
  }

  stop(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'leaf-sweeper' });
    if (this.earned > this.best) {
      this.best = this.earned;
      try { localStorage.setItem('havocbay-leaf-sweeper-best', String(this.best)); } catch { /* private mode */ }
    }
    this.setHud('');
  }

  private audio(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* no audio */ }
  }

  private sweep(pile: Pile) {
    if (!this.active || pile.prog >= SWEEPS) return;
    pile.prog++;
    pile.dirty = true;
    if (pile.prog < SWEEPS) {
      this.game.hud.toast('HALF-SWEPT', 'One more sweep - a gust would scatter it');
      this.audio('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', 0.35);
      return;
    }
    this.cleared++;
    let pay = PAY.job;
    if (this.sinceGustFlag) { pay += PAY.petty; this.game.hud.toast('PILED BEFORE THE GUST', `+${pay} dollars`); }
    else this.game.hud.toast('PILE CLEARED', `+${pay} dollars`);
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'leaf sweep' });
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.45);
    if (this.cleared >= 5) {
      this.earned += PAY.gig;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'leaf gig bonus' });
      this.game.hud.toast('GIG BANKED', `All 5 piles - +${PAY.gig} dollars bonus`);
      this.stop(true);
    }
  }

  private gust() {
    this.gustIn = GUST_MIN + Math.random() * (GUST_MAX - GUST_MIN);
    this.gustWarned = false;
    this.sinceGustFlag = true;
    const len = Math.hypot(this.windX, this.windZ) || 1;
    const dx = (this.windX / len) * DRIFT_M;
    const dz = (this.windZ / len) * DRIFT_M;
    let scattered = 0;
    for (const p of this.piles) {
      if (p.prog === 2) continue;
      if (p.prog === 1) {
        p.prog = 0;
        scattered++;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
      }
      p.x = Math.max(82, Math.min(164, p.x + dx));
      p.z = Math.max(-110, Math.min(-40, p.z + dz));
      if (Math.abs(p.z + 82) < 9.5) p.z = p.z < -82 ? -94 : -70; // gusts keep piles on the pavement, never in the lane
      p.dirty = true;
    }
    this.syncPiles();
    if (scattered) this.game.hud.toast('GUST SCATTERED A PILE', `-10 seconds (${scattered} half-swept)`);
    else this.game.hud.toast('GUST!', 'Piles drifted 3 m downwind');
    this.audio('/assets/audio/kenney-impact-sounds/impactGeneric_light_002.ogg', 0.4);
  }

  private nearestPile(): Pile | null {
    const p = this.game.player.position;
    let best: Pile | null = null;
    let bd = 1e9;
    for (const q of this.piles) {
      if (q.prog >= SWEEPS) continue;
      const d = (p.x - q.x) ** 2 + (p.z - q.z) ** 2;
      if (d < bd) { bd = d; best = q; }
    }
    return best;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.syncPiles();
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    const hour = this.game.gfx.timeOfDay;

    if (!this.active && onFoot && hour >= OPEN_H && hour < CLOSE_H
      && (p.x - DEPOT_X) ** 2 + (p.z - DEPOT_Z) ** 2 < 36) {
      interact?.offer({
        id: 'leaf-sweeper-start', x: DEPOT_X, y: 1, z: DEPOT_Z, r: 4, priority: 4,
        label: `Start leaf shift - ${PAY.job} dollars a pile`,
        act: () => this.start(),
      });
    }
    if (this.active) {
      this.timeLeft -= Math.min(dt, 0.05);
      if (this.timeLeft <= 0) { this.game.hud.toast('SHIFT OVER', `${this.cleared}/5 piles banked`); this.stop(false); }
      if (this.active) {
        this.hzAcc += dt;
        if (this.hzAcc >= 1) {
          this.hzAcc = 0;
          this.readWind();
          this.gustIn -= 1;
          if (this.gustIn <= 3 && !this.gustWarned) { this.gustWarned = true; this.game.hud.toast('GUST COMING', 'Finish a half-swept pile now'); }
          if (this.gustIn <= 0) this.gust();
          const np = this.nearestPile();
          if (this.ring && np) this.ring.set(np.x, 0.06, np.z, 2.2 + Math.sin(this.game.time * 5) * 0.15);
        }
        if (onFoot) {
          const np = this.nearestPile();
          if (np && (p.x - np.x) ** 2 + (p.z - np.z) ** 2 < 14) {
            interact?.offer({
              id: 'leaf-sweeper-sweep', x: np.x, y: 1, z: np.z, r: 3.5, priority: 5, hold: 1.2,
              label: np.prog === 1 ? 'Finish sweep' : `Sweep pile - ${PAY.job} dollars`,
              act: () => this.sweep(np),
            });
          }
        }
        this.setHud(`LEAF SHIFT ${this.cleared}/5 - ${Math.ceil(this.timeLeft)}s - gust in ${Math.max(0, Math.ceil(this.gustIn))}s - wind ${Math.round(this.windSpeed)} m/s`);
        const np = this.nearestPile();
        if (np) { this.blip.x = np.x; this.blip.z = np.z; this.game.frameBlips.push(this.blip); }
      }
    } else {
      this.setHud('');
      if (onFoot && hour >= OPEN_H && hour < CLOSE_H && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600) {
        this.blip.x = DEPOT_X; this.blip.z = DEPOT_Z; this.game.frameBlips.push(this.blip);
      }
      if (this.ring) this.ring.set(DEPOT_X, 0.06, DEPOT_Z, 2.4);
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      cleared: this.cleared,
      timeLeft: Math.round(this.timeLeft),
      gustIn: this.gustIn,
      windSpeed: Math.round(this.windSpeed * 10) / 10,
      piles: this.piles.length,
      best: this.best,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.pileBatch?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).leafSweeperJob;
  }
}
