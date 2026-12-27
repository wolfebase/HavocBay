/**
 * S680 - Chess Hall Blitz: clock, checkmate, cash.
 * Street blitz row for the Kingfisher Chess and Card Hall (RoomChessHall at
 * 123,-287; the blitz row runs on the west pavement at (-94,-70) to
 * (-96,-37), clear of the x=-82 and z=-82 lanes). Enter for a 3-minute ladder: hold 2 s at each of 4 boards in
 * order, then a 60% roll decides the board - a loss ends the run, pays
 * nothing, and forfeits PAY.petty. Clear all 4 and the house pays
 * PAY.score. The grandmaster ped blocks the last board for 10 s; pay
 * PAY.petty to buy the 10 s back. One ring batch, one ped, idle when no
 * ladder is live. hallOpen() reads game.chessHall?.debug() with ?. only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const ENTRY_X = -94, ENTRY_Z = -70; // 12 m west of x=-82, 12 m north of z=-82: pavement only
const NEAR = 300;
const DURATION = 180;
const WORK_HOLD = 2;
const WIN_CHANCE = 0.6;
const GM_BLOCK = 10;
const BOARDS: readonly { name: string; wood: number; felt: number; z: number }[] = [
  { name: 'APPROLE', wood: 0x7a5a38, felt: 0x2f6a44, z: -64 },
  { name: 'KNIGHT', wood: 0x8a6a42, felt: 0x2a5a6a, z: -55 },
  { name: 'BISHOP', wood: 0x6a4a2e, felt: 0x5a3a6a, z: -46 },
  { name: 'GRANDMASTER', wood: 0x4a2f1a, felt: 0x8a1f2e, z: -37 },
];
const BOARD_X = ENTRY_X - 2; // 14 m west of the x=-82 lane; player works from the east (pavement)
const FRONT_DX = 1.7;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, hex);
}

export class ChessHallBlitz implements System {
  static anchor = { x: ENTRY_X, z: ENTRY_Z, r: 60 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private entryRing!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: ENTRY_X, z: ENTRY_Z, color: '#f4d47a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private index = 0;
  private timeLeft = 0;
  private wins = 0;
  private gm: CharacterModel | null = null;
  private gmState: 'none' | 'blocking' | 'leaving' = 'none';
  private gmTimer = 0;
  private gmFrom = { x: 0, z: 0 };
  private gmTo = { x: 0, z: 0 };
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).chessHallBlitz = this;
    this.group.name = 'chess-hall-blitz';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', BOARDS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2, 2, 2) });
    BOARDS.forEach((b, i) => {
      this._m.makeTranslation(BOARD_X + FRONT_DX, 0.06, b.z);
      this.rings.setMatrixAt(i, this._m);
      this.rings.setColorAt(i, this._c.setHex(0x8a8f96));
    });
    this.rings.visible = false;
    this.entryRing = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 2.6, color: 0xf4d47a, owner: this.group });
    this.beam = inst.add('beam', { x: ENTRY_X, y: 0, z: ENTRY_Z, sx: 0.5, sy: 7, sz: 0.5, color: 0xf4d47a, owner: this.group, visible: false });
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'Wiped out'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'chess-hall-blitz', name: 'CHESS BLITZ', glyph: 'K', bg: '#3a2f14',
        rows: () => [
          { t: 'Chess Hall Blitz', s: this.active ? `Board ${this.index + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `4 boards, 3 minutes - finish pays ${PAY.score} dollars`, c: '#f4d47a' },
          { t: 'Enter blitz ladder', s: this.active ? 'Ladder live' : `Entry at ${ENTRY_X}, ${ENTRY_Z} - lose and forfeit ${PAY.petty} dollars`, act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(4, 0.12, 40, -95, 0.06, -53.5, 0x241d12));
    parts.push(box(4.4, 0.14, 4.4, ENTRY_X, 0.07, ENTRY_Z, 0x2e2410));
    parts.push(box(1.4, 3.4, 0.14, -97.2, 1.7, -68, 0x3a3d42));
    parts.push(box(1.4, 3.4, 0.14, -92.8, 1.7, -68, 0x3a3d42));
    parts.push(box(5.6, 0.16, 1.2, -95, 3.5, -68, 0xf4d47a));
    parts.push(box(5.6, 1.1, 0.14, -95, 2.2, -68.14, 0x1a1408));
    for (const b of BOARDS) {
      parts.push(box(1.5, 0.09, 1.05, BOARD_X, 0.78, b.z, b.wood));
      for (const dx of [-0.65, 0.65]) for (const dz of [-0.4, 0.4]) parts.push(box(0.09, 0.78, 0.09, BOARD_X + dx, 0.39, b.z + dz, 0x543e24));
      for (let r = 0; r < 2; r++) for (let c = 0; c < 4; c++)
        parts.push(box(0.22, 0.03, 0.22, BOARD_X - 0.45 + c * 0.3, 0.84, b.z - 0.22 + r * 0.44, (r + c) % 2 ? 0xe8dcc0 : 0x2a2018));
      for (let c = 0; c < 4; c++) {
        parts.push(box(0.12, 0.16, 0.12, BOARD_X - 0.45 + c * 0.3, 0.94, b.z - 0.22, 0xf2ead8));
        parts.push(box(0.12, 0.16, 0.12, BOARD_X - 0.45 + c * 0.3, 0.94, b.z + 0.22, 0x2a2018));
      }
      parts.push(box(0.16, 0.7, 1.35, BOARD_X + 0.85, 1.35, b.z, b.felt));
      parts.push(box(0.18, 0.24, 1.45, BOARD_X + 0.85, 1.85, b.z, 0xf4d47a));
    }
    for (const z of [-68, -60, -52, -44, -36]) {
      parts.push(box(0.14, 0.8, 1.4, -96.6, 0.4, z, 0x2a2110));
      parts.push(box(0.14, 0.8, 1.4, -93.4, 0.4, z, 0x2a2110));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.2 }));
    mesh.name = 'chess-hall-blitz-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-chess-hall-blitz') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-chess-hall-blitz', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  private hallOpen(): boolean {
    try { const d = (this.game as any).chessHall?.debug?.(); return typeof d?.active === 'boolean' ? d.active : true; } catch { return true; }
  }
  private hallPos(): { x: number; z: number } | null {
    try { const d = (this.game as any).chessHall?.debug?.(); return typeof d?.x === 'number' && typeof d?.z === 'number' ? { x: d.x, z: d.z } : null; } catch { return null; }
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ }
  }

  private startRun() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - ENTRY_X, p.z - ENTRY_Z) > 6) { this.game.hud.toast('CHESS BLITZ', 'Go to the entry ring first'); return; }
    this.active = true; this.index = 0; this.timeLeft = DURATION;
    this.gmState = 'none'; this.gmTimer = 0;
    this.rings.visible = true;
    this.refreshRings();
    this.showCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'chess-hall-blitz', text: 'Climb 4 blitz boards in 3 minutes' });
    const hall = this.hallPos();
    this.game.hud.toast('BLITZ LADDER', this.hallOpen()
      ? `Hall open${hall ? ` at ${hall.x}, ${hall.z}` : ''} - 4 boards, 3 minutes - finish pays ${PAY.score} dollars`
      : `Hall closed - street blitz row runs anyway - finish pays ${PAY.score} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg');
  }

  private showCurrent() {
    const b = BOARDS[this.index];
    if (!b) return;
    this.blip.x = BOARD_X + FRONT_DX; this.blip.z = b.z; this.blip.color = '#f4d47a'; this.blip.size = 9;
    this.beam.set(this.blip.x, 0, this.blip.z, 1); this.beam.setVisible(true);
    if (this.index === BOARDS.length - 1 && this.gmState === 'none') this.spawnGrandmaster();
  }

  private refreshRings() {
    for (let i = 0; i < BOARDS.length; i++) {
      let hex = 0x8a8f96;
      if (i < this.index) hex = 0x3cdc5a;
      else if (i === this.index) hex = this.gmState === 'blocking' ? 0xff4444 : 0xffd23f;
      this.rings.setColorAt(i, this._c.setHex(hex));
    }
  }

  private spawnGrandmaster() {
    if (this.gm) return;
    const b = BOARDS[BOARDS.length - 1];
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('business', false, () => 0.53)); } catch { /* default look */ }
    m.object.position.set(BOARD_X + FRONT_DX, 0, b.z);
    m.object.rotation.y = -Math.PI / 2;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.gm = m;
    this.gmState = 'blocking'; this.gmTimer = GM_BLOCK;
    this.refreshRings();
  }

  private playBoard() {
    if (!this.active || this.index >= BOARDS.length) return;
    const b = BOARDS[this.index];
    if (Math.random() < WIN_CHANCE) {
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
      this.index++;
      if (this.index >= BOARDS.length) { this.finishRun(); return; }
      this.game.hud.toast(`BOARD ${this.index}/4 WON`, `${b.name} - checkmate! Next board up`);
      this.refreshRings();
      this.showCurrent();
      return;
    }
    this.game.shake += 0.01;
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    const charged = this.game.player.cash >= PAY.petty;
    if (charged) this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'chess hall blitz entry forfeit' });
    this.game.bus.emit('mission', { kind: 'fail', id: 'chess-hall-blitz', text: `Checkmated on ${b.name}` });
    this.game.hud.toast('CHECKMATED', charged
      ? `${b.name} beats you - no payout, entry forfeited: -${PAY.petty} dollars`
      : `${b.name} beats you - no payout and no entry fee to forfeit`);
    this.endRun(false);
  }

  private buyTime() {
    if (this.gmState !== 'blocking') return;
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to buy time`); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'chess hall blitz buy time' });
    this.timeLeft = Math.min(DURATION, this.timeLeft + GM_BLOCK);
    this.game.hud.toast('TIME BOUGHT', `-${PAY.petty} dollars - +${GM_BLOCK}s on the clock, grandmaster steps aside`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.leaveGrandmaster();
  }

  private leaveGrandmaster() {
    if (this.gmState !== 'blocking') return;
    this.gmState = 'leaving'; this.gmTimer = 1.5;
    if (this.gm) {
      this.gmFrom = { x: this.gm.object.position.x, z: this.gm.object.position.z };
      this.gmTo = { x: BOARD_X + 3.4, z: this.gm.object.position.z }; // stays 10.6 m off the x=-82 lane
    }
    this.refreshRings();
  }

  private finishRun() {
    this.wins++; this.save();
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'chess hall blitz complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'chess-hall-blitz', text: `All 4 boards - +${PAY.score} dollars` });
    this.game.hud.toast('BLITZ WON!', `Grandmaster beaten - +${PAY.score} dollars - wins ${this.wins}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.endRun(true);
  }

  private endRun(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.beam.setVisible(false);
    this.rings.visible = false;
    this.removeGrandmaster();
    this.setHud('');
    if (!_ok && why) this.game.hud.toast('BLITZ OVER', why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'chess-hall-blitz', text: `Time up on board ${this.index + 1}/4` });
    this.game.hud.toast('CLOCK OUT', `Out of time on board ${this.index + 1} of 4`);
    this.endRun(false);
  }

  private removeGrandmaster() {
    if (this.gm) { this.group.remove(this.gm.object); this.gm = null; }
    this.gmState = 'none'; this.gmTimer = 0;
  }

  private updateGrandmaster(dt: number) {
    const m = this.gm; if (!m) return;
    if (this.gmState === 'blocking') {
      this.gmTimer -= dt;
      if (this.gmTimer <= 0) { this.game.hud.toast('GRANDMASTER TIRED', 'He steps aside - the last board is yours'); this.leaveGrandmaster(); }
      if (Math.hypot(this.game.gfx.camera.position.x - m.object.position.x, this.game.gfx.camera.position.z - m.object.position.z) < 120) {
        try { m.update(dt); } catch { /* not ready */ }
      }
      return;
    }
    if (this.gmState === 'leaving') {
      this.gmTimer -= dt;
      const k = 1 - Math.max(0, this.gmTimer) / 1.5;
      m.object.position.x = this.gmFrom.x + (this.gmTo.x - this.gmFrom.x) * k;
      m.object.position.z = this.gmFrom.z + (this.gmTo.z - this.gmFrom.z) * k;
      m.object.rotation.y = Math.atan2(this.gmTo.x - this.gmFrom.x, this.gmTo.z - this.gmFrom.z);
      if (Math.hypot(this.game.gfx.camera.position.x - m.object.position.x, this.game.gfx.camera.position.z - m.object.position.z) < 120) {
        try { m.play('walk', 0.1); m.update(dt); } catch { /* not ready */ }
      }
      if (this.gmTimer <= 0) { this.removeGrandmaster(); this.refreshRings(); }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - ENTRY_X, cam.z - ENTRY_Z) < NEAR;
    this.group.visible = camNear || this.active;
    const p = this.game.player.position;
    if (!this.active) {
      this.entryRing.set(ENTRY_X, 0.06, ENTRY_Z, 2.6 + Math.sin(this.game.time * 3) * 0.3);
      this.entryRing.setVisible(camNear);
      if (!camNear) { this.setHud(''); return; }
      this.blip.x = ENTRY_X; this.blip.z = ENTRY_Z;
      if (Math.hypot(cam.x - ENTRY_X, cam.z - ENTRY_Z) < 200) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - ENTRY_X) ** 2 + (p.z - ENTRY_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'chess-hall-blitz-entry', x: ENTRY_X, y: 1, z: ENTRY_Z, r: 4.5, priority: 4,
          label: `Enter chess blitz - 4 boards, 3 minutes, finish pays ${PAY.score} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(this.hallOpen()
        ? `CHESS HALL BLITZ - 4 boards, hold 2 s each, win pays ${PAY.score} dollars, lose forfeits ${PAY.petty} - wins ${this.wins}`
        : `CHESS HALL BLITZ (hall closed) - street row, finish pays ${PAY.score} dollars - wins ${this.wins}`);
      return;
    }
    this.entryRing.setVisible(false);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    this.game.frameBlips.push(this.blip);
    const b = BOARDS[this.index];
    if (b && !this.game.dead && !this.game.player.vehicle
      && (p.x - (BOARD_X + FRONT_DX)) ** 2 + (p.z - b.z) ** 2 < 12.25) {
      if (this.gmState === 'blocking') {
        (this.game as any).interact?.offer({
          id: 'chess-hall-blitz-gm', x: BOARD_X + FRONT_DX, y: 1, z: b.z, r: 3.5, priority: 6,
          label: `Buy time - ${PAY.petty} dollars to clear the grandmaster (${Math.ceil(this.gmTimer)}s left)`,
          act: () => this.buyTime(),
        });
      } else if (this.gmState === 'none') {
        (this.game as any).interact?.offer({
          id: `chess-hall-blitz-board-${this.index}`, x: BOARD_X + FRONT_DX, y: 1, z: b.z, r: 3.5, priority: 5, hold: WORK_HOLD,
          label: `Play ${b.name} ${this.index + 1}/4 - hold to play (60% win)`,
          act: () => this.playBoard(),
        });
      }
    }
    if (this.gm) this.updateGrandmaster(dt);
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(this.gmState === 'blocking'
      ? `GRANDMASTER ${Math.ceil(this.gmTimer)}s - buy time ${PAY.petty} dollars or wait - ${mins}:${String(secs).padStart(2, '0')} left`
      : `${b ? b.name : ''} ${this.index + 1}/4 - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z))}m - finish pays ${PAY.score} dollars`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, index: this.index, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      grandmaster: this.gmState, wins: this.wins, hallOpen: this.hallOpen(), hall: this.hallPos(), x: ENTRY_X, z: ENTRY_Z };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeGrandmaster();
    try { this.rings.dispose(); this.entryRing.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).chessHallBlitz;
  }
}
