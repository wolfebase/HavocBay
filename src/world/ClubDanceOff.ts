/**
 * S513 — Dance-off at Club Marea. Plugs into the existing club only:
 * RoomClub.clubInterior puts the LED floor at (fx, fz) = (x + 3, z + 1)
 * with x = CLUB.x + 4 = -128, z = 1918, dy = 2.5, so the floor centre is
 * (-125, 2.5, 1919). Four rival CharacterModels dance around it during
 * club hours (18:00-02:00). An interact offer on the floor starts a
 * 60 s timing-bar bout: hold E to wind up, release in the green zone.
 * 8 good hits beat the rival (40-120 dollars), 3 misses lose. Beating
 * all four in one night pays a 300 dollar champion bonus.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { CharacterModel, MODELS } from '../entities/CharacterModel';
import { inst, type InstBatch } from '../render/SharedInst';

const FX = -125, FZ = 1919, FY = 2.5;
const OPEN_FROM = 18, OPEN_TO = 2;
const BOUT_TIME = 60, HITS_TO_WIN = 8, MISSES_TO_LOSE = 3;

interface Rival {
  name: string;
  tint: number;
  model: CharacterModel;
  ox: number; oz: number;
  beaten: boolean;
  danceK: number;
}

export class ClubDanceOff implements System {
  private group = new THREE.Group();
  private rings: InstBatch;
  private rivals: Rival[] = [];
  private hudEl: HTMLElement | null = null;
  private barEl: HTMLElement | null = null;
  private zoneEl: HTMLElement | null = null;
  private markEl: HTMLElement | null = null;
  private textEl: HTMLElement | null = null;
  private lastText = '';
  private phase: 'idle' | 'bout' = 'idle';
  private rivalIdx = 0;
  private hits = 0;
  private misses = 0;
  private timeLeft = 0;
  private markerT = 0;
  private holding = false;
  private score = 0;
  private championed = false;
  private lastTod = -1;
  private t = 0;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).danceOff = this;
    this.group.name = 'club-danceoff';
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.9, 0.9) });
    this.rings.name = 'danceoff-rings';
    const defs: [string, number, number, number, number][] = [
      ['Mira Volt', 0xff3aa8, -2.6, -2.2, 4],
      ['Jax Ember', 0x36d8ff, 2.6, -2.2, 2],
      ['Luna Kite', 0xffe040, -2.6, 2.2, 3],
      ['Theo Spark', 0x40ff90, 2.6, 2.2, 2],
    ];
    for (let i = 0; i < defs.length; i++) {
      const [name, tint, ox, oz, danceK] = defs[i];
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { model.setTint(tint); } catch { /* queued until ready */ }
      model.object.position.set(FX + ox, FY, FZ + oz);
      model.object.rotation.y = Math.atan2(-ox, -oz);
      model.object.visible = false;
      this.group.add(model.object);
      this.rivals.push({ name, tint, model, ox, oz, beaten: false, danceK });
    }
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.buildHud();
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_FROM || h < OPEN_TO;
  }

  private buildHud(): void {
    try {
      const el = document.createElement('div');
      el.style.cssText = 'pointer-events:none;text-align:center;font-family:monospace;color:#fff;text-shadow:0 1px 4px #000;background:rgba(20,8,30,.55);border:1px solid #ff3aa8;border-radius:8px;padding:10px 14px;min-width:320px;';
      const title = document.createElement('div');
      title.textContent = 'DANCE-OFF — hold, then release in the green';
      title.style.cssText = 'font-weight:bold;letter-spacing:1px;margin-bottom:8px;';
      const bar = document.createElement('div');
      bar.style.cssText = 'position:relative;height:18px;background:#222;border:1px solid #888;border-radius:4px;overflow:hidden;';
      const zone = document.createElement('div');
      zone.style.cssText = 'position:absolute;top:0;bottom:0;background:#2ee06a;opacity:.85;';
      const mark = document.createElement('div');
      mark.style.cssText = 'position:absolute;top:0;bottom:0;width:4px;background:#ffe040;box-shadow:0 0 8px #ffe040;';
      bar.appendChild(zone); bar.appendChild(mark);
      const text = document.createElement('div');
      text.style.cssText = 'margin-top:8px;font-size:13px;';
      el.appendChild(title); el.appendChild(bar); el.appendChild(text);
      el.style.display = 'none';
      this.game.hud.region('bc').appendChild(el);
      this.hudEl = el; this.barEl = bar; this.zoneEl = zone; this.markEl = mark; this.textEl = text;
    } catch { /* no HUD: bouts simply cannot be played, world stays safe */ }
  }

  private setText(s: string): void {
    if (s !== this.lastText && this.textEl) { this.textEl.textContent = s; this.lastText = s; }
  }

  private startBout(): void {
    if (this.phase === 'bout' || !this.isOpen()) return;
    const idx = this.rivals.findIndex((r) => !r.beaten);
    if (idx < 0) { this.game.hud.toast('CHAMPION', 'All four rivals beaten tonight'); return; }
    this.rivalIdx = idx; this.hits = 0; this.misses = 0;
    this.timeLeft = BOUT_TIME; this.markerT = 0; this.holding = false;
    this.phase = 'bout';
    if (this.hudEl) this.hudEl.style.display = 'block';
    this.game.hud.toast('DANCE-OFF', `Beat ${this.rivals[idx].name} — ${HITS_TO_WIN} good hits`);
  }

  private endBout(): void {
    this.phase = 'idle'; this.holding = false;
    if (this.hudEl) this.hudEl.style.display = 'none';
  }

  private pay(amount: number, reason: string): void {
    this.game.bus.emit('cash', { amount, reason });
  }

  private winBout(): void {
    const r = this.rivals[this.rivalIdx];
    r.beaten = true;
    const amount = 40 + this.rivalIdx * 20;
    this.score += amount;
    this.pay(amount, `Dance-off vs ${r.name}`);
    this.game.hud.toast('YOU GOT THE FLOOR', `${r.name} beaten — ${amount} dollars`);
    this.endBout();
    if (!this.championed && this.rivals.every((v) => v.beaten)) {
      this.championed = true;
      this.score += 300;
      this.pay(300, 'Dance-off champion');
      this.game.hud.toast('DANCE CHAMPION', 'All four rivals beaten — 300 dollar bonus');
    }
  }

  private loseBout(why: string): void {
    this.game.hud.toast('OUT-DANCED', why);
    this.endBout();
  }

  private updateBout(dt: number): void {
    this.timeLeft -= dt;
    const speed = 1.5 + this.rivalIdx * 0.28;
    this.markerT += dt * speed;
    const tri = (this.markerT % 2); // 0..2 ping-pong
    const pos = tri < 1 ? tri : 2 - tri;
    const halfW = Math.max(0.09, 0.12 - this.rivalIdx * 0.012);
    if (this.zoneEl) { this.zoneEl.style.left = `${(0.5 - halfW) * 100}%`; this.zoneEl.style.width = `${halfW * 2 * 100}%`; }
    if (this.markEl) this.markEl.style.left = `calc(${pos * 100}% - 2px)`;
    (this.game as any).interact?.line?.('Hold, let go in the green', 1);
    const down = !!this.game.input?.down('KeyE');
    if (this.holding && !down) {
      if (Math.abs(pos - 0.5) <= halfW) {
        this.hits++; this.score += 10;
        this.game.hud.toast(this.hits >= HITS_TO_WIN ? 'PERFECT' : 'ON BEAT', `${this.hits}/${HITS_TO_WIN} hits`);
        if (this.hits >= HITS_TO_WIN) { this.winBout(); return; }
      } else {
        this.misses++;
        (this.game as any).shake = ((this.game as any).shake ?? 0) + 0.25;
        if (this.misses >= MISSES_TO_LOSE) { this.loseBout(`${this.rivals[this.rivalIdx].name} stole the floor`); return; }
      }
    }
    this.holding = down;
    this.setText(`${this.rivals[this.rivalIdx].name}  •  hits ${this.hits}/${HITS_TO_WIN}  •  misses ${this.misses}/${MISSES_TO_LOSE}  •  ${Math.ceil(Math.max(0, this.timeLeft))}s`);
    if (this.timeLeft <= 0) this.loseBout('The song ran out');
  }

  update(dt: number): void {
    const g = this.game;
    const tod = g.gfx.timeOfDay;
    if (this.lastTod >= 6 && tod < 6) { // a new night: rivals return
      for (const r of this.rivals) r.beaten = false;
      this.championed = false;
    }
    this.lastTod = tod;
    const px = g.player?.position?.x ?? 0, pz = g.player?.position?.z ?? 0;
    const dist = Math.hypot(px - FX, pz - FZ);
    if (this.phase === 'bout' && dist > 600) this.endBout();
    if (dist > 600 || !this.isOpen()) {
      this.group.visible = false;
      if (this.phase === 'bout') this.endBout();
      return;
    }
    this.group.visible = true;
    this.t += dt;
    const active = this.phase === 'bout' ? this.rivalIdx : this.rivals.findIndex((r) => !r.beaten);
    for (let i = 0; i < this.rivals.length; i++) {
      const r = this.rivals[i];
      r.model.object.visible = true;
      const bob = this.phase === 'bout' && i === active ? Math.abs(Math.sin(this.t * 6)) * 0.12 : Math.sin(this.t * 2 + i) * 0.02;
      r.model.object.position.set(FX + r.ox, FY + bob, FZ + r.oz);
      r.model.object.rotation.y = Math.atan2(-r.ox, -r.oz) + Math.sin(this.t * 1.3 + i) * 0.15;
      if (this.phase === 'bout' && i === active) r.model.dance(4, 128);
      else if (r.beaten) r.model.dance(0);
      else r.model.dance(r.danceK, 118);
      r.model.update(dt);
      const pulse = i === active && !r.beaten ? 1 + Math.sin(this.t * 5) * 0.08 : 1;
      this._e.set(0, Math.PI / 4 + i * (Math.PI / 2), 0);
      this._q.setFromEuler(this._e);
      this._v.set(FX + r.ox, FY + 0.03, FZ + r.oz);
      this._s.set(pulse, 1, pulse);
      this._m.compose(this._v, this._q, this._s);
      this.rings.setMatrixAt(i, this._m);
      this._c.set(r.beaten ? 0x666666 : r.tint);
      this.rings.setColorAt(i, this._c);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    if (this.phase === 'bout') { this.updateBout(dt); return; }
    if (!g.player || g.player.vehicle || (g as any).dead) return;
    const interact = (g as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    const next = this.rivals.find((r) => !r.beaten);
    interact.offer({
      id: 'club-danceoff', x: FX, y: FY + 1.2, z: FZ, r: 3.6, priority: 4,
      label: next ? `Dance-off vs ${next.name} — 8 hits to win` : 'Dance-off — champion of the floor',
      act: () => this.startBout(),
    });
  }

  debug() {
    return {
      active: this.isOpen(),
      visible: this.group.visible,
      rivals: this.rivals.filter((r) => r.beaten).length,
      score: this.score,
      phase: this.phase,
    };
  }
}
