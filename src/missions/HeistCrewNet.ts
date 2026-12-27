/**
 * S478 [N29] — Co-op heist crews in loopback. Extends HeistPlanner ([H1]) with
 * real crew slots: in loop mode the three roles are filled by echo bots, in
 * real online (ws) mode the same slots send party invites and accept the
 * first reply. Bot / invited picks are written into the exact profile shape
 * HeistPlanner.savePlan() writes (`heists` ns, keyed by heist id), so the
 * finale, payout cuts and modifiers read them exactly like a solo pick.
 * Cost-zero in `off` mode: no mesh, no DOM, update() returns immediately.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { BOARD_HOME } from './boardPlace';
import type { CrewRole, HeistDef } from './HeistPlanner';

const ROLES: CrewRole[] = ['driver', 'hacker', 'gunman'];
const ROLE_LABEL: Record<CrewRole, string> = { driver: 'DRIVER', hacker: 'HACKER', gunman: 'GUNMAN' };
const BLIP_COLOR: Record<CrewRole, string> = { driver: '#ffd84a', hacker: '#39e6ff', gunman: '#ff6a5e' };
const BLIP_OFF: Record<CrewRole, { dx: number; dz: number }> = { driver: { dx: 3, dz: 0 }, hacker: { dx: -3, dz: 0 }, gunman: { dx: 0, dz: 3 } };
const BOARD_FALLBACK = BOARD_HOME;
const FALLBACK_BOTS = ['NeonMoth', 'Captain_Rust', 'pier_rat', 'SaltyGiulia', 'DockRunner', 'vesper_vic'];

interface CrewBot { name: string; role: CrewRole; skill: number; cut: number; }
interface StoredCrew { [role: string]: { bot: string; as: string; skill: number; cut: number; kind: string } }
interface Invite { role: CrewRole; heist: string; from?: number; name: string; }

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

export class HeistCrewNet implements System {
  private game: Game;
  private mode: 'off' | 'loop' | 'ws' = 'off';
  private panel: HTMLDivElement | null = null;
  private open = false;
  private selectedId = '';
  private pollTimer = 0;
  private lastPending = '';
  private pendingInvite: Invite | null = null;
  private incomingInvite: Invite | null = null;
  private readonly actOpen = () => this.openPanel();

  constructor(game: Game) {
    this.game = game;
    (game as any).heistCrew = this;
    const net = (game as any).net as { mode?: string; on?: (t: string, fn: (m: any) => void) => void } | undefined;
    if (!net || net.mode === 'off' || typeof net.on !== 'function') return; // zero cost in single-player / stream
    this.mode = net.mode === 'ws' ? 'ws' : 'loop';
    net.on('ev', (m: any) => this.onNetEv(m));
    this.buildSign();
  }

  private net(): any { return (this.game as any).net as any; }
  private planner(): { list(): HeistDef[]; planFor(id: string): { crew: Record<string, string>; skills: Record<string, number>; approach: string } | null; modifiers(id: string): { getawayTimerScale: number; guardWaves: number; quiet: boolean }; debug(): { board?: { x: number; z: number }; pending?: string } } | null {
    const h = (this.game as any).heists;
    return h && typeof h.list === 'function' && typeof h.planFor === 'function' ? h : null;
  }
  private profGet<T>(ns: string, key: string, def: T): T {
    try { const p = (this.game as any).profile; return p && typeof p.get === 'function' ? (p.get(ns, key, def) as T) : def; } catch { return def; }
  }
  private profSet(ns: string, key: string, value: unknown): void {
    try { (this.game as any).profile?.set?.(ns, key, value); } catch { /* profile optional */ }
  }
  private boardPos(): { x: number; z: number } {
    const b = this.planner()?.debug().board;
    return b && typeof b.x === 'number' ? { x: b.x, z: b.z } : { ...BOARD_FALLBACK };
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

  /** One merged "crew call" sign beside the heist board — the only draw, net modes only. */
  private buildSign(): void {
    const p = this.boardPos();
    const parts: THREE.BufferGeometry[] = [];
    const pole = coloured(new THREE.BoxGeometry(0.12, 2.1, 0.12), 0x39424a); pole.translate(0, 1.05, 0);
    const sign = coloured(new THREE.BoxGeometry(1.5, 0.62, 0.08), 0x1b3a4a); sign.translate(0, 1.95, 0);
    const stripe = coloured(new THREE.BoxGeometry(1.5, 0.1, 0.1), 0xffd84a); stripe.translate(0, 2.31, 0);
    const dotL = coloured(new THREE.CylinderGeometry(0.07, 0.07, 0.1, 8), 0x39e6ff); dotL.rotateX(Math.PI / 2); dotL.translate(-0.55, 1.95, 0.06);
    const dotR = coloured(new THREE.CylinderGeometry(0.07, 0.07, 0.1, 8), 0xffd84a); dotR.rotateX(Math.PI / 2); dotR.translate(0.55, 1.95, 0.06);
    parts.push(pole, sign, stripe, dotL, dotR);
    const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.5, metalness: 0.35,
      emissive: new THREE.Color(0x22d3ee), emissiveIntensity: 0.35,
    }));
    mesh.name = 'heist-crew-sign';
    mesh.position.set(p.x + 3.2, 0, p.z);
    mesh.rotation.y = Math.PI;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.castShadow = false;
    this.game.gfx.scene.add(mesh);
  }

  /** Resolve a bot / invitee skill to the def crew option the finale & payout know. */
  private resolveOption(def: HeistDef, role: CrewRole, skill: number): { name: string; cut: number; skill: number } | null {
    const slot = def.crew.find((s) => s.role === role); if (!slot) return null;
    let best = slot.options[0];
    for (const o of slot.options) {
      const d = Math.abs(o.skill - skill), bd = Math.abs(best.skill - skill);
      if (d < bd || (d === bd && o.cut > best.cut)) best = o;
    }
    return { name: best.name, cut: best.cut, skill: best.skill };
  }

  /** Echo-bot pool for a heist: loopback players first, seeded skill 2–5 / cut 8–20 %. */
  botPool(def: HeistDef): CrewBot[] {
    const net = this.net();
    const names: string[] = [];
    if (net?.players instanceof Map) {
      for (const r of net.players.values()) if (r && typeof r.name === 'string' && r.name) names.push(r.name);
    }
    const pool = names.length ? names : [...FALLBACK_BOTS];
    const out: CrewBot[] = [];
    for (let ri = 0; ri < ROLES.length; ri++) {
      for (let k = 0; k < 3; k++) {
        const name = pool[(ri * 3 + k) % pool.length];
        const h = hashStr(def.id + '|' + ROLES[ri] + '|' + name + '|' + k);
        const skill = 2 + (h % 4);
        out.push({ name, role: ROLES[ri], skill, cut: 8 + (skill - 1) * 4 });
      }
    }
    return out;
  }

  /** Store a crew pick in the HeistPlanner profile shape (crew by name, skills by role). */
  private writePlan(def: HeistDef, role: CrewRole, asName: string, skill: number, kind: string, botName: string): boolean {
    const p = this.planner(); if (!p) return false;
    const prev = p.planFor(def.id);
    const crew: Record<string, string> = { ...(prev?.crew ?? {}) };
    const skills: Record<string, number> = { ...(prev?.skills ?? {}) };
    crew[role] = asName; skills[role] = skill;
    this.profSet('heists', def.id, { crew, skills, approach: prev?.approach ?? def.approaches[0] ?? 'quiet' });
    const stored = this.profGet<StoredCrew>('heistcrew', def.id, {});
    stored[role] = { bot: botName, as: asName, skill, cut: this.resolveOption(def, role, skill)?.cut ?? 0, kind };
    this.profSet('heistcrew', def.id, stored);
    return true;
  }

  hireBot(role: CrewRole, bot: CrewBot): boolean {
    const def = this.currentDef(); if (!def) return false;
    const opt = this.resolveOption(def, role, bot.skill); if (!opt) return false;
    if (!this.writePlan(def, role, opt.name, opt.skill, 'bot', bot.name)) return false;
    this.game.hud.toast('CREW HIRING', `${bot.name} takes ${ROLE_LABEL[role]} as ${opt.name} · SKILL ${opt.skill} · CUT ${opt.cut}%`);
    if (this.open) this.render();
    return true;
  }

  invite(role: CrewRole, to?: number): boolean {
    const net = this.net();
    if (!net?.online || typeof net.sendJson !== 'function') { this.game.hud.toast('INVITES', 'Online only — use echo bots in loop mode'); return false; }
    const def = this.currentDef(); if (!def) return false;
    try { net.sendJson({ t: 'ev', kind: 'heistInvite', role, heist: def.id, from: net.localId, to: to ?? 0 }); } catch { return false; }
    this.pendingInvite = { role, heist: def.id, from: to, name: '' };
    this.game.hud.toast('INVITE SENT', `${ROLE_LABEL[role]} for ${def.title} — waiting for a reply`);
    return true;
  }

  /** Fill all three slots: best echo bot per role in loop, one invite per remote player online. */
  fillCrew(id?: string): number {
    const def = id ? this.def(id) : this.currentDef(); if (!def) return 0;
    this.selectedId = def.id;
    if (this.mode === 'loop') {
      let filled = 0;
      for (const role of ROLES) {
        const bots = this.botPool(def).filter((b) => b.role === role).sort((a, b) => b.skill - a.skill || b.cut - a.cut);
        if (bots[0] && this.hireBot(role, bots[0])) filled++;
      }
      if (filled) this.game.hud.toast('CREW READY', `${def.title} · ${filled}/3 echo bots hired — launch from the heist board`);
      return filled;
    }
    const net = this.net();
    const ids = net?.players instanceof Map ? [...net.players.keys()].filter((k) => k !== net.localId) : [];
    let sent = 0;
    ROLES.forEach((role, i) => { if (ids[i] !== undefined && this.invite(role, ids[i])) sent++; });
    return sent;
  }

  private onNetEv(m: any): void {
    if (!m || typeof m.kind !== 'string') return;
    const net = this.net(); const from = typeof m.from === 'number' ? m.from : typeof m.id === 'number' ? m.id : 0;
    if (m.kind === 'heistInviteAccept' || m.kind === 'heistAccept') {
      if (from && from === net?.localId) return; // loopback echo of our own invite
      const role = ROLES.includes(m.role) ? (m.role as CrewRole) : this.pendingInvite?.role;
      if (!role || (this.pendingInvite && typeof m.heist === 'string' && this.pendingInvite.heist && m.heist !== this.pendingInvite.heist)) return;
      const def = this.def(typeof m.heist === 'string' ? m.heist : this.pendingInvite?.heist ?? '');
      if (!def) return;
      const skill = typeof m.skill === 'number' ? Math.max(1, Math.min(5, Math.round(m.skill))) : 3;
      const opt = this.resolveOption(def, role, skill);
      if (opt && this.writePlan(def, role, opt.name, opt.skill, 'player', String(m.name ?? 'Crew'))) {
        this.game.hud.toast('CREW ACCEPTED', `${String(m.name ?? 'Crew')} joins as ${ROLE_LABEL[role]} · SKILL ${opt.skill} · CUT ${opt.cut}%`);
        this.pendingInvite = null;
        if (this.open) this.render();
      }
      return;
    }
    if (m.kind === 'heistInvite') {
      if (from && from === net?.localId) return;
      if (!ROLES.includes(m.role)) return;
      this.incomingInvite = { role: m.role, heist: typeof m.heist === 'string' ? m.heist : '', from, name: String(m.name ?? 'Crew') };
      this.game.hud.toast('HEIST INVITE', `${this.incomingInvite.name} wants you as ${ROLE_LABEL[this.incomingInvite.role]} — open the crew call to accept`);
      if (this.open) this.render();
    }
  }

  private acceptIncoming(): void {
    const inv = this.incomingInvite; const net = this.net();
    if (!inv || !net?.online || typeof net.sendJson !== 'function') return;
    try { net.sendJson({ t: 'ev', kind: 'heistInviteAccept', role: inv.role, heist: inv.heist, from: net.localId, name: String(localStorage.getItem('hb.net.name') || 'You'), skill: 4, cut: 14 }); } catch { /* transport down */ }
    this.incomingInvite = null;
    this.game.hud.toast('INVITE ACCEPTED', `You join as ${ROLE_LABEL[inv.role]} · SKILL 4 · CUT 14%`);
    if (this.open) this.render();
  }

  private openPanel(): void {
    if (this.open || !this.currentDef()) return;
    if (!this.panel) {
      const el = document.createElement('div');
      el.id = 'hb-heist-crew';
      el.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(720px,94vw);max-height:92vh;overflow:auto;' +
        'background:rgba(16,30,38,.97);border:2px solid #39e6ff;border-radius:12px;color:#eafcff;font-family:Rajdhani,system-ui,sans-serif;' +
        'padding:18px 20px 16px;z-index:81;box-shadow:0 24px 80px rgba(0,0,0,.7);display:none;';
      document.body.appendChild(el);
      this.panel = el;
    }
    this.open = true;
    this.render();
    this.panel.style.display = 'block';
  }
  private closePanel(): void { this.open = false; if (this.panel) this.panel.style.display = 'none'; }

  private render(): void {
    if (!this.panel) return;
    const def = this.currentDef(); if (!def) { this.panel.innerHTML = '<div>NO HEISTS REGISTERED</div>'; return; }
    const p = this.planner(); const plan = p?.planFor(def.id);
    const stored = this.profGet<StoredCrew>('heistcrew', def.id, {});
    const bots = this.botPool(def);
    const heistHtml = (p?.list() ?? []).map((d) => `<button data-heist="${d.id}" style="padding:8px 12px;border-radius:8px;border:1px solid ${d.id === def.id ? '#ffd84a' : '#5a8a9a'};background:${d.id === def.id ? 'rgba(255,216,74,.18)' : 'transparent'};color:#fff;cursor:pointer;font-family:inherit;font-weight:800;">${esc(d.title)}</button>`).join('');
    const roleHtml = def.crew.map((slot) => {
      const cur = stored[slot.role];
      const curLine = cur ? `<div style="margin-top:4px;font-size:13px;color:#ffd84a">${esc(cur.bot)} as ${esc(cur.as)} · SKILL ${cur.skill} · CUT ${cur.cut}% · ${cur.kind === 'bot' ? 'ECHO BOT' : 'PLAYER'}</div>`
        : plan?.crew[slot.role] ? `<div style="margin-top:4px;font-size:13px;opacity:.8">Solo pick: ${esc(plan.crew[slot.role])} · SKILL ${plan.skills[slot.role] ?? '?'}</div>` : '';
      let controls = '';
      if (this.mode === 'loop') {
        controls = bots.filter((b) => b.role === slot.role).map((b) =>
          `<button data-bot="${esc(b.name)}" data-skill="${b.skill}" style="flex:1;min-width:130px;padding:8px;border-radius:8px;border:1px solid #39e6ff;background:rgba(57,230,255,.08);color:#fff;cursor:pointer;font-family:inherit;font-weight:700;">${esc(b.name)}<br><span style="font-size:12px;opacity:.85">ECHO BOT · SKILL ${b.skill} · CUT ${b.cut}%</span></button>`).join('');
      } else {
        const net = this.net();
        const players = net?.players instanceof Map ? [...net.players.values()].filter((r: any) => r && r.id !== net.localId) : [];
        controls = players.length
          ? players.slice(0, 6).map((r: any) => `<button data-invite="${r.id}" data-role="${slot.role}" style="flex:1;min-width:120px;padding:8px;border-radius:8px;border:1px solid #ffd84a;background:rgba(255,216,74,.1);color:#fff;cursor:pointer;font-family:inherit;font-weight:700;">Invite ${esc(String(r.name ?? 'Player'))}</button>`).join('')
          : '<div style="opacity:.8;font-size:13px">No other players in the room yet — invites go out once someone joins.</div>';
      }
      return `<div style="margin-top:12px"><div style="font-weight:800;letter-spacing:.08em">${ROLE_LABEL[slot.role]}${this.pendingInvite?.role === slot.role ? ' · <span style="color:#ffd84a">INVITE PENDING…</span>' : ''}</div>${curLine}<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">${controls}</div></div>`;
    }).join('');
    const inv = this.incomingInvite;
    const incoming = inv
      ? `<div style="margin-top:14px;background:rgba(255,216,74,.15);border:1px solid #ffd84a;border-radius:8px;padding:10px">${esc(inv.name)} wants you as ${ROLE_LABEL[inv.role]} <button data-accept="1" style="margin-left:8px;padding:6px 12px;border:0;border-radius:8px;background:#ffd84a;font-family:inherit;font-weight:900;cursor:pointer;">ACCEPT</button></div>` : '';
    this.panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px"><h2 style="margin:0;letter-spacing:.1em;color:#39e6ff">CREW CALL · ${this.mode === 'loop' ? 'ECHO BOTS' : 'PARTY INVITES'}</h2><button data-close="1" style="background:#c93a2e;color:#fff;border:0;border-radius:8px;padding:7px 12px;font-family:inherit;font-weight:800;cursor:pointer;">CLOSE</button></div>
      <p style="margin:8px 0 12px;opacity:.9">Fill the crew, then LAUNCH from the heist board. Picks are saved in your heist plan — driver skill 4+ stretches the getaway, hacker skill 3+ drops a guard wave.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">${heistHtml}</div>
      ${roleHtml}${incoming}
      <button data-fill="1" style="margin-top:16px;width:100%;padding:12px;border:0;border-radius:10px;background:#39e6ff;color:#06222b;font-family:inherit;font-weight:900;letter-spacing:.08em;cursor:pointer;">${this.mode === 'loop' ? 'AUTO-HIRE BEST BOTS' : 'INVITE ALL PLAYERS'}</button>
      <div style="margin-top:8px;font-size:13px;opacity:.75">Crew cuts come off the take at payout. Loop mode sends nothing over the network.</div>`;
    this.panel.querySelectorAll<HTMLButtonElement>('[data-close]').forEach((b) => b.addEventListener('click', () => this.closePanel()));
    this.panel.querySelectorAll<HTMLButtonElement>('[data-heist]').forEach((b) => b.addEventListener('click', () => { this.selectedId = b.dataset.heist ?? this.selectedId; this.render(); }));
    this.panel.querySelectorAll<HTMLButtonElement>('[data-bot]').forEach((b) => b.addEventListener('click', () => {
      const role = def.crew.find((s) => bots.some((x) => x.name === b.dataset.bot && x.role === s.role))?.role;
      const bot = bots.find((x) => x.name === b.dataset.bot && x.skill === Number(b.dataset.skill) && (!role || x.role === role));
      if (bot) this.hireBot(bot.role, bot);
    }));
    this.panel.querySelectorAll<HTMLButtonElement>('[data-invite]').forEach((b) => b.addEventListener('click', () => {
      const role = b.dataset.role as CrewRole | undefined;
      if (role && ROLES.includes(role)) this.invite(role, Number(b.dataset.invite));
    }));
    const fill = this.panel.querySelector<HTMLButtonElement>('[data-fill]');
    if (fill) fill.addEventListener('click', () => this.fillCrew(def.id));
    const acc = this.panel.querySelector<HTMLButtonElement>('[data-accept]');
    if (acc) acc.addEventListener('click', () => this.acceptIncoming());
  }

  /** Blips + skill-effect toasts when a finale launches; returns whether a crew blip set is shown. */
  private announceStart(id: string): void {
    const p = this.planner(); if (!p) return;
    const mods = p.modifiers(id);
    const def = this.def(id);
    const stored = this.profGet<StoredCrew>('heistcrew', id, {});
    for (const role of ROLES) {
      const c = stored[role]; if (!c) continue;
      this.game.hud.toast('CREW ON THE JOB', `${c.bot} as ${c.as} (${ROLE_LABEL[role]}) · SKILL ${c.skill}`);
      if (role === 'driver' && mods.getawayTimerScale > 1) this.game.hud.toast('DRIVER BONUS', 'Getaway timer +20%');
      if (role === 'hacker' && mods.guardWaves < 0) this.game.hud.toast('HACKER BONUS', 'One fewer guard wave');
    }
    if (def) this.game.hud.toast('HEIST CREW', `${def.title} · ${Object.keys(stored).length}/3 crew filled`);
  }

  update(dt: number): void {
    if (this.mode === 'off') return;
    const planner = this.planner();
    if (planner) {
      this.pollTimer -= dt;
      if (this.pollTimer <= 0) {
        this.pollTimer = 0.25;
        const pending = planner.debug().pending ?? '';
        if (pending && pending !== this.lastPending) { this.lastPending = pending; this.announceStart(pending); }
        if (!pending) this.lastPending = '';
      }
      if (this.lastPending && this.game.player) {
        const b = this.boardPos();
        const pp = this.game.player.position;
        if (Math.hypot(pp.x - b.x, pp.z - b.z) < 600) {
          for (const role of ROLES) this.game.frameBlips.push({ x: b.x + BLIP_OFF[role].dx, z: b.z + BLIP_OFF[role].dz, color: BLIP_COLOR[role], size: 12 });
        }
      }
    }
    if (this.open) return;
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    const b = this.boardPos();
    const pp = this.game.player.position;
    if ((pp.x - b.x) ** 2 + (pp.z - b.z) ** 2 > 1600) return;
    interact.offer({ id: 'heist-crew-call', x: b.x + 3.2, y: 1.2, z: b.z, r: 2.6, priority: 3, label: this.mode === 'loop' ? 'Crew Call — hire echo bots' : 'Crew Call — invite players', act: this.actOpen });
  }

  debug(): { active: boolean; visible: boolean; mode: string; crew: Record<string, string>; filled: number; heist: string; pendingInvite: boolean; incomingInvite: boolean } {
    const def = this.currentDef();
    const stored = def ? this.profGet<StoredCrew>('heistcrew', def.id, {}) : {};
    const crew: Record<string, string> = {};
    for (const role of ROLES) if (stored[role]) crew[role] = stored[role].as;
    const filled = Object.keys(stored).length;
    const pending = !!this.lastPending;
    return {
      active: this.mode !== 'off' && (this.open || pending || filled > 0),
      visible: this.open || pending,
      mode: this.mode,
      crew,
      filled,
      heist: def?.id ?? '',
      pendingInvite: !!this.pendingInvite,
      incomingInvite: !!this.incomingInvite,
    };
  }
}
