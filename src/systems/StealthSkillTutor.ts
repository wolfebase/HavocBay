/**
 * S748 — Stealth Skill Tutor: unseen, unheard, paid.
 * At the training yard (316, -260), on the pavement of street x = 328
 * (Show spot 340, 2, -260), start a 3-minute drill: 5 shadow
 * spots in order, each a hold-to-work 1 s ghost offer paying PAY.petty.
 * A guard ped patrols some spots (35% per spot): freeze him with a hold-to-work
 * 1 s offer near him and the spot pays double; ghost past him unfrozen and
 * wanted heat rises 0.5 star (addHeat(50)). Finish all 5 for PAY.score and
 * stealth skill gains. One blip, one ped, idle when no drill is live.
 * Skills.award is private, so gains use the (skills as any).award precedent
 * (FlyingSkillTutor), with a direct field bump / toast fallback.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { IS_TOUCH } from '../core/Tier';
import { keyHint } from '../ui/KeyHint';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const YARD_X = 316, YARD_Z = -260;
const DRILL_SECONDS = 180;
const NEAR = 300;
const GHOST_R = 3.5;
const FREEZE_R = 4.5;
// Shadow spots in order: down the pavement of street x = 328, dodging the
// cross-street z = -246 (spots at z -278, -266, -230, -218, -206).
const SPOTS: readonly [number, number][] = [
  [316, -278], [316, -266], [316, -230], [316, -218], [316, -206],
];
const GUARD_CHANCE = 0.35;

export class StealthSkillTutor implements System {
  static anchor = { x: YARD_X, z: YARD_Z, r: 80 };
  private group = new THREE.Group();
  private yardRing!: InstHandle;
  private spotRing!: InstHandle;
  private spotBeam!: InstHandle;
  private blip: Blip = { x: YARD_X, z: YARD_Z, color: '#7ee8a8', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private index = 0;
  private timeLeft = 0;
  private drills = 0;
  private guard: CharacterModel | null = null;
  private guardActive = false;
  private guardFrozen = false;
  private guardFrom = 0; private guardTo = 0;
  private guardPatrolX = 0; private guardPatrolZ = 0;

  constructor(private game: Game) {
    (game as any).stealthSkillTutor = this;
    this.group.name = 'stealth-skill-tutor';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.yardRing = inst.add('ring', { x: YARD_X, y: 0.06, z: YARD_Z, scale: 3, color: 0x7ee8a8, owner: this.group });
    this.spotRing = inst.add('ring', { x: YARD_X, y: 0.06, z: YARD_Z, scale: 2, color: 0x7ee8a8, owner: this.group, visible: false });
    this.spotBeam = inst.add('beam', { x: YARD_X, y: 0, z: YARD_Z, sx: 0.5, sy: 7, sz: 0.5, color: 0x7ee8a8, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c9ffd9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endDrill(false, 'Caught in the drill - drill over'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'stealth-tutor', name: 'STEALTH TUTOR', glyph: 'S', bg: '#0d3b22',
        rows: () => [
          { t: 'Stealth Skill Tutor', s: this.running ? `Shadow spot ${this.index + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : '3 minutes, 5 shadow spots, freeze guards', c: '#7ee8a8' },
          { t: 'Start drill', s: this.running ? 'Drill live' : `Yard at 316, -260 - finish pays ${PAY.score} dollars`, act: () => this.startDrill() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildDressing() {
    // PropKit cover on the pavement strip only (x 316-317, z -270..-258 and
    // north of the z = -246 cross-street): crates, barriers, lamp, neon.
    props.add(this.group, 'crates', { x: 316, z: -270, rotY: 0.25, color: 0x7ee8a8 });
    props.add(this.group, 'crates', { x: 317, z: -258, rotY: -0.2, color: 0x7ee8a8 });
    props.add(this.group, 'barrier', { x: 317, z: -266, rotY: Math.PI / 2, color: 0x7ee8a8 });
    props.add(this.group, 'barrier', { x: 316, z: -234, rotY: Math.PI / 2 + 0.1, color: 0x7ee8a8 });
    props.add(this.group, 'lamp', { x: 316, z: -272 });
    props.add(this.group, 'neon', { x: 316, y: 4.2, z: -268, rotY: Math.PI / 2, text: 'STEALTH', color: 0x7ee8a8 });
  }

  private spotPos(i: number) { const s = SPOTS[i] ?? SPOTS[0]; return { x: s[0], z: s[1] }; }

  private startDrill() {
    if (this.disposed || this.running || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - YARD_X, p.z - YARD_Z) > 6) {
      this.game.hud.toast('STEALTH TUTOR', 'Go to the training yard first');
      return;
    }
    this.running = true; this.index = 0; this.timeLeft = DRILL_SECONDS;
    this.game.bus.emit('mission', { kind: 'start', id: 'stealth-skill-tutor', text: 'Ghost 5 shadow spots - stay unseen' });
    this.game.hud.toast('STEALTH DRILL', `5 shadow spots in 3 minutes - each ${PAY.petty} dollars, finish pays ${PAY.score} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showSpot();
  }

  private showSpot() {
    const s = this.spotPos(this.index);
    this.spotRing.set(s.x, 0.06, s.z, 2); this.spotRing.setVisible(true);
    this.spotBeam.set(s.x, 0, s.z, 1); this.spotBeam.setVisible(true);
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#7ee8a8'; this.blip.size = 9;
    // 35% per spot: a guard patrols once, between two points flanking the spot.
    this.guardActive = Math.random() < GUARD_CHANCE;
    this.guardFrozen = false;
    if (this.guardActive) {
      this.guardPatrolX = s.x; this.guardPatrolZ = s.z;
      this.guardFrom = 0; this.guardTo = Math.PI / 2; // patrol angle advances in updateGuard
      this.spawnGuard(s.x - 5, s.z);
    } else if (this.guard) {
      this.group.remove(this.guard.object); this.guard = null;
    }
    if (this.guardActive) this.game.hud.toast(`SHADOW SPOT ${this.index + 1}/5`, 'A guard patrols here - freeze him for double pay');
  }

  private spawnGuard(x: number, z: number) {
    if (this.guard) { this.guard.object.position.set(x, 0, z); this.guard.object.rotation.y = 0; return; }
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('police', false, () => 0.57)); } catch { /* default look */ }
    m.object.position.set(x, 0, z);
    m.object.rotation.y = 0;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('walk', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.guard = m;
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
    this.game.hud.toast('STEALTH SKILL', `+${points} stealth skill - finish the drill to bank it`);
  }

  private ghostSpot() {
    if (!this.running) return;
    const spotted = this.guardActive && !this.guardFrozen;
    const pay = spotted ? PAY.petty : (this.guardActive ? PAY.petty * 2 : PAY.petty);
    this.game.bus.emit('cash', { amount: pay, reason: 'stealth drill shadow spot' });
    this.awardStealth(1);
    if (spotted) {
      try { this.game.wanted?.addHeat(50); } catch { /* wanted optional */ }
      this.game.hud.toast(`SPOTTED AT SPOT ${this.index + 1}/5`, `Guard saw you - +${pay} dollars, wanted +0.5 star`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else if (this.guardActive) {
      this.game.hud.toast(`SHADOW SPOT ${this.index + 1}/5 GHOSTED`, `Unseen - double pay +${pay} dollars`);
    } else {
      this.game.hud.toast(`SHADOW SPOT ${this.index + 1}/5 GHOSTED`, `Unseen - +${pay} dollars`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.index++;
    if (this.index >= SPOTS.length) { this.finishDrill(); return; }
    this.showSpot();
  }

  private freezeGuard() {
    if (!this.running || !this.guardActive || this.guardFrozen || !this.guard) return;
    this.guardFrozen = true;
    try { this.guard.play('idle', 0.1); } catch { /* clip optional */ }
    this.game.hud.toast('GUARD FROZEN', 'He stands there, unaware - ghost the spot for double pay');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private finishDrill() {
    this.drills++;
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'stealth drill complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'stealth-skill-tutor', text: `All 5 shadow spots ghosted - +${PAY.score} dollars` });
    this.awardStealth(3);
    this.game.hud.toast('DRILL COMPLETE!', `All 5 spots - +${PAY.score} dollars - stealth skill up (drills ${this.drills})`);
    this.endDrill(true);
  }

  private endDrill(ok = false, why = '') {
    if (!this.running) return;
    this.running = false;
    this.guardActive = false; this.guardFrozen = false;
    this.spotRing.setVisible(false); this.spotBeam.setVisible(false);
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
    this.setHud('');
    if (!ok && why) this.game.hud.toast('DRILL OVER', why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'stealth-skill-tutor', text: `Time up on shadow spot ${this.index + 1}/5` });
    this.game.hud.toast('TIME UP', `Out of time on spot ${this.index + 1} of 5`);
    this.endDrill(false);
  }

  private updateGuard(dt: number) {
    const g = this.guard; if (!g || this.guardFrozen) return;
    // Patrol a small circle around the spot centre so he passes in front of it.
    this.guardFrom += dt * 0.45;
    const tx = this.guardPatrolX + Math.cos(this.guardFrom) * 3;
    const tz = this.guardPatrolZ + Math.sin(this.guardFrom) * 3;
    const dx = tx - g.object.position.x, dz = tz - g.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.4) {
      const step = Math.min(dist, 2.2 * dt);
      g.object.position.x += (dx / dist) * step;
      g.object.position.z += (dz / dist) * step;
      g.object.rotation.y = Math.atan2(dx, dz);
    }
    if (dist < 120) { try { g.update(dt); } catch { /* model not ready */ } }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - YARD_X, cam.z - YARD_Z) < NEAR;
    this.group.visible = camNear || this.running;
    if (!this.running) {
      this.yardRing.set(YARD_X, 0.06, YARD_Z, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.yardRing.setVisible(camNear);
      if (!camNear) return;
      this.blip.x = YARD_X; this.blip.z = YARD_Z; this.blip.color = '#7ee8a8'; this.blip.size = 8;
      if (Math.hypot(cam.x - YARD_X, cam.z - YARD_Z) < 200) this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle
        && (p.x - YARD_X) ** 2 + (p.z - YARD_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'stealth-skill-tutor-yard', x: YARD_X, y: 1, z: YARD_Z, r: 4.5, priority: 4,
          label: `Start stealth drill - 5 shadow spots, finish pays ${PAY.score} dollars`,
          act: () => this.startDrill(),
        });
      }
      this.setHud(`STEALTH TUTOR - 5 shadow spots, ${DRILL_SECONDS / 60} minutes, freeze guards for double pay - drills ${this.drills}`);
      return;
    }
    // Live drill.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    this.spotRing.set(this.blip.x, 0.06, this.blip.z, 2 + Math.sin(this.game.time * 5) * 0.35);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.dead && !this.game.player.vehicle
      && (p.x - this.blip.x) ** 2 + (p.z - this.blip.z) ** 2 < GHOST_R * GHOST_R) {
      (this.game as any).interact?.offer({
        id: 'stealth-skill-tutor-ghost', x: this.blip.x, y: 1, z: this.blip.z, r: GHOST_R, priority: 5, hold: 1,
        label: this.guardActive && !this.guardFrozen
          ? `Ghost shadow spot ${this.index + 1}/5 - hold to work, guard watching (+${PAY.petty} dollars)`
          : `Ghost shadow spot ${this.index + 1}/5 - hold to work, +${this.guardActive ? PAY.petty * 2 : PAY.petty} dollars`,
        act: () => this.ghostSpot(),
      });
    }
    if (this.guardActive && !this.guardFrozen && this.guard
      && !this.game.dead && !this.game.player.vehicle
      && (p.x - this.guard.object.position.x) ** 2 + (p.z - this.guard.object.position.z) ** 2 < FREEZE_R * FREEZE_R) {
      (this.game as any).interact?.offer({
        id: 'stealth-skill-tutor-freeze', x: this.guard.object.position.x, y: 1, z: this.guard.object.position.z, r: FREEZE_R, priority: 6, hold: 1,
        label: 'Freeze guard - hold to work, then ghost for double pay',
        act: () => this.freezeGuard(),
      });
    }
    if (this.guardActive && this.guard) this.updateGuard(dt);
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`SHADOW SPOT ${this.index + 1}/5${this.guardActive ? (this.guardFrozen ? ' - GUARD FROZEN' : ' - GUARD PATROLLING') : ' - unseen'} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z))}m - finish pays ${PAY.score} dollars`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      index: this.index, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      drills: this.drills, guard: !!this.guard, guardActive: this.guardActive, guardFrozen: this.guardFrozen,
      yardX: YARD_X, yardZ: YARD_Z,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
    try { this.yardRing.remove(); this.spotRing.remove(); this.spotBeam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).stealthSkillTutor;
  }
}
