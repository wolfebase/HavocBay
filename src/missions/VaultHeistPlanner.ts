import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { BOARD_HOME, boardStop } from './boardPlace';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const ROUND_S = 240;
const BRIEF_S = 2;
const LOCK_S = 1;
const RAID_S = 10;
const FALLBACK = BOARD_HOME;
const NEAR = 260;
const FORT_GATE = { x: -701, z: 1812 };

interface StopDef { name: string; sub: string; dx: number; dz: number; }
const STOPS: StopDef[] = [
  { name: 'CREW CUTS', sub: 'crew cuts 8-20 percent', dx: 0, dz: -11 },
  { name: 'APPROACH', sub: 'quiet or loud', dx: 11, dz: 0 },
  { name: 'VAULT TIMING', sub: 'pin the wheel window', dx: 0, dz: 11 },
  { name: 'GETAWAY', sub: 'boat south or bridge foot', dx: -11, dz: 0 },
];
const TIMINGS = ['wheel at dusk, guards on shift change', 'wheel at night, alarm delayed', 'wheel at dawn, quay empty', 'wheel midday, loud and fast'];

interface PlannerLike {
  list?: () => Array<{ id: string; crew?: Array<{ role: string; options: Array<{ name: string; cut: number; skill: number }> }>; approaches?: string[] }>;
  planFor?: (id: string) => { crew: Record<string, string>; skills: Record<string, number>; approach: string } | null;
  debug?: () => { board?: { x: number; z: number }; open?: boolean };
}
interface FinaleLike { debug?: () => { active?: boolean; phase?: string; cooldown?: number; approach?: string } }

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class VaultHeistPlanner implements System {
  static anchor = { x: FALLBACK.x, z: FALLBACK.z, r: 60 };

  private group = new THREE.Group();
  private table: THREE.Mesh | null = null;
  private ring: InstHandle;
  private blip: Blip = { x: FALLBACK.x, z: FALLBACK.z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private board = { ...FALLBACK };
  private boardTimer = 0;

  private active = false;
  private timeLeft = 0;
  private idx = 0;
  private raidChecked = false;
  private raid = false;
  private raidT = 0;
  private rival: CharacterModel | null = null;
  private crew: CharacterModel[] = [];
  private crewCut = 14;
  private crewName = 'Petra Voss';
  private approach: 'quiet' | 'loud' = 'quiet';
  private timing = TIMINGS[0];
  private bonusSplit = 0;
  private cleanCount = 0;
  private armed = false;
  private finaleWasActive = false;

  constructor(private game: Game) {
    (game as any).vaultHeistPlanner = this;
    this.group.name = 'vault-heist-planner';
    this.game.gfx.scene.add(this.group);
    this.buildTable();
    this.buildCrew();
    this.ring = inst.add('ring', { x: this.board.x, y: 0.06, z: this.board.z, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'Taken down mid-plan'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'vaultplanner', name: 'VAULT PLAN', glyph: 'V', bg: '#7a5a12',
        rows: () => [
          { t: 'Vault Heist Planner', s: this.armed ? `FINALE ARMED - crew ${this.crewCut}% - ${this.approach} - ${this.timing}` : this.active ? `Planning ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)} s left` : '4 stops, 4 minutes', c: '#ffd23f' },
          { t: 'Start planning round', s: `${PAY.job} dollars on finish`, act: () => this.start() },
          { t: 'Finale split bonus', s: `${this.bonusSplit} dollars from clean plans`, c: '#7dff8a' },
        ],
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const finale = this.game.feature<FinaleLike>('FortunaVaultHeist')?.debug?.();
    const planner = this.game.feature<PlannerLike>('HeistPlanner')?.debug?.();
    return {
      active: this.active, visible: this.group.visible, idx: this.idx,
      timeLeft: Math.ceil(this.timeLeft), raid: this.raid, armed: this.armed,
      bonusSplit: this.bonusSplit, clean: this.cleanCount, crewCut: this.crewCut,
      crew: this.crewName, approach: this.approach, timing: this.timing,
      finaleActive: finale?.active === true, finalePhase: finale?.phase ?? '', finaleCooldown: finale?.cooldown ?? -1,
      heistPlanner: !!planner, board: { x: this.board.x, z: this.board.z },
    };
  }

  private buildTable() {
    const parts: THREE.BufferGeometry[] = [];
    const top = coloured(new THREE.BoxGeometry(3.4, 0.14, 1.6), 0x4a3517); top.translate(0, 1.02, 0);
    const legL = coloured(new THREE.BoxGeometry(0.14, 1, 0.14), 0x332211); legL.translate(-1.5, 0.5, 0.6);
    const legR = coloured(new THREE.BoxGeometry(0.14, 1, 0.14), 0x332211); legR.translate(1.5, 0.5, 0.6);
    const legB = coloured(new THREE.BoxGeometry(0.14, 1, 0.14), 0x332211); legB.translate(-1.5, 0.5, -0.6);
    const legD = coloured(new THREE.BoxGeometry(0.14, 1, 0.14), 0x332211); legD.translate(1.5, 0.5, -0.6);
    const board = coloured(new THREE.BoxGeometry(2.2, 1.3, 0.08), 0x241a0e); board.translate(0, 1.9, -1.1);
    const post = coloured(new THREE.BoxGeometry(0.12, 1.8, 0.12), 0x332211); post.translate(0, 0.9, -1.1);
    const glow = coloured(new THREE.BoxGeometry(1.7, 0.9, 0.02), 0xc9a227); glow.translate(0, 1.9, -1.05);
    const vault = coloured(new THREE.BoxGeometry(0.7, 0.7, 0.7), 0x9a7b2d); vault.translate(0, 1.45, 0.4);
    const rail = coloured(new THREE.BoxGeometry(0.08, 0.08, 3.6), 0xc9a227); rail.translate(0, 0.12, 0);
    parts.push(top, legL, legR, legB, legD, board, post, glow, vault, rail);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.table = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.8, emissive: 0x331a08, emissiveIntensity: 0.2 }));
    this.table.position.set(this.board.x, 0, this.board.z);
    this.table.rotation.y = Math.PI;
    this.table.castShadow = false;
    this.table.userData.noBatch = true;
    this.group.add(this.table);
  }

  private buildCrew() {
    const spots: Array<[number, number, boolean]> = [[-2.4, 1.2, false], [2.4, 1.2, true], [0, 2.6, false]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(spots[i][2] ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('gang', spots[i][2], () => 0.15 + i * 0.2));
      m.object.position.set(this.board.x + spots[i][0], 0, this.board.z + spots[i][1]);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.crew.push(m);
    }
  }

  private moveTable() {
    if (!this.table) { this.buildTable(); return; }
    this.table.position.set(this.board.x, 0, this.board.z);
    this.table.updateMatrix();
    const off: Array<[number, number]> = [[-2.4, 1.2], [2.4, 1.2], [0, 2.6]];
    this.crew.forEach((m, i) => { m.object.position.set(this.board.x + off[i][0], 0, this.board.z + off[i][1]); });
  }

  private planner(): PlannerLike | undefined { return this.game.feature<PlannerLike>('HeistPlanner'); }
  private finale(): FinaleLike | undefined { return this.game.feature<FinaleLike>('FortunaVaultHeist'); }

  private refreshBoard() {
    const b = this.planner()?.debug?.()?.board;
    if (b && Number.isFinite(b.x) && Number.isFinite(b.z) && Math.hypot(b.x - this.board.x, b.z - this.board.z) > 2) {
      this.board = { x: b.x, z: b.z };
      this.moveTable();
    }
  }

  private stopPos(i: number): { x: number; z: number } {
    const s = STOPS[i]; return boardStop(this.board, s.dx, s.dz);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound() { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: this.game.player.position.clone() }); }

  private finaleActive(): boolean { return this.finale()?.debug?.()?.active === true; }
  private finaleCooldown(): number { return this.finale()?.debug?.()?.cooldown ?? 0; }

  private start() {
    if (this.active || this.game.dead || this.game.player.vehicle) return;
    if (this.finaleActive()) { this.game.hud.toast('VAULT HEIST RUNNING', 'The Fortuna finale is already under way - do not re-run it'); return; }
    if (this.finaleCooldown() > 0) { this.game.hud.toast('VAULT ON COOL-DOWN', `Finale rests for ${this.finaleCooldown()} s - plan anyway and arm it for next time`); }
    this.active = true; this.timeLeft = ROUND_S; this.idx = 0;
    this.raid = false; this.raidChecked = false; this.raidT = 0;
    this.crewCut = 14; this.crewName = 'Petra Voss'; this.approach = 'quiet'; this.timing = TIMINGS[0];
    this.bonusSplit = 0; this.cleanCount = 0; this.armed = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'vault-heist-planner', text: 'Vault Plan - brief 4 setup stops in 4 minutes' });
    this.game.bus.emit('toast', { big: 'VAULT PLAN STARTED', small: 'Brief the crew cuts stop first - follow the blip' });
    this.sound();
  }

  private end(won: boolean, msg: string) {
    if (!this.active) return;
    this.active = false; this.raid = false; this.dropRival();
    this.ring.setVisible(false);
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'vault-heist-planner' });
    this.game.bus.emit('toast', { big: won ? 'PLAN COMPLETE' : 'PLAN FALLEN APART', small: msg });
    this.setHud('');
  }

  private finish() {
    const plan = this.planner()?.planFor?.('halcyon-vault');
    if (plan && (plan.approach === 'quiet' || plan.approach === 'loud')) {
      this.approach = plan.approach;
      const def = this.planner()?.list?.().find((d) => d.id === 'halcyon-vault');
      const first = def?.crew?.[0]?.options?.find((o) => o.name === plan.crew.driver);
      if (first) { this.crewCut = first.cut; this.crewName = first.name; }
    }
    if (this.finaleActive()) {
      this.game.hud.toast('FINALE ALREADY RUNNING', 'Plan saved - the vault heist is already under way');
    } else {
      this.armed = true;
      (this.game as any).vaultHeistArmed = { crewCut: this.crewCut, crew: this.crewName, approach: this.approach, timing: this.timing, bonusSplit: this.bonusSplit, clean: this.cleanCount };
      this.game.bus.emit('mission', { kind: 'objective', id: 'vault-heist-planner', text: `Vault finale armed - ${this.timing} - crew ${this.crewCut}% - ${this.approach} - bonus ${this.bonusSplit}` });
      this.game.hud.toast('VAULT FINALE ARMED', `Head to the Fort gate at (${FORT_GATE.x}, ${FORT_GATE.z}) and open the plan - bonus ${this.bonusSplit} dollars on the haul`);
    }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'vault heist plan' });
    this.sound();
    this.end(true, `Finale ${this.armed ? 'armed' : 'saved'} - ${this.approach} approach, crew cut ${this.crewCut}% - ${this.timing}`);
  }

  private spawnRival(s: { x: number; z: number }) {
    if (this.rival) return;
    const m = new CharacterModel(Math.random() < 0.5 ? MODELS.man : MODELS.woman);
    m.applyLook(randomLook('gang', Math.random() < 0.5, () => 0.4 + Math.random() * 0.3));
    m.object.position.set(s.x + 3, 0, s.z + 2);
    this.group.add(m.object);
    m.whenReady.then(() => { if (!this.disposed && this.rival === m) m.play('walk', 0.1); }).catch(() => {});
    this.rival = m;
  }

  private dropRival() {
    if (!this.rival) return;
    this.group.remove(this.rival.object);
    this.rival = null;
  }

  private brief(i: number) {
    if (!this.active || i !== this.idx || this.raid) return;
    const stop = STOPS[i];
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'vault heist brief: ' + stop.name.toLowerCase() });
    const clean = Math.random() < 0.2;
    if (clean) { this.bonusSplit += PAY.score; this.cleanCount++; }
    if (i === 0) {
      const cuts = [8, 12, 16, 20];
      this.crewCut = cuts[Math.floor(Math.random() * cuts.length)];
      this.crewName = this.crewCut >= 20 ? 'Rook Delgado' : this.crewCut >= 14 ? 'Petra Voss' : 'Dusty Malone';
    }
    if (i === 1) this.approach = Math.random() < 0.5 ? 'quiet' : 'loud';
    if (i === 2) this.timing = TIMINGS[Math.floor(Math.random() * TIMINGS.length)];
    const detail = i === 0 ? ` - crew ${this.crewName} ${this.crewCut}%` : i === 1 ? ` - ${this.approach} approach` : i === 2 ? ` - ${this.timing}` : ' - getaway route pinned';
    this.game.bus.emit('toast', { big: `${stop.name} BRIEFED`, small: `+${PAY.petty} dollars${clean ? ` - CLEAN PLAN +${PAY.score} to the finale split` : ''}${detail}` });
    this.sound();
    this.idx++; this.raidChecked = false;
    if (this.idx >= STOPS.length) this.finish();
  }

  private lockDoor() {
    if (!this.active || !this.raid) return;
    this.raid = false; this.raidT = 0; this.dropRival();
    this.game.bus.emit('toast', { big: 'RIVALS LOCKED OUT', small: 'Door shut - briefing can go ahead' });
    this.sound();
  }

  private loseStop() {
    this.raid = false; this.dropRival();
    this.game.bus.emit('toast', { big: 'RIVAL CREW TOOK THE STOP', small: `${STOPS[this.idx].name} briefing lost - on to the next stop` });
    this.idx++; this.raidChecked = false;
    if (this.idx >= STOPS.length) this.end(false, 'Too many stops lost');
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    this.boardTimer -= dt;
    if (this.boardTimer <= 0) { this.boardTimer = 0.5; this.refreshBoard(); }

    const finaleActive = this.finaleActive();
    if (this.armed && finaleActive && !this.finaleWasActive) {
      this.armed = false;
      delete (this.game as any).vaultHeistArmed;
      if (this.bonusSplit > 0) {
        this.game.bus.emit('cash', { amount: this.bonusSplit, reason: 'vault clean plan split' });
        this.game.bus.emit('toast', { big: 'CLEAN PLAN PAYS OFF', small: `+${this.bonusSplit} dollars added to the finale split` });
      } else {
        this.game.bus.emit('toast', { big: 'VAULT FINALE RUNNING', small: `Your plan is on the vault - crew ${this.crewCut}%, ${this.approach}` });
      }
    }
    this.finaleWasActive = finaleActive;

    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - this.board.x) ** 2 + (cam.z - this.board.z) ** 2 > NEAR * NEAR;
    this.group.visible = !camFar;
    if (!camFar && this.crew.length) {
      const nearCrew = (cam.x - this.board.x) ** 2 + (cam.z - this.board.z) ** 2 < 120 * 120;
      if (nearCrew) for (const m of this.crew) m.update(dt);
    }
    if (!this.active) {
      if (camFar) return;
      this.ring.set(this.board.x, 0.06, this.board.z, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(0xffd23f);
      this.ring.setVisible(true);
      const p = this.game.player;
      const interact = (this.game as any).interact;
      if (!this.game.dead && !p.vehicle && interact?.offer) {
        const d2 = (p.position.x - this.board.x) ** 2 + (p.position.z - this.board.z) ** 2;
        if (d2 < 42) interact.offer({
          id: 'vault-heist-planner-start', x: this.board.x, y: 1, z: this.board.z, r: 4, priority: 4,
          label: this.armed ? `Vault finale armed - crew ${this.crewCut}% ${this.approach}` : `Plan the Vault Heist - 4 stops, 4 minutes, ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(this.armed ? `VAULT FINALE ARMED - crew ${this.crewName} ${this.crewCut}% - ${this.approach} - ${this.timing} - clean bonus ${this.bonusSplit} dollars` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'The vault window closed before the plan was ready'); return; }
    if (this.idx >= STOPS.length) { this.active = false; return; }

    const cur = this.stopPos(this.idx);
    this.blip.x = cur.x; this.blip.z = cur.z;
    this.game.frameBlips.push(this.blip);
    this.ring.set(cur.x, 0.06, cur.z, 2.6 + Math.sin(this.game.time * 4) * 0.25);
    this.ring.setColor(this.raid ? 0xff3a2e : 0xffd23f);
    this.ring.setVisible(true);

    const p = this.game.player.position;
    const nearStop = (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 36;
    const interact = (this.game as any).interact;

    if (this.raid) {
      this.raidT -= dt;
      if (this.raidT <= 0) this.loseStop();
      else {
        if (!this.game.dead && !this.game.player.vehicle && interact?.offer) {
          interact.offer({ id: 'vault-heist-planner-lock', x: cur.x, y: 1, z: cur.z, r: 4.5, priority: 9, hold: LOCK_S, label: 'Lock the door - rival crew at the briefing' + (this.raidT < 3 ? ` (${Math.ceil(this.raidT)} s)` : ''), act: () => this.lockDoor() });
        }
        if (this.rival && (cam.x - cur.x) ** 2 + (cam.z - cur.z) ** 2 < 120 * 120) {
          const r = this.rival.object;
          const dx = cur.x - r.position.x, dz = cur.z - r.position.z, d = Math.hypot(dx, dz);
          if (d > 0.8) { r.position.x += (dx / d) * 2.2 * dt; r.position.z += (dz / d) * 2.2 * dt; r.rotation.y = Math.atan2(dx, dz); }
          this.rival.update(dt);
        }
        this.setHud(`VAULT PLAN ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)} s - RIVAL RAID: lock the door! ${Math.ceil(this.raidT)} s`);
        return;
      }
    }
    if (!this.active || this.idx >= STOPS.length) return;

    if (nearStop && !this.raidChecked) {
      this.raidChecked = true;
      if (Math.random() < 0.35) {
        this.raid = true; this.raidT = RAID_S;
        this.spawnRival(cur);
        this.game.bus.emit('toast', { big: 'RIVAL CREW!', small: 'A rival crew is raiding the briefing - lock the door' });
        this.game.bus.emit('crime', { kind: 'vault-heist-raid', heat: 0, position: new THREE.Vector3(cur.x, 0, cur.z) });
      }
    }

    if (nearStop && !this.game.dead && !this.game.player.vehicle && interact?.offer) {
      const s = STOPS[this.idx];
      interact.offer({ id: 'vault-heist-planner-brief', x: cur.x, y: 1, z: cur.z, r: 4.5, priority: 8, hold: BRIEF_S, label: `Brief ${s.name} (${this.idx + 1}/4) - ${s.sub} - ${PAY.petty} dollars`, act: () => this.brief(this.idx) });
    }
    this.setHud(`VAULT PLAN ${this.idx + 1}/4 - ${STOPS[this.idx].name} - ${Math.ceil(this.timeLeft)} s - ${this.bonusSplit ? `clean bonus ${this.bonusSplit}` : 'follow the blip'}`);
  }

  dispose() {
    this.disposed = true; this.active = false; this.armed = false;
    this.dropRival();
    for (const m of this.crew) this.group.remove(m.object);
    this.crew = [];
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).vaultHeistPlanner;
    delete (this.game as any).vaultHeistArmed;
  }
}
