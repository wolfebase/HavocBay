/**
 * S793 - Handling Assist Pro: drift, air and handbrake dialled in.
 * At the driving academy (-100, 118, in the park) a phone app or vehicleOk offer opens a
 * 3-minute calibration: 5 blipped test pads in order (sport, muscle, heavy,
 * bike, air). Hold to work 1 s on a pad to set its class profile in
 * HandlingAssist, each paying PAY.petty; finishing all 5 pays PAY.score.
 * A slip (40% per pad) over-rotates the car: hold to work 1 s to
 * counter-steer or lose that pad. A clean pad (20%) pays double.
 * Never wraps vehicle stepping: it only reads HandlingAssist via
 * game.feature('HandlingAssist')?.debug() and flips its assist flag.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -100, CZ = 118;
const NEAR = 320;
const PADS_N = 5;
const RUN_SECONDS = 180;
const ARRIVE_R = 9;
const SLIP_SECONDS = 12;

interface PadDef { key: string; name: string; x: number; z: number; color: number; floor: number; assist: number; blurb: string; }
interface PadState extends PadDef { slip: boolean; clean: boolean; done: boolean; }

const PAD_DEFS: PadDef[] = [
  { key: 'sport', name: 'SPORT', x: -110, z: 104, color: 0x3cdc5a, floor: 0.5, assist: 0.12, blurb: 'drift & handbrake kick' },
  { key: 'muscle', name: 'MUSCLE', x: -94, z: 104, color: 0xff9f1a, floor: 0.42, assist: 0.08, blurb: 'loose rear, steady line' },
  { key: 'heavy', name: 'HEAVY', x: -110, z: 132, color: 0x36a2ff, floor: 0.36, assist: 0.2, blurb: 'long wheelbase calm' },
  { key: 'bike', name: 'BIKE', x: -94, z: 132, color: 0xc26bff, floor: 0.48, assist: 0.16, blurb: 'lean & counter-steer' },
  { key: 'air', name: 'AIR', x: -102, z: 142, color: 0xffe14d, floor: 0.55, assist: 0.18, blurb: 'pitch, roll & soft landings' },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class HandlingAssistPro implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring!: InstHandle;
  private slipRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffe14d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private coneHandles: InstHandle[] = [];
  private active = false;
  private pads: PadState[] = [];
  private index = 0;
  private stage: 'work' | 'slip' = 'work';
  private timeLeft = 0;
  private slipLeft = 0;
  private slipShown = false;
  private earned = 0;
  private runs = 0;
  private calibrated: Record<string, number> = {};
  private best = 0;
  private lastSlip = 0;
  private assistCorrections = 0;

  constructor(private game: Game) {
    (game as any).handlingAssistPro = this;
    this.group.name = 'handling-assist-pro';
    game.gfx.scene.add(this.group);
    this.load();
    this.runGroup.name = 'handling-assist-pro-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildAcademy();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffe14d, owner: this.group, visible: false });
    this.slipRing = inst.add('ringThin', { x: CX, y: 0.07, z: CZ, scale: 2, color: 0xff4a3a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down mid-calibration'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'handling', name: 'HANDLING', glyph: 'H', bg: '#b8860b',
        rows: () => [
          { t: 'Handling Assist Pro', s: this.active ? `Pad ${this.index + 1}/${PADS_N} - ${Math.ceil(this.timeLeft)}s left` : `5 class pads - finish pays ${PAY.score} dollars`, c: '#ffe14d' },
          { t: 'Calibrate at the academy', s: this.active ? 'Calibration live' : `Pads ${PAY.petty} dollars each, clean double`, act: () => this.startRun() },
          { t: 'Calibrated classes', s: this.calibratedCount() > 0 ? `${this.calibratedCount()}/5 - best ${this.best} earned` : 'None yet - sport, muscle, heavy, bike, air', c: '#9ff5c0' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildAcademy() {
    // At rest: only the HANDLING sign (ring is drawn in update). Pads (discs + cones) are run only.
    props.add(this.group, 'sign', { x: CX, z: CZ - 5, text: 'HANDLING\nPRO', color: 0xffe14d });
    const parts: THREE.BufferGeometry[] = [];
    for (const p of PAD_DEFS) {
      part(parts, new THREE.CylinderGeometry(3, 3, 0.14, 20), p.color, p.x, 0.07, p.z);
      part(parts, new THREE.CylinderGeometry(2.1, 2.1, 0.16, 20), 0x15181c, p.x, 0.09, p.z);
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + 0.4;
        this.coneHandles.push(inst.add(prop('cone'), { x: p.x + Math.cos(a) * 4.2, y: 0, z: p.z + Math.sin(a) * 4.2, owner: this.runGroup }));
      }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-handling-pro') ?? '{}');
      this.best = Number(s.best) || 0; this.runs = Number(s.runs) || 0;
      if (s.calibrated && typeof s.calibrated === 'object') this.calibrated = s.calibrated as Record<string, number>;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-handling-pro', JSON.stringify({ best: this.best, runs: this.runs, calibrated: this.calibrated })); } catch { /* private mode */ }
  }
  private calibratedCount(): number {
    let n = 0; for (const k of Object.keys(this.calibrated)) if (this.calibrated[k] > 0) n++;
    return n;
  }
  private assist(): any { return this.game.feature<any>('HandlingAssist'); }
  private ensureAssistOn() {
    const ha = this.assist();
    if (ha) { try { ha.assist = true; } catch { /* read-only */ } }
  }
  private startRun() {
    if (this.disposed || this.active || this.game.dead) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 14) { this.game.hud.toast('DRIVING ACADEMY', 'Go to the academy sign first'); return; }
    this.ensureAssistOn();
    this.pads = PAD_DEFS.map((d) => ({ ...d, slip: Math.random() < 0.4, clean: false, done: false }));
    for (const s of this.pads) if (!s.slip && Math.random() < 0.2) s.clean = true;
    if (!this.pads.some((s) => s.slip)) this.pads[1].slip = true;
    if (!this.pads.some((s) => s.clean)) { const free = this.pads.find((s) => !s.slip); if (free) free.clean = true; }
    this.index = 0; this.stage = 'work'; this.slipShown = false; this.slipLeft = 0;
    this.timeLeft = RUN_SECONDS; this.earned = 0; this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'handling-assist-pro', text: 'Calibrate 5 class pads - counter-steer every slip' });
    this.game.hud.toast('CALIBRATION', `5 pads in 3 minutes - each ${PAY.petty} dollars, clean double, finish ${PAY.score} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }
  private current(): PadState | null { return this.pads[this.index] ?? null; }

  private payPad(p: PadState, recovered: boolean) {
    if (p.done) return;
    p.done = true;
    this.ensureAssistOn();
    this.calibrated[p.key] = (this.calibrated[p.key] ?? 0) + 1;
    const pay = recovered ? PAY.petty : p.clean ? PAY.petty * 2 : PAY.petty;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: `handling ${p.key} calibration` });
    this.game.hud.toast(`${p.name} CALIBRATED`, recovered ? `Slip counter-steered - +${pay} dollars` : p.clean ? `Clean pad - double, +${pay} dollars` : `Profile floor ${p.floor} assist ${p.assist} - +${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.advance();
  }
  private losePad(p: PadState) {
    p.done = true;
    this.game.hud.toast(`${p.name} PAD LOST`, 'Slip over-rotated too far - no payout for this pad');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.advance();
  }
  private advance() {
    this.index++; this.stage = 'work'; this.slipShown = false;
    if (this.index >= this.pads.length) this.finishRun();
  }
  private finishRun() {
    this.runs++;
    if (this.earned > this.best) this.best = this.earned;
    this.save();
    this.game.bus.emit('cash', { amount: PAY.score, reason: 'handling assist pro calibration complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'handling-assist-pro', text: `All 5 class pads calibrated - +${PAY.score} dollars` });
    this.game.hud.toast('CALIBRATION COMPLETE!', `All 5 classes dialled in - +${PAY.score} dollars bonus`);
    this.endRun(true);
  }
  private endRun(ok = false, why = '') {
    if (!this.active && !ok) { this.setHud(''); return; }
    this.active = false;
    this.ring.setVisible(false); this.slipRing.setVisible(false);
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'handling-assist-pro', text: why });
      this.game.hud.toast('CALIBRATION OVER', why);
    }
    this.pads = []; this.index = 0; this.setHud('');
  }
  busy(): boolean { return this.active; }

  fixedUpdate(_dt: number) {
    const v = this.game.player.vehicle;
    this.lastSlip = v && !v.destroyed ? v.slip : 0;
    const d = this.assist()?.debug?.();
    if (d && typeof d.corrections === 'number') this.assistCorrections = d.corrections;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    this.runGroup.visible = this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }

    if (!this.active) {
      if (camNear) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffe14d'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.ring.set(CX, 0.06, CZ, 2.2 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(0xffe14d); this.ring.setVisible(true);
        this.slipRing.setVisible(false);
      }
      const p = this.game.player.position;
      if (camNear && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 12) {
        (this.game as any).interact?.offer({
          id: 'handling-pro-start', x: CX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: `Calibrate handling - 5 pads in 3 minutes, finish pays ${PAY.score} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(camNear ? `HANDLING ASSIST PRO - 5 class pads, each ${PAY.petty} dollars (clean double), finish ${PAY.score} dollars - calibrated ${this.calibratedCount()}/5` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Out of time - the calibration was not finished'); return; }
    const v = this.game.player.vehicle;
    if (this.game.dead || (v && v.destroyed)) { this.endRun(false, 'Calibration aborted'); return; }
    const p = this.current();
    if (!p) { this.endRun(true); return; }
    if (this.stage === 'slip') {
      this.slipLeft -= dt;
      if (this.slipLeft <= 0) { this.losePad(p); return; }
    }
    const src = v ? v.position : this.game.player.position;
    const dist = Math.hypot(src.x - p.x, src.z - p.z);
    this.blip.x = p.x; this.blip.z = p.z; this.blip.color = this.stage === 'slip' ? '#ff4a3a' : '#ffe14d'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.ring.set(p.x, 0.06, p.z, 3 + Math.sin(this.game.time * 5) * 0.3);
    this.ring.setColor(p.color); this.ring.setVisible(true);
    this.slipRing.set(p.x, 0.07, p.z, 2.2 + Math.sin(this.game.time * 8) * 0.25);
    this.slipRing.setColor(0xff4a3a); this.slipRing.setVisible(this.stage === 'slip');

    if (v && !this.game.dead) {
      if (this.stage === 'work' && p.slip && !p.done && dist < ARRIVE_R) {
        this.stage = 'slip'; this.slipLeft = SLIP_SECONDS; this.slipShown = true;
        this.game.hud.toast(`${p.name} SLIP!`, 'Over-rotation - hold to counter-steer or lose the pad');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
      }
      if (dist < ARRIVE_R) {
        if (this.stage === 'slip') {
          (this.game as any).interact?.offer({
            id: 'handling-pro-slip', x: p.x, y: 1.2, z: p.z, r: ARRIVE_R + 1, priority: 8, hold: 1, vehicleOk: true,
            label: `Counter-steer ${p.name} slip - hold to work - ${Math.ceil(this.slipLeft)}s or lose the pad`,
            act: () => this.payPad(p, true),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'handling-pro-pad', x: p.x, y: 1.2, z: p.z, r: ARRIVE_R + 1, priority: 6, hold: 1, vehicleOk: true,
            label: `Calibrate ${p.name} - hold to work - +${p.clean ? PAY.petty * 2 : PAY.petty} dollars${p.clean ? ' (clean)' : ''} - ${p.blurb}`,
            act: () => this.payPad(p, false),
          });
        }
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.stage === 'slip'
      ? `SLIP ON ${p.name} - COUNTER-STEER - ${Math.ceil(this.slipLeft)}s - ${mins}:${String(secs).padStart(2, '0')} left`
      : `${p.name} PAD ${this.index + 1}/${PADS_N} - ${Math.round(dist)}m - ${mins}:${String(secs).padStart(2, '0')} left - earned ${this.earned} dollars - assist corrections ${this.assistCorrections}`);
  }

  debug() {
    const p = this.current();
    return {
      active: this.active, visible: this.group.visible, pad: p ? p.key : '', padIndex: this.index + 1, pads: PADS_N,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), stage: this.stage, earned: this.earned,
      calibrated: this.calibratedCount(), best: this.best, runs: this.runs, lastSlip: this.lastSlip, x: CX, z: CZ,
    };
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  dispose() {
    this.disposed = true; this.active = false;
    for (const h of this.coneHandles) h.remove(); this.coneHandles.length = 0;
    try { this.ring.remove(); this.slipRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).handlingAssistPro;
  }
}
