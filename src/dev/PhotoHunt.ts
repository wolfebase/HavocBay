/**
 * S487 - Photo Hunt. Golden-hour spots, real prizes.
 *
 * Twelve photo spots partition the day into 2-hour windows (dawn, noon,
 * dusk, night...). At any hour exactly one spot is live: a gold ring plus a
 * minimap blip mark it, and hero-roof spots are read live from
 * `city.baseJumpRoofs` (never hard-coded heights). Get within 45 m of the
 * live spot and open PhotoMode (F5 / K) to arm a 30 s shutter window; a
 * shutter press (Enter, detected by polling PhotoMode's shot counter - it
 * has no public capture event) scores the spot for 50 dollars. Scoring all
 * 12 in one in-game day pays a 500 dollar bonus and drops a gold blip.
 * Scored spots re-blip the next day (day rollover is the timeOfDay wrap,
 * the same signal other daily systems use).
 *
 * Perf: one Mesh ring, one persistent blip, one HUD chip; no scene
 * traversal, no per-frame allocation, all work skipped when the player is
 * > 600 m from the live spot (except the cheap hour/day bookkeeping).
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';

const KEY = 'havocbay-photohunt';
const NEAR = 600;      // m - ring / HUD work only inside this
const ARM_RANGE = 45;  // m - 3D distance that arms the shutter window
const ARM_S = 30;      // s - shutter window once armed
const REWARD = 50;
const BONUS = 500;

interface Spot {
  name: string;
  x: number; y: number; z: number;
  from: number; to: number; // 2-hour window, [from, to)
}

function inWin(h: number, from: number, to: number): boolean {
  return from <= to ? h >= from && h < to : h >= from || h < to;
}
function winLabel(from: number, to: number): string {
  const f = `${String(from).padStart(2, '0')}:00`;
  return `${f}-${String(to % 24).padStart(2, '0')}:00`;
}
function roofFor(game: Game, re: RegExp, fallback: Spot): Spot {
  try {
    const r = (game.city.baseJumpRoofs ?? []).find((v) => re.test(v.name)
      && Number.isFinite(v.x) && Number.isFinite(v.z) && Number.isFinite(v.roofY));
    if (r) return { ...fallback, x: r.x, y: r.roofY + 1, z: r.z };
  } catch { /* fall through to the fixed spot */ }
  return fallback;
}

export class PhotoHunt implements System {
  private group = new THREE.Group();
  private ring!: THREE.Mesh;
  private spots: Spot[] = [];
  private scored = new Uint8Array(12);
  private scoredCount = 0;
  private day = 0;
  private prevTod = -1;
  private live = -1;            // index of the spot in its window right now
  private liveWas = -1;
  private armed = false;
  private armLeft = 0;
  private armSpot = -1;
  private armBaseline = 0;
  private wasPhoto = false;
  private blip: { x: number; z: number; color: string; size?: number } | null = null;
  private bonusBlip: { x: number; z: number; color: string; size?: number } | null = null;
  private chip!: HTMLDivElement;
  private chipText!: HTMLSpanElement;
  private chipT = 0;
  private lastNow = 0;

  constructor(private game: Game) {
    (game as any).photoHunt = this;
    this.group.name = 'photo-hunt';
    let bluffY = 18;
    try { bluffY = Number.isFinite(game.city.heightAt(-430, 1750)) ? game.city.heightAt(-430, 1750) + 1 : 18; } catch { /* keep fallback */ }
    this.spots = [
      roofFor(game, /meridian/i, { name: 'MERIDIAN SPIRE ROOF', x: -41, y: 91, z: -164, from: 5, to: 7 }),
      { name: 'PIER END', x: 262, y: 2, z: 820, from: 11, to: 13 },
      { name: 'FORTUNA BLUFF', x: -430, y: bluffY, z: 1750, from: 17, to: 19 },
      { name: 'BRIDGE TOWER', x: -410, y: 18, z: 880, from: 19, to: 21 },
      { name: 'CENTRAL PARK LAKE', x: -41, y: 2, z: 41, from: 7, to: 9 },
      roofFor(game, /gemini/i, { name: 'GEMINI ROOF', x: -41, y: 88, z: -41, from: 9, to: 11 }),
      roofFor(game, /lattice/i, { name: 'LATTICE ROOF', x: 123, y: 86, z: 41, from: 13, to: 15 }),
      roofFor(game, /helix/i, { name: 'HELIX ROOF', x: -123, y: 84, z: 41, from: 15, to: 17 }),
      { name: 'SUNSET BREAK', x: 82, y: 2, z: 560, from: 21, to: 23 },
      { name: 'RUST DOCKS QUAY', x: -369, y: 2, z: 41, from: 23, to: 1 },
      { name: 'MIDLINE PLAZA', x: 41, y: 2, z: 41, from: 1, to: 3 },
      { name: 'NEON STRIP', x: 164, y: 2, z: 41, from: 3, to: 5 },
    ];
    this.load();
    // Gold flat ring lying on the spot; radius reads as "stand here".
    const geo = new THREE.TorusGeometry(4, 0.18, 6, 36).rotateX(Math.PI / 2);
    this.ring = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      color: 0xffd25a, toneMapped: false, transparent: true, opacity: 0.95,
    }));
    this.ring.frustumCulled = false;
    this.ring.matrixAutoUpdate = false;
    this.group.add(this.ring);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.buildChip();
    this.lastNow = performance.now();
  }

  private buildChip() {
    const el = document.createElement('div');
    el.style.cssText = "display:none;padding:6px 10px;border-radius:10px;background:rgba(4,8,14,.78);border:1px solid rgba(255,210,90,.55);color:#ffe9b0;font-family:'Bebas Neue',sans-serif;letter-spacing:1px;pointer-events:none";
    const label = document.createElement('b');
    label.textContent = 'PHOTO HUNT ';
    label.style.cssText = 'font-size:15px;color:#ffd25a';
    this.chipText = document.createElement('span');
    this.chipText.style.cssText = 'font-size:15px';
    el.append(label, this.chipText);
    try { this.game.hud.region('tr').appendChild(el); } catch { document.body.appendChild(el); }
    this.chip = el;
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { scored?: unknown } | null;
      if (s && Array.isArray(s.scored)) {
        for (let i = 0; i < this.scored.length && i < s.scored.length; i++) {
          if (s.scored[i] === 1) { this.scored[i] = 1; this.scoredCount++; }
        }
      }
    } catch { /* fresh hunt */ }
  }

  private save() {
    try { localStorage.setItem(KEY, JSON.stringify({ scored: Array.from(this.scored) })); } catch { /* storage unavailable */ }
  }

  private resetDay() {
    this.scored.fill(0);
    this.scoredCount = 0;
    this.armed = false;
    this.day++;
    this.save();
    if (this.bonusBlip) {
      const ix = this.game.blips.indexOf(this.bonusBlip);
      if (ix >= 0) this.game.blips.splice(ix, 1);
      this.bonusBlip = null;
    }
    this.game.bus.emit('toast', { big: 'NEW PHOTO HUNT DAY', small: 'All 12 spots are live again in their windows' });
  }

  private setBlip(i: number) {
    if (this.blip) {
      const ix = this.game.blips.indexOf(this.blip);
      if (ix >= 0) this.game.blips.splice(ix, 1);
      this.blip = null;
    }
    const s = this.spots[i];
    this.blip = { x: s.x, z: s.z, color: '#ffd25a', size: 2 };
    this.game.blips.push(this.blip);
  }

  private clearBlip() {
    if (!this.blip) return;
    const ix = this.game.blips.indexOf(this.blip);
    if (ix >= 0) this.game.blips.splice(ix, 1);
    this.blip = null;
  }

  private activeSpot(): number {
    const h = this.game.gfx.timeOfDay;
    for (let i = 0; i < this.spots.length; i++) {
      if (!this.scored[i] && inWin(h, this.spots[i].from, this.spots[i].to)) return i;
    }
    return -1;
  }

  private dist3(i: number): number {
    const p = this.game.player.position, s = this.spots[i];
    const dx = p.x - s.x, dy = p.y - s.y, dz = p.z - s.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  private disarm(msg?: string) {
    if (!this.armed) return;
    this.armed = false;
    if (msg) this.game.bus.emit('toast', { big: 'SHUTTER WINDOW LOST', small: msg });
  }

  private score(i: number) {
    this.scored[i] = 1;
    this.scoredCount++;
    this.armed = false;
    this.save();
    const g = this.game;
    g.bus.emit('cash', { amount: REWARD, reason: `Photo Hunt - ${this.spots[i].name}` });
    g.bus.emit('toast', { big: `SPOT SCORED ${this.scoredCount}/12`, small: `${this.spots[i].name} - ${REWARD} dollars` });
    g.shake += 0.1;
    if (this.scoredCount >= this.spots.length) {
      g.bus.emit('cash', { amount: BONUS, reason: 'Photo Hunt - all 12 spots' });
      g.bus.emit('toast', { big: 'PHOTO HUNT COMPLETE!', small: `All 12 spots - ${BONUS} dollar bonus` });
      const s = this.spots[i];
      this.bonusBlip = { x: s.x, z: s.z, color: '#ffd25a', size: 4 };
      g.blips.push(this.bonusBlip);
    }
    this.clearBlip();
  }

  update(_dt: number) {
    const g = this.game;
    const now = performance.now();
    const rdt = Math.min(0.25, Math.max(0, (now - this.lastNow) / 1000));
    this.lastNow = now;
    const tod = g.gfx.timeOfDay;

    // New in-game day: the clock wrapped past midnight (showreel jumps
    // backwards by < 12 h are not a new day, same guard as other systems).
    if (this.prevTod >= 0 && tod < this.prevTod - 12) this.resetDay();
    this.prevTod = tod;

    const photo = (g as any).photoMode as { active?: boolean; shots?: number } | undefined;
    const photoOn = !!photo?.active;

    this.live = this.activeSpot();
    if (this.live !== this.liveWas) {
      this.liveWas = this.live;
      if (this.live >= 0) {
        this.setBlip(this.live);
        const s = this.spots[this.live];
        g.bus.emit('toast', { big: 'PHOTO HUNT SPOT LIVE', small: `${s.name} - ${winLabel(s.from, s.to)}: F5 within 45 m, shutter in 30 s` });
      } else {
        this.clearBlip();
        this.disarm();
      }
    }

    // Arm on PhotoMode entry near the live spot; lose it on exit.
    if (photoOn && !this.wasPhoto && this.live >= 0 && this.dist3(this.live) <= ARM_RANGE) {
      this.armed = true;
      this.armSpot = this.live;
      this.armLeft = ARM_S;
      this.armBaseline = photo?.shots ?? 0;
      g.bus.emit('toast', { big: 'SHUTTER ARMED', small: `Press Enter within 30 s at ${this.spots[this.live].name}` });
    }
    if (!photoOn && this.wasPhoto) this.disarm('PhotoMode closed before the shutter');
    this.wasPhoto = photoOn;

    if (this.armed) {
      if (this.armSpot !== this.live || this.scored[this.armSpot]) this.disarm('The live window has moved on');
      else if ((photo?.shots ?? 0) > this.armBaseline) this.score(this.armSpot);
      else {
        this.armLeft -= rdt;
        if (this.armLeft <= 0) this.disarm('30 s shutter window ran out');
        else if (this.dist3(this.armSpot) > ARM_RANGE + 15) this.disarm('You walked away from the spot');
      }
    }

    // Cheap visibility: only touch the ring / chip near the live spot.
    const near = this.live >= 0 && this.dist3(this.live) <= NEAR;
    this.group.visible = near && !this.scored[this.live];
    if (this.group.visible) {
      const s = this.spots[this.live];
      const pulse = 1 + Math.sin(now * 0.004) * 0.1;
      this.ring.position.set(s.x, s.y + 0.15, s.z);
      this.ring.scale.setScalar(pulse);
      this.ring.updateMatrix();
    }
    this.chip.style.display = near && this.live >= 0 ? 'block' : 'none';
    if (this.chip.style.display === 'block') {
      this.chipT -= rdt;
      if (this.chipT <= 0) {
        this.chipT = 0.25;
        const s = this.spots[this.live];
        this.chipText.textContent = this.armed
          ? `${s.name} - SHUTTER ${Math.ceil(this.armLeft)}s - PRESS ENTER`
          : `${this.scoredCount}/12 - ${s.name} ${winLabel(s.from, s.to)} - F5 within 45 m`;
      }
    }
  }

  debug() {
    const photo = (this.game as any).photoMode as { active?: boolean } | undefined;
    return {
      active: this.live >= 0,
      visible: this.group.visible,
      spots: this.spots.length,
      scored: this.scoredCount,
      live: this.live,
      armed: this.armed,
      armLeft: Math.max(0, Math.round(this.armLeft * 10) / 10),
      photoMode: !!photo?.active,
      day: this.day,
    };
  }
}
