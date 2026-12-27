/**
 * S298 - The Pier Night Fishing Tournament. 19:00-23:00 along the pier
 * (262, 560)-(262, 680): 10 rod racks, a string-light canopy, a leaderboard
 * board, a bait stall and 12 instanced anglers casting into the bay.
 * Press E at a rack for a 5 dollar entry and a 10-minute round: pick bait
 * (A/D: worm / shrimp / crab), press E to cast, then press E again when the
 * bite marker lands in the green. 6 catches wins 150-350 dollars scaled by
 * leaderboard rank; a golden catch (crab only) pays a 100 dollar bonus.
 * Press E at the bait stall for a 5 dollar pack (+10 HP). Procedural only.
 * Racks/canopy/board/stall in one merged mesh, anglers in one InstancedMesh,
 * rods in one InstancedMesh. Skipped beyond 600 m or outside 19:00-23:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const PIER_X = 262, Z0 = 560, Z1 = 680, MAX_DIST = 600;
const ENTRY = 5, BAIT_COST = 5, ROUND_SECS = 600, CATCHES_TO_WIN = 6;
const BAITS = ['worm', 'shrimp', 'crab'] as const;
const RIVALS = ['Mara', 'Tide', 'Bo', 'Sal', 'Ink', 'Rook'];
const RACK_Z = new Float32Array(10);
for (let i = 0; i < 10; i++) RACK_Z[i] = 566 + i * 12.5;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function put(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x = 0, y = 0, z = 0, yaw = 0, pitch = 0) {
  if (pitch) g.rotateX(pitch);
  if (yaw) g.rotateY(yaw);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  put(parts, new THREE.CylinderGeometry(0.20, 0.27, 0.95, 8), 0x33475e, 0, 0.95, 0);
  put(parts, new THREE.BoxGeometry(0.36, 0.55, 0.24), 0x26303f, 0, 0.28, 0);
  put(parts, new THREE.SphereGeometry(0.19, 10, 8), 0xe8b88a, 0, 1.65, 0);
  put(parts, new THREE.CylinderGeometry(0.30, 0.32, 0.07, 10), 0xc9a227, 0, 1.82, 0);
  put(parts, new THREE.CylinderGeometry(0.13, 0.15, 0.14, 10), 0xc9a227, 0, 1.90, 0);
  return mergeGeometries(parts, false)!;
}
function rodGeometry(): THREE.BufferGeometry {
  // Rod angled forward (+z) from the hand, thin line and a bobber at the tip.
  const parts: THREE.BufferGeometry[] = [];
  put(parts, new THREE.CylinderGeometry(0.025, 0.035, 2.6, 6), 0x6b4a2a, 0, 0, 1.15, 0, -1.05);
  put(parts, new THREE.CylinderGeometry(0.012, 0.012, 3.4, 5), 0xdddddd, 0, -0.55, 3.1, 0, -1.35);
  put(parts, new THREE.SphereGeometry(0.11, 8, 6), 0xffd23e, 0, -0.75, 4.4);
  return mergeGeometries(parts, false)!;
}

export class FishingTournament implements System {
  private kit!: THREE.Mesh;
  private anglers!: THREE.InstancedMesh;
  private rods!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private gy = 2;
  private anglerX = new Float32Array(12);
  private anglerZ = new Float32Array(12);
  private anglerPhase = new Float32Array(12);
  private rivalScore = new Float32Array(RIVALS.length);
  private rivalNext = new Float32Array(RIVALS.length);
  private fishing = false;
  private left = 0;
  private bait = 0; // index into BAITS
  private phase: 'bait' | 'wait' = 'bait';
  private marker = 0; // 0..1 sweeping
  private markerDir = 1;
  private markerSpeed = 0.55;
  private catches = 0;
  private golden = 0;
  private baitCd = 0;
  private wasVisible = false;
  private lastHud = '';
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).fishingTournament = this;
    const mk = (top: number, pad: number) => {
      const d = document.createElement('div');
      d.style.cssText = `position:fixed;left:50%;top:${top}px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center${pad ? ';background:rgba(10,12,20,.55);border:1px solid rgba(255,210,62,.6);border-radius:10px;padding:8px 16px;white-space:pre' : ''}`;
      (document.getElementById('ui') ?? document.body).appendChild(d);
      return d;
    };
    this.hint = mk(0, 0); this.hint.style.top = 'auto'; this.hint.style.bottom = '96px';
    this.hud = mk(84, 1);
    try {
      const y = game.city.heightAt(PIER_X, 620);
      if (Number.isFinite(y) && y > 0.5) this.gy = y;
    } catch { /* pier deck fallback */ }
    const rng = mulberry32(298298);
    for (let i = 0; i < 12; i++) {
      this.anglerX[i] = PIER_X + (i % 2 === 0 ? -1.9 : 1.9) + (rng() - 0.5) * 0.4;
      this.anglerZ[i] = 566 + i * 10.2 + (rng() - 0.5) * 2;
      this.anglerPhase[i] = rng() * Math.PI * 2;
    }
    this.buildKit();
    this.anglers = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 12);
    this.anglers.name = 'fishing-anglers'; this.anglers.frustumCulled = false; this.anglers.visible = false;
    this.anglers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 12; i++) {
      const v = 0.8 + rng() * 0.35;
      this.anglers.setColorAt(i, this.tmp.setRGB(v, v * (0.92 + rng() * 0.15), v * 0.9));
    }
    if (this.anglers.instanceColor) this.anglers.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.anglers);
    this.rods = new THREE.InstancedMesh(rodGeometry(), mats.std({ vertexColors: true, roughness: 0.6 }), 13);
    this.rods.name = 'fishing-rods'; this.rods.frustumCulled = false; this.rods.visible = false;
    this.rods.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    game.gfx.scene.add(this.rods);
    this.placeRods();
  }

  private placeRods() {
    for (let i = 0; i < 12; i++) {
      this.pos.set(this.anglerX[i], this.gy + 1.2, this.anglerZ[i]);
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.scl.setScalar(1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.rods.setMatrixAt(i, this.mat);
    }
    this.scl.setScalar(0.001); this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0);
    this.rods.setMatrixAt(12, this.mat);
    this.rods.instanceMatrix.needsUpdate = true;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const y = this.gy;
    // Rod racks: two posts + rail + 3 rod tubes each, alternating pier sides.
    for (let i = 0; i < 10; i++) {
      const side = i % 2 === 0 ? -1.4 : 1.4, z = RACK_Z[i];
      put(parts, new THREE.BoxGeometry(0.09, 0.85, 0.09), 0x4a3a26, PIER_X + side, y + 0.42, z - 0.45);
      put(parts, new THREE.BoxGeometry(0.09, 0.85, 0.09), 0x4a3a26, PIER_X + side, y + 0.42, z + 0.45);
      put(parts, new THREE.BoxGeometry(0.08, 0.08, 1.05), 0x6b4a2a, PIER_X + side, y + 0.82, z);
      for (let r = 0; r < 3; r++)
        put(parts, new THREE.CylinderGeometry(0.03, 0.03, 1.3, 6), 0x8a6d3b, PIER_X + side, y + 0.45 + r * 0.22, z, 0, Math.PI / 2);
      // glowing marker ring so the rack reads on the dark pier
      const ring = new THREE.RingGeometry(0.85, 0.98, 24); ring.rotateX(-Math.PI / 2);
      ring.translate(PIER_X + side, y + 0.03, z); parts.push(tint(flat(ring), 0xffd23e));
    }
    // String-light canopy: 4 poles + striped awning strips + bulb spheres.
    for (const cz of [568, 596, 624, 652]) {
      for (const cx of [PIER_X - 3.4, PIER_X + 3.4]) put(parts, new THREE.CylinderGeometry(0.07, 0.09, 3.6, 7), 0x33373f, cx, y + 1.8, cz);
    }
    for (let s = 0; s < 8; s++) {
      const stripe = s % 2 === 0 ? 0xd93b4a : 0xf5eedd;
      put(parts, new THREE.BoxGeometry(7.2, 0.06, 1.05), stripe, PIER_X, y + 3.65, 570 + s * 12.5);
    }
    const rng = mulberry32(99);
    for (let i = 0; i < 28; i++) {
      const t = i / 27;
      put(parts, new THREE.SphereGeometry(0.12, 8, 6), 0xffd9a0, PIER_X - 3.2 + t * 6.4, y + 3.45, 568 + (i % 2) * 4 + Math.floor(i / 2) * 1.7 + rng() * 0.4);
    }
    // Leaderboard board at the north end, facing the pier (-x side).
    put(parts, new THREE.BoxGeometry(0.12, 2.2, 0.12), 0x4a3a26, PIER_X - 3.6, y + 1.1, 574);
    put(parts, new THREE.BoxGeometry(0.12, 2.2, 0.12), 0x4a3a26, PIER_X - 3.6, y + 1.1, 578);
    put(parts, new THREE.BoxGeometry(0.08, 1.6, 3.4), 0x2e4a3a, PIER_X - 3.6, y + 1.6, 576);
    for (let r = 0; r < 5; r++) put(parts, new THREE.BoxGeometry(0.03, 0.1, 2.6), 0xffe9c8, PIER_X - 3.52, y + 1.15 + r * 0.28, 576);
    // Bait stall at the south end: counter, buckets, sign.
    put(parts, new THREE.BoxGeometry(2.6, 0.95, 1.1), 0x7a5230, PIER_X + 3.2, y + 0.48, 676);
    put(parts, new THREE.BoxGeometry(2.8, 0.08, 1.3), 0x9a6d3f, PIER_X + 3.2, y + 0.99, 676);
    for (let b = 0; b < 3; b++) put(parts, new THREE.CylinderGeometry(0.32, 0.26, 0.45, 10), [0xb84a3a, 0x3a7ab8, 0xd9c23a][b], PIER_X + 2.4 + b * 0.8, y + 1.22, 676);
    put(parts, new THREE.BoxGeometry(0.09, 1.7, 0.09), 0x4a3a26, PIER_X + 2.2, y + 0.85, 674.4);
    put(parts, new THREE.BoxGeometry(0.09, 1.7, 0.09), 0x4a3a26, PIER_X + 4.2, y + 0.85, 674.4);
    put(parts, new THREE.BoxGeometry(2.2, 0.55, 0.08), 0xffd23e, PIER_X + 3.2, y + 2.05, 674.4);
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.08 }));
    this.kit.name = 'fishing-tournament-kit'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.game.gfx.scene.add(this.kit);
  }

  private open(): boolean { const t = this.game.gfx.timeOfDay; return t >= 19 && t < 23; }
  private nearestRack(): number {
    const p = this.game.player.position;
    let best = -1, bd = 3.2;
    for (let i = 0; i < 10; i++) {
      const d = Math.hypot(p.x - (PIER_X + (i % 2 === 0 ? -1.4 : 1.4)), p.z - RACK_Z[i]);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }
  private startRound() {
    if (this.game.player.cash < ENTRY) { this.game.bus.emit('toast', { big: 'EMPTY POCKETS', small: `Tournament entry is ${ENTRY} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -ENTRY, reason: 'fishing tournament entry' });
    this.fishing = true; this.left = ROUND_SECS; this.catches = 0; this.golden = 0;
    this.phase = 'bait'; this.bait = 0; this.marker = 0; this.markerDir = 1;
    for (let i = 0; i < RIVALS.length; i++) { this.rivalScore[i] = 0; this.rivalNext[i] = 6 + Math.random() * 12; }
    this.game.bus.emit('toast', { big: 'PIER FISHING TOURNAMENT', small: 'A/D pick bait, E to cast, E again in the green to strike' });
    this.game.bus.emit('mission', { kind: 'activity', id: 'fishingtournament', text: 'fishing tournament started' });
  }
  private endRound(won: boolean) {
    const hadGolden = this.golden;
    this.fishing = false; this.placeRods();
    if (won) {
      let rank = 1;
      for (let i = 0; i < RIVALS.length; i++) if (this.rivalScore[i] > this.catches) rank++;
      const pay = Math.round(350 - (rank - 1) * 33) + hadGolden * 100;
      this.game.bus.emit('cash', { amount: pay, reason: 'fishing tournament prize' });
      this.game.bus.emit('toast', { big: `TOURNAMENT WINNER - #${rank}!`, small: `+${pay} dollars (${this.catches} catches, ${hadGolden} golden)` });
    } else {
      this.game.bus.emit('toast', { big: 'ROUND OVER', small: `${this.catches} catches - needed ${CATCHES_TO_WIN} to win` });
    }
    this.game.bus.emit('mission', { kind: 'activity', id: 'fishingtournament', text: `fishing tournament ended: ${this.catches} catches` });
  }
  private cast() {
    this.phase = 'wait';
    this.marker = 0; this.markerDir = 1;
    this.markerSpeed = 0.5 + Math.random() * 0.35; // faster as the tide picks up
  }
  private strike() {
    const inGreen = this.marker > 0.44 && this.marker < 0.62;
    this.phase = 'bait';
    if (!inGreen) { this.game.bus.emit('toast', { big: 'MISS', small: 'The marker slipped past the green - recast' }); return; }
    // Fish tier: small / medium / golden. Bait must match.
    const roll = Math.random();
    const tier = roll < 0.45 ? 0 : roll < 0.8 ? 1 : 2;
    if (tier === 2 && this.bait !== 2) { this.game.bus.emit('toast', { big: 'GOLDEN ESCAPED', small: 'Only crab bait lands the golden catch' }); return; }
    if (tier !== this.bait) { this.game.bus.emit('toast', { big: 'WRONG BAIT', small: `${tier === 0 ? 'Small' : 'Medium'} fish turned up - ${BAITS[tier]} bait would have held it` }); return; }
    this.catches++;
    if (tier === 2) { this.golden++; this.game.bus.emit('toast', { big: 'GOLDEN CATCH!', small: 'A 100 dollar bonus fish - the crowd gasps' }); }
    else this.game.bus.emit('toast', { big: 'CAUGHT!', small: `${tier === 0 ? 'A small' : 'A medium'} fish - ${this.catches}/${CATCHES_TO_WIN}` });
    if (this.catches >= CATCHES_TO_WIN) this.endRound(true);
  }

  debug() {
    return {
      active: this.fishing, visible: this.wasVisible, anglers: this.anglers.visible ? 12 : 0,
      fishing: this.fishing, catches: this.catches, golden: this.golden, bait: BAITS[this.bait],
      phase: this.phase, open: this.open(), left: Math.ceil(this.left),
    };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, open = this.open();
    this.baitCd = Math.max(0, this.baitCd - dt);
    const dist = Math.hypot(p.x - PIER_X, p.z - 620);
    const visible = open && dist <= MAX_DIST;
    this.wasVisible = visible;
    this.kit.visible = this.anglers.visible = this.rods.visible = visible;
    if (!visible) {
      if (this.fishing) this.endRound(false);
      this.hint.style.opacity = '0'; this.hud.style.opacity = '0';
      return;
    }
    if (this.fishing && g.player.vehicle) this.endRound(false);

    // Anglers bob and lean into their casts; player rod rides the tide.
    for (let i = 0; i < 12; i++) {
      const lean = Math.sin(g.time * 0.7 + this.anglerPhase[i]) * 0.12;
      const bob = Math.abs(Math.sin(g.time * 1.6 + this.anglerPhase[i])) * 0.05;
      this.euler.set(lean, 0, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(this.anglerX[i], this.gy + bob, this.anglerZ[i]);
      this.scl.setScalar(1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.anglers.setMatrixAt(i, this.mat);
    }
    if (this.fishing) {
      const tide = Math.sin(g.time * 0.5) * 0.25;
      this.pos.set(p.x, p.y + 1.2, p.z);
      this.euler.set(this.phase === 'wait' ? tide : 0, Math.atan2(1, 1), 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.scl.setScalar(1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.rods.setMatrixAt(12, this.mat);
    }
    this.anglers.instanceMatrix.needsUpdate = true;
    this.rods.instanceMatrix.needsUpdate = true;

    // Rival leaderboard ticks.
    for (let i = 0; i < RIVALS.length; i++) {
      this.rivalNext[i] -= dt;
      if (this.rivalNext[i] <= 0) { this.rivalScore[i] += Math.random() < 0.7 ? 1 : 0; this.rivalNext[i] = 8 + Math.random() * 14; }
    }

    if (this.fishing) {
      this.left -= dt;
      if (this.left <= 0) { this.endRound(false); }
      else {
        if (this.phase === 'wait') {
          this.marker += this.markerDir * this.markerSpeed * dt;
          if (this.marker > 1) { this.marker = 1; this.markerDir = -1; }
          if (this.marker < 0) { this.marker = 0; this.markerDir = 1; }
        }
        if (g.input.pressed('KeyE')) {
          if (this.phase === 'bait') this.cast(); else this.strike();
        }
        if (this.phase === 'bait' && this.fishing) {
          if (g.input.pressed('KeyA')) this.bait = (this.bait + 2) % 3;
          if (g.input.pressed('KeyD')) this.bait = (this.bait + 1) % 3;
        }
        if (this.fishing) {
          let rank = 1;
          for (let i = 0; i < RIVALS.length; i++) if (this.rivalScore[i] > this.catches) rank++;
          const bar = this.phase === 'wait'
            ? `[${' '.repeat(Math.floor(this.marker * 20))}X${' '.repeat(19 - Math.floor(this.marker * 20))}]  green 44-62%`
            : `A/D bait: ${BAITS[this.bait].toUpperCase()} (worm=small, shrimp=medium, crab=golden)`;
          const line = `TOURNAMENT  ${Math.ceil(this.left)}s  catches ${this.catches}/${CATCHES_TO_WIN}  rank #${rank}  golden ${this.golden}\n${bar}`;
          if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
          this.hud.style.opacity = '1';
        } else this.hud.style.opacity = '0';
        this.hint.style.opacity = '0';
      }
      return;
    }
    this.hud.style.opacity = '0';

    // Idle interactions: rod rack entry, bait stall pack.
    const rack = g.player.vehicle ? -1 : this.nearestRack();
    const stallD = Math.hypot(p.x - (PIER_X + 3.2), p.z - 676);
    let action = '';
    if (stallD < 3.2) action = this.baitCd > 0 ? `Bait stall - ${Math.ceil(this.baitCd)}s` : `E - Bait pack - ${BAIT_COST} dollars, +10 HP`;
    else if (rack >= 0) action = `E - Enter tournament - ${ENTRY} dollars, 10 minutes`;
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (g.input.pressed('KeyE') && !g.player.vehicle) {
      if (stallD < 3.2 && this.baitCd <= 0) {
        if (g.player.cash < BAIT_COST) g.bus.emit('toast', { big: 'EMPTY POCKETS', small: `A bait pack costs ${BAIT_COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -BAIT_COST, reason: 'bait pack' });
          g.player.health = Math.min((g.player as any).maxHealth ?? 100, g.player.health + 10);
          this.baitCd = 30;
          g.bus.emit('toast', { big: 'FRESH BAIT', small: '+10 HP - worms, shrimp and crab, all lively' });
        }
      } else if (rack >= 0) this.startRound();
    }
  }
}
