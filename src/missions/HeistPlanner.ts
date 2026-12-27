import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Blip, Game, System } from '../core/Game';
import type { MissionDef } from './types';
import { PAY } from '../systems/Bank';
import { BOARD_HOME, boardAtHouse } from './boardPlace';
import { IS_PLAY } from '../ui/play/mode';

export type CrewRole = 'driver' | 'hacker' | 'gunman';
export type Approach = 'quiet' | 'loud';

export interface CrewOption {
  name: string;
  cut: number;
  skill: 1 | 2 | 3 | 4 | 5;
}

export interface HeistCrewSlot {
  role: CrewRole;
  options: CrewOption[];
}

export interface HeistDef {
  id: string;
  title: string;
  blurb: string;
  setups: string[];
  finale: string;
  take: [number, number];
  crew: HeistCrewSlot[];
  approaches: Approach[];
  /** a job out in the world, not started from the board: choosing it marks its start; `how` says how it begins */
  onMap?: { x: number; z: number; how: string };
}

export interface HeistPlan {
  crew: Record<string, string>;
  skills: Record<string, number>;
  approach: Approach;
}

export interface PendingHeist {
  id: string;
  finale: string;
  take: [number, number];
  plan: HeistPlan;
  startedAt: number;
}

const FALLBACK = { x: BOARD_HOME.x, y: 0.18, z: BOARD_HOME.z };
const TELL_AFTER = 3; // passed jobs before a contact tells about the board
const ROLES: CrewRole[] = ['driver', 'hacker', 'gunman'];
const ROLE_LABEL: Record<CrewRole, string> = { driver: 'DRIVER', hacker: 'HACKER', gunman: 'GUNMAN' };

function crew(driver: CrewOption[], hacker: CrewOption[], gunman: CrewOption[]): HeistCrewSlot[] {
  return [
    { role: 'driver', options: driver },
    { role: 'hacker', options: hacker },
    { role: 'gunman', options: gunman },
  ];
}

function opt(name: string, cut: number, skill: 1 | 2 | 3 | 4 | 5): CrewOption {
  return { name, cut, skill };
}

const BUILTIN: HeistDef[] = [
  {
    id: 'dock-ledger',
    title: 'The Dock Ledger',
    blurb: 'Mama Corva wants a ledger stolen from the docks office. Earn her trust first, then take it clean.',
    setups: ['debt-ferry', 'debt-spin', 'debt-clean-sheets'],
    finale: 'debt-low-water',
    take: [PAY.big, PAY.heist * 2],
    approaches: ['quiet', 'loud'],
    crew: crew(
      [opt('Dusty Malone', 8, 2), opt('Petra Voss', 14, 4), opt('Rook Delgado', 20, 5)],
      [opt('Bit by Bit', 8, 2), opt('Sable Quinn', 14, 4), opt('Ghost in the Wire', 20, 5)],
      [opt('Tidewater Tom', 8, 2), opt('Briar Kade', 14, 4), opt('Mara Ironhand', 20, 5)],
    ),
  },
  {
    id: 'halcyon-vault',
    title: 'The Halcyon Vault',
    blurb: 'The Halcyon Vault. Forty floors of other people secrets and one very fat safe. Everything you have learned.',
    setups: ['hot-list', 'party-favors', 'bad-medicine', 'quick-exit'],
    finale: 'big-score',
    take: [PAY.heist * 8, PAY.heist * 18],
    approaches: ['quiet', 'loud'],
    crew: crew(
      [opt('Dusty Malone', 8, 2), opt('Petra Voss', 14, 4), opt('Rook Delgado', 20, 5)],
      [opt('Bit by Bit', 8, 2), opt('Sable Quinn', 14, 4), opt('Ghost in the Wire', 20, 5)],
      [opt('Tidewater Tom', 8, 2), opt('Briar Kade', 14, 4), opt('Mara Ironhand', 20, 5)],
    ),
  },
  {
    id: 'jet-run',
    title: 'The Jet Run',
    blurb: 'Steal the Arrow, outrun the police helicopters, then strafe an armoured convoy on the east ring road.',
    setups: ['bay-runner'],
    finale: 'jet-heist',
    take: [PAY.heist * 4, PAY.heist * 10],
    approaches: ['quiet', 'loud'],
    crew: crew(
      [opt('Rook Delgado', 20, 5), opt('Petra Voss', 14, 4), opt('Dusty Malone', 8, 2)],
      [opt('Ghost in the Wire', 20, 5), opt('Sable Quinn', 14, 4), opt('Bit by Bit', 8, 2)],
      [opt('Mara Ironhand', 20, 5), opt('Briar Kade', 14, 4), opt('Tidewater Tom', 8, 2)],
    ),
  },
];

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export class HeistPlanner implements System {
  private game: Game;
  private defs: HeistDef[] = [...BUILTIN];
  private group = new THREE.Group();
  private boardPos = { x: FALLBACK.x, z: FALLBACK.z };
  private boardTimer = 0;
  private panel: HTMLDivElement | null = null;
  private open = false;
  private selectedId = BUILTIN[0].id;
  private selections = new Map<string, Record<string, string>>();
  private approaches = new Map<string, Approach>();
  private pending: PendingHeist | null = null;
  private lastPayout = 0;
  private payoutTimer = 0;
  private actOpen = () => this.openBoard();
  private told = false;
  private blip: Blip = { x: FALLBACK.x, z: FALLBACK.z, color: '#ffd84a', size: 9 };

  private markBlip: Blip = { x: 0, z: 0, color: '#ffd84a', size: 9, job: true };
  private marked = false;

  constructor(game: Game) {
    this.game = game;
    (game as any).heists = this;
    this.group.name = 'heist-board';
    this.game.gfx.scene.add(this.group);
    this.buildBoard(this.boardPos.x, this.boardPos.z);
    this.buildPanel();
    this.told = this.profGet('heists', 'boardTold', false);
    this.game.bus.on('mission', (e) => this.onMission(e.kind, e.id));
    window.addEventListener('keydown', this.onKey, true);
  }

  register(def: HeistDef): boolean {
    if (!def || !def.id || !def.finale || !Array.isArray(def.setups) || !Array.isArray(def.crew)) return false;
    const i = this.defs.findIndex((d) => d.id === def.id);
    if (i >= 0) this.defs[i] = def; else this.defs.push(def);
    return true;
  }

  list(): HeistDef[] { return [...this.defs]; }

  private missions(): { isDone(id: string): boolean; defs: MissionDef[]; play(d: MissionDef): void; progress?: { medals: Record<string, number> } } | null {
    const m = (this.game as any).missions;
    return m && typeof m.isDone === 'function' && Array.isArray(m.defs) && typeof m.play === 'function' ? m : null;
  }

  private profGet<T>(ns: string, key: string, def: T): T {
    try {
      const p = (this.game as any).profile;
      return p && typeof p.get === 'function' ? (p.get(ns, key, def) as T) : def;
    } catch { return def; }
  }

  private profSet(ns: string, key: string, value: unknown): void {
    try { (this.game as any).profile?.set?.(ns, key, value); } catch { /* profile optional */ }
  }

  private targetPos(): { x: number; y: number; z: number } {
    try {
      const p = (this.game as any).properties?.respawnPoint?.();
      if (p && typeof p.x === 'number' && typeof p.z === 'number') { const b = boardAtHouse(p.x, p.z); return { x: b.x, y: 0.18, z: b.z }; }
    } catch { /* fall through */ }
    return { ...FALLBACK };
  }

  private buildBoard(x: number, z: number): void {
    while (this.group.children.length) {
      const child = this.group.children[0] as THREE.Mesh;
      this.group.remove(child);
      child.geometry?.dispose();
      const mat = child.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose()); else mat?.dispose();
    }
    const parts: THREE.BufferGeometry[] = [];
    const postL = coloured(new THREE.BoxGeometry(0.14, 2.2, 0.14), 0x4a3826); postL.translate(-1.15, 1.1, 0);
    const postR = coloured(new THREE.BoxGeometry(0.14, 2.2, 0.14), 0x4a3826); postR.translate(1.15, 1.1, 0);
    const board = coloured(new THREE.BoxGeometry(2.6, 1.7, 0.09), 0x9a6b3f); board.translate(0, 1.45, 0);
    const frame = coloured(new THREE.BoxGeometry(2.78, 0.12, 0.12), 0x2e2118); frame.translate(0, 2.36, 0);
    parts.push(postL, postR, board, frame);
    const photoCols = [0xe8e2d2, 0xbfd9e8, 0xe8c9a0, 0xc9d8b8, 0xd8c9e8, 0xe8b8b8];
    for (let i = 0; i < 6; i++) {
      const col = i % 3; const row = Math.floor(i / 3);
      const px = -0.78 + col * 0.78; const py = 1.78 + row * 0.62;
      const photo = coloured(new THREE.BoxGeometry(0.62, 0.5, 0.02), photoCols[i]); photo.translate(px, py, 0.06);
      const pin = coloured(new THREE.CylinderGeometry(0.05, 0.05, 0.06, 8), 0xd83a2e); pin.rotateX(Math.PI / 2); pin.translate(px, py + 0.22, 0.08);
      const strip = coloured(new THREE.BoxGeometry(0.42, 0.07, 0.015), 0xfff3c9); strip.translate(px, py - 0.1, 0.07);
      parts.push(photo, pin, strip);
    }
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (merged) {
      const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.8, metalness: 0.05, emissive: new THREE.Color(0x331a08), emissiveIntensity: 0.25,
      }));
      mesh.position.set(x, 0, z);
      mesh.rotation.y = Math.PI;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      this.group.add(mesh);
    }
    this.boardPos = { x, z };
  }

  private buildPanel(): void {
    const root = document.createElement('div');
    root.id = 'hb-heist-board';
    root.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(860px,94vw);max-height:92vh;overflow:auto;' +
      'background:rgba(38,26,16,.97);border:2px solid #c9a86a;border-radius:12px;color:#f3e9d2;font-family:Rajdhani,system-ui,sans-serif;' +
      'padding:18px 20px 16px;z-index:80;box-shadow:0 24px 80px rgba(0,0,0,.7);display:none;';
    document.body.appendChild(root);
    this.panel = root;
  }

  private onKey = (e: KeyboardEvent): void => {
    if (!this.open) return;
    if (e.code === 'Escape') { e.preventDefault(); e.stopPropagation(); this.closeBoard(); }
  };

  private openBoard(): void {
    if (this.open || !this.panel) return;
    if (!this.defs.find((d) => d.id === this.selectedId)) this.selectedId = this.defs[0]?.id ?? '';
    this.open = true;
    this.render();
    this.panel.style.display = 'block';
  }

  private closeBoard(): void {
    this.open = false;
    if (this.panel) this.panel.style.display = 'none';
  }

  private selFor(def: HeistDef): Record<string, string> {
    let sel = this.selections.get(def.id);
    if (!sel) {
      sel = {};
      for (const slot of def.crew) sel[slot.role] = slot.options[0].name;
      const saved = this.profGet<Record<string, string>>('heists', def.id, {});
      if (saved && typeof saved === 'object') {
        for (const slot of def.crew) {
          const want = saved[slot.role];
          if (slot.options.some((o) => o.name === want)) sel[slot.role] = want as string;
        }
      }
      this.selections.set(def.id, sel);
    }
    return sel;
  }

  private approachFor(def: HeistDef): Approach {
    const saved = this.approaches.get(def.id) ?? this.profGet<string>('heists', def.id + ':approach', def.approaches[0] ?? 'quiet');
    return def.approaches.includes(saved as Approach) ? (saved as Approach) : (def.approaches[0] ?? 'quiet');
  }

  private doneCount(def: HeistDef): number {
    const m = this.missions();
    if (!m) return 0;
    return def.setups.filter((id) => m.isDone(id)).length;
  }

  private render(): void {
    if (!this.panel) return;
    const def = this.defs.find((d) => d.id === this.selectedId) ?? this.defs[0];
    if (!def) { this.panel.innerHTML = '<div>NO HEISTS REGISTERED</div>'; return; }
    const m = this.missions();
    const sel = this.selFor(def);
    const approach = this.approachFor(def);
    const done = this.doneCount(def);
    const ready = !!def.onMap || done === def.setups.length;
    const setupHtml = def.setups.map((id) => {
      const doneOne = m?.isDone(id);
      const title = m?.defs.find((d) => d.id === id)?.title ?? id;
      return `<div style="display:flex;gap:8px;align-items:center;background:${doneOne ? 'rgba(80,180,90,.18)' : 'rgba(255,255,255,.06)'};border:1px solid ${doneOne ? '#58c978' : '#8a7a5a'};border-radius:8px;padding:7px 10px;"><span style="font-size:18px">${doneOne ? '✓' : '○'}</span><span style="flex:1">${esc(title)}</span><span style="opacity:.75;font-size:13px">${doneOne ? 'DONE' : 'SETUP'}</span></div>`;
    }).join('');
    const crewHtml = def.crew.map((slot) => {
      const opts = slot.options.map((o) => {
        const active = sel[slot.role] === o.name;
        return `<button data-crew="${slot.role}" data-name="${esc(o.name)}" style="flex:1;min-width:120px;padding:8px;border-radius:8px;border:1px solid ${active ? '#ffd84a' : '#8a7a5a'};background:${active ? 'rgba(255,216,74,.2)' : 'rgba(255,255,255,.05)'};color:#fff;cursor:pointer;font-family:inherit;font-weight:700;">${esc(o.name)}<br><span style="font-size:12px;opacity:.85">SKILL ${o.skill} · CUT ${o.cut}%</span></button>`;
      }).join('');
      return `<div style="margin-top:12px"><div style="font-weight:800;letter-spacing:.08em;margin-bottom:6px">${ROLE_LABEL[slot.role]}</div><div style="display:flex;gap:8px;flex-wrap:wrap">${opts}</div></div>`;
    }).join('');
    const approachHtml = def.approaches.map((a) => `<button data-approach="${a}" style="padding:8px 14px;border-radius:8px;border:1px solid ${approach === a ? '#ffd84a' : '#8a7a5a'};background:${approach === a ? 'rgba(255,216,74,.2)' : 'transparent'};color:#fff;cursor:pointer;font-family:inherit;font-weight:700;text-transform:uppercase;">${a}</button>`).join('');
    const heistHtml = this.defs.map((d) => `<button data-heist="${d.id}" style="padding:9px 12px;border-radius:8px;border:1px solid ${d.id === def.id ? '#ffd84a' : '#8a7a5a'};background:${d.id === def.id ? 'rgba(255,216,74,.18)' : 'transparent'};color:#fff;cursor:pointer;font-family:inherit;font-weight:800;text-align:left;">${esc(d.title)}<br><span style="font-size:12px;opacity:.8">${this.doneCount(d)}/${d.setups.length} setups · $${d.take[0].toLocaleString()}–$${d.take[1].toLocaleString()}</span></button>`).join('');
    this.panel.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px"><h2 style="margin:0;letter-spacing:.1em;color:#ffd84a">THE HEIST BOARD</h2><button data-close="1" style="background:#c93a2e;color:#fff;border:0;border-radius:8px;padding:7px 12px;font-family:inherit;font-weight:800;cursor:pointer;">CLOSE</button></div>
      <p style="margin:8px 0 12px;opacity:.9">${esc(def.blurb)}</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap">${heistHtml}</div>
      <div style="margin-top:14px;font-weight:800;letter-spacing:.08em">${def.onMap ? 'ON THE MAP' : `SETUPS · ${done}/${def.setups.length}`}</div>
      ${def.onMap ? `<div style="margin-top:6px">${esc(def.onMap.how)}</div>` : `<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px">${setupHtml}</div>`}
      ${crewHtml}
      <div style="margin-top:14px;font-weight:800;letter-spacing:.08em">APPROACH</div>
      <div style="display:flex;gap:8px;margin-top:6px">${approachHtml}</div>
      <button data-launch="1" ${ready ? '' : 'disabled'} style="margin-top:16px;width:100%;padding:13px;border:0;border-radius:10px;background:${ready ? '#58c978' : '#555'};color:#10240f;font-family:inherit;font-weight:900;letter-spacing:.1em;font-size:18px;cursor:${ready ? 'pointer' : 'not-allowed'};">${def.onMap ? 'GO THERE · MARKED ON YOUR MAP' : ready ? 'LAUNCH FINALE · ' + esc(m?.defs.find((d) => d.id === def.finale)?.title ?? def.finale) : 'FINISH ALL SETUPS TO LAUNCH'}</button>
      <div style="margin-top:10px;font-size:13px;opacity:.75">Take $${def.take[0].toLocaleString()}–$${def.take[1].toLocaleString()} by medal · crew cuts come off the top · saved in your safehouse plan</div>`;
    this.panel.querySelectorAll<HTMLButtonElement>('[data-close]').forEach((b) => b.addEventListener('click', () => this.closeBoard()));
    this.panel.querySelectorAll<HTMLButtonElement>('[data-heist]').forEach((b) => b.addEventListener('click', () => { this.selectedId = b.dataset.heist ?? this.selectedId; this.markMap(); this.render(); }));
    this.panel.querySelectorAll<HTMLButtonElement>('[data-crew]').forEach((b) => b.addEventListener('click', () => {
      const role = b.dataset.crew as CrewRole; const name = b.dataset.name ?? '';
      const s = this.selFor(def); s[role] = name;
      this.savePlan(def);
      this.render();
    }));
    this.panel.querySelectorAll<HTMLButtonElement>('[data-approach]').forEach((b) => b.addEventListener('click', () => {
      this.approaches.set(def.id, b.dataset.approach as Approach);
      this.profSet('heists', def.id + ':approach', b.dataset.approach);
      this.render();
    }));
    const launch = this.panel.querySelector<HTMLButtonElement>('[data-launch]');
    if (launch) launch.addEventListener('click', () => this.launch(def));
  }

  private savePlan(def: HeistDef): void {
    const sel = this.selFor(def);
    const skills: Record<string, number> = {};
    for (const slot of def.crew) {
      const found = slot.options.find((o) => o.name === sel[slot.role]);
      if (found) skills[slot.role] = found.skill;
    }
    this.profSet('heists', def.id, { crew: { ...sel }, skills, approach: this.approachFor(def) });
  }

  /** chosen job lies out in the world: blip and GPS to its start */
  private markMap(): void {
    const at = this.defs.find((d) => d.id === this.selectedId)?.onMap;
    this.marked = !!at;
    if (!at) return;
    this.markBlip.x = at.x; this.markBlip.z = at.z;
    (this.game as any).waypoint = { x: at.x, z: at.z };
  }

  private launch(def: HeistDef): void {
    if (def.onMap) { this.savePlan(def); this.markMap(); this.closeBoard(); this.game.hud.toast(def.title.toUpperCase(), def.onMap.how); return; }
    const m = this.missions();
    if (!m || this.doneCount(def) !== def.setups.length) return;
    const finale = m.defs.find((d) => d.id === def.finale);
    if (!finale) { this.game.hud.toast('HEIST BOARD', 'Finale mission missing: ' + def.finale); return; }
    const sel = this.selFor(def);
    const skills: Record<string, number> = {};
    for (const slot of def.crew) { const f = slot.options.find((o) => o.name === sel[slot.role]); if (f) skills[slot.role] = f.skill; }
    const plan: HeistPlan = { crew: { ...sel }, skills, approach: this.approachFor(def) };
    this.savePlan(def);
    this.pending = { id: def.id, finale: def.finale, take: def.take, plan, startedAt: this.game.time };
    this.profSet('heists', 'active', { id: def.id, finale: def.finale });
    this.closeBoard();
    this.game.hud.toast('HEIST LAUNCHED', `${def.title} · ${plan.approach} approach · getaway timer x${plan.skills.driver >= 4 ? '1.2' : '1.0'}`);
    m.play(finale);
  }

  planFor(id: string): HeistPlan | null {
    const saved = this.profGet<Partial<HeistPlan> & { crew?: Record<string, string>; skills?: Record<string, number>; approach?: string } | null>('heists', id, null);
    if (!saved || !saved.crew || !saved.skills || !saved.approach) return null;
    return { crew: saved.crew, skills: saved.skills, approach: saved.approach === 'loud' ? 'loud' : 'quiet' };
  }

  skillFor(id: string, role: CrewRole): number { return this.planFor(id)?.skills[role] ?? 0; }

  modifiers(id: string): { getawayTimerScale: number; guardWaves: number; quiet: boolean } {
    const plan = this.planFor(id);
    return {
      getawayTimerScale: (plan?.skills.driver ?? 0) >= 4 ? 1.2 : 1,
      guardWaves: (plan?.skills.hacker ?? 0) >= 3 ? -1 : 0,
      quiet: plan?.approach === 'quiet',
    };
  }

  /** one phone message with a map marker: nothing else in the game leads a new player to the board */
  private tellBoard(id: string): void {
    const m = this.missions(), d = m?.defs.find((q) => q.id === id);
    if (!m || !d || d.kind === 'trial') return;
    let n = 0;
    for (const q of m.defs) if (q.kind !== 'trial' && q.id !== id && m.isDone(q.id)) n++;
    if (n + 1 < TELL_AFTER) return;
    this.told = true;
    this.profSet('heists', 'boardTold', true);
    setTimeout(() => {
      const g = this.game as any, home = this.targetPos().x !== FALLBACK.x;
      g.missions?.bark?.(d.contact, `Ready for bigger money? There is a heist board ${home ? 'beside your safehouse' : 'in the midtown park'}: pick a job, a crew and a way in. It is on your map.`);
      if (IS_PLAY && !g.waypoint) g.waypoint = { x: this.boardPos.x, z: this.boardPos.z };
    }, 9000);
  }

  private onMission(kind: string, id: string): void {
    if (kind === 'pass' && !this.told) this.tellBoard(id);
    if (!this.pending || id !== this.pending.finale) return;
    if (kind === 'fail' || kind === 'abandon') {
      this.game.hud.toast('HEIST FAILED', this.pending.id + ' — plan kept for the next run');
      this.pending = null;
      return;
    }
    if (kind !== 'pass') return;
    const p = this.pending;
    this.pending = null;
    const medal = Math.max(0, Math.min(3, (this.missions()?.progress?.medals ?? {})[id] ?? 1));
    const take = Math.round(p.take[0] + (p.take[1] - p.take[0]) * (medal / 3));
    const def = this.defs.find((d) => d.id === p.id);
    let cuts = 0; const rows: string[] = [];
    if (def) {
      for (const slot of def.crew) {
        const found = slot.options.find((o) => o.name === p.plan.crew[slot.role]);
        const cut = found ? Math.round((take * found.cut) / 100) : 0;
        cuts += cut; rows.push(`${found?.name ?? slot.role} (${ROLE_LABEL[slot.role]}) −$${cut.toLocaleString()}`);
      }
    }
    const share = Math.max(0, take - cuts);
    this.lastPayout = share;
    this.payoutTimer = 9;
    this.game.bus.emit('cash', { amount: share, reason: 'heist:' + p.id });
    this.renderPayout(def?.title ?? p.id, take, medal, rows, share);
  }

  private renderPayout(title: string, take: number, medal: number, rows: string[], share: number): void {
    if (!this.panel) return;
    this.open = true;
    this.panel.innerHTML = `
      <h2 style="margin:0;color:#ffd84a;letter-spacing:.1em">HEIST PAID · ${esc(title.toUpperCase())}</h2>
      <p style="margin:10px 0">Medal ${['NONE', 'BRONZE', 'SILVER', 'GOLD'][medal]} · gross take <b>$${take.toLocaleString()}</b></p>
      <div style="display:grid;gap:6px">${rows.map((r) => `<div style="background:rgba(255,255,255,.06);padding:8px 10px;border-radius:8px">${esc(r)}</div>`).join('')}</div>
      <div style="margin-top:14px;font-size:24px;font-weight:900;color:#7dff8a">YOUR SHARE +$${share.toLocaleString()}</div>
      <button data-close="1" style="margin-top:12px;padding:10px 16px;border:0;border-radius:8px;background:#ffd84a;font-family:inherit;font-weight:900;cursor:pointer;">BACK TO THE BOARD</button>`;
    this.panel.style.display = 'block';
    this.panel.querySelectorAll<HTMLButtonElement>('[data-close]').forEach((b) => b.addEventListener('click', () => this.closeBoard()));
  }

  update(dt: number): void {
    if (this.payoutTimer > 0) {
      this.payoutTimer -= dt;
      if (this.payoutTimer <= 0 && this.open && this.panel && this.panel.innerHTML.includes('HEIST PAID')) this.closeBoard();
    }
    this.boardTimer -= dt;
    if (this.boardTimer <= 0) {
      this.boardTimer = 0.5;
      const t = this.targetPos();
      if (Math.hypot(t.x - this.boardPos.x, t.z - this.boardPos.z) > 2) this.buildBoard(t.x, t.z);
    }
    if (this.told) { this.blip.x = this.boardPos.x; this.blip.z = this.boardPos.z; this.game.frameBlips.push(this.blip); }
    if (this.marked) {
      const q = this.game.player.position;
      if (Math.hypot(q.x - this.markBlip.x, q.z - this.markBlip.z) < 12) this.marked = false; else this.game.frameBlips.push(this.markBlip);
    }
    if (this.open) return;
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    const pp = this.game.player.position;
    const dx = pp.x - this.boardPos.x; const dz = pp.z - this.boardPos.z;
    if (dx * dx + dz * dz > 1600) return;
    interact.offer({ id: 'heist-board', x: this.boardPos.x, y: 1.2, z: this.boardPos.z, r: 2.4, priority: 2, label: 'Heist Board — plan a job', act: this.actOpen });
  }

  debug() {
    return {
      active: this.open || !!this.pending,
      visible: this.open,
      heists: this.defs.length,
      open: this.open,
      pending: this.pending?.id ?? '',
      payout: this.lastPayout,
      selected: this.selectedId,
      board: { x: this.boardPos.x, z: this.boardPos.z },
    };
  }
}
