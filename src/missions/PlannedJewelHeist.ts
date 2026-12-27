import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { BOARD_HOME, boardStop } from './boardPlace';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const FALLBACK = BOARD_HOME;
const ROUND_S = 240;
const BRIEF_HOLD = 2;
const LOCK_HOLD = 1;
const RAID_CHANCE = 0.35;
const CLEAN_CHANCE = 0.2;
const RAID_GRACE = 8;
const JEWEL = { x: 205, z: 123 };

interface StopDef { id: string; label: string; dx: number; dz: number; blurb: string }
const STOPS: StopDef[] = [
  { id: 'pickup', label: 'CREW PICKUP', dx: 0, dz: -20, blurb: 'Meet the crew and check the van.' },
  { id: 'lookout', label: 'LOOKOUT SPOT', dx: 24, dz: -29, blurb: 'Mark the museum sightlines.' },
  { id: 'decoy', label: 'DECOY POINT', dx: -11, dz: -30, blurb: 'Stage the decoy distraction.' },
  { id: 'getaway', label: 'GETAWAY ROUTE', dx: 20, dz: 16, blurb: 'Walk the getaway route twice.' },
];

interface StopState { def: StopDef; x: number; z: number; briefed: boolean; lost: boolean; raidRolled: boolean; raid: boolean; raidT: number; locked: boolean; clean: boolean }

export class PlannedJewelHeist implements System {
  static anchor = { x: FALLBACK.x, z: FALLBACK.z, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private boardPos = { ...FALLBACK };
  private boardTimer = 0;
  private state: 'idle' | 'planning' | 'armed' = 'idle';
  private stops: StopState[] = [];
  private idx = 0;
  private timeLeft = 0;
  private briefed = 0;
  private lost = 0;
  private bonus = 0;
  private crew: { role: string; name: string; cut: number; skill: number }[] = [];
  private approach = 'quiet';
  private ped: CharacterModel | null = null;
  private rival: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: FALLBACK.x, z: FALLBACK.z, color: '#ffd23f', size: 9 };
  private disposed = false;

  constructor(private game: Game) {
    (game as any).plannedJewelHeist = this;
    this.group.name = 'planned-jewel-heist';
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: FALLBACK.x, y: 0.06, z: FALLBACK.z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: FALLBACK.x, y: 0, z: FALLBACK.z, sx: 1.2, sy: 9, sz: 1.2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.loadBonus();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'plannedjewel', name: 'JEWEL PLAN', glyph: 'J', bg: '#c9a227',
          rows: () => [
            { t: 'Planned Jewel Heist', s: this.state === 'planning' ? `Briefing ${Math.min(this.idx + 1, 4)}/4 - ${Math.ceil(this.timeLeft)} s` : this.state === 'armed' ? `Finale armed - bonus ${this.bonus} dollars` : `Board at ${Math.round(this.boardPos.x)}, ${Math.round(this.boardPos.z)}`, c: '#ffd23f' },
            { t: this.state === 'planning' ? 'Planning round running' : 'Start a 4-minute planning round', s: `${PAY.petty} dollars per brief - ${PAY.job} dollars finish`, act: () => { if (this.state === 'idle') this.startRound(); } },
            { t: 'Crew', s: this.crew.length ? this.crew.map((c) => `${c.role} ${c.name} (${c.cut}%)`).join(' - ') : 'Picked from the Heist Planner board' },
            { t: 'Clean-plan bonus', s: `${this.bonus} dollars queued for the Vault of the Tide finale` },
          ],
        });
      } catch { /* phone optional */ }
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'planning') this.failRound('Busted - planning blown'); });
  }

  busy(): boolean { return this.state === 'planning' || this.state === 'armed'; }

  private planner(): any { return this.game.feature('HeistPlanner') ?? (gameAny(this.game)).heists ?? (gameAny(this.game)).heistPlanner; }
  private jewel(): any { return this.game.feature('JewelHeist') ?? (gameAny(this.game)).jewelHeist; }

  private pickCrew(): void {
    this.crew = [];
    let defs: any[] = [];
    try { defs = this.planner()?.list?.() ?? []; } catch { defs = []; }
    const first = defs[0];
    const roles = ['driver', 'hacker', 'gunman'];
    for (const role of roles) {
      const slot = first?.crew?.find((s: any) => s.role === role);
      const opts: any[] = slot?.options ?? [];
      const pick = opts.find((o) => o.skill === 4) ?? opts[0];
      this.crew.push(pick ? { role, name: pick.name, cut: pick.cut, skill: pick.skill } : { role, name: role === 'driver' ? 'Petra Voss' : role === 'hacker' ? 'Sable Quinn' : 'Briar Kade', cut: 14, skill: 4 });
    }
    try {
      const approach = first?.approaches?.[0] ?? 'quiet';
      const plan = this.planner()?.planFor?.(first.id);
      if (plan?.approach) this.approach = plan.approach; else this.approach = approach;
    } catch { /* defaults */ }
  }

  private startRound(): void {
    if (this.state === 'planning') return;
    const jewel = this.jewel();
    try { if (jewel?.debug?.().active) { this.game.hud.toast('JEWEL HEIST LIVE', 'The vault finale is already running - plan after it ends.'); return; } } catch { /* proceed */ }
    this.pickCrew();
    this.boardPos = this.readBoard();
    this.stops = STOPS.map((def) => ({ def, ...boardStop(this.boardPos, def.dx, def.dz), briefed: false, lost: false, raidRolled: false, raid: false, raidT: 0, locked: false, clean: false }));
    this.idx = 0; this.timeLeft = ROUND_S; this.briefed = 0; this.lost = 0; this.bonus = 0;
    this.state = 'planning';
    this.spawnCrewPed();
    this.game.bus.emit('mission', { kind: 'start', id: 'planned-jewel', text: 'Plan the museum jewel heist' });
    this.game.bus.emit('toast', { big: 'PLANNING ROUND', small: `4 stops in ${ROUND_S} s. Hold to brief each one - watch for rival raids.` });
  }

  private readBoard(): { x: number; z: number } {
    try {
      const b = this.planner()?.debug?.()?.board;
      if (b && typeof b.x === 'number' && typeof b.z === 'number') return { x: b.x, z: b.z };
    } catch { /* fall back */ }
    return { ...FALLBACK };
  }

  private current(): StopState | null { return this.state === 'planning' ? (this.stops[this.idx] ?? null) : null; }

  private spawnCrewPed(): void {
    this.removePed('crew');
    const s = this.current(); if (!s) return;
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('casual', true, () => 0.2 + this.idx * 0.13));
      m.object.position.set(s.x + 1.6, 0, s.z + 1.2);
      m.object.rotation.y = Math.atan2(-1.6, -1.2);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { /* ped optional */ }
  }

  private spawnRivalPed(): void {
    this.removePed('rival');
    const s = this.current(); if (!s) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.45));
      m.object.position.set(s.x - 1.8, 0, s.z - 1.4);
      m.object.rotation.y = Math.atan2(1.8, 1.4);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.rival = m;
    } catch { /* ped optional */ }
  }

  private removePed(which: 'crew' | 'rival'): void {
    const m = which === 'crew' ? this.ped : this.rival;
    if (!m) return;
    try { m.object.parent?.remove(m.object); } catch { /* detached */ }
    if (which === 'crew') this.ped = null; else this.rival = null;
  }

  private completeBrief(): void {
    const s = this.current(); if (!s || s.briefed || s.lost) return;
    s.briefed = true; this.briefed++;
    if (Math.random() < CLEAN_CHANCE) { s.clean = true; this.bonus += PAY.score; }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'jewel briefing: ' + s.def.id });
    this.game.bus.emit('toast', { big: `${s.def.label} BRIEFED`, small: `+${PAY.petty} dollars${s.clean ? ` - clean plan! +${PAY.score} dollars finale bonus` : ''}` });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(s.x, 1, s.z) });
    this.advance();
  }

  private advance(): void {
    this.removePed('crew'); this.removePed('rival');
    this.idx++;
    if (this.idx >= this.stops.length) { this.finishRound(); return; }
    const s = this.current()!;
    s.raidRolled = false; s.raid = false;
    this.spawnCrewPed();
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'planned-jewel', text: `${s.def.label} - ${s.def.blurb}` });
  }

  private lockDoor(): void {
    const s = this.current(); if (!s || !s.raid) return;
    s.raid = false; s.locked = true;
    this.removePed('rival');
    this.game.bus.emit('toast', { big: 'RIVAL LOCKED OUT', small: 'Door held. Finish the briefing.' });
    this.game.bus.emit('crime', { kind: 'rival-lockout', heat: 10, position: this.game.player.position.clone() });
  }

  private loseStop(): void {
    const s = this.current(); if (!s) return;
    s.lost = true; s.raid = false; this.lost++;
    this.game.bus.emit('toast', { big: 'RIVAL TOOK THE STOP', small: `${s.def.label} is blown - move to the next stop.` });
    this.advance();
  }

  private finishRound(): void {
    this.state = 'armed';
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'jewel plan complete' });
    const jewel = this.jewel();
    let live = false;
    try { live = jewel?.debug?.().active === true; } catch { /* idle */ }
    try { if (!live && typeof jewel?.arm === 'function') jewel.arm({ bonus: this.bonus, crew: this.crew, approach: this.approach }); } catch { /* no arm API - arming is local */ }
    (this.game as any).plannedJewelArmed = { bonus: this.bonus, crew: this.crew, approach: this.approach, at: this.game.time, lost: this.lost, briefed: this.briefed };
    this.saveBonus();
    this.game.bus.emit('mission', { kind: 'pass', id: 'planned-jewel' });
    this.game.bus.emit('toast', { big: 'JEWEL FINALE ARMED', small: `+${PAY.job} dollars. Crew cuts locked: ${this.crew.map((c) => `${c.name} ${c.cut}%`).join(', ')}${this.bonus ? `. Clean bonus ${this.bonus} dollars` : ''}. Head to the Vault of the Tide at ${JEWEL.x}, ${JEWEL.z}.` });
  }

  private failRound(reason: string): void {
    if (this.state !== 'planning') return;
    this.state = 'idle';
    this.removePed('crew'); this.removePed('rival');
    this.game.bus.emit('mission', { kind: 'fail', id: 'planned-jewel' });
    this.game.hud.toast('PLAN FAILED', reason);
    this.setHud('');
  }

  private loadBonus(): void { try { this.bonus = Number(JSON.parse(localStorage.getItem('havocbay-planned-jewel') ?? '{}').bonus) || 0; } catch { this.bonus = 0; } }
  private saveBonus(): void { try { localStorage.setItem('havocbay-planned-jewel', JSON.stringify({ bonus: this.bonus, crew: this.crew })); } catch { /* private mode */ } }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const nearBoard = (cam.x - this.boardPos.x) ** 2 + (cam.z - this.boardPos.z) ** 2 < 300 * 300;
    if (this.state === 'idle' && !nearBoard) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.boardTimer -= dt;
    if (this.boardTimer <= 0) { this.boardTimer = 0.5; const b = this.readBoard(); if (Math.abs(b.x - this.boardPos.x) > 2 || Math.abs(b.z - this.boardPos.z) > 2) this.boardPos = b; }
    this.ring.set(this.boardPos.x, 0.06, this.boardPos.z, this.state === 'planning' ? 2.2 + Math.sin(this.game.time * 4) * 0.25 : 2.2);
    this.beam.setTRS(this.boardPos.x, 0, this.boardPos.z, 1.2, 9, 1.2);
    this.ring.setVisible(this.state !== 'armed');
    this.beam.setVisible(this.state !== 'armed');

    if (this.state === 'armed') {
      this.blip.x = JEWEL.x; this.blip.z = JEWEL.z; this.blip.color = '#ff5a4a';
      this.game.frameBlips.push(this.blip);
      this.setHud(`JEWEL FINALE ARMED - Vault of the Tide ${JEWEL.x}, ${JEWEL.z} - bonus ${this.bonus} dollars`);
      return;
    }
    if (this.state !== 'planning') {
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - this.boardPos.x) ** 2 + (p.z - this.boardPos.z) ** 2 < 25) {
        (this.game as any).interact?.offer({ id: 'planned-jewel-board', x: this.boardPos.x, y: 1, z: this.boardPos.z, r: 5, priority: 3, label: `Plan the jewel heist - ${ROUND_S} s round`, act: () => this.startRound() });
      }
      this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.failRound('Time ran out - the plan went stale'); return; }
    const s = this.current(); if (!s) return;
    const p = this.game.player.position;
    const dist2 = (p.x - s.x) ** 2 + (p.z - s.z) ** 2;
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = s.raid ? '#ff3b30' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    if (this.ped && dist2 < 144) this.ped.update(dt);
    if (this.rival && dist2 < 144) this.rival.update(dt);
    // Rival raid rolls once, on first arrival.
    if (!s.raidRolled && dist2 < 64) {
      s.raidRolled = true;
      if (Math.random() < RAID_CHANCE) { s.raid = true; s.raidT = RAID_GRACE; this.spawnRivalPed(); this.game.bus.emit('toast', { big: 'RIVAL CREW!', small: 'Hold to lock the door - 8 s before they take the stop.' }); }
    }
    if (s.raid) {
      s.raidT -= dt;
      if (dist2 < 25 && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({ id: 'planned-jewel-lock', x: s.x, y: 1, z: s.z, r: 5, priority: 9, hold: LOCK_HOLD, label: `HOLD - LOCK THE DOOR (${Math.ceil(s.raidT)} s)`, act: () => this.lockDoor() });
      }
      if (s.raidT <= 0) this.loseStop();
      this.setHud(`STOP ${this.idx + 1}/4 ${s.def.label} - RIVAL RAID ${Math.ceil(s.raidT)} s - lock the door!`);
      return;
    }
    if (dist2 < 25 && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({ id: 'planned-jewel-brief', x: s.x, y: 1, z: s.z, r: 5, priority: 8, hold: BRIEF_HOLD, label: `HOLD - BRIEF: ${s.def.label} - ${s.def.blurb} (+${PAY.petty})`, act: () => this.completeBrief() });
    }
    this.setHud(`STOP ${this.idx + 1}/4 ${s.def.label} - ${Math.ceil(this.timeLeft)} s - ${s.def.blurb} - briefed ${this.briefed} - bonus ${this.bonus}`);
  }

  debug() {
    return { active: this.state !== 'idle', visible: this.group.visible, state: this.state, stop: this.idx, briefed: this.briefed, lost: this.lost, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), bonus: this.bonus, raid: this.current()?.raid ?? false, board: { x: this.boardPos.x, z: this.boardPos.z }, crew: this.crew.map((c) => c.name) };
  }

  dispose(): void {
    this.disposed = true;
    this.removePed('crew'); this.removePed('rival');
    this.hud?.remove();
    this.ring.remove(); this.beam.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).plannedJewelHeist;
    delete (this.game as any).plannedJewelArmed;
  }
}

function gameAny(g: Game): any { return g as any; }
