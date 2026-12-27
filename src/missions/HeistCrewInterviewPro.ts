import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { BOARD_HOME, boardStop } from './boardPlace';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

/**
 * S860 [H1] Heist Crew Interview Pro: hire the right hands.
 * Extends HeistCrewInterview (board via its debug(), `?.`) and HeistPlanner
 * (crew slots / cuts via list()/planFor() and profile writes, `?.`). At the
 * safehouse board (fall back to (-141,-109)) a hold-free offer starts a
 * 240 s round: 4 blipped candidates in order - driver, hacker, gunman,
 * lookout - hold 2 s to interview each for PAY.petty, finishing pays
 * PAY.job and fills crew slots. A shifty candidate (35%) lies about skill
 * and cut: a tell surfaces after a few seconds and a 1 s hold checks the
 * record (catching the liar) or they take the slot at a worse cut. A sharp
 * candidate (20%) asks a cut 8-20% lower. One blip, at most 4 peds.
 */
const FALLBACK = BOARD_HOME;
const NEAR = 320;
const TIME_S = 240;
const WORK_S = 2;
const CHECK_S = 1;
const TELL_DELAY = 2.5;
const TELL_WINDOW = 10;
const OFFER_R = 5;
const ROLES = ['driver', 'hacker', 'gunman', 'lookout'] as const;
type Role = (typeof ROLES)[number];
const LABEL: Record<Role, string> = { driver: 'DRIVER', hacker: 'HACKER', gunman: 'GUNMAN', lookout: 'LOOKOUT' };
const NAMES: Record<Role, string[]> = {
  driver: ['Milo Wheels Carr', 'Petra Voss', 'Rook Delgado', 'Dusty Malone', 'Sasha Sixth Vale'],
  hacker: ['Ghost in the Wire', 'Sable Quinn', 'Bit by Bit', 'Nocturne', 'Key Lime'],
  gunman: ['Mara Ironhand', 'Briar Kade', 'Tidewater Tom', 'Vex Hollow', 'Iron Cass'],
  lookout: ['Perch', 'Wren Okafor', 'Tallulah', 'Echo', 'Signal'],
};
const LOOKS: Record<Role, 'gang' | 'business' | 'worker' | 'casual'> = { driver: 'worker', hacker: 'business', gunman: 'gang', lookout: 'casual' };
const KEY = 'havocbay-heist-crew-interview-pro';

interface Cand {
  role: Role; name: string; claimedSkill: number; trueSkill: number;
  claimedCut: number; trueCut: number; sharp: boolean; shifty: boolean;
  checked: boolean; tellAt: number; tellLeft: number;
  x: number; z: number; female: boolean;
}
interface Hired { role: Role; name: string; skill: number; cut: number; sharp: boolean; caught: boolean }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}

export class HeistCrewInterviewPro implements System {
  static anchor = { x: FALLBACK.x, z: FALLBACK.z, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: FALLBACK.x, z: FALLBACK.z, color: '#ffd23f', size: 10 };
  private board = { ...FALLBACK };
  private boardTimer = 0;
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = TIME_S;
  private cur: Cand | null = null;
  private peds: CharacterModel[] = [];
  private hired: Hired[] = [];
  private caughtLiars = 0;
  private sharpCount = 0;
  private liarSprung = 0;
  private runs = 0;
  private usedNames = new Set<string>();

  constructor(private game: Game) {
    (game as any).heistCrewInterviewPro = this;
    this.group.name = 'heist-crew-interview-pro';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.buildBoard();
    this.ring = inst.add('ring', { x: FALLBACK.x, y: 0.05, z: FALLBACK.z, scale: 3, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: FALLBACK.x, y: 0, z: FALLBACK.z, sx: 1.2, sy: 14, sz: 1.2, color: 0xffd23f, owner: this.group });
    this.buildPool();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.abort('You went down at the board.'); });
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, idx: this.idx,
      hired: this.hired.length, timeLeft: Math.ceil(this.timeLeft),
      candidate: this.cur?.name ?? '', shifty: this.cur?.shifty ?? false,
      sharp: this.cur?.sharp ?? false, checked: this.cur?.checked ?? false,
      caughtLiars: this.caughtLiars, liarSprung: this.liarSprung,
      sharpCount: this.sharpCount, runs: this.runs, board: { x: this.board.x, z: this.board.z },
    };
  }

  private buildBoard() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) =>
      parts.push(paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    const bx = FALLBACK.x + 11, bz = FALLBACK.z - 4.5; // beside the heist board
    for (const s of [-1, 1]) { box(bx + s * 2.2, 1, bz, 0.3, 2, 0.3, 0x4a3826); }
    box(bx, 2.15, bz, 5, 0.25, 0.25, 0x9a6b3f);
    box(bx, 2.55, bz, 5.2, 0.18, 0.18, 0xffd23f);
    for (let i = 0; i < 4; i++) { box(bx - 1.8 + i * 1.2, 1.55, bz + 0.12, 0.9, 0.65, 0.05, 0xe8e2d2); }
    box(bx - 1.6, 0.5, bz + 1.4, 2.4, 1, 1.1, 0x39455a);
    box(bx + 1.6, 0.5, bz + 1.4, 2.4, 1, 1.1, 0x2e5a8f);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'heist-crew-interview-pro-board'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildPool() {
    ROLES.forEach((role, i) => {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      try { m.applyLook(randomLook(LOOKS[role], female, () => 0.23 + i * 0.17)); } catch { /* default look */ }
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      m.object.visible = false;
      this.group.add(m.object);
      this.peds.push(m);
    });
  }

  private refreshBoard() {
    for (const name of ['HeistPlanner', 'HeistCrewInterview'] as const) {
      try {
        const f = this.game.feature<{ debug?: () => { board?: { x?: number; z?: number } } }>(name);
        const b = f?.debug?.()?.board;
        if (b && typeof b.x === 'number' && typeof b.z === 'number') { this.board = { x: b.x, z: b.z }; return; }
      } catch { /* optional */ }
    }
    this.board = { ...FALLBACK };
  }

  private baseActive(): boolean {
    try { return this.game.feature<{ debug?: () => { active?: boolean } }>('HeistCrewInterview')?.debug?.()?.active === true; }
    catch { return false; }
  }

  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private offer(id: string, x: number, z: number, label: string, act: () => void, hold?: number, priority = 5) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r: OFFER_R, priority, label, act, ...(hold ? { hold } : {}) });
  }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private sound(vol: number) {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol, position: this.game.player.position.clone() }); } catch { /* no audio */ }
  }

  private makeCandidate(idx: number): Cand {
    const role = ROLES[idx];
    const pool = NAMES[role].filter((n) => !this.usedNames.has(n));
    const name = pool.length ? pool[Math.floor(Math.random() * pool.length)] : NAMES[role][idx % NAMES[role].length];
    this.usedNames.add(name);
    const claimedSkill = 1 + Math.floor(Math.random() * 5);
    let claimedCut = 8 + claimedSkill * 2;
    const sharp = Math.random() < 0.20;
    let trueCut = claimedCut;
    if (sharp) {
      const drop = 8 + Math.random() * 12; // 8-20% lower
      trueCut = Math.max(5, Math.round(claimedCut * (1 - drop / 100)));
      claimedCut = trueCut;
    }
    const shifty = !sharp && Math.random() < 0.35;
    const trueSkill = shifty ? Math.max(1, claimedSkill - 2) : claimedSkill;
    if (shifty) trueCut = claimedCut + 4; // honest cut is worse than the pitch
    const ang = 0.5 + idx * 1.35;
    return {
      role, name, claimedSkill, trueSkill, claimedCut, trueCut, sharp, shifty,
      checked: false, tellAt: this.game.time + TELL_DELAY, tellLeft: 0,
      ...boardStop(this.board, Math.cos(ang) * 7, Math.sin(ang) * 7, false),
      female: idx % 2 === 1,
    };
  }

  private showPed(idx: number) {
    this.peds.forEach((m, i) => {
      const on = i === idx && !!this.cur;
      m.object.visible = on;
      if (on && this.cur) {
        m.object.position.set(this.cur.x, 0, this.cur.z);
        m.object.rotation.y = Math.atan2(this.board.x - this.cur.x, this.board.z - this.cur.z);
      }
    });
  }
  private hidePeds() { for (const m of this.peds) m.object.visible = false; }

  private start() {
    if (this.active || this.disposed) return;
    if (this.baseActive()) { this.game.hud.toast('INTERVIEW RUNNING', 'The base crew interview is already going - finish that first'); return; }
    this.active = true; this.idx = 0; this.hired = []; this.caughtLiars = 0; this.sharpCount = 0; this.liarSprung = 0;
    this.timeLeft = TIME_S; this.usedNames.clear();
    this.game.bus.emit('mission', { kind: 'start', id: 'heist-crew-interview-pro', text: 'Interview 4 crew candidates' });
    this.game.hud.toast('CREW INTERVIEW PRO', `${TIME_S} seconds - 4 candidates - ${PAY.job} dollars to finish`);
    this.beginCandidate();
  }

  private beginCandidate() {
    this.cur = this.makeCandidate(this.idx);
    this.showPed(this.idx);
    if (this.cur.sharp) this.sharpCount++;
    this.game.hud.toast(`CANDIDATE ${this.idx + 1}/4`, `${LABEL[this.cur.role]}: ${this.cur.name} - claims skill ${this.cur.claimedSkill}/5, cut ${this.cur.claimedCut}%`);
  }

  private checkRecord() {
    if (!this.active || !this.cur || !this.cur.shifty || this.cur.checked) return;
    this.cur.checked = true; this.caughtLiars++;
    this.game.bus.emit('toast', { big: 'LIAR CAUGHT', small: `${this.cur.name} claims ${this.cur.claimedSkill} but is really ${this.cur.trueSkill}/5 - honest cut ${this.cur.trueCut}%` });
    this.sound(0.6);
  }

  private interview() {
    if (!this.active || !this.cur) return;
    const c = this.cur;
    let skill = c.trueSkill;
    let cut = c.checked || !c.shifty ? c.trueCut : c.trueCut + 4; // sprung liar: worse cut
    if (c.shifty && !c.checked) { this.liarSprung++; this.game.hud.toast('LIAR SPRUNG', `${c.name} took the slot at a worse cut - ${cut}% for skill ${skill}/5`); }
    else if (c.sharp) this.game.hud.toast('SHARP DEAL', `${c.name} takes only ${cut}% - a sharp cut`);
    else this.game.hud.toast('HIRED', `${c.name} - skill ${skill}/5 - cut ${cut}%`);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `crew-interview-pro-${c.role}` });
    this.hired.push({ role: c.role, name: c.name, skill, cut, sharp: c.sharp, caught: c.shifty && c.checked });
    this.sound(0.55);
    this.cur = null; this.hidePeds();
    if (this.idx >= ROLES.length - 1) { void this.finish(); return; }
    this.idx++; this.beginCandidate();
  }

  private writeCrew() {
    try { (this.game as any).profile?.set?.('heistCrewInterviewPro', 'crew', this.hired.map((h) => ({ role: h.role, name: h.name, skill: h.skill, cut: h.cut }))); } catch { /* optional */ }
    try { localStorage.setItem(KEY, JSON.stringify(this.hired)); } catch { /* private mode */ }
    try {
      const planner = this.game.feature<any>('HeistPlanner');
      const defs = typeof planner?.list === 'function' ? planner.list() : null;
      const def = Array.isArray(defs) && defs.length ? defs[0] : null;
      if (!def) return;
      const prev = typeof planner?.planFor === 'function' ? planner.planFor(def.id) : null;
      const crew: Record<string, string> = { ...(prev?.crew ?? {}) };
      const skills: Record<string, number> = { ...(prev?.skills ?? {}) };
      for (const h of this.hired) {
        if (h.role === 'lookout') continue; // planner has no lookout slot
        const slot = def.crew?.find((s: any) => s.role === h.role);
        const opts: any[] = Array.isArray(slot?.options) ? slot.options : [];
        if (!opts.length) continue;
        const best = [...opts].sort((a: any, b: any) => (Math.abs(a.skill - h.skill) - Math.abs(b.skill - h.skill)) || (Math.abs(a.cut - h.cut) - Math.abs(b.cut - h.cut)))[0];
        if (best) { crew[h.role] = best.name; skills[h.role] = best.skill; }
      }
      (this.game as any).profile?.set?.('heists', def.id, { crew, skills, approach: prev?.approach ?? def.approaches?.[0] ?? 'quiet' });
    } catch { /* planner optional */ }
  }

  private async finish() {
    this.active = false; this.hidePeds();
    this.writeCrew();
    const split = this.hired.reduce((a, h) => a + h.cut, 0);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'heist-crew-interview-pro-complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'heist-crew-interview-pro' });
    this.game.hud.toast('CREW SIGNED', `4 hired - split ${split}% - ${this.caughtLiars} liar(s) caught - board filled`);
    (this.game as any).missions?.bark('wren', 'Good hands. The board is filled - now plan the job.');
    this.sound(0.7); this.runs++;
  }

  private abort(why: string) {
    if (!this.active) return;
    this.active = false; this.cur = null; this.hidePeds();
    this.game.bus.emit('mission', { kind: 'fail', id: 'heist-crew-interview-pro' });
    this.game.hud.toast('INTERVIEW CUT SHORT', why);
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    this.boardTimer -= dt;
    if (this.boardTimer <= 0) { this.boardTimer = 0.5; this.refreshBoard(); }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - this.board.x, cam.z - this.board.z) > NEAR;
    this.group.visible = !camFar || this.active;
    if (camFar && !this.active) { this.setHud(''); return; }
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearBoard = onFoot && this.dist(this.board.x, this.board.z) < OFFER_R;
    this.ring.set(this.board.x, 0.05, this.board.z, this.active ? 3.4 : 3 + Math.sin(this.game.time * 3) * 0.25);
    this.beam.setTRS(this.board.x, 0, this.board.z, 1.2, 14, 1.2);

    if (!this.active) {
      if (nearBoard) this.offer('heist-crew-pro-start', this.board.x, this.board.z,
        `Interview crew pro - 4 candidates - ${PAY.job} dollars to finish${this.baseActive() ? ' (base interview running)' : ''}`, () => this.start());
      this.setHud(nearBoard ? `SAFEHOUSE BOARD - interview 4 crew in ${TIME_S}s, catch the liars` : '');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.abort('Out of time - the candidates walked.'); return; }
    const c = this.cur; if (!c) return;
    this.blip.x = c.x; this.blip.z = c.z; this.game.frameBlips.push(this.blip);
    this.ring.set(c.x, 0.05, c.z, 2.6 + Math.sin(this.game.time * 4) * 0.25);
    this.beam.setTRS(c.x, 0, c.z, 1.1, 12, 1.1);
    const tellLive = c.shifty && !c.checked && this.game.time >= c.tellAt && c.tellLeft > 0;
    if (c.shifty && !c.checked && c.tellLeft === 0 && this.game.time >= c.tellAt) {
      c.tellLeft = TELL_WINDOW;
      this.game.hud.toast('SOMETHING SMELLS OFF', `${c.name} is smiling too hard - check the record fast`);
    }
    if (c.tellLeft > 0) {
      c.tellLeft -= dt;
      if (c.tellLeft <= 0 && c.shifty && !c.checked) { this.game.hud.toast('TOO LATE', `The record check window closed on ${c.name}`); }
    }
    const near = onFoot && this.dist(c.x, c.z) < OFFER_R;
    if (near) {
      if (tellLive) {
        this.offer('heist-crew-pro-check', c.x, c.z, `Check record - ${c.name} (tell! ${Math.ceil(c.tellLeft)}s)`, () => this.checkRecord(), CHECK_S, 8);
      } else {
        const shown = c.checked ? c.trueSkill : c.claimedSkill;
        const cutShown = c.checked ? c.trueCut : c.claimedCut;
        this.offer('heist-crew-pro-interview', c.x, c.z,
          `Interview ${LABEL[c.role]} ${c.name} (${this.idx + 1}/4) - skill ${shown}/5, cut ${cutShown}% - +${PAY.petty} dollars`, () => this.interview(), WORK_S);
      }
    }
    const ped = this.peds[this.idx];
    if (ped && Math.hypot(cam.x - c.x, cam.z - c.z) < 120) {
      ped.update(dt);
      ped.object.rotation.y = Math.atan2(this.game.player.position.x - c.x, this.game.player.position.z - c.z);
    }
    const warn = tellLive ? ' - TELL: check the record!' : c.checked ? ' - record checked: honest numbers' : c.sharp ? ' - sharp cut' : '';
    this.setHud(`${LABEL[c.role].toUpperCase()} ${this.idx + 1}/4 - ${c.name} (claims ${c.claimedSkill}/5, ${c.claimedCut}%) - ${Math.ceil(this.timeLeft)}s left${warn} - hired ${this.hired.length}/4`);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.cur = null; this.hidePeds();
    this.ring?.remove(); this.beam?.remove();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).heistCrewInterviewPro;
  }
}
