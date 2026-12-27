/**
 * S1568 - Musical Chairs: when the beat stops, sit.
 * At (-58, 177) on the sidewalk north of the 164 road, 13:00-20:00, on foot:
 * you and four rivals circle one fewer chair. A 1 Hz beat check counts the
 * music down; when it hits zero the beat stops, a 2 s SIT offer appears at
 * every free chair and rivals dive for theirs. Lunge on the silence: sit
 * five stops in a row for the gig. Each seated stop pays PAY.job; standing
 * when the window closes costs 10 s of the 4-minute run and breaks the streak.
 * game.dialogue / game.music are optional (?.) - rivals are always local
 * CharacterModels (R9), the circle plays itself, the sit is a tap offer.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -58, CZ = 177;
const NEAR = 320;
const RUN_SECONDS = 240;
const RIVALS = 4;
const CIRCLE_R = 6.5;
const CHAIR_R = 4.2;
const SIT_WINDOW = 2;
const CATCH_COST = 10;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3(1, 1, 1);
const _p = new THREE.Vector3();

type Phase = 'idle' | 'circle' | 'stop' | 'settle';

interface Rival {
  model: CharacterModel;
  angle: number;
  alive: boolean;
  seated: boolean;
  chair: number; // chair index claimed this stop, -1 = none
  sitT: number; // reaction delay counted down during 'stop'
}

export class MusicalChairs implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private chairs!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5ad2', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private starting = false;
  private active = false;
  private phase: Phase = 'idle';
  private timeLeft = RUN_SECONDS;
  private sits = 0; // consecutive successful stops in this run
  private beat = 0; // whole seconds left, counted down at 1 Hz
  private hzAcc = 0;
  private stopT = 0;
  private settleT = 0;
  private playerSeated = false;
  private taken: boolean[] = []; // per chair, this stop
  private rivals: Rival[] = [];
  private wins = 0;
  private musicStarted = false;

  constructor(private game: Game) {
    (game as any).musicalChairs = this;
    this.group.name = 'musical-chairs';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: CIRCLE_R, color: 0xff5ad2, owner: this.group });
    this.makeChairs();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You got caught out'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'chairs', name: 'CHAIRS', glyph: 'C', bg: '#6b1f5e',
        rows: () => [
          { t: 'Musical Chairs', s: this.active ? `Round ${this.sits + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : '13:00-20:00, sit five stops for the gig', c: '#ff5ad2' },
          { t: this.active ? 'Watch the beat' : 'Start a round', s: this.active ? 'Tap SIT when the beat stops' : `${PAY.job} per sit, ${PAY.gig} for five in a row`, act: () => { if (!this.active) void this.beginWithIntro(); } },
          { t: 'Gig wins', s: `${this.wins}`, c: '#ffd23f' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    props.add(this.group, 'stage', { x: CX, z: CZ + 10, rotY: Math.PI, text: 'MUSICAL\nCHAIRS', color: 0xff5ad2 });
    props.add(this.group, 'stall', { x: CX - 8, z: CZ + 9, rotY: 0.2, text: 'SIT IN', color: 0xff5ad2 });
    props.add(this.group, 'desk', { x: CX + 8, z: CZ + 9, rotY: -0.3, text: 'START' });
    props.add(this.group, 'neon', { x: CX + 7, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'SIT', color: 0xff5ad2 });
    props.add(this.group, 'cones', { x: CX - CIRCLE_R - 1.5, z: CZ, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX + CIRCLE_R + 1.5, z: CZ, rotY: -Math.PI / 2 });
    props.add(this.group, 'lamp', { x: CX - 9, z: CZ });
    props.add(this.group, 'bench', { x: CX - 9, z: CZ + 5, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: CX + 9, z: CZ, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: CX - 9, z: CZ, rotY: 0.2 });
  }

  private makeChairs() {
    if (!inst.hasKind('mc-chair')) {
      const parts: THREE.BufferGeometry[] = [];
      const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
        const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
        g.translate(x, y, z);
        parts.push(g);
      };
      add(0.52, 0.06, 0.52, 0, 0.45, 0); // seat
      add(0.52, 0.58, 0.06, 0, 0.78, -0.24); // back
      add(0.05, 0.45, 0.05, -0.22, 0.225, -0.22);
      add(0.05, 0.45, 0.05, 0.22, 0.225, -0.22);
      add(0.05, 0.45, 0.05, -0.22, 0.225, 0.22);
      add(0.05, 0.45, 0.05, 0.22, 0.225, 0.22);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (geo) inst.defineKind('mc-chair', geo, new THREE.MeshStandardMaterial({ color: 0xff5ad2, roughness: 0.6 }));
    }
    this.chairs = inst.batch('mc-chair', RIVALS, { owner: this.group });
    this.chairs.count = 0;
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 13 && h < 20; }
  private onFootNear(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return !this.game.dead && !this.game.player.vehicle && (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }
  busy(): boolean { return this.active; }

  start() { if (!this.disposed && !this.active) this.beginRun(); }
  stop() { if (this.active) this.endRun(false, 'Round called off'); }

  private async beginWithIntro() {
    if (this.disposed || this.active || this.starting || this.game.dead || this.game.player.vehicle) return;
    if (!this.openHours()) { this.game.hud.toast('CHAIRS CLOSED', 'Opens 13:00-20:00'); return; }
    this.starting = true;
    try {
      const dlg = (this.game as any).dialogue;
      if (dlg && typeof dlg.play === 'function') {
        const pick = await dlg.play([
          { who: 'Host', text: 'Five of us, one fewer chair. Circle when the music plays - sit the second it stops.' },
          { who: 'player', text: 'What is in it for me?', choice: [{ label: `Take it - ${PAY.job} per sit, ${PAY.gig} for five in a row`, value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (pick === 'no' || this.disposed) { this.starting = false; return; }
      }
    } catch { /* dialogue optional */ }
    this.starting = false;
    if (!this.disposed && !this.active) this.beginRun();
  }

  private beginRun() {
    this.clearRivals();
    this.sits = 0;
    this.timeLeft = RUN_SECONDS;
    this.active = true;
    this.spawnRivals();
    this.nextRound();
    this.game.bus.emit('mission', { kind: 'start', id: 'musical-chairs', text: 'Sit five stops in a row' });
    this.game.hud.toast('MUSICAL CHAIRS', 'Circle with the beat - sit when it stops');
    const m = (this.game as any).music as { available?: boolean; playing?: boolean; play?: (id: string) => boolean } | undefined;
    if (m?.available && !m.playing && typeof m.play === 'function') { try { this.musicStarted = m.play('backbeat') === true; } catch { this.musicStarted = false; } }
    this.setHud('');
  }

  private spawnRivals() {
    for (let i = 0; i < RIVALS; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      this.group.add(m.object);
      this.rivals.push({ model: m, angle: (i / RIVALS) * Math.PI * 2, alive: true, seated: false, chair: -1, sitT: 0 });
    }
  }

  private clearRivals() {
    for (const r of this.rivals) this.group.remove(r.model.object);
    this.rivals.length = 0;
  }

  private aliveCount(): number { let n = 0; for (const r of this.rivals) if (r.alive) n++; return n; }

  private chairPos(i: number, n: number, out: THREE.Vector3): THREE.Vector3 {
    const a = (i / n) * Math.PI * 2 + 0.35;
    return out.set(CX + Math.sin(a) * CHAIR_R, 0, CZ + Math.cos(a) * CHAIR_R);
  }

  private nextRound() {
    const alive = this.aliveCount();
    const chairs = Math.max(1, alive); // contestants = player + alive rivals, one fewer chair
    this.taken = [];
    for (let i = 0; i < chairs; i++) this.taken.push(false);
    this.chairs.count = chairs;
    for (let i = 0; i < chairs; i++) {
      const p = this.chairPos(i, chairs, _p);
      _e.set(0, Math.atan2(CX - p.x, CZ - p.z), 0);
      _q.setFromEuler(_e);
      _m.compose(_p, _q, _s);
      this.chairs.setMatrixAt(i, _m);
    }
    this.playerSeated = false;
    this.phase = 'circle';
    this.beat = 4 + Math.floor(Math.random() * 3); // 4-6 whole seconds
    this.hzAcc = 0;
    let idx = 0;
    for (const r of this.rivals) {
      if (!r.alive) continue;
      r.angle = (idx / Math.max(1, alive)) * Math.PI * 2;
      r.seated = false; r.chair = -1; r.sitT = 0;
      idx++;
    }
    this.ring.setColor(0xff5ad2);
  }

  private onBeatTick() {
    if (this.phase !== 'circle') return;
    this.beat--;
    if (this.beat > 0) { this.ring.setColor(this.beat % 2 ? 0xffd23f : 0xff5ad2); return; }
    this.stopBeat();
  }

  private stopBeat() {
    this.phase = 'stop';
    this.stopT = SIT_WINDOW;
    this.playerSeated = false;
    this.ring.setColor(0xff4444);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 1, CZ) });
    for (const r of this.rivals) {
      if (!r.alive) continue;
      r.chair = -1; r.seated = false;
      r.sitT = 0.3 + Math.random() * 0.7;
    }
    this.setHud('BEAT STOPPED - SIT!');
  }

  private tryRivalSit(r: Rival) {
    // nearest free chair wins; a rival with no chair left stays standing
    let best = -1, bestD = Infinity;
    const rx = CX + Math.sin(r.angle) * CIRCLE_R, rz = CZ + Math.cos(r.angle) * CIRCLE_R;
    for (let i = 0; i < this.taken.length; i++) {
      if (this.taken[i]) continue;
      const p = this.chairPos(i, this.taken.length, _p);
      const d = (p.x - rx) ** 2 + (p.z - rz) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) return;
    this.taken[best] = true;
    r.chair = best; r.seated = true;
    const p = this.chairPos(best, this.taken.length, _p);
    r.model.object.position.set(p.x, 0, p.z);
    r.model.object.rotation.y = Math.atan2(CX - p.x, CZ - p.z);
    try { r.model.play('sit', 0.1); } catch { /* clip optional */ }
  }

  private sitPlayer(i: number) {
    if (this.phase !== 'stop' || this.playerSeated || this.taken[i]) return;
    this.taken[i] = true;
    this.playerSeated = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    this.game.hud.toast('SEATED', `Round ${this.sits + 1} of 5 - ${PAY.job} dollars`);
    this.setHud(`SEATED - ${this.sits + 1}/5`);
  }

  private resolveStop() {
    if (this.playerSeated) {
      this.sits++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'musical chairs sit' });
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'musical-chairs' });
      for (const r of this.rivals) if (r.alive && !r.seated) { r.alive = false; this.group.remove(r.model.object); }
      if (this.sits >= 5) {
        this.wins++;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'musical chairs gig' });
        this.game.hud.toast('GIG BANKED', `${PAY.gig} dollars for five sits in a row`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'musical-chairs' });
        this.endRun(true, '');
        return;
      }
    } else {
      this.sits = 0;
      this.timeLeft -= CATCH_COST;
      this.game.hud.toast('CAUGHT STANDING', `-${CATCH_COST} seconds - streak broken`);
      for (const r of this.rivals) if (r.alive && !r.seated) { r.alive = false; this.group.remove(r.model.object); }
    }
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'musical-chairs' });
      this.endRun(false, 'Out of time');
      return;
    }
    if (this.aliveCount() <= 0) {
      this.game.hud.toast('CIRCLE CLEARED', 'No rivals left - run over');
      this.game.bus.emit('mission', { kind: 'pass', id: 'musical-chairs' });
      this.endRun(true, '');
      return;
    }
    this.phase = 'settle';
    this.settleT = 2.5;
    this.setHud('');
  }

  private endRun(_finished: boolean, _why: string) {
    if (!this.active) return;
    this.active = false;
    this.phase = 'idle';
    this.clearRivals();
    this.chairs.count = 0;
    this.ring.setColor(0xff5ad2);
    this.setHud('');
    const m = (this.game as any).music as { stop?: (fade?: number) => void } | undefined;
    if (this.musicStarted && typeof m?.stop === 'function') { try { m.stop(1.5); } catch { /* optional */ } }
    this.musicStarted = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.ring.setVisible(near);
    if (!near) return;
    if (!this.active) {
      if (this.openHours() && this.onFootNear(CX, CZ, 4.5)) {
        (this.game as any).interact?.offer({
          id: 'musical-chairs-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 3,
          label: `Play musical chairs - ${PAY.job} per sit, ${PAY.gig} for five in a row`,
          act: () => void this.beginWithIntro(),
        });
      } else this.setHud('');
      return;
    }
    if (this.game.player.vehicle || this.game.dead) { this.endRun(false, 'Left on foot'); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('OUT OF TIME', `You sat ${this.sits} stops - five in a row banks the gig`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'musical-chairs' });
      this.endRun(false, 'timeout');
      return;
    }
    this.game.frameBlips.push(this.blip);
    // 1 Hz beat check: whole-second countdown, no per-frame scheduling work
    this.hzAcc += d;
    if (this.hzAcc >= 1) {
      this.hzAcc -= 1;
      this.onBeatTick();
      if (this.phase === 'circle') this.setHud(`MUSICAL CHAIRS ${this.sits + 1}/5 - beat ${this.beat} - ${Math.ceil(this.timeLeft)}s`);
    }
    if (this.phase === 'circle') {
      for (const r of this.rivals) {
        if (!r.alive) continue;
        r.angle += (2.6 / CIRCLE_R) * d;
        const x = CX + Math.sin(r.angle) * CIRCLE_R, z = CZ + Math.cos(r.angle) * CIRCLE_R;
        r.model.object.position.set(x, 0, z);
        r.model.object.rotation.y = r.angle + Math.PI / 2;
        try { r.model.locomote(2.6); } catch { /* clip optional */ }
        r.model.update(d);
      }
    } else if (this.phase === 'stop') {
      this.stopT -= d;
      for (const r of this.rivals) {
        if (!r.alive) continue;
        if (!r.seated) {
          r.sitT -= d;
          if (r.sitT <= 0) this.tryRivalSit(r);
        }
        r.model.update(d);
      }
      if (!this.playerSeated) {
        for (let i = 0; i < this.taken.length; i++) {
          if (this.taken[i]) continue;
          const p = this.chairPos(i, this.taken.length, _p);
          if (this.onFootNear(p.x, p.z, 3.2)) {
            (this.game as any).interact?.offer({
              id: `musical-chairs-sit-${i}`, x: p.x, y: 1, z: p.z, r: 3.2, priority: 5,
              label: 'SIT!',
              act: () => this.sitPlayer(i),
            });
          }
        }
        this.setHud(`BEAT STOPPED - SIT! ${Math.ceil(this.stopT * 10) / 10}s`);
      }
      if (this.stopT <= 0) this.resolveStop();
    } else if (this.phase === 'settle') {
      this.settleT -= d;
      for (const r of this.rivals) if (r.alive) r.model.update(d);
      if (this.settleT <= 0) this.nextRound();
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, sits: this.sits, beat: this.beat, chairs: this.taken.length, rivals: this.aliveCount(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)), wins: this.wins, open: this.openHours() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRivals();
    this.chairs?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).musicalChairs;
  }
}
