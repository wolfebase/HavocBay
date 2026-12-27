/**
 * S667 — Arcade Tournament: one more round, please.
 * Street tournament outside Pixel & Pixels (RoomArcade at 123,-123; the
 * tournament row sits on the pavement at x=13, 13 m off street x=0, from
 * the (13,-314) entry to (13,-282)). Idle first impression: four dark
 * cabinets, one lamp and a cream sign - no purple strip or pink frame.
 * Rings, beam and barriers are run-only. Enter at the sign for a
 * 4-minute run: work 4 cabinets
 * in order, hold 2 s each, each pays PAY.petty. A rival player ped sits the
 * last cabinet and blocks it for 10 s unless you pay PAY.petty to move him
 * on. Clear all 4 and the house pays PAY.score. One ring batch, one ped,
 * idle when no tournament is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { TapBar } from '../ui/TapBar';

const ENTRY_X = 13, ENTRY_Z = -314;
const NEAR = 300;
const DURATION = 240;
const WORK_HOLD = 2;
const BAR_SPEEDS = [1, 1.15, 1.3, 1.45] as const;
const RIVAL_BLOCK = 10;
const CABINETS: readonly { name: string; color: number; screen: number; z: number }[] = [
  { name: 'RACER', color: 0x243028, screen: 0x5a8a5f, z: -306 },
  { name: 'SHOOTER', color: 0x33232a, screen: 0x9a6a52, z: -298 },
  { name: 'PUZZLE', color: 0x232c38, screen: 0x5f7a9a, z: -290 },
  { name: 'RHYTHM', color: 0x2c2636, screen: 0x8a6a86, z: -282 },
];
const CAB_X = ENTRY_X + 2.2; // cabinets face west, player works from the street
const FRONT_DX = -1.7;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function plane(w: number, h: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.PlaneGeometry(w, h), x, y, z, 0, ry, 0, hex);
}

export class ArcadeTournament implements System {
  static anchor = { x: ENTRY_X, z: ENTRY_Z, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private rings!: InstBatch;
  private entryRing!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: ENTRY_X, z: ENTRY_Z, color: '#ff8ad8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private index = 0;
  private timeLeft = 0;
  private wins = 0;
  private rival: CharacterModel | null = null;
  private rivalState: 'none' | 'blocking' | 'leaving' = 'none';
  private rivalTimer = 0;
  private rivalFrom = { x: 0, z: 0 };
  private rivalTo = { x: 0, z: 0 };
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();
  private bar!: TapBar;
  private barActive = false;

  constructor(private game: Game) {
    this.bar = new TapBar(game);
    (game as any).arcadeTournament = this;
    this.group.name = 'arcade-tournament';
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'arcade-tournament-run-only';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    props.add(this.group, 'sign', { x: ENTRY_X, z: ENTRY_Z, rotY: -Math.PI / 2, text: 'ARCADE\nTOURNEY', color: 0x8a7a5a });
    props.add(this.group, 'lamp', { x: ENTRY_X - 2, z: ENTRY_Z });
    this.build();
    this.rings = inst.batch('ring', CABINETS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2, 2, 2) });
    CABINETS.forEach((cab, i) => {
      this._m.makeTranslation(CAB_X + FRONT_DX, 0.06, cab.z);
      this.rings.setMatrixAt(i, this._m);
      this.rings.setColorAt(i, this._c.setHex(0x8a8f96));
    });
    this.rings.visible = false;
    this.entryRing = inst.add('ring', { x: ENTRY_X, y: 0.06, z: ENTRY_Z, scale: 2.6, color: 0xff8ad8, owner: this.group });
    this.beam = inst.add('beam', { x: ENTRY_X, y: 0, z: ENTRY_Z, sx: 0.5, sy: 7, sz: 0.5, color: 0xff8ad8, owner: this.group, visible: false });
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'Wiped out'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'arcade-tournament', name: 'ARCADE TOURNEY', glyph: 'A', bg: '#5a1040',
        rows: () => [
          { t: 'Arcade Tournament', s: this.active ? `Cabinet ${this.index + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `4 cabinets, 4 minutes - finish pays ${PAY.score} dollars`, c: '#ff8ad8' },
          { t: 'Enter tournament', s: this.active ? 'Tournament live' : `Entry at 13, -314 - each cabinet pays ${PAY.petty} dollars`, act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // Always visible: four dark cabinets facing west. The purple strip and
    // pink entry frame are deleted; side barriers are run-only.
    const parts: THREE.BufferGeometry[] = [];
    for (const cab of CABINETS) {
      parts.push(box(0.8, 1.9, 1.25, CAB_X, 0.95, cab.z, cab.color));
      parts.push(box(0.14, 0.8, 0.95, CAB_X - 0.45, 1.35, cab.z, cab.screen));
      parts.push(box(0.16, 0.24, 1.35, CAB_X - 0.1, 2.12, cab.z, cab.screen));
      parts.push(box(0.9, 0.5, 1.35, CAB_X + 0.05, 0.25, cab.z, 0x14161c));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }));
      mesh.name = 'arcade-tournament-cabinets'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const barriers: THREE.BufferGeometry[] = [];
    for (const z of [-310, -304, -296, -287, -278]) {
      barriers.push(box(0.14, 0.8, 1.4, ENTRY_X - 1.5, 0.4, z, 0x3a3d42));
      barriers.push(box(0.14, 0.8, 1.4, ENTRY_X + 3.5, 0.4, z, 0x3a3d42));
    }
    const bGeo = mergeGeometries(barriers, false);
    barriers.forEach((g) => g.dispose());
    if (bGeo) {
      const mesh = new THREE.Mesh(bGeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }));
      mesh.name = 'arcade-tournament-barriers'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-arcade-tournament') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-arcade-tournament', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  private arcadeOpen(): boolean {
    try { const d = (this.game as any).arcade?.debug?.(); return typeof d?.active === 'boolean' ? d.active : true; } catch { return true; }
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ }
  }

  private startRun() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - ENTRY_X, p.z - ENTRY_Z) > 6) { this.game.hud.toast('ARCADE TOURNAMENT', 'Go to the entry ring first'); return; }
    this.active = true; this.index = 0; this.timeLeft = DURATION;
    this.rivalState = 'none'; this.rivalTimer = 0;
    this.runGroup.visible = true;
    this.rings.visible = true;
    this.refreshRings();
    this.showCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'arcade-tournament', text: 'Clear 4 cabinets in 4 minutes' });
    this.game.hud.toast('TOURNAMENT START', this.arcadeOpen() ? `4 cabinets, 4 minutes - finish pays ${PAY.score} dollars` : 'Arcade closed - street tournament runs anyway');
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg');
  }

  private showCurrent() {
    const cab = CABINETS[this.index];
    if (!cab) return;
    this.blip.x = CAB_X + FRONT_DX; this.blip.z = cab.z; this.blip.color = '#ff8ad8'; this.blip.size = 9;
    this.beam.set(this.blip.x, 0, this.blip.z, 1); this.beam.setVisible(true);
    if (this.index === CABINETS.length - 1 && this.rivalState === 'none') this.spawnRival();
  }

  private refreshRings() {
    for (let i = 0; i < CABINETS.length; i++) {
      let hex = 0x8a8f96;
      if (i < this.index) hex = 0x3cdc5a;
      else if (i === this.index) hex = this.rivalState === 'blocking' ? 0xff4444 : 0xffd23f;
      this.rings.setColorAt(i, this._c.setHex(hex));
    }
  }

  private spawnRival() {
    if (this.rival) return;
    const cab = CABINETS[CABINETS.length - 1];
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('gang', false, () => 0.37)); } catch { /* default look */ }
    m.object.position.set(CAB_X + FRONT_DX, 0, cab.z);
    m.object.rotation.y = -Math.PI / 2;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.rival = m;
    this.rivalState = 'blocking'; this.rivalTimer = RIVAL_BLOCK;
    this.refreshRings();
  }

  private clearCabinet() {
    if (!this.active || this.index >= CABINETS.length) return;
    const cab = CABINETS[this.index];
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'arcade tournament cabinet' });
    this.game.hud.toast(`CABINET ${this.index + 1}/4`, `${cab.name} cleared - +${PAY.petty} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.index++;
    if (this.index >= CABINETS.length) { this.finishRun(); return; }
    this.refreshRings();
    this.showCurrent();
  }

  private startBar() {
    if (!this.active || this.barActive || this.index >= CABINETS.length) return;
    const cab = CABINETS[this.index];
    this.barActive = true;
    this.bar.start({
      hits: 3, misses: 3, label: cab.name, x: CAB_X + FRONT_DX, y: 1, z: cab.z,
      speed: BAR_SPEEDS[this.index] ?? 1,
      done: (ok) => {
        this.barActive = false;
        if (ok) this.clearCabinet();
        else {
          this.timeLeft -= 10;
          this.game.hud.toast(`CABINET ${this.index + 1}/4 MISSED`, `${cab.name} not cleared - 10s off, try again`);
        }
      },
    });
  }

  private moveRival() {
    if (this.rivalState !== 'blocking') return;
    this.rivalState = 'leaving'; this.rivalTimer = 1.5;
    if (this.rival) {
      this.rivalFrom = { x: this.rival.object.position.x, z: this.rival.object.position.z };
      this.rivalTo = { x: CAB_X + 4.5, z: this.rival.object.position.z };
    }
    this.refreshRings();
  }

  private bribeRival() {
    if (this.rivalState !== 'blocking') return;
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to move the rival on`); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'arcade rival bribe' });
    this.game.hud.toast('RIVAL MOVED ON', `-${PAY.petty} dollars - the last cabinet is yours`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.moveRival();
  }

  private finishRun() {
    this.wins++; this.save();
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'arcade tournament complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'arcade-tournament', text: `All 4 cabinets cleared - +${PAY.score} dollars` });
    this.game.hud.toast('TOURNAMENT WON!', `All 4 cabinets - +${PAY.score} dollars - wins ${this.wins}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.endRun(true);
  }

  stop() {
    this.bar.stop();
    this.barActive = false;
    if (this.active) this.endRun(false);
  }

  private endRun(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.bar.stop();
    this.barActive = false;
    this.runGroup.visible = false;
    this.beam.setVisible(false);
    this.rings.visible = false;
    this.removeRival();
    this.setHud('');
    if (!_ok && why) this.game.hud.toast('TOURNAMENT OVER', why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'arcade-tournament', text: `Time up on cabinet ${this.index + 1}/4` });
    this.game.hud.toast('TIME UP', `Out of time on cabinet ${this.index + 1} of 4`);
    this.endRun(false);
  }

  private removeRival() {
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    this.rivalState = 'none'; this.rivalTimer = 0;
  }

  private updateRival(dt: number) {
    const r = this.rival; if (!r) return;
    if (this.rivalState === 'blocking') {
      this.rivalTimer -= dt;
      if (this.rivalTimer <= 0) { this.game.hud.toast('RIVAL TIRED', 'He gives up his seat - the cabinet is free'); this.moveRival(); }
      if (Math.hypot(this.game.gfx.camera.position.x - r.object.position.x, this.game.gfx.camera.position.z - r.object.position.z) < 120) {
        try { r.update(dt); } catch { /* not ready */ }
      }
      return;
    }
    if (this.rivalState === 'leaving') {
      this.rivalTimer -= dt;
      const k = 1 - Math.max(0, this.rivalTimer) / 1.5;
      r.object.position.x = this.rivalFrom.x + (this.rivalTo.x - this.rivalFrom.x) * k;
      r.object.position.z = this.rivalFrom.z + (this.rivalTo.z - this.rivalFrom.z) * k;
      r.object.rotation.y = Math.atan2(this.rivalTo.x - this.rivalFrom.x, this.rivalTo.z - this.rivalFrom.z);
      if (Math.hypot(this.game.gfx.camera.position.x - r.object.position.x, this.game.gfx.camera.position.z - r.object.position.z) < 120) {
        try { r.play('walk', 0.1); r.update(dt); } catch { /* not ready */ }
      }
      if (this.rivalTimer <= 0) { this.removeRival(); this.refreshRings(); }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - ENTRY_X, cam.z - ENTRY_Z) < NEAR;
    this.group.visible = camNear || this.active;
    const p = this.game.player.position;
    if (!this.active) {
      this.entryRing.setVisible(false); // run-only: sign + lamp mark the entry when idle
      if (!camNear) { this.setHud(''); return; }
      this.blip.x = ENTRY_X; this.blip.z = ENTRY_Z;
      if (Math.hypot(cam.x - ENTRY_X, cam.z - ENTRY_Z) < 200) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - ENTRY_X) ** 2 + (p.z - ENTRY_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'arcade-tournament-entry', x: ENTRY_X, y: 1, z: ENTRY_Z, r: 4.5, priority: 4,
          label: `Enter arcade tournament - 4 cabinets, finish pays ${PAY.score} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(this.arcadeOpen() ? `ARCADE TOURNAMENT - 4 cabinets, each ${PAY.petty} dollars, finish ${PAY.score} dollars - wins ${this.wins}` : `ARCADE TOURNAMENT (arcade closed) - finish pays ${PAY.score} dollars`);
      return;
    }
    this.entryRing.setVisible(false);
    if (this.barActive) {
      if (Math.hypot(p.x - (CAB_X + FRONT_DX), p.z - CABINETS[this.index].z) > 4) {
        this.bar.stop();
        this.barActive = false;
      } else if (!this.bar.tick(dt)) this.barActive = false;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    this.game.frameBlips.push(this.blip);
    const cab = CABINETS[this.index];
    if (cab && !this.game.dead && !this.game.player.vehicle
      && (p.x - (CAB_X + FRONT_DX)) ** 2 + (p.z - cab.z) ** 2 < 12.25) {
      if (this.rivalState === 'blocking') {
        (this.game as any).interact?.offer({
          id: 'arcade-tournament-rival', x: CAB_X + FRONT_DX, y: 1, z: cab.z, r: 3.5, priority: 6,
          label: `Bribe rival - ${PAY.petty} dollars to move on (${Math.ceil(this.rivalTimer)}s left)`,
          act: () => this.bribeRival(),
        });
      } else if (this.rivalState === 'none' && !this.barActive) {
        (this.game as any).interact?.offer({
          id: `arcade-tournament-cab-${this.index}`, x: CAB_X + FRONT_DX, y: 1, z: cab.z, r: 3.5, priority: 5, hold: WORK_HOLD,
          label: `Work ${cab.name} ${this.index + 1}/4 - hold to start timing, +${PAY.petty} dollars`,
          act: () => this.startBar(),
        });
      }
    }
    if (this.rival) this.updateRival(dt);
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(this.rivalState === 'blocking'
      ? `RHYTHM 4/4 - RIVAL BLOCKING ${Math.ceil(this.rivalTimer)}s - bribe ${PAY.petty} dollars or wait - ${mins}:${String(secs).padStart(2, '0')} left`
      : `${cab ? cab.name : ''} ${this.index + 1}/4 - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z))}m - finish pays ${PAY.score} dollars`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, index: this.index, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      rival: this.rivalState, wins: this.wins, arcadeOpen: this.arcadeOpen() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.bar.dispose();
    this.removeRival();
    try { this.rings.dispose(); this.entryRing.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).arcadeTournament;
  }
}
