import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

/**
 * S800 [K1] Skill Passport Pro - one card, five skills, daily bonus.
 *
 * A phone app (key skillpassportpro) and an interact offer at the town
 * square (-128,-108) start a 3-minute check-in: five skill desks in order
 * (driving, shooting, stamina, flying, stealth) are blipped one at a time.
 * Hold to work 1 s at a desk to stamp it (+PAY.petty). A stamp can come
 * back missing (35% per desk): hold 1 s again to re-stamp it, or lose the
 * desk when the clock runs out. Finish all five in time for +PAY.job and
 * the one-day skill bonus (+2 in every skill, until the next 06:00 wrap).
 * A 20% roll at start makes a full (double) card: every payout doubles.
 * Extends SkillPassport only by reading its debug() stamp total (?.), and
 * Skills only through its (skills as any).award() precedent (?.).
 * Perf: one blip, one deduped bc HUD line, 1 Hz poll, <=7 draw calls.
 */
const CX = -128, CZ = -108, NEAR = 320;
const SKILLS = ['driving', 'shooting', 'stamina', 'flying', 'stealth'] as const;
type SkillName = (typeof SKILLS)[number];
const COLORS: Record<SkillName, number> = {
  driving: 0xffd23f, shooting: 0xff6a5a, stamina: 0x3cdc5a, flying: 0x5aa8ff, stealth: 0xb48aff,
};
const RUN_S = 180, MISS_CHANCE = 0.35, DOUBLE_CHANCE = 0.2, BONUS_PER_SKILL = 2;
const STORAGE_KEY = 'havocbay-skill-passport-pro';

interface Desk { name: SkillName; x: number; z: number; ring: InstHandle; state: 'pending' | 'missing' | 'stamped' | 'lost'; }

export class SkillPassportPro implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // kiosk + five desks: run-only, hidden at rest
  private mainRing!: InstHandle;
  private desks: Desk[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private state: 'idle' | 'running' | 'done' = 'idle';
  private stoppedHud = false;
  private idx = 0;
  private deadline = 0;
  private doubleCard = false;
  private stamped = 0;
  private misses = 0;
  private lastDayGuard = 0;
  private bonusActive = false;
  private bonusClaimedDay = -1;
  private prevHour = -1;
  private pollAcc = 0;
  private disposed = false;
  private lastFinishPay = 0;
  private runs = 0;
  private bonuses = 0;

  constructor(private game: Game) {
    (game as any).skillPassportPro = this;
    this.group.name = 'skill-passport-pro';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    // At rest: one PASSPORT sign + a 2.5 m ring only; kiosk/desks appear in startRun().
    props.add(this.group, 'sign', { x: CX + 3.4, z: CZ, rotY: -Math.PI / 2, text: 'PASSPORT', color: 0xffd45a });
    this.mainRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd45a, owner: this.group });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD line is a nicety */ }
    this.registerPhone();
    this.refreshRings();
  }

  // ------------------------------------------------------------ build
  private box(w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    const m = new THREE.Matrix4().makeRotationY(ry);
    m.setPosition(x, y, z);
    g.applyMatrix4(m);
    return g;
  }

  private build(): void {
    // Central kiosk, one merged mesh.
    const parts = [
      this.box(3.2, 1.1, 1.4, CX, 0.55, CZ),
      this.box(3.8, 0.15, 2.0, CX, 1.18, CZ),
      this.box(0.15, 3.4, 0.15, CX - 1.6, 1.7, CZ - 0.8),
      this.box(0.15, 3.4, 0.15, CX + 1.6, 1.7, CZ - 0.8),
      this.box(3.8, 0.15, 1.6, CX, 3.45, CZ - 0.8),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const kiosk = new THREE.Mesh(geo, mats.std({ color: 0x2a3038, roughness: 0.7, metalness: 0.4 }));
      kiosk.castShadow = false; kiosk.receiveShadow = true; kiosk.matrixAutoUpdate = false; kiosk.updateMatrix();
      this.runGroup.add(kiosk);
    }
    // Five desks on a ring, each one merged mesh in its skill colour.
    for (let i = 0; i < SKILLS.length; i++) {
      const a = (i / SKILLS.length) * Math.PI * 2 - Math.PI / 2;
      const x = CX + Math.cos(a) * 20, z = CZ + Math.sin(a) * 20;
      const dp = [
        this.box(3, 1.05, 1.3, x, 0.52, z, a + Math.PI / 2),
        this.box(3.4, 0.12, 1.7, x, 1.12, z, a + Math.PI / 2),
        this.box(0.12, 2.2, 0.12, x - Math.cos(a) * 1.2, 1.1, z - Math.sin(a) * 1.2),
        this.box(1.6, 0.7, 0.1, x - Math.cos(a) * 1.2, 2.3, z - Math.sin(a) * 1.2),
      ];
      const dgeo = mergeGeometries(dp, false);
      dp.forEach((g) => g.dispose());
      if (dgeo) {
        const desk = new THREE.Mesh(dgeo, mats.std({ color: COLORS[SKILLS[i]], roughness: 0.6 }));
        desk.castShadow = false; desk.receiveShadow = true; desk.matrixAutoUpdate = false; desk.updateMatrix();
        this.runGroup.add(desk);
      }
      this.desks.push({
        name: SKILLS[i], x, z, state: 'pending',
        ring: inst.add('ring', { x, y: 0.06, z, scale: 2.2, color: COLORS[SKILLS[i]], owner: this.group, visible: false }),
      });
    }
  }

  // ------------------------------------------------------------ persistence
  private load(): void {
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as { runs?: unknown; bonuses?: unknown };
      this.runs = Number(s.runs) || 0; this.bonuses = Number(s.bonuses) || 0;
    } catch { /* first run */ }
  }
  private save(): void {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, runs: this.runs, bonuses: this.bonuses })); } catch { /* private mode */ }
  }

  // ------------------------------------------------------------ helpers
  private pay(amount: number, reason: string): void {
    this.game.bus.emit('cash', { amount, reason });
  }
  private skillValue(name: SkillName): number {
    const v = (this.game as any).skills?.[name];
    return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0;
  }
  private passportStamps(): number {
    try {
      const d = this.game.feature<{ debug(): unknown }>('SkillPassport')?.debug() as Record<string, unknown> | undefined;
      return typeof d?.stamps === 'number' ? d.stamps : -1;
    } catch { return -1; }
  }
  private awardSkill(name: SkillName, points: number): void {
    const skills = (this.game as any).skills;
    if (!skills) return;
    try {
      if (typeof skills.award === 'function') { skills.award(name, points); return; }
    } catch { /* fall through to direct bump */ }
    try {
      const cur = typeof skills[name] === 'number' ? skills[name] : 0;
      skills[name] = Math.max(0, Math.min(100, cur + points));
      if (typeof skills.recomputeEffects === 'function') skills.recomputeEffects();
    } catch { /* skills shape changed: bonus stays as the cash/card reward */ }
  }

  // ------------------------------------------------------------ check-in
  private startRun(): void {
    if (this.state === 'running' || this.disposed) return;
    this.stoppedHud = false;
    this.state = 'running'; this.idx = 0; this.stamped = 0; this.misses = 0;
    this.runGroup.visible = true; this.mainRing.setVisible(false);
    this.deadline = this.game.time + RUN_S;
    this.doubleCard = Math.random() < DOUBLE_CHANCE;
    for (const d of this.desks) d.state = 'pending';
    this.runs++; this.save();
    this.game.bus.emit('mission', { kind: 'start', id: 'skill-passport-pro', text: 'Stamp all five skill desks' });
    this.game.hud.toast('SKILL PASSPORT PRO', this.doubleCard ? 'FULL CARD - every payout DOUBLE. Stamp 5 desks in 3:00' : 'Stamp 5 skill desks in 3:00');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() }); } catch { /* optional */ }
  }

  private stampDesk(): void {
    const d = this.desks[this.idx];
    if (!d || d.state !== 'pending' || this.state !== 'running') return;
    if (Math.random() < MISS_CHANCE) {
      d.state = 'missing'; this.misses++;
      this.game.hud.toast('STAMP MISSING', `${d.name.toUpperCase()} stamp came back blank - hold to re-stamp`);
    } else {
      this.acceptStamp(d);
    }
  }

  private restampDesk(): void {
    const d = this.desks[this.idx];
    if (!d || d.state !== 'missing' || this.state !== 'running') return;
    this.acceptStamp(d);
  }

  private acceptStamp(d: Desk): void {
    d.state = 'stamped'; this.stamped++;
    const amt = PAY.petty * (this.doubleCard ? 2 : 1);
    this.pay(amt, `Passport Pro stamp ${d.name}`);
    this.game.hud.toast('STAMPED', `${d.name.toUpperCase()} +${amt} dollars (${this.stamped}/5)`);
    this.advance();
  }

  private advance(): void {
    this.idx++;
    if (this.idx >= this.desks.length) this.finishRun();
  }

  private finishRun(): void {
    if (this.state !== 'running') return;
    this.state = 'done';
    const finish = PAY.job * (this.doubleCard ? 2 : 1);
    this.lastFinishPay = finish;
    this.pay(finish, 'Passport Pro check-in complete');
    const bonus = this.claimDailyBonus();
    this.game.bus.emit('mission', { kind: 'pass', id: 'skill-passport-pro' });
    this.game.hud.toast('CARD COMPLETE', `+${finish} dollars${bonus ? ' - daily skill bonus +2 in every skill' : ''}`);
    this.refreshRings();
  }

  stop(): void {
    if (this.state !== 'running') return;
    this.stoppedHud = true;
    this.state = 'idle';
    this.idx = 0; this.stamped = 0; this.misses = 0; this.doubleCard = false; this.lastFinishPay = 0;
    for (const d of this.desks) d.state = 'pending';
    this.refreshRings();
    if (this.hud) { this.lastHud = ''; this.hud.textContent = ''; this.hud.style.display = 'none'; }
    this.game.bus.emit('mission', { kind: 'abandon', id: 'skill-passport-pro' });
  }

  private expireRun(): void {
    if (this.state !== 'running') return;
    const lost = this.desks.filter((d) => d.state !== 'stamped').length;
    for (const d of this.desks) if (d.state !== 'stamped') d.state = 'lost';
    this.state = 'done';
    this.game.bus.emit('mission', { kind: 'fail', id: 'skill-passport-pro' });
    this.game.hud.toast('TIME UP', `Check-in over - ${this.stamped}/5 stamped, ${lost} desk${lost === 1 ? '' : 's'} lost`);
    this.refreshRings();
  }

  private claimDailyBonus(): boolean {
    const dayKey = Math.floor(this.lastDayGuard);
    if (this.bonusClaimedDay === dayKey) return false;
    this.bonusClaimedDay = dayKey; this.bonusActive = true; this.bonuses++;
    for (const n of SKILLS) this.awardSkill(n, BONUS_PER_SKILL);
    (this.game as any).skillPassportProBonus = true;
    this.save();
    return true;
  }

  // ------------------------------------------------------------ phone
  private registerPhone(): void {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'skillpassportpro', name: 'PASSPORT PRO', glyph: 'P', bg: 'linear-gradient(135deg,#ffd45a,#ff8a3a)',
        rows: () => this.phoneRows(),
      });
    } catch { /* HUD line + square offer still work */ }
  }

  private phoneRows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    const left = this.state === 'running' ? Math.max(0, Math.ceil(this.deadline - this.game.time)) : 0;
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [
      { t: `PASSPORT PRO ${this.stamped}/5`, s: this.state === 'running'
        ? `${(SKILLS[this.idx] ?? 'done').toUpperCase()} next - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${this.doubleCard ? ' - DOUBLE CARD' : ''}`
        : `3-minute check-in at the town square (${CX}, ${CZ})${this.doubleCard ? '' : ''}`, c: '#ffd45a' },
    ];
    if (this.state !== 'running') {
      rows.push({ t: 'Start check-in', s: `5 desks - ${PAY.petty} each, ${PAY.job} to finish`, act: () => { (this.game as any).waypoint = { x: CX, z: CZ }; this.game.hud.toast('GPS SET', 'Town square - Skill Passport Pro'); } });
    }
    for (const n of SKILLS) {
      const v = Math.round(this.skillValue(n));
      rows.push({ t: `${n.toUpperCase()} ${v}/100`, s: `bar ${'■'.repeat(Math.round(v / 5))}${'□'.repeat(20 - Math.round(v / 5))}`, c: this.bonusActive ? '#8dff9a' : '#ffd98a' });
    }
    const total = this.passportStamps();
    rows.push({ t: 'Base passport', s: total >= 0 ? `${total}/20 stamps (Skill Passport)` : 'Skill Passport not loaded', dim: total < 0 });
    rows.push({ t: 'Daily bonus', s: this.bonusActive ? 'ACTIVE - +2 every skill until 06:00' : 'Finish a check-in to claim it', c: this.bonusActive ? '#8dff9a' : undefined });
    return rows;
  }

  // ------------------------------------------------------------ frame
  private refreshRings(): void {
    // Desk rings only while a run is live; at rest the only ring is the 2.5 m mainRing.
    this.runGroup.visible = this.state === 'running';
    this.mainRing?.setVisible(this.state !== 'running');
    for (let i = 0; i < this.desks.length; i++) {
      const d = this.desks[i];
      if (this.state === 'running' && i === this.idx) {
        d.ring.setVisible(true);
        d.ring.setColor(d.state === 'missing' ? 0xff4444 : COLORS[d.name]);
      } else if (this.state === 'running' && d.state === 'stamped') {
        d.ring.setVisible(true); d.ring.setColor(0x3cdc5a);
      } else {
        d.ring.setVisible(false);
      }
    }
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.runGroup.visible = this.state === 'running';
    if (this.state !== 'running') this.mainRing.set(CX, 0.06, CZ, 2.5 + Math.sin(this.game.time * 2.4) * 0.2);
    if (!near) return;
    const p = this.game.player;
    if (p && !this.game.dead && !p.vehicle) {
      // Start offer at the town square kiosk.
      if (this.state !== 'running' && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'skill-passport-pro-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, hold: 1,
          label: `Start Skill Passport Pro - 5 desks, 3 minutes${this.doubleCard ? '' : ''}`,
          act: () => this.startRun(),
        });
      }
      // Current desk offer: stamp or re-stamp, hold 1 s.
      if (this.state === 'running') {
        const d = this.desks[this.idx];
        if (d && (p.position.x - d.x) ** 2 + (p.position.z - d.z) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: `skill-passport-pro-${d.name}`, x: d.x, y: 1, z: d.z, r: 4, priority: 5, hold: 1,
            label: d.state === 'missing'
              ? `Re-stamp ${d.name.toUpperCase()} - stamp came back missing`
              : `Stamp ${d.name.toUpperCase()} desk - +${PAY.petty * (this.doubleCard ? 2 : 1)} dollars`,
            act: () => (d.state === 'missing' ? this.restampDesk() : this.stampDesk()),
          });
        }
      }
    }
    if (this.state === 'running') {
      if (this.game.time >= this.deadline) this.expireRun();
      else if (this.game.time - this.lastDayGuard > 0) { /* deadline handled above */ }
      this.blip.x = this.desks[this.idx]?.x ?? CX;
      this.blip.z = this.desks[this.idx]?.z ?? CZ;
      this.blip.color = this.desks[this.idx]?.state === 'missing' ? '#ff4444' : '#ffd23f';
      this.game.frameBlips.push(this.blip);
    }
    this.pollAcc += dt;
    if (this.pollAcc < 1) return;
    this.pollAcc = 0;
    // Daily rollover: hour wraps past 06:00 (game.time guard, R14).
    const h = this.game.gfx.timeOfDay;
    if (this.prevHour >= 0 && this.prevHour < 6 && h >= 6 && this.game.time - this.lastDayGuard > 300) {
      this.lastDayGuard = this.game.time;
      this.bonusActive = false;
      (this.game as any).skillPassportProBonus = false;
    }
    this.prevHour = h;
    this.refreshRings();
    this.refreshHud();
  }

  private refreshHud(): void {
    if (!this.hud) return;
    if (this.stoppedHud && this.state !== 'running') {
      if (this.lastHud !== '') { this.lastHud = ''; this.hud.textContent = ''; this.hud.style.display = 'none'; }
      return;
    }
    let line = '';
    if (this.state === 'running') {
      const left = Math.max(0, Math.ceil(this.deadline - this.game.time));
      const d = this.desks[this.idx];
      line = `PASSPORT PRO ${this.stamped}/5 - NEXT ${d?.name.toUpperCase() ?? ''}${d?.state === 'missing' ? ' (RE-STAMP!)' : ''} - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}${this.doubleCard ? ' - DOUBLE CARD' : ''}`;
    } else if (this.bonusActive) {
      line = `PASSPORT PRO - DAILY BONUS ACTIVE (+2 every skill until 06:00) - next desk: ${CX}, ${CZ}`;
    } else if (this.state === 'done' && this.lastFinishPay > 0) {
      line = `PASSPORT PRO - last finish +${this.lastFinishPay} dollars - town square (${CX}, ${CZ}) for another run`;
    } else {
      line = `PASSPORT PRO - town square (${CX}, ${CZ}) - 5 desks in 3:00`;
    }
    if (line === this.lastHud) return;
    this.lastHud = line;
    this.hud.textContent = line;
    this.hud.style.display = line ? '' : 'none';
  }

  debug() {
    return {
      active: !this.disposed && this.state === 'running',
      visible: this.group.visible && !!this.hud && this.hud.style.display !== 'none',
      state: this.state, index: this.idx, stamped: this.stamped, misses: this.misses,
      doubleCard: this.doubleCard, bonusActive: this.bonusActive, runs: this.runs, bonuses: this.bonuses,
      lastFinishPay: this.lastFinishPay, passportStamps: this.passportStamps(),
    };
  }

  busy(): boolean { return this.state === 'running'; }

  dispose(): void {
    this.disposed = true;
    this.state = 'idle';
    for (const d of this.desks) d.ring.remove();
    this.desks = [];
    this.mainRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    this.hud = null;
    (this.game as any).skillPassportProBonus = false;
    delete (this.game as any).skillPassportPro;
  }
}
