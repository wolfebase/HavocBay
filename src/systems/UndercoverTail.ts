/**
 * S1080 - Undercover Tail: follow the informant, never be seen.
 * Nightly (19:00-01:00) at (176, 315) on the pavement corner of streets x = 164 and z = 328. Take the offer on foot and shadow the
 * blipped informant for 60 good seconds inside a 4-minute window: stay 8-20 m
 * behind him and every 15 good seconds pays PAY.petty. Finishing pays PAY.big
 * (clean + wanted pays +25%). Getting within 5 m spots you: -10 s and +50 heat.
 * Losing sight (>30 m) for 10 s costs 10 s. One ped, one blip, 1 Hz scoring.
 * game.pedestrians is consulted with ?. for the informant's start; the tail
 * itself always drives one spawned CharacterModel so it is deterministic.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const AX = 176, AZ = 315;
const WINDOW_S = 240;
const GOAL_S = 60;
const MILESTONE_S = 15;
const GOOD_MIN = 8, GOOD_MAX = 20;
const SPOT_D = 5, LOST_D = 30, LOST_S = 10;
const NEAR = 350;
const WAYPOINTS: readonly [number, number][] = [
  [176, 315], [176, 338], [191, 338], [191, 315],
];

export class UndercoverTail implements System {
  static anchor = { x: AX, z: AZ, r: 90 };
  private group = new THREE.Group();
  private startRing!: InstHandle;
  private tailRing!: InstHandle;
  private blip: Blip = { x: AX, z: AZ, color: '#7fe6ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private informant: CharacterModel | null = null;
  private infX = AX;
  private infZ = AZ;
  private wpIdx = 0;
  private pauseT = 0;
  private timeLeft = WINDOW_S;
  private goodTime = 0;
  private nextMilestone = MILESTONE_S;
  private spotted = false;
  private spotCd = 0;
  private lostT = 0;
  private lastDist = -1;
  private wantedAtStart = 0;
  private acc = 0;
  private tailsDone = 0;
  private lastState = '';

  constructor(private game: Game) {
    (game as any).undercoverTail = this;
    this.group.name = 'undercover-tail';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'lamp', { x: 191, z: 315 });
    props.add(this.group, 'crates', { x: 183, z: 315, rotY: 0.35 });
    this.startRing = inst.add('ring', { x: AX, y: 0.06, z: AZ, scale: 2.6, color: 0x7fe6ff, owner: this.group });
    this.tailRing = inst.add('ring', { x: AX, y: 0.06, z: AZ, scale: 2.2, color: 0x3cdc5a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdeeff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endTail(false, 'Busted'); });
    this.load();
    this.spawnInformant(AX, AZ);
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'undercover-tail', name: 'TAIL', glyph: 'T', bg: '#173a4d',
        rows: () => [
          { t: 'Undercover Tail', s: this.active ? `${Math.floor(this.goodTime)}/${GOAL_S}s shadowed - ${Math.ceil(this.timeLeft)}s left` : '19:00-01:00 - shadow the informant, never get seen', c: '#7fe6ff' },
          { t: 'Start a tail', s: this.active ? 'Tail live' : `60s shadowed - finish pays ${PAY.big} dollars`, act: () => this.startTail() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 19 || h < 1;
  }

  private spawnInformant(x: number, z: number) {
    if (this.informant) { this.group.remove(this.informant.object); this.informant = null; }
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('business', false, () => 0.37)); } catch { /* default look */ }
    m.object.position.set(x, 0, z);
    m.object.rotation.y = 0;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.informant = m;
    this.infX = x; this.infZ = z;
    this.wpIdx = 0; this.pauseT = 0;
  }

  /** Use a real city ped's spot as the start when one is nearby, else the anchor. */
  private informantStart(): { x: number; z: number } {
    try {
      const peds: { position?: THREE.Vector3; alive?: boolean }[] = (this.game as any).pedestrians?.peds ?? [];
      let best: { x: number; z: number } | null = null;
      let bestD = 30;
      for (const p of peds) {
        if (!p.position || p.alive === false) continue;
        const d = Math.hypot(p.position.x - AX, p.position.z - AZ);
        if (d < bestD) { bestD = d; best = { x: p.position.x, z: p.position.z }; }
      }
      if (best) return best;
    } catch { /* fall through to anchor */ }
    return { x: AX, z: AZ };
  }

  private startTail() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.inHours()) {
      this.game.hud.toast('TAIL CLOSED', 'The informant only walks 19:00-01:00');
      return;
    }
    const p = this.game.player.position;
    if (Math.hypot(p.x - AX, p.z - AZ) > 7) {
      this.game.hud.toast('TAIL', 'Get to the cyan ring at the informant first');
      return;
    }
    const s = this.informantStart();
    this.spawnInformant(s.x, s.z);
    this.active = true;
    this.timeLeft = WINDOW_S;
    this.goodTime = 0;
    this.nextMilestone = MILESTONE_S;
    this.spotted = false;
    this.spotCd = 0;
    this.lostT = 0;
    this.lastDist = -1;
    this.lastState = '';
    this.wantedAtStart = this.game.wanted?.level ?? 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'undercover-tail', text: 'Shadow the informant - stay 8-20 m behind, never within 5 m' });
    this.game.hud.toast('TAIL STARTED', `4 minutes - shadow 60 s, finish pays ${PAY.big} dollars`);
    this.tailRing.set(this.infX, 0.06, this.infZ, 2.2);
    this.tailRing.setColor(0x3cdc5a);
    this.tailRing.setVisible(true);
    this.startRing.setVisible(false);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private finishTail() {
    const clean = !this.spotted;
    const bonus = clean && this.wantedAtStart > 0;
    const pay = bonus ? Math.round(PAY.big * 1.25) : PAY.big;
    this.tailsDone++;
    this.save();
    this.game.bus.emit('cash', { amount: pay, reason: 'undercover tail complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'undercover-tail', text: `Tail complete - +${pay} dollars` });
    this.game.hud.toast('TAIL COMPLETE!', `+${pay} dollars${bonus ? ' - clean while wanted, +25%' : ''} - the informant never looked back`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.55);
    this.endTail(true);
  }

  private endTail(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.tailRing.setVisible(false);
    this.startRing.setVisible(true);
    this.setHud('');
    if (!_ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'undercover-tail', text: `Tail blown - shadowed ${Math.floor(this.goodTime)}s of ${GOAL_S}s` });
      this.game.hud.toast('TAIL BLOWN', why);
    }
    if (this.informant) { this.group.remove(this.informant.object); this.informant = null; }
    this.spawnInformant(AX, AZ);
  }

  private tick1Hz() {
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - this.infX, p.z - this.infZ);
    this.lastDist = dist;
    if (this.spotCd > 0) this.spotCd -= 1;
    if (this.game.player.vehicle || this.game.dead) {
      this.setState('ON FOOT - a car gives you away');
      return;
    }
    if (dist < SPOT_D && this.spotCd <= 0) {
      this.spotted = true;
      this.spotCd = 6;
      this.goodTime = Math.max(0, this.goodTime - 10);
      this.lostT = 0;
      try { this.game.wanted?.addHeat(50); } catch { /* wanted optional */ }
      this.game.hud.toast('SPOTTED!', 'Too close - the informant glanced back. -10 s, wanted heat up');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
      this.setState('SPOTTED - back off!');
      return;
    }
    if (dist >= GOOD_MIN && dist <= GOOD_MAX) {
      this.goodTime += 1;
      this.lostT = 0;
      this.setState('PERFECT SHADOW');
      if (this.goodTime >= this.nextMilestone) {
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'undercover tail shadow' });
        this.game.hud.toast(`SHADOW KEPT ${Math.floor(this.goodTime)}s`, `+${PAY.petty} dollars - keep him in sight`);
        this.nextMilestone += MILESTONE_S;
      }
      if (this.goodTime >= GOAL_S) this.finishTail();
      return;
    }
    if (dist > LOST_D) {
      this.lostT += 1;
      this.setState(`LOST SIGHT ${LOST_S - this.lostT}s`);
      if (this.lostT >= LOST_S) {
        this.lostT = 0;
        this.goodTime = Math.max(0, this.goodTime - 10);
        this.game.hud.toast('LOST SIGHT', 'You lost the informant for 10 s - -10 s of shadow');
      }
    } else {
      this.lostT = 0;
      this.setState(dist > GOOD_MAX ? 'TOO FAR - close in' : 'TOO CLOSE - hang back');
    }
  }

  private setState(s: string) {
    if (s === this.lastState) return;
    this.lastState = s;
    const col = s === 'PERFECT SHADOW' ? 0x3cdc5a : s.startsWith('SPOTTED') ? 0xff4444 : 0xffd23f;
    this.tailRing.setColor(col);
  }

  private moveInformant(dt: number) {
    const m = this.informant;
    if (!m) return;
    if (!this.active) {
      if (Math.hypot(this.game.gfx.camera.position.x - AX, this.game.gfx.camera.position.z - AZ) < 120) {
        try { m.update(dt); } catch { /* not ready */ }
      }
      return;
    }
    const wp = WAYPOINTS[this.wpIdx % WAYPOINTS.length];
    const dx = wp[0] - this.infX, dz = wp[1] - this.infZ;
    const dist = Math.hypot(dx, dz);
    if (this.pauseT > 0) {
      this.pauseT -= dt;
      try { m.play('idle', 0.15); } catch { /* clip optional */ }
    } else if (dist > 0.8) {
      const step = Math.min(dist, 2.3 * dt);
      this.infX += (dx / dist) * step;
      this.infZ += (dz / dist) * step;
      m.object.rotation.y = Math.atan2(dx, dz);
      try { m.play('walk', 0.1); } catch { /* clip optional */ }
    } else {
      this.wpIdx = (this.wpIdx + 1) % WAYPOINTS.length;
      this.pauseT = 1.5 + ((this.wpIdx * 7) % 3);
    }
    m.object.position.set(this.infX, 0, this.infZ);
    try { m.update(dt); } catch { /* not ready */ }
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* audio optional */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - AX, cam.z - AZ);
    this.group.visible = camDist < NEAR || this.active;
    if (!this.active && camDist > NEAR) return;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.game.hud.toast('TIME UP', `Out of time - shadowed ${Math.floor(this.goodTime)}s of ${GOAL_S}s`);
        this.endTail(false, 'The window closed');
        return;
      }
      this.acc += dt;
      if (this.acc >= 1) {
        this.acc = 0;
        if (this.active) this.tick1Hz();
      }
      this.tailRing.set(this.infX, 0.06, this.infZ, 2.2 + Math.sin(this.game.time * 4) * 0.25);
      this.moveInformant(dt);
      this.blip.x = this.infX; this.blip.z = this.infZ;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      const dTxt = this.lastDist < 0 ? '?' : `${Math.round(this.lastDist)}m`;
      this.setHud(`TAIL - ${this.lastState || 'shadow him'} - ${dTxt} away - shadowed ${Math.floor(this.goodTime)}/${GOAL_S}s - ${Math.ceil(this.timeLeft)}s left`);
      return;
    }
    // Idle: ring, blip and offer at the anchor, hours only.
    this.startRing.set(AX, 0.06, AZ, 2.6 + Math.sin(this.game.time * 3) * 0.3);
    this.startRing.setVisible(this.inHours() && camDist < 200);
    if (this.inHours() && camDist < 200) {
      this.blip.x = AX; this.blip.z = AZ;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - AX) ** 2 + (p.z - AZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'undercover-tail-start', x: AX, y: 1, z: AZ, r: 5, priority: 4,
          label: `Tail the informant - 60 s shadow, finish pays ${PAY.big} dollars`,
          act: () => this.startTail(),
        });
        this.setHud('Informant at the ring - take the tail, then shadow him 8-20 m behind');
      } else {
        this.setHud('');
      }
    } else {
      this.setHud(this.inHours() ? '' : 'Undercover Tail - informant walks 19:00-01:00');
    }
    this.moveInformant(dt);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      hours: this.inHours(), goodTime: Math.floor(this.goodTime),
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      dist: this.lastDist < 0 ? -1 : Math.round(this.lastDist * 10) / 10,
      spotted: this.spotted, informant: !!this.informant,
      infX: Math.round(this.infX * 10) / 10, infZ: Math.round(this.infZ * 10) / 10,
      tailsDone: this.tailsDone, x: AX, z: AZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try { this.tailsDone = Number(JSON.parse(localStorage.getItem('havocbay-undercover-tail') ?? '{}').tailsDone) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-undercover-tail', JSON.stringify({ tailsDone: this.tailsDone })); } catch { /* private mode */ }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.informant) { this.group.remove(this.informant.object); this.informant = null; }
    try { this.startRing.remove(); this.tailRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).undercoverTail;
  }
}
