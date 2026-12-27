/**
 * S830 - Nitro Burnout School: smoke, score, stay out of the ditch.
 * In the midtown park at (-108, 138; hours 10:00-18:00) a vehicleOk offer
 * starts a 3-minute school: 5 blipped burnout pads in order. Hold to work
 * 1 s on a pad to smoke it (+PAY.petty). A slide (40% per pad) over-rotates
 * the car: hold to work 1 s to straighten it or lose that pad. A clean
 * burnout (20%) pays double. Smoke all 5 and the school pays PAY.score.
 * Extends Nitro only by reading game.nitroActive / feature('Nitro')?.debug()
 * and the DrivingAcademy via feature('DrivingAcademy')?.busy() - it never
 * wraps vehicle stepping. One vehicle, one blip, no per-frame allocation.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -108, CZ = 138;
const NEAR = 320;
const PADS_N = 5;
const RUN_SECONDS = 180;
const ARRIVE_R = 9;
const SLIDE_SECONDS = 12;
const STORE_KEY = 'havocbay-nitro-burnout-school';

interface PadDef { key: string; name: string; x: number; z: number; color: number; blurb: string; }
interface PadState extends PadDef { slide: boolean; clean: boolean; done: boolean; smoked: boolean; }

const PAD_DEFS: PadDef[] = [
  { key: 'rookie', name: 'ROOKIE', x: -92, z: 119, color: 0xffd23f, blurb: 'warm the tyres' },
  { key: 'ember', name: 'EMBER', x: -112, z: 144, color: 0xff7a1a, blurb: 'rear only, keep it straight' },
  { key: 'cinder', name: 'CINDER', x: -92, z: 143, color: 0xff4a3a, blurb: 'big smoke, no spin' },
  { key: 'ditch', name: 'DITCH', x: -100, z: 150, color: 0xc26bff, blurb: 'the over-rotation trap' },
  { key: 'showoff', name: 'SHOWOFF', x: -102, z: 119, color: 0x3cdc5a, blurb: 'finish clean for double' },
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

export class NitroBurnoutSchool implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring!: InstHandle;
  private slideRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff7a1a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private coneHandles: InstHandle[] = [];
  private active = false;
  private pads: PadState[] = [];
  private index = 0;
  private stage: 'work' | 'slide' = 'work';
  private timeLeft = 0;
  private slideLeft = 0;
  private earned = 0;
  private runs = 0;
  private best = 0;
  private fxAcc = 0;
  private nitroBoosted = false;
  private readonly _fwd = new THREE.Vector3();
  private readonly _rear = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).nitroBurnoutSchool = this;
    this.group.name = 'nitro-burnout-school';
    game.gfx.scene.add(this.group);
    this.load();
    this.runGroup.name = 'nitro-burnout-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildSchool();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xff7a1a, owner: this.group, visible: false });
    this.slideRing = inst.add('ringThin', { x: CX, y: 0.07, z: CZ, scale: 2, color: 0xff4a3a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down mid-school'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'burnout', name: 'BURNOUT', glyph: 'B', bg: '#b35c00',
        rows: () => [
          { t: 'Nitro Burnout School', s: this.active ? `Pad ${this.index + 1}/${PADS_N} - ${Math.ceil(this.timeLeft)}s left` : `5 smoke pads 10:00-18:00, finish pays ${PAY.score} dollars`, c: '#ff9f4d' },
          { t: 'Smoke at the academy', s: this.active ? 'School live - hold on each pad' : `Each pad ${PAY.petty} dollars, clean double`, act: () => this.startRun() },
          { t: 'Best school', s: this.best > 0 ? `Best ${this.best} earned - ${this.runs} run${this.runs === 1 ? '' : 's'}` : 'No runs yet', c: '#9ff5c0' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildSchool() {
    // At rest: only the NITRO sign (ring is drawn in update). Pads and cones are run only.
    props.add(this.group, 'sign', { x: CX, z: CZ - 5.2, text: 'NITRO', color: 0xff7a1a });
    const parts: THREE.BufferGeometry[] = [];
    for (const p of PAD_DEFS) {
      part(parts, new THREE.CylinderGeometry(3.2, 3.2, 0.14, 20), p.color, p.x, 0.07, p.z);
      part(parts, new THREE.CylinderGeometry(2.2, 2.2, 0.16, 20), 0x22262c, p.x, 0.09, p.z);
      part(parts, new THREE.BoxGeometry(3.4, 0.12, 1), 0xdddddd, p.x, 0.18, p.z - 1.6);
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + 0.4;
        this.coneHandles.push(inst.add(prop('cone'), { x: p.x + Math.cos(a) * 4.4, y: 0, z: p.z + Math.sin(a) * 4.4, owner: this.runGroup }));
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
      const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}');
      this.best = Number(s.best) || 0; this.runs = Number(s.runs) || 0;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ best: this.best, runs: this.runs })); } catch { /* private mode */ }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private startRun() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('BURNOUT SCHOOL CLOSED', 'Open 10:00 to 18:00'); return; }
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) { this.game.hud.toast('NEED A CAR', 'Jump in a car and drive to a pad'); return; }
    const academy = this.game.feature<any>('DrivingAcademy');
    if (academy?.busy?.()) { this.game.hud.toast('ACADEMY BUSY', 'The academy test is running'); return; }
    this.pads = PAD_DEFS.map((d) => ({ ...d, slide: Math.random() < 0.4, clean: false, done: false, smoked: false }));
    for (const s of this.pads) if (!s.slide && Math.random() < 0.2) s.clean = true;
    if (!this.pads.some((s) => s.slide)) this.pads[1].slide = true;
    if (!this.pads.some((s) => s.clean)) { const free = this.pads.find((s) => !s.slide); if (free) free.clean = true; }
    this.index = 0; this.stage = 'work'; this.slideLeft = 0;
    this.timeLeft = RUN_SECONDS; this.earned = 0; this.nitroBoosted = false; this.fxAcc = 0;
    this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'nitro-burnout-school', text: 'Smoke 5 burnout pads in 3 minutes - straighten every slide' });
    this.game.hud.toast('BURNOUT SCHOOL', `5 pads in 3 minutes - each ${PAY.petty} dollars, clean double, finish ${PAY.score} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    try { (this.game as any).music?.setMood?.('drive'); } catch { /* music optional */ }
  }

  private current(): PadState | null { return this.pads[this.index] ?? null; }

  private smokePad(p: PadState, straightened: boolean) {
    if (p.done) return;
    p.done = true; p.smoked = true;
    const pay = straightened ? PAY.petty : p.clean ? PAY.petty * 2 : PAY.petty;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: `burnout ${p.key} smoke` });
    this.game.hud.toast(`${p.name} SMOKED!`, straightened ? `Slide straightened - +${pay} dollars` : p.clean ? `Clean burnout - double, +${pay} dollars` : `Tyres smoking - +${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.advance();
  }

  private losePad(p: PadState) {
    p.done = true;
    this.game.hud.toast(`${p.name} IN THE DITCH`, 'Over-rotated too far - no payout for this pad');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.advance();
  }

  private advance() {
    this.index++; this.stage = 'work'; this.slideLeft = 0; this.fxAcc = 0;
    if (this.index >= this.pads.length) this.finishRun();
  }

  private finishRun() {
    this.runs++;
    if (this.earned > this.best) this.best = this.earned;
    this.save();
    const allSmoked = this.pads.every((p) => p.smoked);
    if (allSmoked) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'nitro burnout school complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'nitro-burnout-school', text: `All 5 pads smoked - +${PAY.score} dollars` });
      this.game.hud.toast('BURNOUT SCHOOL DONE!', `All 5 pads smoked - +${PAY.score} dollars bonus. Earned ${this.earned} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'nitro-burnout-school', text: 'A pad was lost - no finish bonus' });
      this.game.hud.toast('SCHOOL OVER', `A pad went in the ditch - no finish bonus. Earned ${this.earned} dollars`);
    }
    this.endRun(true);
  }

  private endRun(ok = false, why = '') {
    if (!this.active && !ok) { this.setHud(''); return; }
    this.active = false;
    try { this.ring.setVisible(false); this.slideRing.setVisible(false); } catch { /* already gone */ }
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'nitro-burnout-school', text: why });
      this.game.hud.toast('BURNOUT OVER', why);
    }
    this.pads = []; this.index = 0; this.setHud('');
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    this.runGroup.visible = this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }

    if (!this.active) {
      if (camNear) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#ff7a1a' : '#8a8f96'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.ring.set(CX, 0.06, CZ, 2.2 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(0xff7a1a); this.ring.setVisible(true);
        this.slideRing.setVisible(false);
      }
      const p = this.game.player.position;
      if (camNear && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 12) {
        (this.game as any).interact?.offer({
          id: 'nitro-burnout-start', x: CX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: this.openHours()
            ? `Burnout school - 5 smoke pads in 3 minutes, finish pays ${PAY.score} dollars`
            : 'Burnout school closed - open 10:00 to 18:00',
          act: () => this.startRun(),
        });
      }
      this.setHud(camNear ? (this.openHours() ? `NITRO BURNOUT SCHOOL - 5 smoke pads, each ${PAY.petty} dollars (clean double), finish ${PAY.score} dollars` : 'NITRO BURNOUT SCHOOL - closed until 10:00') : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Out of time - the school was not finished'); return; }
    const v = this.game.player.vehicle;
    if (this.game.dead || !v || v.destroyed) { this.endRun(false, 'Burnout aborted'); return; }
    if ((this.game as any).nitroActive === true || this.game.feature<any>('Nitro')?.debug?.()?.active === true) this.nitroBoosted = true;
    const pad = this.current();
    if (!pad) { this.endRun(true); return; }
    if (this.stage === 'slide') {
      this.slideLeft -= dt;
      if (this.slideLeft <= 0) { this.losePad(pad); return; }
    }
    const dist = Math.hypot(v.position.x - pad.x, v.position.z - pad.z);
    this.blip.x = pad.x; this.blip.z = pad.z; this.blip.color = this.stage === 'slide' ? '#ff4a3a' : '#ff7a1a'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.ring.set(pad.x, 0.06, pad.z, 3 + Math.sin(this.game.time * 5) * 0.3);
    this.ring.setColor(pad.color); this.ring.setVisible(true);
    this.slideRing.set(pad.x, 0.07, pad.z, 2.2 + Math.sin(this.game.time * 8) * 0.25);
    this.slideRing.setColor(0xff4a3a); this.slideRing.setVisible(this.stage === 'slide');

    // Tyre smoke while working a pad - throttled, no allocation.
    if (dist < ARRIVE_R + 3) {
      this.fxAcc -= dt;
      if (this.fxAcc <= 0) {
        this.fxAcc = 0.07;
        v.forward(this._fwd);
        this._rear.copy(v.position).addScaledVector(this._fwd, -(v.spec.hz + 0.4));
        this._rear.y += 0.3;
        (this.game as any).fx?.emit?.('engineSmoke', this._rear, { intensity: this.stage === 'slide' ? 1 : 0.7 });
      }
    }

    if (this.stage === 'work' && pad.slide && dist < ARRIVE_R) {
      this.stage = 'slide'; this.slideLeft = SLIDE_SECONDS;
      this.game.hud.toast(`${pad.name} SLIDE!`, 'Over-rotated - hold to straighten or lose the pad');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
    }
    if (dist < ARRIVE_R) {
      if (this.stage === 'slide') {
        (this.game as any).interact?.offer({
          id: 'nitro-burnout-straighten', x: pad.x, y: 1.2, z: pad.z, r: ARRIVE_R + 1, priority: 8, hold: 1, vehicleOk: true,
          label: `Straighten ${pad.name} slide - hold to work - ${Math.ceil(this.slideLeft)}s or lose the pad`,
          act: () => this.smokePad(pad, true),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'nitro-burnout-smoke', x: pad.x, y: 1.2, z: pad.z, r: ARRIVE_R + 1, priority: 6, hold: 1, vehicleOk: true,
          label: `Smoke ${pad.name} - hold to work - +${pad.clean ? PAY.petty * 2 : PAY.petty} dollars${pad.clean ? ' (clean double)' : ''} - ${pad.blurb}`,
          act: () => this.smokePad(pad, false),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.stage === 'slide'
      ? `SLIDE ON ${pad.name} - STRAIGHTEN - ${Math.ceil(this.slideLeft)}s - ${mins}:${String(secs).padStart(2, '0')} left`
      : `${pad.name} PAD ${this.index + 1}/${PADS_N} - ${Math.round(dist)}m - ${mins}:${String(secs).padStart(2, '0')} left - earned ${this.earned} dollars${this.nitroBoosted ? ' - nitro lit' : ''}`);
  }

  debug() {
    const pad = this.current();
    return {
      active: this.active, visible: this.group.visible, pad: pad ? pad.key : '', padIndex: this.index + 1, pads: PADS_N,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), stage: this.stage, earned: this.earned,
      runs: this.runs, best: this.best, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true; this.active = false;
    for (const h of this.coneHandles) h.remove(); this.coneHandles.length = 0;
    try { this.ring.remove(); this.slideRing.remove(); } catch { /* already gone */ }
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).nitroBurnoutSchool;
  }
}
