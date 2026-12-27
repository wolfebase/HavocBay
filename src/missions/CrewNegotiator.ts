import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { PAY } from '../systems/Bank';
import { inst, type InstHandle } from '../render/SharedInst';
export type CrewRole = 'driver' | 'hacker' | 'gunman';
const ROLES: CrewRole[] = ['driver', 'hacker', 'gunman'];
const LABEL: Record<CrewRole, string> = { driver: 'DRIVER', hacker: 'HACKER', gunman: 'GUNMAN' };
const KEY = 'havocbay-crew-cuts';
const STEP = 2;
const MIN_CUT = 5;
const MAX_CUT = 30;
const OPENING_CUT = 20;
const WALK_MS = 10 * 60 * 1000;
const CX = -41;
const CZ = -82;

interface Member {
  role: CrewRole;
  name: string;
  skill: number;
  cut: number;
  opening: number;
  rejections: number;
  walkedUntil: number;
  lastMsg: string;
}

interface StoredMember {
  name?: string;
  skill?: number;
  cut?: number;
  opening?: number;
  rejections?: number;
  walkedUntil?: number;
  lastMsg?: string;
}

const DEFAULTS: Record<CrewRole, { name: string; skill: number }> = {
  driver: { name: 'Rook Delgado', skill: 5 },
  hacker: { name: 'Ghost in the Wire', skill: 5 },
  gunman: { name: 'Mara Ironhand', skill: 5 },
};

function clampCut(v: number): number {
  return Math.max(MIN_CUT, Math.min(MAX_CUT, Math.round(v)));
}

function floorFor(skill: number): number {
  if (skill >= 5) return 12;
  if (skill >= 4) return 10;
  if (skill >= 3) return 8;
  if (skill >= 2) return 6;
  return MIN_CUT;
}

export class CrewNegotiator implements System {
  static anchor = { x: CX, z: CZ, r: 60 };

  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private crew: Member[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastPhoneOpen = false;
  private acc = 0;
  private disposed = false;
  private actOpen = () => this.openHint();

  constructor(private game: Game) {
    (game as any).crewNegotiator = this;
    this.group.name = 'crew-negotiator';
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.crew = this.seedFromHeists();
    this.load();
    this.buildHud();
    this.registerPhone();
  }

  private heists(): any {
    const h = (this.game as any).heists;
    return h && typeof h === 'object' ? h : null;
  }

  private seedFromHeists(): Member[] {
    const out: Member[] = [];
    const h = this.heists();
    let def: any = null;
    try {
      if (h && typeof h.list === 'function') {
        const defs = h.list();
        if (Array.isArray(defs) && defs.length) def = defs[0];
      }
    } catch { /* planner optional */ }
    for (const role of ROLES) {
      let name = DEFAULTS[role].name;
      let skill = DEFAULTS[role].skill;
      let cut = OPENING_CUT;
      const slot = def?.crew?.find?.((s: any) => s?.role === role);
      if (slot && Array.isArray(slot.options)) {
        const best = [...slot.options].sort((a: any, b: any) => (b.cut ?? 0) - (a.cut ?? 0))[0];
        if (best && typeof best.name === 'string') {
          name = best.name;
          skill = Math.max(1, Math.min(5, Number(best.skill) || skill));
          cut = clampCut(Number(best.cut) || OPENING_CUT);
        }
      }
      out.push({ role, name, skill, cut, opening: cut, rejections: 0, walkedUntil: 0, lastMsg: 'Asking price set.' });
    }
    return out;
  }

  private load(): void {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, StoredMember>;
      for (const m of this.crew) {
        const s = raw[m.role];
        if (!s || typeof s !== 'object') continue;
        if (typeof s.name === 'string' && s.name) m.name = s.name;
        if (typeof s.skill === 'number') m.skill = Math.max(1, Math.min(5, Math.round(s.skill)));
        if (typeof s.cut === 'number') m.cut = clampCut(s.cut);
        if (typeof s.opening === 'number') m.opening = clampCut(s.opening);
        if (typeof s.rejections === 'number') m.rejections = Math.max(0, Math.min(3, Math.round(s.rejections)));
        if (typeof s.walkedUntil === 'number') m.walkedUntil = s.walkedUntil;
        if (typeof s.lastMsg === 'string') m.lastMsg = s.lastMsg;
      }
    } catch { /* first run / private mode */ }
  }

  private save(): void {
    try {
      const raw: Record<string, StoredMember> = {};
      for (const m of this.crew) {
        raw[m.role] = { name: m.name, skill: m.skill, cut: m.cut, opening: m.opening, rejections: m.rejections, walkedUntil: m.walkedUntil, lastMsg: m.lastMsg };
      }
      localStorage.setItem(KEY, JSON.stringify(raw));
    } catch { /* private mode */ }
  }

  private baseTake(): number {
    try {
      const h = this.heists();
      if (h && typeof h.list === 'function') {
        const defs = h.list();
        if (Array.isArray(defs) && defs[0]?.take?.length === 2) return Math.max(0, Math.round(Number(defs[0].take[1]) || 0));
      }
    } catch { /* fall through */ }
    return PAY.heist * 2;
  }

  private totalCut(): number {
    return this.crew.reduce((sum, m) => sum + (Date.now() < m.walkedUntil ? 0 : m.cut), 0);
  }

  private yourShare(): number {
    return Math.max(0, Math.round(this.baseTake() * (1 - this.totalCut() / 100)));
  }

  private savedVsOpening(): number {
    let saved = 0;
    for (const m of this.crew) if (Date.now() >= m.walkedUntil) saved += Math.max(0, m.opening - m.cut);
    return Math.round((this.baseTake() * saved) / 100);
  }

  private writeBack(m: Member): void {
    const h = this.heists();
    if (!h) return;
    const setters = ['setCrewCut', 'setCut', 'setCrewCuts', 'updateCrewCut', 'applyCrewCuts'];
    for (const key of setters) {
      if (typeof h[key] === 'function') {
        try { h[key](m.role, m.cut, m.name); } catch { /* signature may differ; localStorage is source of truth */ }
        break;
      }
    }
  }

  private sound(kind: 'ok' | 'no' | 'walk'): void {
    try {
      const file = kind === 'ok' ? 'bong_001.ogg' : kind === 'no' ? 'error_004.ogg' : 'buzz_001.ogg';
      (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.45, position: this.game.player.position.clone() });
    } catch { /* audio optional */ }
  }

  private propose(role: CrewRole, delta: number): void {
    const m = this.crew.find((c) => c.role === role);
    if (!m || this.disposed) return;
    const now = Date.now();
    if (now < m.walkedUntil) {
      const mins = Math.ceil((m.walkedUntil - now) / 60000);
      this.game.hud.toast(`${LABEL[role]} IS GONE`, `${m.name} walks back in ${mins} min`);
      return;
    }
    const target = clampCut(m.cut + delta);
    if (target === m.cut) {
      this.game.hud.toast(`${LABEL[role]} AT LIMIT`, `${m.name} is already at ${m.cut}%`);
      return;
    }
    if (delta > 0) {
      m.cut = target;
      m.rejections = 0;
      m.lastMsg = `Deal. ${m.name} takes ${target}%.`;
      this.sound('ok');
    } else {
      const floor = floorFor(m.skill);
      if (target >= floor) {
        m.cut = target;
        m.rejections = 0;
        m.lastMsg = `Deal. ${m.name} takes ${target}%.`;
        this.sound('ok');
      } else if (target >= floor - STEP) {
        m.cut = floor;
        m.rejections = 0;
        m.lastMsg = `${m.name} counters at ${floor}% - that is the floor for skill ${m.skill}.`;
        this.sound('no');
        this.game.hud.toast(`${LABEL[role]} COUNTERS`, `${m.name}: ${floor}% or no deal`);
      } else {
        m.rejections += 1;
        if (m.rejections >= 3) {
          m.walkedUntil = now + WALK_MS;
          m.lastMsg = `${m.name} walked after 3 rejections.`;
          this.sound('walk');
          this.game.hud.toast(`${LABEL[role]} WALKED`, `${m.name} is gone for 10 minutes`);
        } else {
          m.lastMsg = `${m.name} rejects ${target}% (${m.rejections}/3).`;
          this.sound('no');
          this.game.hud.toast(`${LABEL[role]} REJECTS`, `${m.name} wants ${floor}%+ · ${m.rejections}/3 strikes`);
        }
      }
    }
    this.writeBack(m);
    this.save();
  }

  private resetAll(): void {
    for (const m of this.crew) {
      m.cut = m.opening;
      m.rejections = 0;
      m.walkedUntil = 0;
      m.lastMsg = 'Back to the asking price.';
    }
    this.save();
    this.game.hud.toast('CUTS RESET', 'Every crew member back at the asking price');
  }

  private openHint(): void {
    this.game.hud.toast('CREW CUTS', 'Open the phone and tap the CREW app to haggle');
  }

  private buildHud(): void {
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
  }

  private setHud(s: string): void {
    if (!this.hud || s === this.lastHud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private registerPhone(): void {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'crew', name: 'CREW', glyph: 'C', bg: 'linear-gradient(135deg,#ff9a3a,#d83a5a)',
        rows: () => this.phoneRows(),
      });
    } catch { /* phone app optional */ }
  }

  private phoneRows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [];
    const saved = this.savedVsOpening();
    rows.push({
      t: `FINALE SHARE ${this.yourShare().toLocaleString()} dollars`,
      s: `Gross take ${this.baseTake().toLocaleString()} · crew take ${this.totalCut()}%${saved > 0 ? ` · ${saved.toLocaleString()} dollars saved by haggling` : ''}`,
      c: '#7dff8a',
    });
    for (const m of this.crew) {
      const walked = Date.now() < m.walkedUntil;
      const mins = walked ? Math.ceil((m.walkedUntil - Date.now()) / 60000) : 0;
      rows.push({
        t: walked ? `${LABEL[m.role]}: ${m.name} GONE` : `${LABEL[m.role]}: ${m.name} · ${m.cut}%`,
        s: walked ? `Walks back in ${mins} min` : `Skill ${m.skill}/5 · floor ${floorFor(m.skill)}% · ${m.lastMsg}`,
        c: walked ? '#ff6b6b' : '#ffd23f',
        dim: walked,
      });
      rows.push({
        t: walked ? `Ask ${LABEL[m.role]} lower (gone)` : `Ask ${LABEL[m.role]} for ${clampCut(m.cut - STEP)}%`,
        s: walked ? 'Wait for them to walk back' : `Propose one step down from ${m.cut}%`,
        c: '#9ae6ff', dim: walked,
        act: () => this.propose(m.role, -STEP),
      });
      rows.push({
        t: walked ? `Raise ${LABEL[m.role]} (gone)` : `Give ${LABEL[m.role]} ${clampCut(m.cut + STEP)}%`,
        s: walked ? 'Wait for them to walk back' : `One step up from ${m.cut}% - always accepted`,
        c: '#8dff9a', dim: walked,
        act: () => this.propose(m.role, STEP),
      });
    }
    rows.push({ t: 'Reset all cuts to asking price', s: `Every member back to ${OPENING_CUT}%`, act: () => this.resetAll() });
    return rows;
  }

  private refreshWalked(): void {
    const now = Date.now();
    let changed = false;
    for (const m of this.crew) {
      if (m.walkedUntil && now >= m.walkedUntil) {
        m.walkedUntil = 0;
        m.rejections = 0;
        m.cut = m.opening;
        m.lastMsg = `${m.name} walked back in at the asking price.`;
        changed = true;
      }
    }
    if (changed) {
      this.save();
      this.game.hud.toast('CREW RETURNED', 'A walked-away member is back at the asking price');
    }
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 300 * 300;
    this.group.visible = near;
    if (this.ring) this.ring.setVisible(near);

    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.refreshWalked();

    const phoneOpen = (this.game as any).phone?.open === true;
    this.lastPhoneOpen = phoneOpen;
    const pp = this.game.player.position;
    const playerNear = (pp.x - CX) ** 2 + (pp.z - CZ) ** 2 < 42 * 42;
    if (phoneOpen) {
      this.setHud(`CREW CUTS · YOUR FINALE SHARE ${this.yourShare().toLocaleString()} dollars · crew take ${this.totalCut()}%`);
    } else if (playerNear && !this.game.player.vehicle && !this.game.dead) {
      this.setHud(`CREW CUTS · YOUR FINALE SHARE ${this.yourShare().toLocaleString()} dollars · open the phone to haggle`);
      (this.game as any).interact?.offer({
        id: 'crew-negotiator', x: CX, y: 1, z: CZ, r: 4, priority: 3,
        label: `Haggle crew cuts - your share ${this.yourShare().toLocaleString()} dollars`,
        act: this.actOpen,
      });
    } else {
      this.setHud('');
    }
  }

  debug() {
    const cuts: Record<string, number> = {};
    for (const m of this.crew) cuts[m.role] = m.cut;
    return {
      active: this.lastPhoneOpen || this.crew.some((m) => m.rejections > 0 || Date.now() < m.walkedUntil),
      visible: this.group.visible,
      crew: this.crew.map((m) => ({ role: m.role, name: m.name, skill: m.skill, cut: m.cut, walked: Date.now() < m.walkedUntil })),
      cuts,
      yourShare: this.yourShare(),
      grossTake: this.baseTake(),
      savedVsOpening: this.savedVsOpening(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    try { this.ring?.remove(); } catch { /* already removed */ }
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).crewNegotiator;
  }
}
