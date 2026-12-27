/**
 * S786 - Street Piano Duel: duets, coins, encore.
 * At the street piano spot (40, -316) on the z=-328 pavement 17:00-22:00, hold to start a 4-minute
 * duet shift with a partner ped: 4 blipped tune stops in order, hold 1 s to
 * play each (PAY.petty each). A heckler (35% per tune, at least one) shouts
 * before the tune - hold 1 s to play through or lose that tune. An encore
 * (20% per tune, at least one) pays double. Play at least 3 tunes for the
 * PAY.gig finish. Consults game.feature('PianoDuet') with ?. - never builds
 * its own piano. One blip, at most 4 peds (partner + 2 audience + heckler).
 * Idle outside hours or with no duet live. Procedural only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook, type ClipKey } from '../entities/CharacterModel';

const X = 40, Z = -316;
const NEAR = 300;
const DURATION = 240;
const HECKLER_P = 0.35, ENCORE_P = 0.2, HECKLER_SECS = 15;

const TUNES = [
  { title: 'Harbour Lights Reel', color: 0xffd23f, dx: 0, dz: 0 },
  { title: 'Change Hat, Change Hat', color: 0xff6b81, dx: 4, dz: 1 },
  { title: 'Midnight Ferry Waltz', color: 0x4ecdc4, dx: 0, dz: 4 },
  { title: 'Bay Breeze Finale', color: 0xa78bfa, dx: -4, dz: 1 },
] as const;

interface Tune { heckler: boolean; heckled: boolean; encore: boolean; lost: boolean; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function cyl(parts: THREE.BufferGeometry[], rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class PianoDuetShift implements System {
  static anchor = { x: X, z: Z, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private orb!: InstHandle;
  private blip: Blip = { x: X, z: Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private near = false;
  private index = 0;
  private tunes: Tune[] = [];
  private played = 0;
  private timeLeft = 0;
  private wins = 0;
  private partner: CharacterModel | null = null;
  private audience: CharacterModel[] = [];
  private heckler: CharacterModel | null = null;
  private hecklerT = 0;
  private shiftNo = 0;
  private baseLive = false;

  constructor(private game: Game) {
    (game as any).pianoDuetShift = this;
    this.group.name = 'piano-duet-shift';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: X, y: 0.06, z: Z, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.orb = inst.add('orb', { x: X, y: 1.3, z: Z, scale: 0.22, color: 0xffd23f, owner: this.group, visible: false });
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'Wiped out mid-duet'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'piano-duet-shift', name: 'PIANO DUET', glyph: 'P', bg: '#6b3a1e',
        rows: () => [
          { t: 'Street Piano Duel', s: this.active ? `Tune ${this.index + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `17:00-22:00 at ${X}, ${Z} - finish pays ${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Start a duet shift', s: this.active ? 'Duet live' : `Each tune ${PAY.petty} dollars, encore double`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 0.1, 1.15, 0.1, X - 2.2, 0.58, Z - 1.6, 0x4a2a12); // music stand
    box(parts, 1.2, 0.75, 0.05, X - 2.2, 1.5, Z - 1.6, 0x2e5240, Math.PI / 5);
    box(parts, 1.0, 0.7, 0.02, X - 2.2, 1.5, Z - 1.58, 0xf5f1e6, Math.PI / 5);
    cyl(parts, 0.42, 0.34, 0.12, X + 1.6, 0.06, Z + 1.2, 0x8a5a2a, 14); // coin bowl
    cyl(parts, 0.2, 0.2, 0.16, X + 1.6, 0.18, Z + 1.2, 0xffd23f, 12);
    box(parts, 0.12, 2.6, 0.12, X + 3.2, 1.3, Z - 1.6, 0x22242a); // sign post
    box(parts, 2.0, 0.55, 0.1, X + 3.2, 2.75, Z - 1.6, 0x1d1633);
    box(parts, 0.12, 1.1, 0.12, X - 3.4, 0.55, Z + 2.6, 0x4a2a12); // barrier posts
    box(parts, 0.12, 1.1, 0.12, X + 3.4, 0.55, Z + 2.6, 0x4a2a12);
    box(parts, 7.0, 0.1, 0.1, X, 0.95, Z + 2.6, 0x7a4423);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.05 }));
      mesh.name = 'piano-duet-shift-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-piano-duet-shift') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-piano-duet-shift', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }
  private sound(path: string, v = 0.5) { try { (this.game as any).audio?.play(path, { volume: v, position: new THREE.Vector3(X, 1, Z) }); } catch { /* optional */ } }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 22; }
  private cur(): Tune | null { return this.tunes[this.index] ?? null; }
  private stopPos(i: number) { const t = TUNES[i]; return { x: X + t.dx, z: Z + t.dz }; }
  private duetBusy(): boolean {
    try {
      const d = this.game.feature<{ debug?: () => { active?: boolean } }>('PianoDuet');
      this.baseLive = typeof d?.debug === 'function' ? d.debug().active === true : false;
    } catch { this.baseLive = false; }
    return this.baseLive;
  }

  private spawnPed(x: number, z: number, female: boolean, seed: number, anim: ClipKey): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    try { m.applyLook(randomLook('casual', female, () => 0.23 + seed * 0.13)); } catch { /* default */ }
    m.object.position.set(x, 0, z);
    m.object.rotation.y = Math.atan2(X - x, Z - z);
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play(anim, 0); } catch { /* clip optional */ } }).catch(() => {});
    return m;
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - X, p.z - Z) > 7) { this.game.hud.toast('PIANO DUET', 'Go to the piano spot first'); return; }
    if (!this.open()) { this.game.hud.toast('PIANO DUET CLOSED', 'Duets run 17:00-22:00'); return; }
    if (this.duetBusy()) { this.game.hud.toast('PIANO ALREADY PLAYING', 'Wait for the square-piano duet to end'); return; }
    this.tunes = TUNES.map(() => ({ heckler: Math.random() < HECKLER_P, heckled: false, encore: Math.random() < ENCORE_P, lost: false }));
    if (!this.tunes.some((t) => t.heckler)) this.tunes[Math.floor(Math.random() * 4)].heckler = true;
    if (!this.tunes.some((t) => t.encore)) this.tunes[Math.floor(Math.random() * 4)].encore = true;
    this.shiftNo++;
    this.active = true; this.index = 0; this.played = 0; this.timeLeft = DURATION;
    this.partner = this.spawnPed(X - 0.9, Z - 1.0, this.shiftNo % 2 === 1, this.shiftNo, 'sit');
    this.audience = [this.spawnPed(X + 4, Z + 3, true, this.shiftNo + 1, 'idle'), this.spawnPed(X - 4, Z + 3, false, this.shiftNo + 2, 'idle')];
    this.game.bus.emit('mission', { kind: 'start', id: 'piano-duet-shift', text: 'Duet shift - play 4 tunes in 4 minutes' });
    this.game.hud.toast('DUET SHIFT', `4 tunes, 4 minutes - partner sits in - finish pays ${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg');
    this.showCurrent();
  }

  private showCurrent() {
    const t = this.cur(); if (!t) return;
    const pos = this.stopPos(this.index), tune = TUNES[this.index];
    this.blip.x = pos.x; this.blip.z = pos.z;
    this.blip.color = '#' + tune.color.toString(16).padStart(6, '0'); this.blip.size = 10;
    this.ring.set(pos.x, 0.06, pos.z, 2.6); this.ring.setColor(tune.color); this.ring.setVisible(true);
    this.orb.set(pos.x, 1.3, pos.z, 0.22); this.orb.setVisible(true);
    if (t.heckler && !t.heckled) {
      t.heckled = true;
      if (!this.heckler) this.heckler = this.spawnPed(pos.x + 4, pos.z + 4, false, 9, 'idle');
      this.hecklerT = HECKLER_SECS;
      this.game.hud.toast('A HECKLER SHOUTS!', `${tune.title} - play through him or lose the tune`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.4);
    } else if (this.heckler) { this.removeHeckler(); }
  }

  private playThrough() {
    const t = this.cur(); if (!t || this.hecklerT <= 0) return;
    this.hecklerT = 0;
    this.game.hud.toast('PLAYED THROUGH!', 'The heckler folds - the tune is yours');
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.removeHeckler();
  }

  private hecklerWins() {
    const t = this.cur(); if (!t) return;
    t.lost = true; this.hecklerT = 0;
    this.game.hud.toast('HECKLER WINS', `${TUNES[this.index].title} lost - on to the next tune`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.4);
    this.removeHeckler();
    this.advance();
  }

  private playTune() {
    const t = this.cur(); if (!t || t.lost || this.hecklerT > 0) return;
    this.played++;
    const pay = t.encore ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'piano duet tune' + (t.encore ? ' encore' : '') });
    this.game.hud.toast(t.encore ? `ENCORE! TUNE ${this.played}/4` : `TUNE ${this.played}/4 PLAYED`,
      `${TUNES[this.index].title} - +${pay} dollars${t.encore ? ' - encore, double pay' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
    if (this.partner) { try { this.partner.play('dance', 0.1); } catch { /* clip optional */ } }
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index >= TUNES.length) { this.finishShift(); return; }
    this.showCurrent();
  }

  private finishShift() {
    if (this.played >= 3) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'piano duet shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'piano-duet-shift', text: `${this.played}/4 tunes - +${PAY.gig} dollars` });
      this.game.hud.toast('GIG BANKED!', `${this.played}/4 tunes - +${PAY.gig} dollars - duets won ${this.wins}`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'piano-duet-shift', text: `${this.played}/4 tunes - no gig payout` });
      this.game.hud.toast('SHIFT OVER', `${this.played}/4 tunes - play at least 3 for the gig payout`);
    }
    this.endShift(true);
  }

  private endShift(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.hecklerT = 0;
    this.ring.setVisible(false); this.orb.setVisible(false);
    this.removeHeckler();
    if (this.partner) { this.group.remove(this.partner.object); this.partner = null; }
    for (const a of this.audience) this.group.remove(a.object);
    this.audience = [];
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'piano-duet-shift', text: why }); this.game.hud.toast('DUET OVER', why); }
  }

  private removeHeckler() {
    if (this.heckler) { this.group.remove(this.heckler.object); this.heckler = null; }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    this.near = Math.hypot(cam.x - X, cam.z - Z) < NEAR;
    this.group.visible = this.near || this.active;
    if (!this.near && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    const nearSpot = !this.game.dead && !this.game.player.vehicle && (p.x - X) ** 2 + (p.z - Z) ** 2 < 49;

    if (!this.active) {
      this.ring.set(X, 0.06, Z, 2.6 + Math.sin(this.game.time * 3) * 0.2);
      this.ring.setVisible(this.near);
      if (this.near) { this.blip.x = X; this.blip.z = Z; this.blip.color = this.open() ? '#ffd23f' : '#888888'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (nearSpot) (this.game as any).interact?.offer({
        id: 'piano-duet-shift-start', x: X, y: 1, z: Z, r: 7, priority: 4,
        label: this.open() ? `Start a duet shift - 4 tunes, finish pays ${PAY.gig} dollars` : 'Piano duets run 17:00-22:00',
        act: () => this.startShift(),
      });
      this.setHud(this.near ? `STREET PIANO DUEL - 4 tunes, each ${PAY.petty} dollars (encore double), finish ${PAY.gig} dollars${this.open() ? '' : ' - closed, opens 17:00'}${this.wins ? ` - duets won ${this.wins}` : ''}` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the square emptied'); return; }
    if (this.hecklerT > 0) {
      this.hecklerT -= dt;
      if (this.hecklerT <= 0) { this.hecklerWins(); if (!this.active) return; }
    }
    if (this.near) {
      if (this.partner) { try { this.partner.update(dt); } catch { /* not ready */ } }
      for (const a of this.audience) { try { a.update(dt); } catch { /* not ready */ } }
      if (this.heckler) { try { this.heckler.update(dt); } catch { /* not ready */ } }
    }
    const t = this.cur(); if (!t) return;
    const pos = this.stopPos(this.index), tune = TUNES[this.index];
    this.game.frameBlips.push(this.blip);
    this.ring.set(pos.x, 0.06, pos.z, 2.6 + Math.sin(this.game.time * 5) * 0.2);
    this.orb.set(pos.x, 1.3 + Math.sin(this.game.time * 4) * 0.15, pos.z, 0.22);
    const nearStop = !this.game.dead && !this.game.player.vehicle && (p.x - pos.x) ** 2 + (p.z - pos.z) ** 2 < 12.25;
    if (nearStop) {
      if (this.hecklerT > 0) {
        (this.game as any).interact?.offer({
          id: 'piano-duet-shift-heckler', x: pos.x, y: 1, z: pos.z, r: 3.5, priority: 7, hold: 1,
          label: `Play through the heckler - hold to work (${Math.ceil(this.hecklerT)}s or lose ${tune.title})`,
          act: () => this.playThrough(),
        });
      } else if (!t.lost) {
        (this.game as any).interact?.offer({
          id: `piano-duet-shift-tune-${this.index}`, x: pos.x, y: 1, z: pos.z, r: 3.5, priority: 5, hold: 1,
          label: `Play ${tune.title} ${this.index + 1}/4 - hold to work, +${t.encore ? PAY.petty * 2 : PAY.petty} dollars${t.encore ? ' (encore double)' : ''}`,
          act: () => this.playTune(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.hecklerT > 0
      ? `HECKLER! Play through in ${Math.ceil(this.hecklerT)}s or lose ${tune.title} - ${mins}:${String(secs).padStart(2, '0')} left`
      : `DUET ${this.played}/4 - ${tune.title} ${this.index + 1}/4${t.encore ? ' (encore double)' : ''} - ${Math.round(Math.hypot(p.x - pos.x, p.z - pos.z))}m away - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, tune: this.index, played: this.played,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), heckler: this.hecklerT > 0, wins: this.wins, open: this.open(), baseLive: this.baseLive, x: X, z: Z };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false; this.hecklerT = 0;
    this.removeHeckler();
    if (this.partner) { this.group.remove(this.partner.object); this.partner = null; }
    for (const a of this.audience) this.group.remove(a.object);
    this.audience = [];
    try { this.ring.remove(); this.orb.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).pianoDuetShift;
  }
}
