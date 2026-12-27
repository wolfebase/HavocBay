// Gang Shade Truce - paint the shade, move the line.
// A turf line you paint: A/D picks a flag spot, hold E plants a flag. Each flag
// shifts the turf boundary and the two gang leaders talk about it. Negotiate, don't fight.
// clearing: 60
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { terrainHeight } from '../world/Layout';
import { keyHint } from '../ui/KeyHint';

const CX = -216, CZ = -1062;
const RUN_TIME = 240, HOLD_FOR_SCORE = 30, STEP = 2.5;
const TEAL = 0x2fd8c8, ORANGE = 0xff7a2a, DIM = 0x555a5e;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

interface Slot { x: number; z: number; y: number; state: 'empty' | 'player' | 'rival' }

export class GangShadeTruce implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private game: Game;
  private disposed = false;
  private flags: InstBatch | null = null;
  private cursorH: InstHandle | null = null;
  private startH: InstHandle | null = null;
  private lineMesh: THREE.Mesh | null = null;
  private lineMat: THREE.MeshStandardMaterial | null = null;
  private leaders: CharacterModel[] = [];
  private slots: Slot[] = [];
  private cursor = 0;
  private running = false;
  private timeLeft = 0;
  private holdT = 0;
  private holdScoreT = 0;
  private keyT = 0;
  private plantCd = 0;
  private rivalT = -1;
  private talking = false;
  private flagsPaid = false;
  private scorePaid = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastLineX = Number.NaN;
  private blip: { x: number; z: number; color: string; size: number } = { x: CX, z: CZ, color: '#2fd8c8', size: 8 };

  constructor(game: Game) {
    this.game = game;
    (game as any).gangShadeTruce = this;
    this.group.name = 'gang-shade-truce';
    game.gfx.scene.add(this.group);
    for (let i = 0; i < 6; i++) {
      const x = CX - 15 + i * 6;
      const z = CZ;
      this.slots.push({ x, z, y: terrainHeight(x, z), state: i === 1 || i === 4 ? 'rival' : 'empty' });
    }
    this.build();
    this.refreshFlags();
    this.updateLine(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8fff2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private gy(x: number, z: number): number { const h = terrainHeight(x, z); return Number.isFinite(h) ? h : 57; }

  private build() {
    const gyS = this.gy(CX - 2, CZ + 9);
    props.add(this.group, 'stall', { x: CX - 2, y: gyS, z: CZ + 9, rotY: Math.PI, text: 'SHADE TRUCE', color: TEAL });
    props.add(this.group, 'neon', { x: CX + 6, y: this.gy(CX + 6, CZ + 9) + 3.2, z: CZ + 9, text: 'TRUCE LINE', color: TEAL });
    props.add(this.group, 'lamp', { x: CX - 10, y: this.gy(CX - 10, CZ + 7), z: CZ + 7, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 10, y: this.gy(CX + 10, CZ + 8), z: CZ + 8, color: 0xffffff });
    props.add(this.group, 'crates', { x: CX - 8, y: this.gy(CX - 8, CZ + 13), z: CZ + 13, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 8, y: this.gy(CX + 8, CZ + 13), z: CZ + 13, rotY: -0.2 });
    props.add(this.group, 'bench', { x: CX - 12, y: this.gy(CX - 12, CZ + 4), z: CZ + 4, rotY: 0.2 });
    // Turf line: a low glowing bar that slides east/west as flags land.
    this.lineMat = mats.unique({ color: 0x222222, emissive: ORANGE, emissiveIntensity: 1.4, roughness: 0.4 });
    this.lineMesh = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.18, 26), this.lineMat);
    this.lineMesh.castShadow = false; this.lineMesh.receiveShadow = true;
    this.lineMesh.position.set(CX, this.gy(CX, CZ) + 0.12, CZ);
    this.group.add(this.lineMesh);
    this.flags = inst.batch('pole', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.09, 1.9, 0.09) });
    this.cursorH = inst.add('ring', { x: CX - 15, y: this.gy(CX - 15, CZ) + 0.06, z: CZ, scale: 1.6, color: 0xffffff, owner: this.group });
    this.startH = inst.add('ring', { x: CX - 2, y: gyS + 0.06, z: CZ + 9, scale: 2.6, color: TEAL, owner: this.group });
    // Two gang leaders, facing each other across the line.
    const mk = (x: number, female: boolean, seed: number) => {
      const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('gang', female, () => 0.2 + seed * 0.13));
      m.object.position.set(x, this.gy(x, CZ + 3), CZ + 3);
      m.object.rotation.y = female ? -Math.PI / 2 : Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.leaders.push(m);
    };
    mk(CX - 4, false, 1);
    mk(CX + 4, true, 3);
  }

  private refreshFlags() {
    if (!this.flags) return;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      _m.makeTranslation(s.x, s.y, s.z);
      this.flags.setMatrixAt(i, _m);
      this.flags.setColorAt(i, _c.setHex(s.state === 'player' ? TEAL : s.state === 'rival' ? ORANGE : DIM));
    }
  }

  private lineX(): number {
    let p = 0, r = 0;
    for (const s of this.slots) { if (s.state === 'player') p++; else if (s.state === 'rival') r++; }
    return THREE.MathUtils.clamp(CX + (p - r) * STEP, CX - 12, CX + 12);
  }

  private updateLine(force = false) {
    if (!this.lineMesh || !this.lineMat) return;
    const x = this.lineX();
    if (!force && Math.abs(x - this.lastLineX) < 0.01) return;
    this.lastLineX = x;
    this.lineMesh.position.x = x;
    const p = this.slots.some((s) => s.state === 'player');
    this.lineMat.emissive.setHex(p && x >= CX ? TEAL : ORANGE);
  }

  private playerFlags(): number { let n = 0; for (const s of this.slots) if (s.state === 'player') n++; return n; }
  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 22; }

  start() { if (!this.running && !this.disposed) this.startRun(false); }
  private startOffer() {
    if (this.running || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('SHADE TRUCE CLOSED', 'The line is negotiated 17:00 to 22:00'); return; }
    if (!charge(this.game, PAY.petty, 'shade truce entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.startRun(true);
  }
  private startRun(_charged: boolean) {
    this.running = true; this.timeLeft = RUN_TIME; this.holdT = 0; this.holdScoreT = 0;
    this.flagsPaid = false; this.scorePaid = false; this.rivalT = -1; this.plantCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'gang-shade-truce', text: 'Negotiate the shade line' });
    this.game.hud.toast('SHADE TRUCE', `${keyHint('A', true)} / ${keyHint('D', true)} pick a spot, ${keyHint('E', true)} plant a flag`);
    void this.talk('start');
  }
  stop() {
    if (!this.running) return;
    this.running = false; this.holdT = 0; this.rivalT = -1;
    this.setHud('');
  }
  busy(): boolean { return this.running; }

  private async talk(kind: string) {
    if (this.talking || this.disposed) return;
    const d = (this.game as any).dialogue;
    if (!d || typeof d.play !== 'function') {
      if (kind === 'plant') this.game.hud.toast('LEADERS TALK', 'The line moves - the crews step back');
      return;
    }
    this.talking = true;
    const n = this.playerFlags();
    const lines =
      kind === 'start'
        ? [{ who: 'Rook', text: 'No fights tonight. Flags move the line, talk keeps it there.' }, { who: 'Vessa', text: 'Plant one, and we will see how serious you are.' }]
        : kind === 'rival'
          ? [{ who: 'Vessa', text: 'Not on my spot. Here - this one answers yours.' }, { who: 'Rook', text: 'Fair. We hold what we can paint.' }]
          : n >= 4
            ? [{ who: 'Rook', text: 'Four flags. That is a line we can both live with.' }, { who: 'Vessa', text: 'Hold it thirty seconds and it is done. No chasing.' }]
            : [{ who: 'Vessa', text: `That flag? The line gives ${n >= 1 ? 'a little' : 'nothing yet'}. Plant more.` }, { who: 'Rook', text: 'Keep talking, keep painting. That is the truce.' }];
    try { await d.play(lines); } catch { /* dialogue is flavour */ }
    this.talking = false;
  }

  private plant() {
    if (!this.running || this.disposed || this.plantCd > 0) return;
    const s = this.slots[this.cursor];
    if (!s || s.state === 'player') return;
    this.plantCd = 1.5;
    const contested = s.state === 'rival';
    s.state = 'player';
    this.refreshFlags(); this.updateLine();
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(s.x, s.y + 1, s.z) });
    if (contested) {
      if (!charge(this.game, PAY.petty, 'rival spot contested')) this.game.hud.toast('RIVAL SPOT', `Contesting costs ${PAY.petty} dollars`);
      else this.game.hud.toast('RIVAL SPOT', `Contested - ${PAY.petty} dollars, rival answers`);
      this.rivalT = 1.2;
      void this.talk('rival');
    } else {
      this.game.hud.toast('FLAG PLANTED', `Turf line ${this.lineX() > CX ? 'moves east' : this.lineX() < CX ? 'moves west' : 'holds'} - ${this.playerFlags()}/4`);
      void this.talk('plant');
    }
    // Advance to the next empty spot.
    for (let k = 1; k <= 6; k++) { const i = (this.cursor + k) % 6; if (this.slots[i].state === 'empty') { this.cursor = i; break; } }
    if (this.playerFlags() >= 4 && !this.flagsPaid) {
      this.flagsPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'shade truce line drawn' });
      this.game.hud.toast('LINE DRAWN', `+${PAY.job} dollars - hold it 30 seconds`);
    }
  }

  private rivalAnswers() {
    const i = this.slots.findIndex((s) => s.state === 'empty');
    if (i < 0) return;
    this.slots[i].state = 'rival';
    this.refreshFlags(); this.updateLine();
    this.game.hud.toast('RIVAL ANSWERS', 'A rival flag goes up');
  }

  private endRun(ok: boolean) {
    const was = this.running;
    this.running = false; this.holdT = 0; this.rivalT = -1;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'gang-shade-truce' });
    this.game.hud.toast(ok ? 'TRUCE HELD' : 'TRUCE EXPIRED', ok ? 'The shade is shared - for tonight' : `${this.playerFlags()} flags planted`);
    if (was) this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < 300 * 300;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.plantCd = Math.max(0, this.plantCd - d);
    if (this.cursorH) {
      const s = this.slots[this.cursor];
      const pulse = 1.5 + Math.sin(this.game.time * 4) * 0.15;
      this.cursorH.set(s.x, s.y + 0.06, s.z, this.running ? pulse : 0.001);
    }
    if (this.startH) this.startH.setColor(this.isOpen() ? TEAL : DIM);
    const p = this.game.player.position;
    const atStall = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ + 9)) ** 2 < 36;
    if (!this.running) {
      if (atStall && !this.disposed) {
        (this.game as any).interact?.offer({
          id: 'gang-shade-truce-stall', x: CX - 2, y: this.gy(CX - 2, CZ + 9) + 1, z: CZ + 9, r: 4, priority: 3,
          label: this.isOpen() ? `Negotiate the shade line - ${PAY.petty} dollars` : 'Shade truce (opens 17:00)',
          act: () => this.startOffer(),
        });
        this.setHud(this.isOpen() ? `Shade truce - plant flags, move the line` : '');
      } else this.setHud('');
      if (this.running) return;
    }
    if (!this.running) {
      if (cam.x * cam.x + cam.z * cam.z >= 0) {
        const cd = dx * dx + dz * dz;
        if (cd < 120 * 120) for (const l of this.leaders) l.update(d);
      }
      return;
    }
    // Running: cursor, hold-E planting, timers.
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(this.playerFlags() >= 4); return; }
    this.keyT -= d;
    const ax = this.game.input.axis('KeyA', 'KeyD');
    if (ax !== 0 && this.keyT <= 0) {
      this.cursor = (this.cursor + (ax > 0 ? 1 : 5)) % 6;
      this.keyT = 0.18;
    }
    if (!this.game.player.vehicle && this.game.input.down('KeyE')) {
      this.holdT += d;
      if (this.holdT >= 0.8) { this.holdT = 0; this.plant(); }
    } else this.holdT = 0;
    if (this.rivalT > 0) { this.rivalT -= d; if (this.rivalT <= 0) this.rivalAnswers(); }
    if (this.playerFlags() >= 4 && !this.scorePaid) {
      this.holdScoreT += d;
      if (this.holdScoreT >= HOLD_FOR_SCORE) {
        this.scorePaid = true;
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'shade line held' });
        this.game.hud.toast('LINE HELD', `+${PAY.score} dollars - truce sealed`);
      }
    }
    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    const hold = this.playerFlags() >= 4 && !this.scorePaid ? ` - hold ${Math.max(0, Math.ceil(HOLD_FOR_SCORE - this.holdScoreT))}s` : '';
    this.setHud(`Truce ${mm}:${ss < 10 ? '0' : ''}${ss} - ${this.playerFlags()}/4 flags${hold} - ${keyHint('E', true)} plant`);
    const s = this.slots[this.cursor];
    (this.game as any).interact?.offer({
      id: 'gang-shade-truce-plant', x: s.x, y: s.y + 1, z: s.z, r: 4, priority: 4, hold: 1.2,
      label: `Plant a shade flag (${this.playerFlags()}/4)`,
      act: () => this.plant(),
    });
    if (cam.x * cam.x + cam.z * cam.z >= 0 && dx * dx + dz * dz < 120 * 120) {
      for (let i = 0; i < this.leaders.length; i++) {
        const l = this.leaders[i];
        l.object.rotation.y += ((i === 0 ? -Math.PI / 2 : Math.PI / 2) - l.object.rotation.y) * Math.min(1, d * 2);
        l.update(d);
      }
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, flags: this.playerFlags(), lineX: Math.round(this.lineX()), timeLeft: Math.round(this.timeLeft), open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.flags?.dispose(); this.flags = null;
    this.cursorH?.remove(); this.startH?.remove();
    if (this.lineMesh) { this.lineMesh.geometry.dispose(); this.lineMesh = null; }
    this.lineMat?.dispose(); this.lineMat = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).gangShadeTruce;
  }
}
