import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -12, CZ = -260; // pavement of street x = 0 (12 m west of the road centre), Show spot 3,2,-260
const NEAR = 300;
const N_CANS = 12;
const MAX_BAND = 6;
const GOAL_HITS = 16;
const WINDOW_S = 1.2; // on top of the way to the can: 1 s for each 4.5 m
const SET_S = 90;
const CAN_COLS = [0x9aa3ad, 0x4a7fb5, 0x5aa86a, 0xc9a227, 0xb0524a, 0x7a6fb0];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

interface Recruit { model: CharacterModel; slot: number; phase: number; }

export class TrashCanOrchestra implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private cans: InstBatch;
  private rings: InstBatch;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private cansPos: { x: number; z: number }[] = [];
  private recruits: Recruit[] = [];
  private active = false;
  private hits = 0;
  private combo = 0;
  private maxCombo = 0;
  private band = 0;
  private reachedSix = false;
  private lit = 0;
  private window = WINDOW_S;
  private timeLeft = SET_S;
  private flash = 0;
  private flashIdx = -1;
  private tickAcc = 0;
  private lastColors = new Int32Array(N_CANS).fill(-1);
  private lastRing = -1;

  constructor(private game: Game) {
    (game as any).trashCanOrchestra = this;
    this.group.name = 'trash-can-orchestra';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < N_CANS; i++) this.cansPos.push({ x: CX - 1, z: CZ - 11 + i * 1.5 });
    props.add(this.group, 'stall', { x: CX, z: CZ + 4.5, rotY: Math.PI, text: 'TRASH-CAN\nORCHESTRA', color: 0xffc93f });
    props.add(this.group, 'neon', { x: CX + 1.5, y: 4.2, z: CZ - 3.2, text: 'BEAT', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 5.5, z: CZ + 3.5, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 2, z: CZ + 3.5, color: 0xffd98a });
    props.add(this.group, 'crates', { x: CX - 4, z: CZ + 1.5, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 2.5, z: CZ + 1.5, rotY: -0.2 });
    props.add(this.group, 'bench', { x: CX - 4, z: CZ - 2, rotY: -0.15 });
    props.add(this.group, 'cones', { x: CX - 1, z: CZ - 2.5, rotY: 0.1, color: 0xd8322a });
    this.cans = inst.batch('pole', N_CANS, { owner: this.group });
    this.rings = inst.batch('ring', N_CANS, { owner: this.group });
    for (let i = 0; i < N_CANS; i++) {
      _m.compose(_pos.set(this.cansPos[i].x, 0, this.cansPos[i].z), new THREE.Quaternion(), new THREE.Vector3(0.55, 0.8, 0.55));
      this.cans.setMatrixAt(i, _m);
      _m.makeTranslation(this.cansPos[i].x, 0.05, this.cansPos[i].z);
      this.rings.setMatrixAt(i, _m);
      this.cans.setColorAt(i, _c.setHex(CAN_COLS[i % CAN_COLS.length]));
      this.rings.setColorAt(i, _c.setHex(0x555555));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'trashcan', name: 'BEAT', glyph: 'B', bg: '#b8860b',
      rows: () => [{ t: 'Trash-Can Orchestra', s: this.active ? `Hits ${this.hits}/${GOAL_HITS} band ${this.band}/${MAX_BAND}` : `12:00-22:00 - finish pays ${PAY.gig} dollars`, act: () => this.start() }],
    });
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(src: string, volume: number, rate = 1) {
    try { (this.game as any).audio?.play(src, { volume, position: _pos.set(CX, 1, CZ), rate }); } catch { /* audio optional */ }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 22; }

  start() {
    if (this.active || this.disposed) return;
    this.clearRecruits();
    this.active = true; this.hits = 0; this.combo = 0; this.maxCombo = 0; this.band = 0;
    this.reachedSix = false; this.timeLeft = SET_S; this.window = 4; this.flash = 0;
    this.lit = (N_CANS / 2) | 0;
    this.lastColors.fill(-1); this.lastRing = -1;
    this.refreshColors();
    this.game.bus.emit('mission', { kind: 'start', id: 'trash-can-orchestra', text: 'Trash-Can Orchestra: 16 beats, band of 6' });
    this.game.hud.toast('TRASH-CAN ORCHESTRA', `${GOAL_HITS} beats - grow a band of ${MAX_BAND} - ${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.clearRecruits(); this.setHud(''); this.lastRing = -1;
    this.refreshColors();
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private end(win: boolean) {
    const combo = this.maxCombo;
    this.active = false; this.clearRecruits();
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'trash-can orchestra set' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'trash-can-orchestra', text: `Set banked - +${PAY.gig} dollars` });
      this.game.hud.toast('SET BANKED!', `+${PAY.gig} dollars - band of ${MAX_BAND}, best combo x${combo}`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'trash-can-orchestra', text: 'The crowd drifted away' });
      this.game.hud.toast('SET OVER', `${this.hits}/${GOAL_HITS} beats, band ${this.band}/${MAX_BAND}`);
    }
    this.setHud(''); this.lastRing = -1; this.refreshColors();
  }

  private nextLit(from: number) {
    let n = from;
    while (n === from) n = (Math.random() * N_CANS) | 0;
    this.lit = n;
  }

  private beatTime(from: number) { return WINDOW_S + Math.abs(this.cansPos[this.lit].z - this.cansPos[from].z) / 4.5; }

  private refreshColors() {
    for (let i = 0; i < N_CANS; i++) {
      let col = CAN_COLS[i % CAN_COLS.length];
      if (this.active && i === this.lit) col = 0xffd23f;
      else if (i === this.flashIdx && this.flash > 0) col = 0xffffff;
      else if (this.active && i < this.band) col = 0x3cdc5a;
      if (this.lastColors[i] === col) continue;
      this.lastColors[i] = col;
      this.cans.setColorAt(i, _c.setHex(col));
      this.rings.setColorAt(i, _c.setHex(this.active && i === this.lit ? 0xffd23f : 0x666666));
    }
  }

  private recruit() {
    if (this.band >= MAX_BAND) return;
    const slot = this.band;
    const female = slot % 2 === 1;
    const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    m.applyLook(randomLook('casual', female, () => 0.2 + slot * 0.13));
    const c = this.cansPos[slot * 2 % N_CANS];
    m.object.position.set(c.x + 1.4, 0, c.z + 1.4);
    m.object.rotation.y = Math.atan2(c.x - m.object.position.x, c.z - m.object.position.z);
    m.whenReady.then(() => { try { m.play('dance', 0.1); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.recruits.push({ model: m, slot, phase: slot * 1.1 });
    this.band++;
    if (this.band >= MAX_BAND) this.reachedSix = true;
    this.sound('/assets/audio/kenney-impact-sounds/impactMetal_light_001.ogg', 0.4, 1.3);
  }

  private dropRecruits(n: number) {
    let dropped = 0;
    while (dropped < n && this.recruits.length > 0) {
      const r = this.recruits.pop()!;
      this.group.remove(r.model.object);
      dropped++;
    }
    if (dropped > 0) this.band = Math.max(0, this.band - dropped);
    this.refreshColors();
  }

  private clearRecruits() {
    for (const r of this.recruits) this.group.remove(r.model.object);
    this.recruits.length = 0; this.band = 0;
  }

  private hitCan(i: number) {
    if (!this.active || this.disposed) return;
    if (i !== this.lit) {
      this.timeLeft -= 10; this.combo = 0;
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
      this.game.hud.toast('WRONG CAN', '-10 seconds - hit the lit can');
      if (this.timeLeft <= 0) this.end(false);
      return;
    }
    this.hits++; this.combo++; const was = this.lit; this.maxCombo = Math.max(this.maxCombo, this.combo);
    this.flash = 0.15; this.flashIdx = i;
    this.sound('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', 0.55, 0.9 + this.combo * 0.03);
    this.nextLit(i); this.window = this.beatTime(was);
    this.recruit();
    this.refreshColors();
    if (this.hits >= GOAL_HITS && this.reachedSix) this.end(true);
  }

  private missBeat() {
    this.combo = 0; const was = this.lit;
    const had = this.band;
    this.dropRecruits(2);
    this.nextLit(this.lit); this.window = this.beatTime(was) + 0.6;
    this.sound('/assets/audio/kenney-impact-sounds/impactMetal_light_002.ogg', 0.4, 0.6);
    this.game.hud.toast('MISSED BEAT', had > 0 ? `Band drops by ${Math.min(2, had)} - combo lost` : 'Beat missed - combo lost');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.lastHud) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    const onFoot = !this.game.player?.vehicle && !this.game.dead;
    if (p && onFoot && (this.active || dx * dx + dz * dz < 144)) { const c = this.active ? this.cansPos[this.lit] : null; this.blip.x = c ? c.x : CX; this.blip.z = c ? c.z : CZ; this.game.frameBlips.push(this.blip); }
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false); return; }
      this.window -= d;
      if (this.window <= 0) this.missBeat();
      if (this.flash > 0) { this.flash -= d; if (this.flash <= 0) { this.flashIdx = -1; this.refreshColors(); } }
      const pulse = 1 + Math.max(0, this.window) * 0.35;
      _m.compose(_pos.set(this.cansPos[this.lit].x, 0.05, this.cansPos[this.lit].z), _q.identity(), _s.set(pulse, 1, pulse));
      this.rings.setMatrixAt(this.lit, _m);
      this.setHud(`BEAT ${this.hits}/${GOAL_HITS} BAND ${this.band}/${MAX_BAND} COMBO x${this.combo} - ${Math.ceil(this.timeLeft)}s`);
      if (p && onFoot) {
        for (let i = 0; i < N_CANS; i++) {
          const c = this.cansPos[i];
          if ((p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 10.2) {
            (this.game as any).interact?.offer({
              id: `tco-can-${i}`, x: c.x, y: 1, z: c.z, r: i === this.lit ? 2.4 : 1.2, priority: i === this.lit ? 7 : 6,
              label: i === this.lit ? `HIT THE LIT CAN! ${this.hits + 1}/${GOAL_HITS}` : `Hit can ${i + 1}`,
              act: () => this.hitCan(i),
            });
          }
        }
      }
      this.tickAcc += d;
      if (this.tickAcc > 0.12 && dx * dx + dz * dz < 14400) {
        this.tickAcc = 0;
        for (const r of this.recruits) {
          r.model.update(d * 4);
          r.model.object.position.y = Math.abs(Math.sin(this.game.time * 6 + r.phase)) * 0.08;
        }
      }
      return;
    }
    if (p && onFoot && this.isOpen() && (p.x - CX) ** 2 + (p.z - (CZ + 4.5)) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'tco-start', x: CX, y: 1, z: CZ + 4.5, r: 6, priority: 3,
        label: `Start the Trash-Can Orchestra - ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud(`TRASH-CAN ORCHESTRA - ${GOAL_HITS} beats, band of ${MAX_BAND}, ${PAY.gig} dollars`);
    } else if (p && onFoot && !this.isOpen() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      this.setHud('TRASH-CAN ORCHESTRA - 12:00 to 22:00');
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hits: this.hits, band: this.band, combo: this.combo, lit: this.lit, timeLeft: Math.ceil(this.timeLeft), open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.cans.dispose(); this.rings.dispose();
    this.hud?.remove();
    delete (this.game as any).trashCanOrchestra;
  }
}
