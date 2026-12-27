import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { groundY } from '../ai/PedTypes';

/**
 * S1049 Bribe the Beat - talk a cop out of a star.
 *
 * City-wide (no anchor). Phone app BRIBE THE BEAT: hail the nearest beat cop
 * (a real police ped from game.pedestrians, else a spawned one), get a blip,
 * walk over, and pick a price in a dialogue: 20 dollars for a warning, 100 for
 * half a star, 300 for a full star. Refused at zero stars (10 s cooldown).
 * Bribes never add heat. Open 10:00-22:00; without game.dialogue the hail
 * falls back to a toast-only warning.
 */

const OPEN_H = 10, CLOSE_H = 22;
const BLIP_TTL_S = 90, REFUSE_CD_S = 10, NEAR_M = 7, SCAN_M = 150, SPAWN_M = 14;
const TIERS = [
  { value: 'warn', label: 'Take a warning', cost: 20, heat: 0, note: 'no heat change' },
  { value: 'half', label: 'Half a star', cost: 100, heat: -50, note: '0.5 star off' },
  { value: 'full', label: 'A full star', cost: 300, heat: -100, note: '1 star off' },
] as const;

interface PhoneRow { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }

export class BribeTheBeat implements System {
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private acc = 1; // first scan at once
  private talking = false;
  private cooldownUntil = 0;
  private blipUntil = 0;
  private blip: Blip = { x: 0, z: 0, color: '#3377ff', size: 10 };
  private targetX = 0;
  private targetZ = 0;
  private hasTarget = false;
  private copDist = -1; // -1 = no beat cop found on last scan
  private copIsSpawned = false;
  private group = new THREE.Group();
  private spawned: CharacterModel | null = null;
  private spawnedAt = { x: 0, z: 0 };
  private wasOpen = false;

  constructor(private game: Game) {
    (game as any).bribeTheBeat = this;
    this.group.name = 'bribe-the-beat';
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#8fb7ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({ key: 'bribebeat', name: 'BRIBE THE BEAT', glyph: 'B', bg: '#1d3f7a', rows: () => this.rows() });
      }
    } catch { /* phone app is optional */ }
  }

  // ------------------------------------------------------------ helpers
  private wanted(): { level: number; addHeat?: (h: number) => void } | undefined {
    const w = (this.game as any).wanted;
    return w && typeof w.level === 'number' ? w : undefined;
  }

  private level(): number { return this.wanted()?.level ?? 0; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private cooling(): boolean { return this.game.time < this.cooldownUntil; }

  private blipActive(): boolean { return this.hasTarget && this.game.time < this.blipUntil; }

  private snd(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* audio optional */ }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  // ------------------------------------------------------------ cop scan (1 Hz)
  private scan(): void {
    const pp = this.game.player.position;
    let best: THREE.Vector3 | null = null;
    let bestD = SCAN_M;
    const peds: any[] = (this.game as any).pedestrians?.peds ?? [];
    for (const p of peds) {
      if (!p || p.alive === false || p.kind !== 'police' || !p.position) continue;
      const d = Math.hypot(p.position.x - pp.x, p.position.z - pp.z);
      if (d < bestD) { bestD = d; best = p.position; }
    }
    if (best) {
      this.copDist = bestD; this.copIsSpawned = false;
      this.targetX = best.x; this.targetZ = best.z; this.hasTarget = true;
      return;
    }
    if (this.spawned) {
      const d = Math.hypot(this.spawnedAt.x - pp.x, this.spawnedAt.z - pp.z);
      if (d <= 60) { this.copDist = d; this.copIsSpawned = true; this.targetX = this.spawnedAt.x; this.targetZ = this.spawnedAt.z; this.hasTarget = true; return; }
      this.removeSpawned(); // player walked away: next hail spawns a fresh beat cop
    }
    this.copDist = -1; this.hasTarget = false;
  }

  private spawnCop(): boolean {
    this.removeSpawned();
    const pp = this.game.player.position;
    const fx = Math.sin(this.game.player.facing), fz = Math.cos(this.game.player.facing);
    const x = pp.x + fx * SPAWN_M, z = pp.z + fz * SPAWN_M;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false));
      m.object.position.set(x, groundY(x, z), z);
      m.object.rotation.y = Math.atan2(pp.x - x, pp.z - z);
      m.whenReady.then(() => { if (!this.disposed && this.spawned === m) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
      this.group.add(m.object);
      this.game.gfx.scene.add(this.group);
      this.spawned = m; this.spawnedAt = { x, z };
      this.copDist = SPAWN_M; this.copIsSpawned = true;
      this.targetX = x; this.targetZ = z; this.hasTarget = true;
      return true;
    } catch { this.spawned = null; return false; }
  }

  private removeSpawned(): void {
    if (!this.spawned) return;
    this.group.remove(this.spawned.object);
    this.spawned = null;
  }

  // ------------------------------------------------------------ flow
  private hail(): void {
    if (this.disposed || this.talking) return;
    if (this.cooling()) { this.game.hud.toast('COP IS NOT TALKING', `wait ${Math.ceil(this.cooldownUntil - this.game.time)} s`); return; }
    if (!this.open()) { this.game.hud.toast('BEATS OFF DUTY', `bribes run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.hasTarget || this.copDist < 0 || this.copDist > SCAN_M) {
      if (!this.spawnCop()) { this.game.hud.toast('NO BEAT COP', 'no officer on this beat right now'); return; }
    }
    this.blip.x = this.targetX; this.blip.z = this.targetZ;
    this.blipUntil = this.game.time + BLIP_TTL_S;
    this.snd('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
    this.game.hud.toast('BEAT COP BLIPPED', `${Math.round(this.copDist)} m - walk to the blue blip`);
  }

  private async talk(): Promise<void> {
    if (this.disposed || this.talking) return;
    const dialogue = (this.game as any).dialogue;
    if (!dialogue || typeof dialogue.play !== 'function') { this.toastOnlyWarning(); return; }
    if (!this.open()) { this.game.hud.toast('BEATS OFF DUTY', `bribes run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.cooling()) { this.game.hud.toast('COP IS NOT TALKING', `wait ${Math.ceil(this.cooldownUntil - this.game.time)} s`); return; }
    this.talking = true;
    try {
      const pick = await dialogue.play([
        { who: 'officer', text: `Hands where I can see them... or is this about the usual arrangement?` },
        { who: 'player', text: 'I just want to talk it through, officer. Quietly.', choice: [
          { label: 'Take a warning - 20 dollars', value: 'warn' },
          { label: 'Half a star - 100 dollars', value: 'half' },
          { label: 'A full star - 300 dollars', value: 'full' },
          { label: 'Not worth it', value: 'leave' },
        ] },
        { who: 'officer', text: 'We will see about that.' },
      ], { letterbox: false });
      if (this.disposed) return;
      if (pick === 'leave' || pick === null || pick === undefined) return;
      this.applyPick(pick);
    } catch { /* dialogue may be torn down mid-talk */ }
    finally { this.talking = false; }
  }

  private applyPick(value: string): void {
    const tier = TIERS.find((t) => t.value === value);
    if (!tier) return;
    const w = this.wanted();
    if (!w || this.level() <= 0) {
      this.cooldownUntil = this.game.time + REFUSE_CD_S;
      this.game.hud.toast('NO HEAT TO SELL', 'you are not wanted - the officer walks away');
      this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      return;
    }
    if (this.game.player.cash < tier.cost) {
      this.cooldownUntil = this.game.time + REFUSE_CD_S;
      this.game.hud.toast('SHORT ON CASH', `${tier.cost} dollars needed - try again in ${REFUSE_CD_S} s`);
      this.snd('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      return;
    }
    this.game.bus.emit('cash', { amount: -tier.cost, reason: 'bribe the beat' });
    if (tier.heat !== 0 && typeof w.addHeat === 'function') w.addHeat(tier.heat);
    this.blipUntil = 0;
    this.snd('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.55);
    this.game.hud.toast('POCKETED', `${tier.label} - ${tier.cost} dollars (${tier.note})`);
  }

  /** No dialogue system: a toast-only warning, never adds heat. */
  private toastOnlyWarning(): void {
    if (this.level() <= 0) { this.cooldownUntil = this.game.time + REFUSE_CD_S; this.game.hud.toast('NO HEAT TO SELL', 'you are not wanted'); return; }
    if (this.game.player.cash < 20) { this.game.hud.toast('SHORT ON CASH', '20 dollars needed for a warning'); return; }
    this.game.bus.emit('cash', { amount: -20, reason: 'bribe the beat (warning)' });
    this.game.hud.toast('WARNING GIVEN', '20 dollars - no heat change');
  }

  // ------------------------------------------------------------ phone
  private rows(): PhoneRow[] {
    if (this.disposed) return [{ t: 'Bribe the Beat closed', dim: true }];
    if (!this.hasTarget && this.copDist < 0) this.scan();
    const lvl = this.level();
    const rows: PhoneRow[] = [];
    rows.push({
      t: lvl > 0 ? `${'★'.repeat(lvl)} Wanted` : 'Clean - no heat',
      s: this.open() ? `open ${OPEN_H}:00-${CLOSE_H}:00 · ${this.game.player.cash} dollars` : `closed - open ${OPEN_H}:00-${CLOSE_H}:00`,
      c: lvl > 0 ? '#ff6b6b' : '#8fb7ff',
    });
    rows.push({
      t: this.copDist >= 0 ? `Nearest beat cop - ${Math.round(this.copDist)} m${this.copIsSpawned ? ' (spawned)' : ''}` : 'No beat cop nearby',
      s: this.copDist >= 0 ? 'hail him for a blue blip' : 'hail to send one to your street',
      c: '#8fb7ff', act: () => this.hail(),
    });
    rows.push({
      t: 'Hail the beat cop',
      s: this.blipActive() ? `blip on - ${Math.max(0, Math.round(this.blipUntil - this.game.time))} s left` : this.cooling() ? `cooldown - ${Math.ceil(this.cooldownUntil - this.game.time)} s` : 'blip him, walk over, pick a price',
      c: '#ffd23f', dim: this.cooling() || !this.open(),
      act: () => this.hail(),
    });
    for (const tier of TIERS) {
      rows.push({
        t: `${tier.label} - ${tier.cost} dollars`,
        s: lvl <= 0 ? 'refused: you are not wanted' : tier.note,
        c: '#9be15d', dim: lvl <= 0 || this.game.player.cash < tier.cost || this.cooling() || !this.open(),
        act: () => { if (this.blipActive() && Math.hypot(this.game.player.position.x - this.targetX, this.game.player.position.z - this.targetZ) <= NEAR_M) void this.talk(); else this.hail(); },
      });
    }
    return rows;
  }

  // ------------------------------------------------------------ loop
  update(dt: number): void {
    if (this.disposed) return;
    const phone = (this.game as any).phone;
    const openNow = !!phone?.open && phone?.app === 'bribebeat';
    if (openNow && !this.wasOpen) this.scan();
    this.wasOpen = openNow;

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.scan(); }

    if (this.spawned && this.game.gfx.camera.position.distanceTo(this.spawned.object.position) < 120) {
      try { this.spawned.update(dt); } catch { /* anim optional */ }
    }

    if (this.blipActive()) {
      this.blip.x = this.targetX; this.blip.z = this.targetZ;
      this.game.frameBlips.push(this.blip);
      const d = Math.hypot(this.game.player.position.x - this.targetX, this.game.player.position.z - this.targetZ);
      if (!this.talking && !this.cooling() && !this.game.dead && !this.game.player.vehicle && d <= NEAR_M) {
        (this.game as any).interact?.offer({
          id: 'bribe-beat', x: this.targetX, y: 1, z: this.targetZ, r: NEAR_M, priority: 4,
          label: 'Bribe the beat cop', act: () => void this.talk(),
        });
      }
      this.setHud(this.cooling() ? `BRIBE - officer cooling off ${Math.ceil(this.cooldownUntil - this.game.time)} s` : `BRIBE THE BEAT - ${Math.round(d)} m to the blipped cop`);
    } else if (this.cooling()) {
      this.setHud(`BRIBE - officer cooling off ${Math.ceil(this.cooldownUntil - this.game.time)} s`);
    } else {
      this.setHud('');
    }
  }

  busy(): boolean { return this.talking || this.blipActive(); }

  debug() {
    return {
      active: this.talking || this.blipActive() || this.cooling(),
      visible: this.wasOpen || this.blipActive() || !!this.spawned,
      wanted: this.level(),
      open: this.open(),
      copDist: this.copDist,
      copIsSpawned: this.copIsSpawned,
      cooling: this.cooling(),
      talking: this.talking,
      blip: this.blipActive(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.talking = false;
    this.blipUntil = 0;
    this.removeSpawned();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).bribeTheBeat;
  }
}
