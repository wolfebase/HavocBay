/**
 * S836 [K1] - Stealth Shadow Ladder: shadows, pockets, patience.
 * Old-town alleys at (69.5, 215), 19:00-23:00: an on-foot hold offer starts a
 * 3-minute ladder of 5 blipped shadow lanes in order, each a hold-to-work
 * 1 s slip paying PAY.petty. A patrol (40% per lane) sweeps the lane: freeze
 * it with a hold-to-work 1 s offer near it or slipping unfrozen loses the
 * lane (no pay, +0.5 star, lane re-rolled). A perfect shadow (20% per lane)
 * pays double. Finishing all 5 pays PAY.score and raises stealth skill.
 * Built on StealthSkillTutor's pattern (shadow spots, freeze, skills.award
 * with a direct-field fallback) via game.feature('StealthSkillTutor')?. and
 * game.skills?. One blip, at most 2 peds (watcher + patrol), 1 Hz poll.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { IS_TOUCH } from '../core/Tier';
import { keyHint } from '../ui/KeyHint';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const ENTRY_X = 69.5, ENTRY_Z = 215;
const CX = 69.5, CZ = 197; // alley corridor centre, 12.5 m west of the x=82 avenue
const LADDER_SECONDS = 180;
const NEAR = 260;
const SLIP_R = 3.5;
const FREEZE_R = 4.5;
const PATROL_CHANCE = 0.4;
const PERFECT_CHANCE = 0.2;
// Shadow lanes in order, walking north from the entry: last one at (69.5, 180).
const LANES: readonly { name: string; x: number; z: number }[] = [
  { name: 'Lantern Gap', x: 69.5, z: 212 },
  { name: 'Crate Pocket', x: 69.5, z: 204 },
  { name: 'Dumpster Shadow', x: 69.5, z: 196 },
  { name: 'Awning Blind', x: 69.5, z: 188 },
  { name: 'Back Door Veil', x: 69.5, z: 180 },
];

export class StealthShadowLadder implements System {
  static anchor = { x: ENTRY_X, z: ENTRY_Z, r: 60 };
  private group = new THREE.Group();
  private entryRing!: InstHandle;
  private laneRing!: InstHandle;
  private laneBeam!: InstHandle;
  private blip: Blip = { x: ENTRY_X, z: ENTRY_Z, color: '#b48aff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private index = 0;
  private timeLeft = 0;
  private ladders = 0;
  private lost = 0;
  private patrol: CharacterModel | null = null;
  private patrolActive = false;
  private patrolFrozen = false;
  private perfect = false;
  private patrolX = 0;
  private patrolDir = 1;
  private watcher: CharacterModel | null = null;
  private acc = 0;
  private open = false;
  private tutorRunning = false;

  constructor(private game: Game) {
    (game as any).stealthShadowLadder = this;
    this.group.name = 'stealth-shadow-ladder';
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.entryRing = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 3, color: 0xb48aff, owner: this.group });
    this.laneRing = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 2, color: 0xb48aff, owner: this.group, visible: false });
    this.laneBeam = inst.add('beam', { x: ENTRY_X, y: 0, z: ENTRY_Z, sx: 0.5, sy: 7, sz: 0.5, color: 0xb48aff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#dcc9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    this.spawnWatcher();
    game.bus.on('playerDied', () => { if (!this.disposed) this.endLadder(false, 'Caught mid-ladder - ladder over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'shadow-ladder', name: 'SHADOW LADDER', glyph: 'L', bg: '#241040',
        rows: () => [
          { t: 'Stealth Shadow Ladder', s: this.running ? `Lane ${this.index + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : '19:00-23:00, 5 lanes, freeze patrols', c: '#b48aff' },
          { t: 'Start ladder', s: this.running ? 'Ladder live' : `Alley at ${ENTRY_X}, ${ENTRY_Z} - finish pays ${PAY.score} dollars`, act: () => this.startLadder() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildDressing() {
    // Alley walls, crates and dumpsters flanking the x=82 corridor: one merged mesh per material.
    const crates: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z); list.push(g);
    };
    for (let i = 0; i < 5; i++) {
      const z = 213 - i * 8;
      add(crates, 67, 0.6, z + 2, 2.4, 1.2, 2.4, 0.25 + i * 0.1);
      add(crates, 72, 0.6, z - 2, 2.4, 1.2, 2.4, -0.2 - i * 0.08);
      add(dark, 67, 0.5, z - 3, 2.6, 1, 1.6, 0.1);
      add(dark, 72, 0.5, z + 3, 2.6, 1, 1.6, -0.12);
    }
    add(dark, 65.5, 1.6, 197, 1.1, 3.2, 40, 0); // west wall run
    add(dark, 73.0, 1.6, 197, 1.1, 3.2, 40, 0); // east wall run (clear of the x=82 avenue)
    add(dark, 69.5, 1.2, 217, 8, 2.4, 1.1, 0); // entry lintel
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(crates, mats.std({ color: 0x6e5230, roughness: 0.85 }), 'shadow-ladder-crates');
    mk(dark, mats.std({ color: 0x2c3240, roughness: 0.7, metalness: 0.3 }), 'shadow-ladder-walls');
  }

  private spawnWatcher() {
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('worker', false, () => 0.31)); } catch { /* default look */ }
    m.object.position.set(67.5, 0, 213);
    m.object.rotation.y = Math.PI / 2;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.watcher = m;
  }

  private lanePos(i: number) { const l = LANES[i] ?? LANES[0]; return { x: l.x, z: l.z }; }

  private startLadder() {
    if (this.disposed || this.running || this.game.dead || this.game.player.vehicle) return;
    if (!this.open) { this.game.hud.toast('SHADOW LADDER', 'Alleys run 19:00-23:00 - come back after dark'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - ENTRY_X, p.z - ENTRY_Z) > 6) { this.game.hud.toast('SHADOW LADDER', 'Go to the alley entry first'); return; }
    if (this.tutorRunning) { this.game.hud.toast('SHADOW LADDER', 'Stealth tutor drill is live - wait for it'); return; }
    this.running = true; this.index = 0; this.timeLeft = LADDER_SECONDS; this.lost = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'stealth-shadow-ladder', text: 'Slip 5 shadow lanes - freeze patrols, stay unseen' });
    this.game.hud.toast('SHADOW LADDER', `5 lanes in 3 minutes - each ${PAY.petty} dollars, perfect double, finish pays ${PAY.score} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showLane();
  }

  private showLane() {
    const l = this.lanePos(this.index);
    this.laneRing.set(l.x, 0.06, l.z, 2); this.laneRing.setVisible(true);
    this.laneBeam.set(l.x, 0, l.z, 1); this.laneBeam.setVisible(true);
    this.blip.x = l.x; this.blip.z = l.z; this.blip.color = '#b48aff'; this.blip.size = 9;
    this.patrolActive = Math.random() < PATROL_CHANCE;
    this.patrolFrozen = false;
    this.perfect = Math.random() < PERFECT_CHANCE;
    if (this.patrolActive) {
      this.patrolX = l.x - 4; this.patrolDir = 1;
      this.spawnPatrol(this.patrolX, l.z);
      this.game.hud.toast(`LANE ${this.index + 1}/5 ${LANES[this.index].name.toUpperCase()}`, 'A patrol sweeps this lane - freeze it before you slip');
    } else if (this.patrol) {
      this.group.remove(this.patrol.object); this.patrol = null;
    }
  }

  private spawnPatrol(x: number, z: number) {
    if (this.patrol) { this.patrol.object.position.set(x, 0, z); this.patrol.object.rotation.y = Math.PI / 2; return; }
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('police', false, () => 0.57)); } catch { /* default look */ }
    m.object.position.set(x, 0, z);
    m.object.rotation.y = Math.PI / 2;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('walk', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.patrol = m;
  }

  private awardStealth(points: number) {
    const skills = (this.game as any).skills;
    try {
      if (skills && typeof skills.award === 'function') {
        skills.award('stealth', points);
        this.game.hud.toast('STEALTH SKILL UP', `Stealth +${points} - ${IS_TOUCH ? 'open the SKILLS phone app to see all five' : keyHint('K', true) + ' to see all five'}`);
        return;
      }
      if (skills && typeof skills.stealth === 'number') {
        const before = skills.stealth;
        skills.stealth = Math.min(100, before + points);
        this.game.hud.toast('STEALTH SKILL UP', `Stealth ${before} to ${skills.stealth}`);
        return;
      }
    } catch { /* fall through to toast only */ }
    this.game.hud.toast('STEALTH SKILL', `+${points} stealth skill - finish the ladder to bank it`);
  }

  private slipLane() {
    if (!this.running) return;
    if (this.patrolActive && !this.patrolFrozen) {
      // Caught by the sweep: lane lost, no pay, heat up, re-roll the lane.
      this.lost++;
      try { this.game.wanted?.addHeat(50); } catch { /* wanted optional */ }
      this.game.hud.toast(`LANE ${this.index + 1}/5 LOST`, `Patrol caught you - +0.5 star, lost ${this.lost} lane(s) so far`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      this.showLane();
      return;
    }
    const pay = this.perfect ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'shadow ladder lane' });
    this.awardStealth(1);
    this.game.hud.toast(`LANE ${this.index + 1}/5 SLIPPED`, this.perfect ? `Perfect shadow - double pay +${pay} dollars` : `Unseen - +${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.index++;
    if (this.index >= LANES.length) { this.finishLadder(); return; }
    this.showLane();
  }

  private freezePatrol() {
    if (!this.running || !this.patrolActive || this.patrolFrozen || !this.patrol) return;
    this.patrolFrozen = true;
    try { this.patrol.play('idle', 0.1); } catch { /* clip optional */ }
    this.game.hud.toast('PATROL FROZEN', 'He stands there, unaware - slip the lane now');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private finishLadder() {
    this.ladders++;
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'shadow ladder complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'stealth-shadow-ladder', text: `All 5 lanes slipped - +${PAY.score} dollars` });
    this.awardStealth(3);
    this.game.hud.toast('LADDER COMPLETE!', `All 5 lanes - +${PAY.score} dollars - stealth skill up (ladders ${this.ladders})`);
    this.save();
    this.endLadder(true);
  }

  private endLadder(ok = false, why = '') {
    if (!this.running) return;
    this.running = false;
    this.patrolActive = false; this.patrolFrozen = false;
    this.laneRing.setVisible(false); this.laneBeam.setVisible(false);
    if (this.patrol) { this.group.remove(this.patrol.object); this.patrol = null; }
    this.setHud('');
    if (!ok && why) this.game.hud.toast('LADDER OVER', why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'stealth-shadow-ladder', text: `Time up on lane ${this.index + 1}/5` });
    this.game.hud.toast('TIME UP', `Out of time on lane ${this.index + 1} of 5`);
    this.endLadder(false);
  }

  private updatePatrol(dt: number) {
    const g = this.patrol; if (!g || this.patrolFrozen) return;
    const l = this.lanePos(this.index);
    this.patrolX += this.patrolDir * 2.6 * dt;
    if (this.patrolX > l.x + 4) { this.patrolX = l.x + 4; this.patrolDir = -1; }
    else if (this.patrolX < l.x - 4) { this.patrolX = l.x - 4; this.patrolDir = 1; }
    g.object.position.set(this.patrolX, 0, l.z);
    g.object.rotation.y = this.patrolDir > 0 ? Math.PI / 2 : -Math.PI / 2;
    if (Math.hypot(this.game.gfx.camera.position.x - l.x, this.game.gfx.camera.position.z - l.z) < 120) {
      try { g.update(dt); } catch { /* model not ready */ }
    }
  }

  private poll() {
    // 1 Hz poll: opening hours + whether the tutor drill is live.
    const h = this.game.gfx.timeOfDay;
    this.open = h >= 19 && h < 23;
    try {
      const tutor = this.game.feature<{ debug?: () => { running?: boolean } }>('StealthSkillTutor');
      this.tutorRunning = tutor?.debug?.().running === true;
    } catch { this.tutorRunning = false; }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.running;
    if (!camNear && !this.running) return;
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.poll(); }
    const p = this.game.player.position;
    if (!this.running) {
      this.entryRing.set(ENTRY_X, 0.06, ENTRY_Z, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.entryRing.setVisible(camNear);
      if (this.watcher && camNear) { try { this.watcher.update(dt); } catch { /* not ready */ } }
      if (Math.hypot(cam.x - ENTRY_X, cam.z - ENTRY_Z) < 200) {
        this.blip.x = ENTRY_X; this.blip.z = ENTRY_Z; this.blip.color = '#b48aff'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
      }
      if (this.open && !this.game.dead && !this.game.player.vehicle
        && (p.x - ENTRY_X) ** 2 + (p.z - ENTRY_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'stealth-shadow-ladder-entry', x: ENTRY_X, y: 1, z: ENTRY_Z, r: 4.5, priority: 4,
          label: `Start shadow ladder - 5 lanes, finish pays ${PAY.score} dollars`,
          act: () => this.startLadder(),
        });
      }
      this.setHud(camNear ? (this.open
        ? `SHADOW LADDER - 5 lanes, 3 minutes, freeze patrols, perfect shadows pay double - ladders ${this.ladders}`
        : `SHADOW LADDER - alleys run 19:00-23:00 - ladders ${this.ladders}`) : '');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    this.entryRing.setVisible(false);
    this.laneRing.set(this.blip.x, 0.06, this.blip.z, 2 + Math.sin(this.game.time * 5) * 0.35);
    this.laneRing.setColor(this.patrolActive && !this.patrolFrozen ? 0xff5a6a : 0xb48aff);
    this.game.frameBlips.push(this.blip);
    if (!this.game.dead && !this.game.player.vehicle
      && (p.x - this.blip.x) ** 2 + (p.z - this.blip.z) ** 2 < SLIP_R * SLIP_R) {
      (this.game as any).interact?.offer({
        id: 'stealth-shadow-ladder-slip', x: this.blip.x, y: 1, z: this.blip.z, r: SLIP_R, priority: 5, hold: 1,
        label: this.patrolActive && !this.patrolFrozen
          ? `Slip lane ${this.index + 1}/5 ${LANES[this.index].name} - hold to work, patrol sweeping!`
          : `Slip lane ${this.index + 1}/5 ${LANES[this.index].name} - hold to work, +${this.perfect ? PAY.petty * 2 : PAY.petty} dollars${this.perfect ? ' (perfect shadow)' : ''}`,
        act: () => this.slipLane(),
      });
    }
    if (this.patrolActive && !this.patrolFrozen && this.patrol
      && !this.game.dead && !this.game.player.vehicle
      && (p.x - this.patrol.object.position.x) ** 2 + (p.z - this.patrol.object.position.z) ** 2 < FREEZE_R * FREEZE_R) {
      (this.game as any).interact?.offer({
        id: 'stealth-shadow-ladder-freeze', x: this.patrol.object.position.x, y: 1, z: this.patrol.object.position.z, r: FREEZE_R, priority: 6, hold: 1,
        label: 'Freeze patrol - hold to work, then slip the lane',
        act: () => this.freezePatrol(),
      });
    }
    if (this.patrolActive && this.patrol) this.updatePatrol(dt);
    if (this.watcher && camNear) { try { this.watcher.update(dt); } catch { /* not ready */ } }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`LANE ${this.index + 1}/5 ${LANES[this.index].name.toUpperCase()}${this.patrolActive ? (this.patrolFrozen ? ' - PATROL FROZEN' : ' - PATROL SWEEPING') : this.perfect ? ' - PERFECT SHADOW' : ''} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z))}m - lost ${this.lost} - finish pays ${PAY.score} dollars`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      index: this.index, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      open: this.open, patrolActive: this.patrolActive, patrolFrozen: this.patrolFrozen,
      perfect: this.perfect, lost: this.lost, ladders: this.ladders,
      peds: (this.watcher ? 1 : 0) + (this.patrol ? 1 : 0),
      entryX: ENTRY_X, entryZ: ENTRY_Z,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() { try { this.ladders = Number(JSON.parse(localStorage.getItem('havocbay-stealth-shadow-ladder') ?? '{}').ladders) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-stealth-shadow-ladder', JSON.stringify({ ladders: this.ladders })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.patrol) { this.group.remove(this.patrol.object); this.patrol = null; }
    if (this.watcher) { this.group.remove(this.watcher.object); this.watcher = null; }
    try { this.entryRing.remove(); this.laneRing.remove(); this.laneBeam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).stealthShadowLadder;
  }
}
