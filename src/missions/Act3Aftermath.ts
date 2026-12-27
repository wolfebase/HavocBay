import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

/**
 * S479 [D5] - Aftermath of the Tide Turns: the city remembers your ending.
 *
 * Act 3 (docs/MASTER_PLAN.md 4.6) writes `story.act3Choice` ('run' | 'own')
 * through the Profile namespace `story`. This system reads it once per
 * in-game day (on the forward 07:00 crossing, so showreel clock jumps do
 * not farm days) and applies lasting, visible consequences without adding
 * a venue:
 *
 *  run  - Mama Corva's job offers pay 10% less, wanted heat decays 20%
 *         slower, and a gold RUNNER chip shows in the HUD.
 *  own  - Rust Docks jobs pay 10% more, the daily raid chance for owned
 *         fronts is published as 6% (see raidChance()), and a gold Corva
 *         statue stands at (-287, 41) paying a 40 dollar daily tip.
 *
 * Job pay is adjusted by a correction `cash` event on the `mission:` payout
 * (the payout itself is emitted after Missions clears its run, so the
 * mission is remembered from the `mission` start event). Wanted decay is
 * compensated by restoring a quarter of each observed heat drop while
 * still wanted, which nets the decay to 80% of normal. If Act 3 has not
 * been finished the system is inert: no draws, no offers, no toasts.
 */
type Choice = 'run' | 'own' | '';

const STATUE_X = -287;
const STATUE_Z = 41;
const TIP_DOLLARS = 40;
const OFFER_RANGE = 4;

export class Act3Aftermath implements System {
  private game: Game;
  private choice: Choice = '';
  private daySeq = 0;
  private prevTod: number;
  private pendingMissionId = '';
  private pendingContact = '';
  private pendingGiverX = 0;
  private pendingGiverZ = 0;
  private tipDay = -1;
  private heatSample = 0;
  private prevHeat = 0;
  private blipTimer = 0;
  private statue!: THREE.Mesh;
  private chip: HTMLElement | null = null;
  private chipVisible = false;

  constructor(game: Game) {
    this.game = game;
    (game as any).act3Aftermath = this;
    this.prevTod = game.gfx.timeOfDay;
    this.buildStatue();
    this.buildChip();
    this.readChoice();
    game.bus.on('mission', (e) => this.onMission(e.kind, e.id));
    game.bus.on('cash', (e) => this.onCash(e.amount, e.reason));
  }

  // ------------------------------------------------------------------ state
  private profile() {
    try { return (this.game as any).profile as { get: <T>(ns: string, key: string, def: T) => T; set: (ns: string, key: string, value: unknown) => boolean } | undefined; } catch { return undefined; }
  }

  private readChoice(): Choice {
    const p = this.profile();
    if (!p) return '';
    const done: unknown = p.get('story', 'act3Done', false);
    const choice: unknown = p.get('story', 'act3Choice', '');
    if (!done) return '';
    return choice === 'run' || choice === 'own' ? choice : '';
  }

  private announceFirstDay(): void {
    if (!this.choice) return;
    const p = this.profile();
    const announced: unknown = p?.get('act3aftermath', 'announcedFor', '');
    if (announced === this.choice) return;
    if (p) p.set('act3aftermath', 'announcedFor', this.choice);
    if (this.choice === 'run') {
      this.game.hud.toast('THE CITY REMEMBERS', 'You ran. Corva still collects - her jobs pay 10% less and heat cools slower.');
    } else {
      this.game.hud.toast('THE CITY REMEMBERS', 'Wren is down and the docks are yours. Rust Docks jobs pay 10% more - find the statue.');
    }
  }

  /** Pay multiplier for a job from `contact` given at (x, z). */
  payFactor(contact: string, x: number, z: number): number {
    if (this.choice === 'run' && contact === 'corva') return 0.9;
    if (this.choice === 'own' && this.isDocks(x, z)) return 1.1;
    return 1;
  }

  /** Daily raid chance for owned fronts after the ending. */
  raidChance(): number {
    return this.choice === 'own' ? 0.06 : 0.12;
  }

  private isDocks(x: number, z: number): boolean {
    try {
      const d = this.game.city.districtAt(x, z) as { key?: string } | undefined;
      return d?.key === 'docks';
    } catch { return x < -246; }
  }

  // ------------------------------------------------------------- bus hooks
  private onMission(kind: string, id: string): void {
    if (kind === 'start' && id) {
      const def = (this.game as any).missions?.defs?.find((d: { id: string }) => d.id === id);
      if (def) {
        this.pendingMissionId = id;
        this.pendingContact = def.contact ?? '';
        this.pendingGiverX = def.giver?.x ?? 0;
        this.pendingGiverZ = def.giver?.z ?? 0;
      }
    } else if (kind === 'pass' || kind === 'fail' || kind === 'abandon') {
      if (id === this.pendingMissionId) this.pendingMissionId = '';
    }
  }

  private onCash(amount: number, reason: string): void {
    if (!this.pendingMissionId || !reason.startsWith('mission:') || amount <= 0) return;
    const factor = this.payFactor(this.pendingContact, this.pendingGiverX, this.pendingGiverZ);
    const id = this.pendingMissionId;
    this.pendingMissionId = '';
    if (factor === 1) return;
    const delta = Math.round(amount * (factor - 1));
    if (delta === 0) return;
    this.game.bus.emit('cash', { amount: delta, reason: `act3-aftermath:${id}` });
    if (delta < 0) this.game.hud.toast('CORVA TAKES HER CUT', `${-delta} dollars held back on a Corva job`);
    else this.game.hud.toast('DOCKS DIVIDEND', `+${delta} dollars - the docks pay better now`);
  }

  // ----------------------------------------------------------------- statue
  private coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    const c = new THREE.Color(color);
    const arr = new Float32Array(g.attributes.position.count * 3);
    for (let i = 0; i < arr.length; i += 3) { arr[i] = c.r; arr[i + 1] = c.g; arr[i + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private buildStatue(): void {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number, ry = 0) => {
      geo.rotateY(ry);
      geo.translate(x, y, z);
      parts.push(this.coloured(geo, color));
    };
    // Pedestal: stone base, steps, gold plaque.
    add(new THREE.BoxGeometry(2.6, 0.5, 2.6), 0x8a8f96, 0, 0.25, 0);
    add(new THREE.BoxGeometry(2.0, 0.6, 2.0), 0x6e737a, 0, 0.8, 0);
    add(new THREE.BoxGeometry(1.6, 0.25, 1.6), 0x9aa0a8, 0, 1.22, 0);
    // The figure: coat, head, one arm raised with a lantern.
    add(new THREE.BoxGeometry(0.9, 1.6, 0.5), 0xc9a227, 0, 2.15, 0);
    add(new THREE.BoxGeometry(0.9, 0.7, 0.5), 0x8a6d1a, 0, 1.55, 0);
    add(new THREE.SphereGeometry(0.32, 10, 8), 0xd9b48a, 0, 3.2, 0);
    add(new THREE.CylinderGeometry(0.42, 0.42, 0.12, 12), 0x3a2f1a, 0, 3.52, 0);
    add(new THREE.BoxGeometry(0.28, 0.9, 0.28), 0xc9a227, -0.6, 2.5, 0);
    add(new THREE.BoxGeometry(0.28, 1.1, 0.28), 0xc9a227, 0.62, 2.75, 0, 0.5);
    add(new THREE.BoxGeometry(0.34, 0.44, 0.34), 0xffd45a, 0.85, 3.45, 0);
    add(new THREE.BoxGeometry(1.4, 0.5, 0.08), 0xffd45a, 0, 0.55, 1.32);
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!merged) { this.statue = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xc9a227 })); }
    else {
      this.statue = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.55 }));
    }
    this.statue.name = 'act3-statue';
    this.statue.castShadow = false;
    this.statue.receiveShadow = false;
    this.statue.matrixAutoUpdate = false;
    let y = 0.18;
    try { y = this.game.city.heightAt(STATUE_X, STATUE_Z); } catch { /* slab default */ }
    this.statue.position.set(STATUE_X, y, STATUE_Z);
    this.statue.updateMatrix();
    this.statue.visible = false;
    this.game.gfx.scene.add(this.statue);
  }

  private buildChip(): void {
    try {
      this.chip = document.createElement('div');
      this.chip.id = 'act3-runner-chip';
      this.chip.textContent = '★ RUNNER';
      this.chip.style.cssText = 'color:#ffd45a;font-weight:700;letter-spacing:.12em;text-shadow:0 0 8px rgba(255,212,90,.7);display:none;padding:2px 6px;';
      this.game.hud.region('tr').appendChild(this.chip);
    } catch { this.chip = null; }
  }

  private setChipVisible(v: boolean): void {
    if (v === this.chipVisible) return;
    this.chipVisible = v;
    if (this.chip) this.chip.style.display = v ? 'block' : 'none';
  }

  // ----------------------------------------------------------------- update
  update(dt: number): void {
    const tod = this.game.gfx.timeOfDay;
    // Forward 07:00 crossing only, so showreel clock jumps do not farm days.
    if (this.prevTod < 7 && tod >= 7 && tod - this.prevTod < 2) {
      this.daySeq++;
      const next = this.readChoice();
      if (next !== this.choice) {
        this.choice = next;
        (this.game as any).act3RaidChance = this.raidChance();
      }
      if (this.choice) this.announceFirstDay();
    }
    this.prevTod = tod;

    // Late first sight (choice written while the clock was already past 07:00).
    if (!this.choice && this.daySeq === 0 && this.heatSample <= 0) {
      const next = this.readChoice();
      if (next) { this.choice = next; (this.game as any).act3RaidChance = this.raidChance(); }
    }

    if (!this.choice) { this.setChipVisible(false); this.statue.visible = false; return; }

    this.statue.visible = this.choice === 'own';
    this.setChipVisible(this.choice === 'run');

    // wanted heat decays 20% slower for a runner: restore a quarter of
    // each observed drop while still wanted, netting 80% of normal decay.
    this.heatSample -= dt;
    if (this.heatSample <= 0) {
      this.heatSample = 0.1;
      const w = this.game.wanted;
      if (w && w.level > 0 && this.prevHeat > 0 && w.heat < this.prevHeat && w.heat > 0
        && this.prevHeat - w.heat < this.prevHeat * 0.5 && this.choice === 'run') {
        w.heat = Math.min(599, w.heat + (this.prevHeat - w.heat) * 0.25);
      }
      if (w) this.prevHeat = w.heat;
    }

    if (this.choice !== 'own') return;
    const p = this.game.player;
    if (!p) return;
    const dx = p.position.x - STATUE_X, dz = p.position.z - STATUE_Z;
    const dist2 = dx * dx + dz * dz;
    if (dist2 > 360000) return; // > 600 m: no blip, no offer
    this.blipTimer -= dt;
    if (this.blipTimer <= 0) {
      this.blipTimer = 1;
      this.game.frameBlips.push({ x: STATUE_X, z: STATUE_Z, color: '#ffd45a', size: 12 });
    }
    if (dist2 > OFFER_RANGE * OFFER_RANGE || this.tipDay === this.daySeq) return;
    const interact = (this.game as any).interact;
    if (!interact?.offer) return;
    interact.offer({
      id: 'act3-statue-tip', x: STATUE_X, y: 1.2, z: STATUE_Z, r: OFFER_RANGE, priority: 4,
      label: `TIP THE CORVA STATUE - ${TIP_DOLLARS} dollars`,
      act: () => {
        this.tipDay = this.daySeq;
        this.game.bus.emit('cash', { amount: TIP_DOLLARS, reason: 'act3-statue-tip' });
        this.game.hud.toast('THE DOCKS THANK YOU', `+${TIP_DOLLARS} dollars from the statue fund`);
      },
    });
  }

  debug() {
    return { active: this.choice !== '', visible: this.statue.visible || this.chipVisible, choice: this.choice, day: this.daySeq };
  }
}
