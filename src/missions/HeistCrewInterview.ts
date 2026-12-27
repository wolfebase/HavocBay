import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { BOARD_HOME, boardStop } from './boardPlace';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';

const FALLBACK = BOARD_HOME;
const DURATION = 240;
const VET_HOLD = 2;
const DEAL_HOLD = 1;
const POACH_CHANCE = 0.35;
const POACH_DELAY = 1;
const POACH_WINDOW = 10;
const KEY = 'havocbay-heist-crew-interview';

type Role = 'driver' | 'hacker' | 'gunman' | 'lookout';
const ROLES: Role[] = ['driver', 'hacker', 'gunman', 'lookout'];
const LABEL: Record<Role, string> = { driver: 'DRIVER', hacker: 'HACKER', gunman: 'GUNMAN', lookout: 'LOOKOUT' };
const NAMES: Record<Role, string[]> = {
  driver: ['Milo Wheels Carr', 'Petra Voss', 'Rook Delgado', 'Dusty Malone', 'Sasha Sixth Vale'],
  hacker: ['Ghost in the Wire', 'Sable Quinn', 'Bit by Bit', 'Nocturne', 'Key Lime'],
  gunman: ['Mara Ironhand', 'Briar Kade', 'Tidewater Tom', 'Vex Hollow', 'Iron Cass'],
  lookout: ['Perch', 'Wren Okafor', 'Tallulah', 'Echo', 'Signal'],
};
const LOOKS: Record<Role, 'gang' | 'business' | 'worker' | 'casual'> = { driver: 'worker', hacker: 'business', gunman: 'gang', lookout: 'casual' };

interface Candidate { role: Role; name: string; skill: number; cut: number; x: number; z: number; female: boolean }
interface Hired extends Candidate { poached: boolean }

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class HeistCrewInterview implements System {
  static anchor = { x: FALLBACK.x, z: FALLBACK.z, r: 100 };
  private group = new THREE.Group();
  private desk = new THREE.Group();
  private ring: InstHandle | null = null;
  private rivalBeam: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: FALLBACK.x, z: FALLBACK.z, color: '#ffd23f', size: 9 };
  private board = { ...FALLBACK };
  private boardTimer = 0;
  private phoneDone = false;
  private phoneRetry = 0;
  private disposed = false;
  private active = false;
  private startedAt = 0;
  private idx = 0;
  private current: Candidate | null = null;
  private ped: CharacterModel | null = null;
  private hired: Hired[] = [];
  private lastCrew: Hired[] = [];
  private nextDelay = 0;
  private poachWill = false;
  private poachAt = 0;
  private poachDeadline = 0;
  private poachLive = false;
  private poachResolved = false;
  private usedNames = new Set<string>();

  constructor(private game: Game) {
    (game as any).heistCrewInterview = this;
    this.group.name = 'heist-crew-interview';
    this.game.gfx.scene.add(this.group);
    this.buildDesk();
    this.group.add(this.desk);
    this.ring = inst.add('ring', { x: this.board.x, y: 0.05, z: this.board.z, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.rivalBeam = inst.add('beam', { x: this.board.x, y: 0, z: this.board.z, sx: 1.2, sy: 6, sz: 1.2, color: 0xff3a3a, owner: this.group, visible: false });
    this.loadLast();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endInterview(false, 'down'); });
  }

  busy(): boolean { return this.active; }

  private loadLast(): void {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]');
      if (Array.isArray(raw)) this.lastCrew = raw.filter((c) => c && typeof c.name === 'string' && typeof c.skill === 'number');
    } catch { /* first run */ }
  }

  private registerPhone(): void {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'crewinterview', name: 'CREW', glyph: 'C', bg: '#7a1f2b',
      rows: () => this.phoneRows(),
    });
    this.phoneDone = true;
  }

  private phoneRows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [];
    if (this.active) {
      const left = Math.max(0, Math.ceil(DURATION - (this.game.time - this.startedAt)));
      rows.push({ t: `Interview running - ${this.hired.length}/4 hired`, s: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`, c: '#ffd23f' });
      rows.push({ t: 'Vet the blipped candidate at the board', s: this.current ? `${LABEL[this.current.role]}: ${this.current.name}` : 'Next candidate incoming', dim: true });
    } else {
      rows.push({ t: 'Start a crew interview', s: `4 candidates - ${PAY.petty} dollars each - ${PAY.job} dollars to finish`, c: '#ffd23f', act: () => this.start() });
    }
    const list = this.active ? this.hired : this.lastCrew;
    if (list.length) rows.push({ t: this.active ? 'Hired so far' : 'Last crew on file', s: `Split ${list.reduce((a, c) => a + c.cut, 0)}%`, c: '#7dff8a' });
    for (const c of list) rows.push({ t: `${LABEL[c.role]} - ${c.name}`, s: `Skill ${c.skill}/5 - cut ${c.cut}%${c.poached ? ' - poach beaten off' : ''}`, dim: false });
    if (!this.active && !list.length) rows.push({ t: 'No crew yet', s: 'Interview at the safehouse board', dim: true });
    return rows;
  }

  private refreshBoard(): void {
    try {
      const p = this.game.feature<{ debug?: () => { board?: { x?: number; z?: number } } }>('HeistPlanner');
      const b = p?.debug?.()?.board;
      if (b && typeof b.x === 'number' && typeof b.z === 'number') { this.board.x = b.x; this.board.z = b.z; return; }
    } catch { /* planner optional */ }
    this.board = { ...FALLBACK };
  }

  private buildDesk(): void {
    const parts: THREE.BufferGeometry[] = [];
    const top = coloured(new THREE.BoxGeometry(3.4, 0.12, 1.1), 0x8a5a34); top.translate(0, 0.78, 0); parts.push(top);
    for (const [lx, lz] of [[-1.55, -0.45], [1.55, -0.45], [-1.55, 0.45], [1.55, 0.45]] as const) {
      const leg = coloured(new THREE.BoxGeometry(0.12, 0.78, 0.12), 0x4a3826); leg.translate(lx, 0.39, lz); parts.push(leg);
    }
    for (let i = 0; i < 4; i++) {
      const chair = coloured(new THREE.BoxGeometry(0.55, 0.08, 0.55), 0x39455a); chair.translate(-1.15 + i * 0.77, 0.48, 1.05); parts.push(chair);
      const back = coloured(new THREE.BoxGeometry(0.55, 0.7, 0.08), 0x2c3648); back.translate(-1.15 + i * 0.77, 0.85, 1.3); parts.push(back);
    }
    const sheet = coloured(new THREE.BoxGeometry(1.4, 0.03, 0.9), 0xf3e9d2); sheet.translate(-0.6, 0.86, 0); parts.push(sheet);
    const mug = coloured(new THREE.CylinderGeometry(0.09, 0.08, 0.16, 10), 0xd83a2e); mug.translate(0.9, 0.92, 0.25); parts.push(mug);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.desk.add(mesh);
    this.desk.name = 'interview-desk';
  }

  private placeDesk(): void {
    this.desk.position.set(this.board.x + 2.6, 0, this.board.z);
    this.desk.rotation.y = -Math.PI / 2;
    this.desk.updateMatrix();
  }

  private makeCandidate(idx: number): Candidate {
    const role = ROLES[idx];
    const pool = NAMES[role].filter((n) => !this.usedNames.has(n));
    const name = pool.length ? pool[Math.floor(Math.random() * pool.length)] : NAMES[role][idx % NAMES[role].length];
    this.usedNames.add(name);
    const skill = 1 + Math.floor(Math.random() * 5);
    const cut = Math.max(8, Math.min(20, 8 + skill * 2 + Math.floor(Math.random() * 3)));
    const ang = 0.6 + idx * 1.32;
    return { role, name, skill, cut, ...boardStop(this.board, Math.cos(ang) * 3.4, Math.sin(ang) * 3.4, false), female: idx % 2 === 1 };
  }

  private spawnCurrent(): void {
    this.removePed();
    this.current = this.makeCandidate(this.idx);
    this.poachWill = Math.random() < POACH_CHANCE;
    this.poachAt = this.game.time + POACH_DELAY;
    this.poachDeadline = this.poachAt + POACH_WINDOW;
    this.poachLive = false; this.poachResolved = false;
    const m = new CharacterModel(MODELS[this.current.female ? 'woman' : 'man']);
    try { m.applyLook(randomLook(LOOKS[this.current.role], this.current.female, () => 0.2 + this.idx * 0.13)); } catch { /* default look */ }
    m.object.position.set(this.current.x, 0, this.current.z);
    m.object.rotation.y = Math.atan2(this.board.x - this.current.x, this.board.z - this.current.z);
    m.play('idle', 0);
    this.ped = m;
    this.group.add(m.object);
    if (this.rivalBeam) this.rivalBeam.setVisible(false);
    this.game.hud.toast(`CANDIDATE ${this.idx + 1}/4`, `${LABEL[this.current.role]}: ${this.current.name} - hold to vet`);
  }

  private removePed(): void {
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
    this.current = null;
  }

  private start(): void {
    if (this.active || this.disposed) return;
    this.hired = []; this.idx = 0; this.usedNames.clear();
    this.active = true; this.startedAt = this.game.time; this.nextDelay = 0.4;
    this.game.bus.emit('mission', { kind: 'start', id: 'crew-interview', text: 'Interview 4 crew at the board' });
    this.game.hud.toast('CREW INTERVIEW', `4 candidates - ${DURATION / 60} minutes - ${PAY.job} dollars to finish`);
    this.sound(0.4);
  }

  private vet(): void {
    if (!this.current || this.poachLive) return;
    const c = this.current;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crew interview' });
    this.hired.push({ ...c, poached: this.poachResolved });
    this.game.hud.toast('HIRED', `${c.name} - skill ${c.skill}/5 - cut ${c.cut}%`);
    this.sound(0.55);
    this.advance();
  }

  private closeDeal(): void {
    if (!this.current || !this.poachLive || this.poachResolved) return;
    this.poachLive = false; this.poachResolved = true;
    if (this.rivalBeam) this.rivalBeam.setVisible(false);
    this.game.hud.toast('DEAL CLOSED', `Rival recruiter beaten off - ${this.current.name} stays`);
    this.sound(0.6);
  }

  private loseCurrent(): void {
    if (!this.current) return;
    const c = this.current;
    this.poachLive = false;
    if (this.rivalBeam) this.rivalBeam.setVisible(false);
    this.game.hud.toast('POACHED', `${c.name} signed with the rival - slot lost`);
    this.sound(0.3);
    this.advance();
  }

  private advance(): void {
    this.removePed();
    this.idx++;
    if (this.idx >= ROLES.length) this.finish();
    else this.nextDelay = 0.8;
  }

  private finish(): void {
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'crew interview complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'crew-interview' });
    this.writeBoard();
    this.lastCrew = [...this.hired];
    try { localStorage.setItem(KEY, JSON.stringify(this.hired)); } catch { /* private mode */ }
    const split = this.hired.reduce((a, c) => a + c.cut, 0);
    this.game.hud.toast('CREW SIGNED', `${this.hired.length}/4 hired - split ${split}% - see the board`);
    this.sound(0.7);
  }

  private endInterview(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    this.removePed();
    if (this.rivalBeam) this.rivalBeam.setVisible(false);
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crew-interview' });
      this.game.hud.toast('INTERVIEW CUT SHORT', why === 'down' ? 'You went down' : 'Out of time');
    }
  }

  private writeBoard(): void {
    if (!this.hired.length) return;
    try { (this.game as any).profile?.set?.('crewinterview', 'last', this.hired.map((c) => ({ role: c.role, name: c.name, skill: c.skill, cut: c.cut }))); } catch { /* optional */ }
    try {
      const planner = this.game.feature<any>('HeistPlanner');
      const defs = typeof planner?.list === 'function' ? planner.list() : null;
      const def = Array.isArray(defs) && defs.length ? defs[0] : null;
      if (!def) return;
      const prev = typeof planner?.planFor === 'function' ? planner.planFor(def.id) : null;
      const crew: Record<string, string> = { ...(prev?.crew ?? {}) };
      const skills: Record<string, number> = { ...(prev?.skills ?? {}) };
      for (const c of this.hired) {
        if (c.role === 'lookout') continue;
        const slot = def.crew?.find((s: any) => s.role === c.role);
        const opts: any[] = Array.isArray(slot?.options) ? slot.options : [];
        if (!opts.length) continue;
        const best = [...opts].sort((a: any, b: any) => (Math.abs(a.skill - c.skill) - Math.abs(b.skill - c.skill)) || (Math.abs(a.cut - c.cut) - Math.abs(b.cut - c.cut)))[0];
        if (best) { crew[c.role] = best.name; skills[c.role] = best.skill; }
      }
      (this.game as any).profile?.set?.('heists', def.id, { crew, skills, approach: prev?.approach ?? def.approaches?.[0] ?? 'quiet' });
    } catch { /* planner optional */ }
  }

  private sound(vol: number): void {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol, position: new THREE.Vector3(this.board.x, 1, this.board.z) }); } catch { /* no audio */ }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    if (this.disposed) return;
    this.boardTimer -= dt;
    if (this.boardTimer <= 0) { this.boardTimer = 0.5; this.refreshBoard(); this.placeDesk(); }
    if (!this.phoneDone) {
      this.phoneRetry -= dt;
      if (this.phoneRetry <= 0) { this.phoneRetry = 1; this.registerPhone(); }
    }
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - this.board.x, cam.z - this.board.z) < 260;
    this.group.visible = camNear || this.active;
    if (this.ring) this.ring.set(this.board.x, 0.05, this.board.z, this.active ? 3.2 : 2.6);
    const p = this.game.player.position;
    const playerNearBoard = Math.hypot(p.x - this.board.x, p.z - this.board.z) < 5.5;
    if (!this.active && !camNear && !playerNearBoard) { this.setHud(''); return; }
    if (!this.active) {
      if (playerNearBoard && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({ id: 'crew-interview-start', x: this.board.x, y: 1, z: this.board.z, r: 5, priority: 4, label: `Interview crew - ${PAY.job} dollars to finish`, act: () => this.start() });
      }
      this.setHud(playerNearBoard ? `Crew interview: ${PAY.job} dollars to finish 4 hires - split 8-20% each` : '');
      return;
    }
    if (this.ring) this.ring.setColor(this.poachLive ? 0xff3a3a : 0x3cdc5a);
    const left = DURATION - (this.game.time - this.startedAt);
    if (left <= 0) { this.endInterview(false, 'time'); return; }
    if (this.nextDelay > 0) {
      this.nextDelay -= dt;
      if (this.nextDelay <= 0) this.spawnCurrent();
    }
    if (this.ped && camNear) this.ped.update(dt);
    if (this.current && this.ped) {
      this.ped.object.rotation.y = Math.atan2(p.x - this.ped.object.position.x, p.z - this.ped.object.position.z);
      this.blip.x = this.ped.object.position.x; this.blip.z = this.ped.object.position.z;
      this.game.frameBlips.push(this.blip);
    } else if (camNear) {
      this.blip.x = this.board.x; this.blip.z = this.board.z; this.game.frameBlips.push(this.blip);
    }
    if (this.current && this.poachWill && !this.poachResolved && !this.poachLive && this.game.time >= this.poachAt) {
      this.poachLive = true;
      if (this.rivalBeam) this.rivalBeam.set(this.ped?.object.position.x ?? this.current.x, 0, this.ped?.object.position.z ?? this.current.z, 1.2);
      if (this.rivalBeam) this.rivalBeam.setVisible(true);
      this.game.hud.toast('RIVAL RECRUITER', `A rival is poaching ${this.current.name} - close the deal fast`);
      this.sound(0.5);
    }
    if (this.poachLive && this.game.time > this.poachDeadline) this.loseCurrent();
    if (this.current && !this.game.player.vehicle && !this.game.dead) {
      const x = this.ped?.object.position.x ?? this.current.x;
      const z = this.ped?.object.position.z ?? this.current.z;
      if (this.poachLive) {
        (this.game as any).interact?.offer({ id: 'crew-interview-deal', x, y: 1, z, r: 4, priority: 7, hold: DEAL_HOLD, label: `Close the deal - keep ${this.current.name} (${Math.max(0, Math.ceil(this.poachDeadline - this.game.time))}s)`, act: () => this.closeDeal() });
      } else {
        (this.game as any).interact?.offer({ id: 'crew-interview-vet', x, y: 1, z, r: 4, priority: 4, hold: VET_HOLD, label: `Vet ${LABEL[this.current.role]} ${this.current.name} - +${PAY.petty} dollars`, act: () => this.vet() });
      }
    }
    const secs = Math.max(0, Math.ceil(left));
    this.setHud(this.poachLive
      ? `RIVAL POACHING ${this.current?.name ?? ''} - hold to close the deal - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left`
      : `Crew interview ${this.hired.length}/4 hired - ${this.current ? `vet ${LABEL[this.current.role]} ${this.current.name}` : 'next candidate incoming'} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hired: this.hired.length, idx: this.idx, board: { x: this.board.x, z: this.board.z }, current: this.current?.name ?? '' };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.removePed();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove(); this.ring = null;
    this.rivalBeam?.remove(); this.rivalBeam = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).heistCrewInterview;
  }
}
