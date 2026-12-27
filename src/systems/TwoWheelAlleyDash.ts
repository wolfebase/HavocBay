/**
 * S1168 - Two-Wheel Alley Dash: balance the car, beat the alley.
 * Drive 5 alley checkpoints in order in your own car, holding two wheels for
 * at least 3 s per alley (1 Hz balance check, Stunts' grounded===2 rule with
 * a speed-and-slip fallback). Each alley pays PAY.petty (double on a
 * two-wheel capture); four wheels for over 3 s resets the alley. A rival
 * ped shoves a bin into the current alley every 25 s - hitting it costs
 * 10 s. Finish all 5 in 4 minutes for PAY.score. Hours 16:00-23:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -164, CZ = 41;
const NEAR = 300;
const DURATION = 240;
const NEED_TWO = 3;
const RESET_AFTER = 3;
const SHOVE_EVERY = 25;
const CAPTURE_R = 6.5;
const BIN_HIT_R = 2.4;
const ALLEYS: readonly { name: string; x: number; z: number }[] = [
  { name: 'WEST GATE', x: -164, z: 41 },
  { name: 'NORTH TURN', x: -164, z: 82 },
  { name: 'EAST ALLEY', x: -120, z: 82 },
  { name: 'SOUTH CUT', x: -120, z: 30 },
  { name: 'HOME STRETCH', x: -164, z: 30 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = flat(new THREE.BoxGeometry(w, h, d)); g.rotateY(ry); g.translate(x, y, z); return tint(g, hex);
}

export class TwoWheelAlleyDash implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private entryRing!: InstHandle;
  private beam!: InstHandle;
  private bin!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#c07dff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private index = 0;
  private timeLeft = 0;
  private wins = 0;
  private twoTime = 0;
  private fourTime = 0;
  private twoNow = false;
  private resetArmed = true;
  private balAcc = 0;
  private shoveT = SHOVE_EVERY;
  private binActive = false;
  private binX = 0; private binZ = 0;
  private warnedShort = false;
  private rival: CharacterModel | null = null;
  private rivalMode: 'none' | 'guard' | 'shove' | 'return' = 'none';
  private rivalT = 0;
  private rivalFrom = { x: 0, z: 0 };
  private rivalTo = { x: 0, z: 0 };
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).twoWheelAlleyDash = this;
    this.group.name = 'two-wheel-alley-dash';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', ALLEYS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3.5, 3.5, 3.5) });
    ALLEYS.forEach((a, i) => { this._m.makeTranslation(a.x, 0.06, a.z); this.rings.setMatrixAt(i, this._m); this.rings.setColorAt(i, this._c.setHex(0x8a8f96)); });
    this.rings.visible = false;
    this.entryRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xc07dff, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.6, sy: 8, sz: 0.6, color: 0xc07dff, owner: this.group, visible: false });
    this.bin = inst.add('box', { x: CX + 4, y: 0.55, z: CZ, sx: 1.1, sy: 1.1, sz: 1.1, color: 0x3a5a2a, owner: this.group, visible: false });
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#e9d8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'Wiped out'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'two-wheel-alley-dash', name: 'ALLEY DASH', glyph: '2', bg: '#3d1a66',
        rows: () => [
          { t: 'Two-Wheel Alley Dash', s: this.active ? `Alley ${this.index + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : `5 alleys, 4 minutes - finish pays ${PAY.score} dollars`, c: '#c07dff' },
          { t: 'Start a dash', s: this.active ? 'Dash live' : `Entry at -164, 41, 16:00-23:00 - each alley ${PAY.petty} dollars`, act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Start gantry and the two long alley walls, plus low barriers between legs.
    parts.push(box(1, 4.2, 1, CX - 10, 2.1, CZ - 3, 0x3a3d42));
    parts.push(box(1, 4.2, 1, CX + 10, 2.1, CZ - 3, 0x3a3d42));
    parts.push(box(21, 0.6, 1.2, CX, 4.2, CZ - 3, 0x6a2f8a));
    parts.push(box(21, 1.1, 0.2, CX, 3.1, CZ - 3.5, 0x120818));
    const onStreet = (v: number) => Math.abs(v - Math.round(v / 82) * 82) < 11; // no barrier across a lane of a crossing street
    for (let z = CZ + 6; z <= CZ + 40; z += 8) {
      if (onStreet(z)) continue;
      parts.push(box(0.5, 1.2, 3.4, CX - 10, 0.6, z, 0x8a5a3a));
      parts.push(box(0.5, 1.2, 3.4, CX + 10, 0.6, z, 0x8a5a3a));
    }
    for (let x = CX + 8; x <= CX + 38; x += 8) {
      if (onStreet(x)) continue;
      parts.push(box(3.4, 1.2, 0.5, x, 0.6, CZ + 41 - 10, 0x355a8a));
      parts.push(box(3.4, 1.2, 0.5, x, 0.6, CZ + 41 + 10, 0x355a8a));
    }
    for (let z = CZ - 6; z >= CZ - 38; z -= 8) {
      parts.push(box(0.5, 1.2, 3.4, CX - 45 + 5, 0.6, z, 0x8a5a3a));
      parts.push(box(0.5, 1.2, 3.4, CX - 45 - 5, 0.6, z, 0x8a5a3a));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.25 }));
    mesh.name = 'two-wheel-alley-dash-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-two-wheel-alley-dash') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-two-wheel-alley-dash', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 16 && h < 23; }
  private sound(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ } }

  /** Stunts has no public two-wheel accessor (checked: Stunts.ts:912 uses
   *  grounded===2 && upright>0.45 && speed>8 inline). Prefer any future
   *  accessor, then that same rule, then a speed-and-slip heuristic. */
  private isTwoWheel(v: any): boolean {
    if (!v || v.destroyed) return false;
    const st = (this.game as any).stunts;
    if (st && typeof st.isTwoWheeled === 'function') { try { return !!st.isTwoWheeled(v); } catch { /* fall through */ } }
    if (typeof v.grounded === 'number' && typeof v.upright === 'number' && typeof v.speed === 'number')
      return v.grounded === 2 && v.upright > 0.45 && Math.abs(v.speed) > 8;
    return Math.abs(v.speed ?? 0) > 10 && Math.abs(v.slip ?? 0) > 0.5 && (v.upright ?? 1) > 0.45;
  }

  private startRun() {
    if (this.disposed || this.active || this.game.dead) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) { this.game.hud.toast('ALLEY DASH', 'Get in a car first'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 10) { this.game.hud.toast('ALLEY DASH', 'Drive to the start ring at -164, 41 first'); return; }
    if (!this.open()) { this.game.hud.toast('ALLEY DASH CLOSED', 'Alleys run 16:00-23:00'); return; }
    this.active = true; this.index = 0; this.timeLeft = DURATION;
    this.twoTime = 0; this.fourTime = 0; this.twoNow = false; this.resetArmed = true;
    this.balAcc = 0; this.shoveT = SHOVE_EVERY; this.binActive = false; this.warnedShort = false;
    this.bin.setVisible(false);
    this.rings.visible = true;
    this.refreshRings(); this.showCurrent(); this.spawnRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'two-wheel-alley-dash', text: 'Hold two wheels through 5 alleys in 4 minutes' });
    this.game.hud.toast('ALLEY DASH START', `5 alleys, 4 minutes - finish pays ${PAY.score} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg');
  }

  private showCurrent() {
    const a = ALLEYS[this.index]; if (!a) return;
    this.blip.x = a.x; this.blip.z = a.z; this.blip.color = '#c07dff'; this.blip.size = 9;
    this.beam.set(a.x, 0, a.z, 1); this.beam.setVisible(true);
  }

  private refreshRings() {
    for (let i = 0; i < ALLEYS.length; i++) {
      let hex = 0x8a8f96;
      if (i < this.index) hex = 0x3cdc5a;
      else if (i === this.index) hex = this.twoNow ? 0x3cdc5a : 0xffd23f;
      this.rings.setColorAt(i, this._c.setHex(hex));
    }
  }

  private spawnRival() {
    if (this.rival) return;
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('gang', false, () => 0.53)); } catch { /* default look */ }
    m.object.position.set(CX + 6, 0, CZ - 6);
    m.object.rotation.y = Math.PI / 2;
    this.group.add(m.object);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.rival = m; this.rivalMode = 'guard';
  }

  private removeRival() {
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    this.rivalMode = 'none';
  }

  private shoveBin() {
    const a = ALLEYS[this.index]; if (!a || !this.rival) return;
    // Drop the bin offset toward the previous alley (or west on the first), on the route line.
    const prev = ALLEYS[Math.max(0, this.index - 1)];
    const dx = a.x - prev.x, dz = a.z - prev.z, len = Math.hypot(dx, dz) || 1;
    this.binX = a.x - (dx / len) * 7; this.binZ = a.z - (dz / len) * 7;
    this.rivalFrom = { x: this.rival.object.position.x, z: this.rival.object.position.z };
    this.rivalTo = { x: this.binX + 1.4, z: this.binZ };
    this.rivalT = 1.4; this.rivalMode = 'shove';
    this.game.hud.toast('RIVAL SHOVE!', 'A bin is going into the alley - dodge it');
    this.sound('/assets/audio/kenney-impact-sounds/impactSoft_001.ogg');
  }

  private updateRival(dt: number) {
    const r = this.rival; if (!r) return;
    const camNear = Math.hypot(this.game.gfx.camera.position.x - r.object.position.x, this.game.gfx.camera.position.z - r.object.position.z) < 120;
    if (this.rivalMode === 'shove' || this.rivalMode === 'return') {
      this.rivalT -= dt;
      const k = Math.min(1, 1 - Math.max(0, this.rivalT) / 1.4);
      r.object.position.x = this.rivalFrom.x + (this.rivalTo.x - this.rivalFrom.x) * k;
      r.object.position.z = this.rivalFrom.z + (this.rivalTo.z - this.rivalFrom.z) * k;
      r.object.rotation.y = Math.atan2(this.rivalTo.x - this.rivalFrom.x, this.rivalTo.z - this.rivalFrom.z);
      if (camNear) { try { r.play('run', 0.08); r.update(dt); } catch { /* not ready */ } }
      if (this.rivalT <= 0) {
        if (this.rivalMode === 'shove') {
          this.bin.set(this.binX, 0.55, this.binZ, 1); this.bin.setVisible(true); this.binActive = true;
          this.rivalFrom = { x: r.object.position.x, z: r.object.position.z };
          this.rivalTo = { x: CX + 6, z: CZ - 6 }; this.rivalT = 1.4; this.rivalMode = 'return';
        } else { this.rivalMode = 'guard'; if (camNear) { try { r.play('idle', 0.1); r.update(dt); } catch { /* not ready */ } } }
      }
      return;
    }
    if (camNear) { try { r.update(dt); } catch { /* not ready */ } }
  }

  private capture() {
    const a = ALLEYS[this.index]; if (!a) return;
    const double = this.twoNow;
    const pay = double ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'two-wheel alley' });
    this.game.hud.toast(`ALLEY ${this.index + 1}/5 - ${a.name}`, `+${pay} dollars${double ? ' - two-wheel double!' : ''}`);
    this.sound(double ? '/assets/audio/kenney-interface-sounds/success_001.ogg' : '/assets/audio/kenney-interface-sounds/select_001.ogg');
    this.index++;
    this.twoTime = 0; this.fourTime = 0; this.resetArmed = true; this.warnedShort = false;
    if (this.index >= ALLEYS.length) { this.finishRun(); return; }
    this.refreshRings(); this.showCurrent();
  }

  private finishRun() {
    this.wins++; this.save();
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'two-wheel alley dash complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'two-wheel-alley-dash', text: `All 5 alleys - +${PAY.score} dollars` });
    this.game.bus.emit('crime', { kind: 'alley-dash', heat: 25, position: this.game.player.position.clone() });
    this.game.hud.toast('DASH COMPLETE!', `All 5 alleys on two wheels - +${PAY.score} dollars - wins ${this.wins}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.endRun(true);
  }

  private endRun(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.beam.setVisible(false); this.rings.visible = false;
    this.bin.setVisible(false); this.binActive = false;
    this.removeRival();
    this.setHud('');
    if (!ok && why) this.game.hud.toast('DASH OVER', why);
  }

  /** 1 Hz balance sample: the only place two-wheel time is banked. */
  private balanceTick() {
    const v = this.game.player.vehicle;
    this.twoNow = this.isTwoWheel(v);
    if (this.twoNow) { this.twoTime++; this.fourTime = 0; this.resetArmed = true; }
    else {
      this.fourTime++;
      if (this.fourTime > RESET_AFTER && this.resetArmed && this.twoTime > 0) {
        this.resetArmed = false; this.twoTime = 0; this.fourTime = 0;
        this.game.hud.toast('BALANCE LOST', 'Four wheels for 3 s - this alley resets');
        this.refreshRings();
      }
    }
    this.refreshRings();
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    const p = this.game.player.position;
    if (!this.active) {
      this.entryRing.set(CX, 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.entryRing.setVisible(camNear && this.open());
      if (!camNear) { this.setHud(''); return; }
      if (this.open()) {
        this.blip.x = CX; this.blip.z = CZ;
        if (Math.hypot(cam.x - CX, cam.z - CZ) < 200) this.game.frameBlips.push(this.blip);
        if (!this.game.dead && this.game.player.vehicle && !this.game.player.vehicle.destroyed
          && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
          (this.game as any).interact?.offer({
            id: 'two-wheel-alley-dash-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, vehicleOk: true,
            label: `Start alley dash - 5 alleys, finish pays ${PAY.score} dollars`,
            act: () => this.startRun(),
          });
        }
        this.setHud(`TWO-WHEEL ALLEY DASH - 5 alleys, each ${PAY.petty} dollars (two-wheel capture double), finish ${PAY.score} dollars - wins ${this.wins} - hold two wheels 3 s per alley`);
      } else {
        this.setHud('TWO-WHEEL ALLEY DASH - closed, alleys run 16:00-23:00');
      }
      return;
    }
    this.entryRing.setVisible(false);
    const v = this.game.player.vehicle;
    if (this.game.dead || !v || v.destroyed) { this.endRun(false, 'Out of the dash'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'two-wheel-alley-dash', text: `Time up on alley ${this.index + 1}/5` });
      this.game.hud.toast('TIME UP', `Out of time on alley ${this.index + 1} of 5`);
      this.endRun(false); return;
    }
    this.game.frameBlips.push(this.blip);
    // 1 Hz balance check.
    this.balAcc += dt;
    if (this.balAcc >= 1) { this.balAcc = 0; this.balanceTick(); }
    // Rival shove cadence.
    this.shoveT -= dt;
    if (this.shoveT <= 0) { this.shoveT = SHOVE_EVERY; if (this.rivalMode === 'guard') this.shoveBin(); }
    if (this.rival) this.updateRival(dt);
    // Bin hit: costs 10 s once, bin clears.
    if (this.binActive && Math.hypot(p.x - this.binX, p.z - this.binZ) < BIN_HIT_R) {
      this.binActive = false; this.bin.setVisible(false);
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('BIN HIT!', '-10 seconds - the rival grins');
      this.sound('/assets/audio/kenney-impact-sounds/impactSoft_001.ogg');
    }
    // Checkpoint capture: in radius and the alley has 3 s of two wheels.
    const a = ALLEYS[this.index];
    if (a && Math.hypot(p.x - a.x, p.z - a.z) < CAPTURE_R) {
      if (this.twoTime >= NEED_TWO) this.capture();
      else if (!this.warnedShort) { this.warnedShort = true; this.game.hud.toast('NOT BALANCED', `Need ${NEED_TWO - this.twoTime} more second(s) on two wheels for this alley`); }
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`${a ? a.name : ''} ${this.index + 1}/5 - ${this.twoNow ? 'ON TWO WHEELS' : 'FOUR WHEELS'} ${this.twoTime}/${NEED_TWO}s - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - a.x, p.z - a.z))}m - finish pays ${PAY.score} dollars`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, index: this.index, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      twoTime: this.twoTime, twoNow: this.twoNow, wins: this.wins, open: this.open(), binActive: this.binActive, rival: this.rivalMode };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeRival();
    try { this.rings.dispose(); this.entryRing.remove(); this.beam.remove(); this.bin.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).twoWheelAlleyDash;
  }
}
