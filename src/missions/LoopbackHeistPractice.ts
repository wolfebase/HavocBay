/**
 * S517 — Loopback heist practice: bot crew, real plan.
 * Loopback-only (`game.net?.mode === 'loop'`): zero cost in single-player and
 * real online play — no mesh, no DOM, no network traffic. Extends the Heist
 * Planner ([H1]) without editing it: echo-bot crew picks are written into
 * the exact profile shape HeistPlanner reads (`heists` ns, keyed by heist id:
 * crew by resolved name, skills by role, approach), so a finale launched
 * from the board reads practice picks exactly like a solo pick. A short
 * 3-stop rehearsal around the board scores the crew and predicts the take;
 * it pays nothing and raises no wanted.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { BOARD_HOME, boardStop } from './boardPlace';
import type { Approach, CrewRole, HeistDef } from './HeistPlanner';

const ROLES: CrewRole[] = ['driver', 'hacker', 'gunman'];
const ROLE_LABEL: Record<CrewRole, string> = { driver: 'DRIVER', hacker: 'HACKER', gunman: 'GUNMAN' };
const BLIP_COLOR: Record<CrewRole, string> = { driver: '#ffd84a', hacker: '#39e6ff', gunman: '#ff6a5e' };
const STOP_OFF: Record<CrewRole, { dx: number; dz: number }> = { driver: { dx: 11, dz: 0 }, hacker: { dx: -11, dz: 0 }, gunman: { dx: 0, dz: 11 } };
const FALLBACK_BOARD = BOARD_HOME;
const FALLBACK_BOTS = ['NeonMoth', 'Captain_Rust', 'pier_rat', 'SaltyGiulia', 'DockRunner', 'vesper_vic', 'HarbourHattie', 'rusty_rack'];
const REHEARSAL_S = 60;
const STOP_R = 4;

interface PracticeBot { name: string; role: CrewRole; skill: number; cut: number; }
interface StoredPick { bot: string; as: string; skill: number; cut: number; kind: string }
interface PracticeRecord { crew: Partial<Record<CrewRole, StoredPick>>; approach: Approach; runs: number; bestScore: number; lastScore: number; lastAt: number }

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class LoopbackHeistPractice implements System {
  private game: Game;
  private panel: HTMLDivElement | null = null;
  private open = false;
  private built = false;
  private board = { ...FALLBACK_BOARD };
  private boardTimer = 0;
  private selectedId = '';
  private approach: Approach = 'quiet';
  private rehearsing = false;
  private rehearsalLeft = 0;
  private rehearsalElapsed = 0;
  private stopIdx = 0;
  private lastScore = 0;
  private readonly actOpen = () => this.openPanel();

  constructor(game: Game) {
    this.game = game;
    (game as any).heistPractice = this;
  }

  private loop(): boolean {
    const net = (this.game as any).net as { mode?: string } | undefined;
    return !!net && net.mode === 'loop';
  }
  private planner(): { list(): HeistDef[]; planFor(id: string): { crew: Record<string, string>; skills: Record<string, number>; approach: string } | null; debug(): { board?: { x: number; z: number } } } | null {
    const h = (this.game as any).heists;
    return h && typeof h.list === 'function' && typeof h.planFor === 'function' && typeof h.debug === 'function' ? h : null;
  }
  private profGet<T>(ns: string, key: string, def: T): T {
    try { const p = (this.game as any).profile; return p && typeof p.get === 'function' ? (p.get(ns, key, def) as T) : def; } catch { return def; }
  }
  private profSet(ns: string, key: string, value: unknown): void {
    try { (this.game as any).profile?.set?.(ns, key, value); } catch { /* profile optional */ }
  }
  private def(id: string): HeistDef | null {
    const p = this.planner(); if (!p) return null;
    return p.list().find((d) => d.id === id) ?? p.list()[0] ?? null;
  }
  private currentDef(): HeistDef | null {
    const d = this.def(this.selectedId) ?? this.def('');
    if (d && !this.selectedId) this.selectedId = d.id;
    return d;
  }
  private record(def: HeistDef): PracticeRecord {
    const r = this.profGet<Partial<PracticeRecord>>('heistpractice', def.id, {});
    return {
      crew: (r.crew ?? {}) as Partial<Record<CrewRole, StoredPick>>,
      approach: r.approach === 'loud' ? 'loud' : 'quiet',
      runs: typeof r.runs === 'number' ? r.runs : 0,
      bestScore: typeof r.bestScore === 'number' ? r.bestScore : 0,
      lastScore: typeof r.lastScore === 'number' ? r.lastScore : 0,
      lastAt: typeof r.lastAt === 'number' ? r.lastAt : 0,
    };
  }
  private saveRecord(def: HeistDef, rec: PracticeRecord): void { this.profSet('heistpractice', def.id, rec); }

  /** One merged practice table beside the board; rebuilt only if the board moves. */
  private buildTable(x: number, z: number): void {
    const parts: THREE.BufferGeometry[] = [];
    const top = coloured(new THREE.BoxGeometry(1.8, 0.09, 0.9), 0x6b4a2b); top.translate(0, 0.78, 0);
    const legL = coloured(new THREE.BoxGeometry(0.09, 0.78, 0.09), 0x3a2a18); legL.translate(-0.78, 0.39, 0.32);
    const legR = coloured(new THREE.BoxGeometry(0.09, 0.78, 0.09), 0x3a2a18); legR.translate(0.78, 0.39, 0.32);
    const legF = coloured(new THREE.BoxGeometry(0.09, 0.78, 0.09), 0x3a2a18); legF.translate(-0.78, 0.39, -0.32);
    const legB = coloured(new THREE.BoxGeometry(0.09, 0.78, 0.09), 0x3a2a18); legB.translate(0.78, 0.39, -0.32);
    const paper = coloured(new THREE.BoxGeometry(0.9, 0.03, 0.6), 0xf2ead8); paper.translate(0, 0.85, 0);
    const stripe = coloured(new THREE.BoxGeometry(1.8, 0.05, 0.12), 0x39e6ff); stripe.translate(0, 0.84, 0.42);
    parts.push(top, legL, legR, legF, legB, paper, stripe);
    const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.1, emissive: new THREE.Color(0x0e5a66), emissiveIntensity: 0.3 }));
    mesh.name = 'heist-practice-table';
    mesh.position.set(x, 0, z);
    mesh.rotation.y = Math.PI;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.castShadow = false;
    this.game.gfx.scene.add(mesh);
  }

  /** Resolve a bot skill to the crew option the finale and payout know. */
  private resolveOption(def: HeistDef, role: CrewRole, skill: number): { name: string; cut: number; skill: number } | null {
    const slot = def.crew.find((s) => s.role === role); if (!slot || !slot.options.length) return null;
    let best = slot.options[0];
    for (const o of slot.options) {
      const d = Math.abs(o.skill - skill), bd = Math.abs(best.skill - skill);
      if (d < bd || (d === bd && o.cut > best.cut)) best = o;
    }
    return { name: best.name, cut: best.cut, skill: best.skill };
  }

  /** Three deterministic echo-bot candidates per role (loopback players first). */
  botPool(def: HeistDef): PracticeBot[] {
    const net = (this.game as any).net as { players?: Map<unknown, { name?: string }> } | undefined;
    const names: string[] = [];
    if (net?.players instanceof Map) for (const r of net.players.values()) if (r && typeof r.name === 'string' && r.name) names.push(r.name);
    const pool = names.length ? names : [...FALLBACK_BOTS];
    const out: PracticeBot[] = [];
    for (let ri = 0; ri < ROLES.length; ri++) {
      for (let k = 0; k < 3; k++) {
        const name = pool[(ri * 3 + k + ri) % pool.length];
        const h = hashStr(def.id + '|practice|' + ROLES[ri] + '|' + name + '|' + k);
        const skill = 1 + (h % 5); // 1..5, all five tiers reachable in practice
        out.push({ name, role: ROLES[ri], skill, cut: 8 + Math.floor((skill - 1) * 3 + (h % 3)) }); // 8..20
      }
    }
    return out;
  }

  /** Write one pick in the HeistPlanner plan shape plus the practice record. */
  pickBot(def: HeistDef, bot: PracticeBot): boolean {
    const opt = this.resolveOption(def, bot.role, bot.skill); if (!opt) return false;
    const prev = this.planner()?.planFor(def.id);
    const crew: Record<string, string> = { ...(prev?.crew ?? {}) };
    const skills: Record<string, number> = { ...(prev?.skills ?? {}) };
    crew[bot.role] = opt.name; skills[bot.role] = opt.skill;
    this.profSet('heists', def.id, { crew, skills, approach: this.approach });
    const rec = this.record(def);
    rec.crew[bot.role] = { bot: bot.name, as: opt.name, skill: opt.skill, cut: opt.cut, kind: 'bot' };
    rec.approach = this.approach;
    this.saveRecord(def, rec);
    this.game.hud.toast('PRACTICE CREW', `${bot.name} rehearses as ${opt.name} (${ROLE_LABEL[bot.role]}) · SKILL ${opt.skill} · CUT ${opt.cut}%`);
    if (this.open) this.render();
    return true;
  }

  fillBest(def: HeistDef): number {
    let filled = 0;
    for (const role of ROLES) {
      const bots = this.botPool(def).filter((b) => b.role === role).sort((a, b) => b.skill - a.skill || a.cut - b.cut);
      if (bots[0] && this.pickBot(def, bots[0])) filled++;
    }
    if (filled) this.game.hud.toast('PRACTICE CREW READY', `${def.title} · ${filled}/3 echo bots rehearsed — start the rehearsal`);
    return filled;
  }

  private setupsDone(def: HeistDef): number {
    const m = (this.game as any).missions as { isDone?: (id: string) => boolean } | undefined;
    if (!m || typeof m.isDone !== 'function') return 0;
    return def.setups.filter((id) => { try { return m.isDone!(id); } catch { return false; } }).length;
  }

  /** Predicted share at the midpoint take, after crew cuts — no cash moves. */
  predicted(def: HeistDef, rec: PracticeRecord): number {
    const mid = Math.round((def.take[0] + def.take[1]) / 2);
    let cuts = 0;
    for (const role of ROLES) { const p = rec.crew[role]; if (p) cuts += Math.round((mid * p.cut) / 100); }
    return Math.max(0, mid - cuts);
  }

  private finishRehearsal(success: boolean): void {
    const def = this.currentDef(); const wasRehearsing = this.rehearsing;
    this.rehearsing = false; this.stopIdx = 0;
    if (!def || !wasRehearsing) return;
    const rec = this.record(def);
    rec.runs += 1;
    let score = 0;
    if (success) {
      const avgSkill = ROLES.reduce((s, r) => s + (rec.crew[r]?.skill ?? 0), 0) / 3;
      score = 40 + Math.round(avgSkill * 4) + this.setupsDone(def) * 4 + Math.max(0, Math.round((REHEARSAL_S - this.rehearsalElapsed) * 0.3));
      if (this.approach === 'quiet' && (rec.crew.hacker?.skill ?? 0) >= 3) score += 8;
      if (this.approach === 'loud' && (rec.crew.gunman?.skill ?? 0) >= 4) score += 8;
      score = Math.max(0, Math.min(100, score));
    }
    rec.lastScore = score;
    if (score > rec.bestScore) rec.bestScore = score;
    rec.lastAt = this.game.time;
    this.lastScore = score;
    this.saveRecord(def, rec);
    if (success) this.game.hud.toast(`REHEARSAL ${score}/100`, `${def.title} · predicted share $${this.predicted(def, rec).toLocaleString()} · no cash, no wanted — launch for real from the board`, 5);
    else this.game.hud.toast('REHEARSAL FAILED', `${def.title} · crew checks timed out — re-pick a bot and try again`, 4);
  }

  private startRehearsal(): void {
    const def = this.currentDef(); if (!def) return;
    const rec = this.record(def);
    if (ROLES.some((r) => !rec.crew[r])) { this.game.hud.toast('PRACTICE CREW', 'Fill all three crew slots first'); return; }
    this.rehearsing = true; this.rehearsalLeft = REHEARSAL_S; this.rehearsalElapsed = 0; this.stopIdx = 0;
    this.closePanel();
    this.game.hud.toast('REHEARSAL START', `${def.title} · check DRIVER, then HACKER, then GUNMAN blips — ${REHEARSAL_S}s`, 4);
  }

  private ensurePanel(): void {
    if (this.panel) return;
    const el = document.createElement('div');
    el.id = 'hb-heist-practice';
    el.style.cssText = 'width:100%;max-height:80vh;overflow:auto;background:rgba(14,34,42,.97);border:2px solid #39e6ff;border-radius:12px;' +
      'color:#eafcff;font-family:Rajdhani,system-ui,sans-serif;padding:16px 18px 14px;z-index:81;box-shadow:0 24px 80px rgba(0,0,0,.7);display:none;pointer-events:auto;';
    const host = (this.game as any).hud?.region?.('tc') as HTMLElement | undefined;
    (host ?? document.body).appendChild(el);
    this.panel = el;
    window.addEventListener('keydown', (e: KeyboardEvent) => { if (this.open && e.code === 'Escape') { e.preventDefault(); this.closePanel(); } }, true);
  }
  private openPanel(): void {
    if (!this.loop() || !this.currentDef()) return;
    this.ensurePanel();
    if (this.open) return;
    this.open = true;
    this.render();
    if (this.panel) this.panel.style.display = 'block';
  }
  private closePanel(): void { this.open = false; if (this.panel) this.panel.style.display = 'none'; }

  private render(): void {
    if (!this.panel) return;
    const def = this.currentDef(); if (!def) { this.panel.innerHTML = '<div>NO HEISTS REGISTERED</div>'; return; }
    const p = this.planner(); const rec = this.record(def);
    this.approach = rec.approach;
    const plan = p?.planFor(def.id);
    const bots = this.botPool(def);
    const heistHtml = (p?.list() ?? []).map((d) => `<button data-heist="${d.id}" style="padding:8px 12px;border-radius:8px;border:1px solid ${d.id === def.id ? '#ffd84a' : '#5a8a9a'};background:${d.id === def.id ? 'rgba(255,216,74,.18)' : 'transparent'};color:#fff;cursor:pointer;font-family:inherit;font-weight:800;">${esc(d.title)}</button>`).join('');
    const roleHtml = def.crew.map((slot) => {
      const cur = rec.crew[slot.role];
      const curLine = cur ? `<div style="margin-top:4px;font-size:13px;color:#ffd84a">${esc(cur.bot)} as ${esc(cur.as)} · SKILL ${cur.skill} · CUT ${cur.cut}% · ECHO BOT</div>`
        : plan?.crew[slot.role] ? `<div style="margin-top:4px;font-size:13px;opacity:.8">Board pick: ${esc(plan.crew[slot.role])} · SKILL ${plan.skills[slot.role] ?? '?'}</div>` : '';
      const controls = bots.filter((b) => b.role === slot.role).map((b) =>
        `<button data-bot="${esc(b.name)}" data-role="${slot.role}" data-skill="${b.skill}" style="flex:1;min-width:140px;padding:8px;border-radius:8px;border:1px solid ${cur?.bot === b.name ? '#ffd84a' : '#39e6ff'};background:${cur?.bot === b.name ? 'rgba(255,216,74,.15)' : 'rgba(57,230,255,.08)'};color:#fff;cursor:pointer;font-family:inherit;font-weight:700;">${esc(b.name)}<br><span style="font-size:12px;opacity:.85">ECHO BOT · SKILL ${b.skill} · CUT ${b.cut}%</span></button>`).join('');
      return `<div style="margin-top:12px"><div style="font-weight:800;letter-spacing:.08em">${ROLE_LABEL[slot.role]}</div>${curLine}<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">${controls}</div></div>`;
    }).join('');
    const approachHtml = def.approaches.map((a) => `<button data-approach="${a}" style="padding:8px 14px;border-radius:8px;border:1px solid ${this.approach === a ? '#ffd84a' : '#5a8a9a'};background:${this.approach === a ? 'rgba(255,216,74,.2)' : 'transparent'};color:#fff;cursor:pointer;font-family:inherit;font-weight:700;text-transform:uppercase;">${a}</button>`).join('');
    const filled = ROLES.filter((r) => rec.crew[r]).length;
    const status = rec.runs ? `Rehearsals ${rec.runs} · last ${rec.lastScore}/100 · best ${rec.bestScore}/100` : 'No rehearsal yet.';
    this.panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px"><h2 style="margin:0;letter-spacing:.1em;color:#39e6ff">PRACTICE CREW · ECHO BOTS</h2><button data-close="1" style="background:#c93a2e;color:#fff;border:0;border-radius:8px;padding:7px 12px;font-family:inherit;font-weight:800;cursor:pointer;">CLOSE</button></div>
      <p style="margin:8px 0 12px;opacity:.9">Loopback rehearsal only: picks are saved to your real heist plan, so the finale reads them exactly like a solo crew. The rehearsal pays nothing and raises no wanted.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">${heistHtml}</div>
      ${roleHtml}
      <div style="margin-top:14px;font-weight:800;letter-spacing:.08em">APPROACH</div>
      <div style="display:flex;gap:8px;margin-top:6px">${approachHtml}</div>
      <div style="margin-top:12px;font-size:14px">Crew ${filled}/3 · ${this.setupsDone(def)}/${def.setups.length} setups done · predicted share $${this.predicted(def, rec).toLocaleString()}<br><span style="opacity:.8">${esc(status)}</span></div>
      <button data-fill="1" style="margin-top:14px;width:100%;padding:11px;border:0;border-radius:10px;background:#39e6ff;color:#06222b;font-family:inherit;font-weight:900;letter-spacing:.08em;cursor:pointer;">AUTO-FILL BEST BOTS</button>
      <button data-start="1" ${filled === 3 ? '' : 'disabled'} style="margin-top:8px;width:100%;padding:13px;border:0;border-radius:10px;background:${filled === 3 ? '#58c978' : '#555'};color:#10240f;font-family:inherit;font-weight:900;letter-spacing:.1em;font-size:17px;cursor:${filled === 3 ? 'pointer' : 'not-allowed'};">${filled === 3 ? 'START REHEARSAL · 3 CHECKS IN 60s' : 'FILL ALL THREE SLOTS TO REHEARSE'}</button>
      <div style="margin-top:8px;font-size:13px;opacity:.75">Bots never leave loop mode. Launching the real finale happens only at the heist board.</div>`;
    this.panel.querySelectorAll<HTMLButtonElement>('[data-close]').forEach((b) => b.addEventListener('click', () => this.closePanel()));
    this.panel.querySelectorAll<HTMLButtonElement>('[data-heist]').forEach((b) => b.addEventListener('click', () => { this.selectedId = b.dataset.heist ?? this.selectedId; this.render(); }));
    this.panel.querySelectorAll<HTMLButtonElement>('[data-bot]').forEach((b) => b.addEventListener('click', () => {
      const role = b.dataset.role as CrewRole | undefined;
      const bot = bots.find((x) => x.role === role && x.name === b.dataset.bot && x.skill === Number(b.dataset.skill));
      if (bot) this.pickBot(def, bot);
    }));
    this.panel.querySelectorAll<HTMLButtonElement>('[data-approach]').forEach((b) => b.addEventListener('click', () => {
      this.approach = b.dataset.approach === 'loud' ? 'loud' : 'quiet';
      const r = this.record(def); r.approach = this.approach; this.saveRecord(def, r);
      const prev = p?.planFor(def.id);
      if (prev) this.profSet('heists', def.id, { crew: prev.crew, skills: prev.skills, approach: this.approach });
      this.render();
    }));
    const fill = this.panel.querySelector<HTMLButtonElement>('[data-fill]');
    if (fill) fill.addEventListener('click', () => this.fillBest(def));
    const start = this.panel.querySelector<HTMLButtonElement>('[data-start]');
    if (start) start.addEventListener('click', () => this.startRehearsal());
  }

  update(dt: number): void {
    if (!this.loop()) { if (this.open) this.closePanel(); return; }
    // Poll the board position cheaply; rebuild the table only when it moves.
    this.boardTimer -= dt;
    if (this.boardTimer <= 0) {
      this.boardTimer = 0.5;
      const b = this.planner()?.debug().board;
      if (b && typeof b.x === 'number' && typeof b.z === 'number') {
        if (!this.built || Math.hypot(b.x - this.board.x, b.z - this.board.z) > 2) {
          // Remove the old table mesh (if any) before adding a replacement.
          const old = this.game.gfx.scene.getObjectByName('heist-practice-table');
          if (old) { this.game.gfx.scene.remove(old); (old as THREE.Mesh).geometry?.dispose(); ((old as THREE.Mesh).material as THREE.Material | undefined)?.dispose(); }
          this.board = { x: b.x, z: b.z };
          this.buildTable(b.x - 3.4, b.z);
          this.built = true;
        } else this.board = { x: b.x, z: b.z };
      }
    }
    if (this.rehearsing) {
      this.rehearsalLeft -= dt; this.rehearsalElapsed += dt;
      const pp = this.game.player.position;
      const role = ROLES[this.stopIdx];
      if (role) {
        const off = STOP_OFF[role];
        const { x: tx, z: tz } = boardStop(this.board, off.dx, off.dz);
        if (Math.hypot(pp.x - tx, pp.z - tz) < 600) this.game.frameBlips.push({ x: tx, z: tz, color: BLIP_COLOR[role], size: 14 });
        if (Math.hypot(pp.x - tx, pp.z - tz) <= STOP_R) {
          this.game.hud.toast(`${ROLE_LABEL[role]} CHECKED`, `Rehearsal ${this.stopIdx + 1}/3 · ${Math.max(0, Math.ceil(this.rehearsalLeft))}s left`);
          this.stopIdx++;
          if (this.stopIdx >= ROLES.length) { this.finishRehearsal(true); return; }
        }
      }
      if (this.rehearsalLeft <= 0) this.finishRehearsal(false);
      return;
    }
    if (this.open) return;
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    const pp = this.game.player.position;
    const tx = this.board.x - 3.4, tz = this.board.z;
    if ((pp.x - tx) ** 2 + (pp.z - tz) ** 2 > 1600) return;
    interact.offer({ id: 'heist-practice', x: tx, y: 1.2, z: tz, r: 2.6, priority: 3, label: 'Practice Crew — rehearse with echo bots', act: this.actOpen });
  }

  debug(): { active: boolean; visible: boolean; mode: string; crew: Record<string, string>; filled: number; heist: string; rehearsing: boolean; score: number } {
    const net = (this.game as any).net as { mode?: string } | undefined;
    const mode = net?.mode ?? 'off';
    const def = this.currentDef();
    const rec = def ? this.record(def) : null;
    const crew: Record<string, string> = {};
    if (rec) for (const role of ROLES) if (rec.crew[role]) crew[role] = rec.crew[role]!.bot;
    const filled = Object.keys(crew).length;
    return {
      active: this.loop() && (this.open || this.rehearsing || filled > 0),
      visible: this.open || this.rehearsing,
      mode,
      crew,
      filled,
      heist: def?.id ?? '',
      rehearsing: this.rehearsing,
      score: this.lastScore,
    };
  }
}
