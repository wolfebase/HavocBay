// clearing: 24
/** Echo Canyon Shout - the wall answers back. Shout at the canyon wall and its echo
 *  returns 0.8-1.6 s later; only a shout timed to that echo opens the next gate.
 *  You listen for the wall, not a timer. 09:00-18:00, PAY.petty entry, 4 minutes:
 *  4 gates pays PAY.job, 4 with no early shout pays PAY.score; an early shout costs PAY.petty. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1840, CZ = 190, GY = 99.4, NEAR = 300;
const RUN_TIME = 240;
const WALL_Z = CZ - 16;
const GATE_X = [-14, -5, 5, 14];
const GATE_Z = CZ + 8;
const SHOUT_SND = '/assets/audio/kenney-interface-sounds/bong_001.ogg';
const ECHO_SND = '/assets/audio/kenney-impact-sounds/impactBell_heavy_001.ogg';
const OPEN_SND = '/assets/audio/kenney-interface-sounds/confirmation_002.ogg';
const EARLY_SND = '/assets/audio/kenney-interface-sounds/error_002.ogg';

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _pos = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); return tint(g, hex);
}

export class EchoCanyonShout implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private gates!: InstBatch;
  private rings: ReturnType<typeof inst.add>[] = [];
  private echoRing: ReturnType<typeof inst.add> | null = null;
  private gateOrbs: ReturnType<typeof inst.add>[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7be3ff', size: 9 };
  private disposed = false;

  private running = false;
  private phase: 'shout' | 'echo' = 'shout'; // shout: waiting for a shout; echo: waiting for the answer
  private gateIdx = 0;
  private timeLeft = 0;
  private echoDelay = 0;   // seconds from shout to echo, picked per shout
  private echoAt = -1;     // game.time when the echo lands
  private echoPlayed = false;
  private echoWave = 0;     // age of the echo wave visual, -1 = hidden
  private earlyShouts = 0;
  private opened: boolean[] = [false, false, false, false];
  private gateAnim = 0;    // 0..1 lowering animation of the just-opened gate
  private lastEchoT = -1;

  constructor(private game: Game) {
    (game as any).echoCanyonShout = this;
    this.group.name = 'echo-canyon-shout';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    // Canyon wall: merged rock buttresses + a cap ledge, vertex-coloured, facing south.
    const parts: THREE.BufferGeometry[] = [];
    const tones = [0x8a6f52, 0x7d6449, 0x9a7f5e, 0x6e5740];
    for (let i = 0; i < 9; i++) {
      const x = CX - 20 + i * 5, h = 6.5 + ((i * 37) % 4) * 1.1;
      parts.push(part(4.6, h, 2.2, x, GY + h / 2, WALL_Z, tones[i % tones.length]));
      parts.push(part(3.2, 1.1, 2.8, x + 0.4, GY + h + 0.55, WALL_Z, 0xa88a64));
    }
    // Side stubs so the canyon reads as a bowl from the show spot.
    parts.push(part(2.2, 4.5, 9, CX - 21, GY + 2.25, WALL_Z + 4.5, tones[1]));
    parts.push(part(2.2, 5, 9, CX + 21, GY + 2.5, WALL_Z + 4.5, tones[2]));
    const wallGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (wallGeo) {
      const wall = new THREE.Mesh(wallGeo, mats.std({ vertexColors: true, roughness: 0.95 }));
      wall.castShadow = false; wall.receiveShadow = true;
      wall.matrixAutoUpdate = false; wall.updateMatrix();
      this.group.add(wall);
    }
    // Ground pad under the gates: dark dirt, a flat slab low enough to walk over.
    const padGeo = new THREE.BoxGeometry(40, 0.12, 26).toNonIndexed();
    const pad = new THREE.Mesh(padGeo, mats.std({ color: 0x6b5a40, roughness: 1 }));
    pad.position.set(CX, GY + 0.06, CZ + 2); pad.receiveShadow = true;
    this.group.add(pad);

    // 4 echo gates: ONE InstBatch of slabs; opening lowers a slab to a step.
    this.gates = inst.batch('box', 4, { owner: this.group, color: 0x7be3ff });
    for (let i = 0; i < 4; i++) {
      this.rings.push(inst.add('ring', { x: CX + GATE_X[i], y: GY + 0.14, z: GATE_Z, scale: 2.2, color: 0x7be3ff, owner: this.group }));
      this.gateOrbs.push(inst.add('orb', { x: CX + GATE_X[i], y: GY + 3.4, z: GATE_Z, scale: 0.22, color: 0x7be3ff, owner: this.group }));
      this.placeGate(i, 0);
    }
    this.echoRing = inst.add('ring', { x: CX, y: GY + 0.16, z: WALL_Z + 1, scale: 1, color: 0xaee9ff, owner: this.group });
    this.echoRing.setVisible(false);

    // Dressing: stall sells the entry, lamp + floodlight + neon ECHO by the wall.
    props.add(this.group, 'stall', { x: CX - 6, y: GY, z: CZ + 12, rotY: 0.2, text: 'ECHO SHOUT', color: 0x35a8c8 });
    props.add(this.group, 'lamp', { x: CX + 6, y: GY, z: CZ + 12, color: 0x9fe8ff });
    props.add(this.group, 'floodlight', { x: CX - 10, y: GY, z: CZ - 4, rotY: 0.8, color: 0xcdf4ff });
    props.add(this.group, 'neon', { x: CX, y: GY + 4.6, z: WALL_Z + 1.4, text: 'ECHO', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX + 9, y: GY, z: CZ + 13, rotY: -0.3, color: 0x8a7a5a });
    props.add(this.group, 'cones', { x: CX - 12, y: GY, z: CZ + 13, rotY: 0.15, color: 0xff8c2a });
  }

  private placeGate(i: number, openAmount: number) {
    const h = 3.2 - openAmount * 2.9;
    _m.makeScale(3.4, Math.max(0.3, h), 0.7);
    _m.setPosition(CX + GATE_X[i], GY + 0.14 + Math.max(0.3, h) / 2, GATE_Z);
    this.gates?.setMatrixAt(i, _m);
    _c.setHex(this.opened[i] ? 0x3cdc5a : i === this.gateIdx ? 0x7be3ff : 0x4a6a78);
    this.gates?.setColorAt(i, _c);
    this.rings[i]?.setColor(this.opened[i] ? 0x3cdc5a : i === this.gateIdx ? 0x7be3ff : 0x4a6a78);
    this.gateOrbs[i]?.setColor(this.opened[i] ? 0x3cdc5a : i === this.gateIdx ? 0xffd23f : 0x4a6a78);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  busy(): boolean { return this.running; }

  start() { this.begin(false); }
  stop() { this.endRun(false); }
  cancel() { this.endRun(false); }

  private begin(chargeEntry: boolean) {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('ECHO CANYON CLOSED', 'Open 09:00-18:00'); return; }
    if (chargeEntry && !charge(this.game, PAY.petty, 'echo canyon shout')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to shout`); return;
    }
    this.running = true; this.phase = 'shout'; this.gateIdx = 0; this.timeLeft = RUN_TIME;
    this.echoAt = -1; this.echoPlayed = false; this.echoWave = -1; this.earlyShouts = 0;
    this.opened = [false, false, false, false]; this.gateAnim = 0;
    for (let i = 0; i < 4; i++) this.placeGate(i, 0);
    this.game.bus.emit('mission', { kind: 'start', id: 'echo-canyon-shout', text: 'Shout and time the echo' });
    this.game.hud.toast('SHOUT AT THE WALL', 'Hold E to shout, answer when the echo returns');
    this.setHud(`GATE 1/4 - hold E to shout`);
  }

  private endRun(won: boolean) {
    if (!this.running) return;
    this.running = false; this.phase = 'shout'; this.echoAt = -1; this.echoWave = -1;
    this.echoRing?.setVisible(false);
    this.setHud('');
    if (won) {
      const clean = this.earlyShouts === 0;
      const pay = clean ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: 'echo canyon shout' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'echo-canyon-shout' });
      this.game.hud.toast(clean ? 'PERFECT EARS' : 'ALL GATES OPEN', `+${pay} dollars`);
    }
  }

  private playSnd(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: _pos.set(CX, GY + 1.5, CZ) }); } catch { /* optional */ }
  }

  private shout() {
    if (!this.running || this.disposed) return;
    const now = this.game.time;
    if (this.phase === 'shout') {
      this.phase = 'echo';
      this.echoDelay = 0.8 + Math.random() * 0.8; // 0.8-1.6 s, never shown
      this.echoAt = now + this.echoDelay;
      this.echoPlayed = false;
      this.playSnd(SHOUT_SND, 0.65);
      this.setHud(`GATE ${this.gateIdx + 1}/4 - listen for the wall...`);
    } else if (now >= this.echoAt - 0.25 && now <= this.echoAt + 0.25) {
      // Inside the echo window: the wall heard you back.
      this.opened[this.gateIdx] = true;
      this.gateAnim = 1; // animate lowering next frames via gateAnim decay below
      this.playSnd(OPEN_SND, 0.6);
      this.game.hud.toast(`GATE ${this.gateIdx + 1} OPEN`, this.earlyShouts === 0 ? 'No early shouts yet' : 'Timed to the echo');
      this.gateIdx++;
      this.phase = 'shout'; this.echoAt = -1;
      if (this.gateIdx >= 4) { this.endRun(true); return; }
      this.placeGate(this.gateIdx, 0);
      this.setHud(`GATE ${this.gateIdx + 1}/4 - hold E to shout`);
    } else if (now < this.echoAt - 0.25) {
      // Early: you shouted before the wall answered.
      this.earlyShouts++;
      const fee = takeUpTo(this.game, PAY.petty, 'early shout');
      this.playSnd(EARLY_SND, 0.55);
      this.game.hud.toast('TOO EARLY', fee > 0 ? `-${fee} dollars - wait for the echo` : 'Wait for the echo');
      this.phase = 'shout'; this.echoAt = -1; this.echoPlayed = false;
      this.setHud(`GATE ${this.gateIdx + 1}/4 - early! hold E to shout`);
    } else {
      // Late: the echo has already passed, start again.
      this.phase = 'shout'; this.echoAt = -1;
      this.playSnd(EARLY_SND, 0.4);
      this.setHud(`GATE ${this.gateIdx + 1}/4 - too late - hold E to shout`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.running) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const hourOpen = this.open();
    const atStall = (p.x - CX + 6) ** 2 + (p.z - CZ - 12) ** 2 < 49; // the stall, not the middle of the canyon

    if (!this.game.dead && !this.game.player.vehicle) {
      if (!this.running && hourOpen && atStall) {
        (this.game as any).interact?.offer({ id: 'echo-canyon-start', x: CX - 6, y: GY + 1, z: CZ + 12, r: 4, priority: 3,
          label: `Shout the canyon - ${PAY.petty} dollars entry`, act: () => this.begin(true) });
      } else if (this.running) {
        // Shout / answer: hold the prompt (tap-and-hold on phones). Offered at the
        // gate line so the run is hands-free once started, not tied to one spot.
        const gx = CX + GATE_X[this.gateIdx], gz = GATE_Z;
        if ((p.x - gx) ** 2 + (p.z - gz) ** 2 < 100) {
          (this.game as any).interact?.offer({ id: 'echo-canyon-shout', x: gx, y: GY + 1, z: gz, r: 6, priority: 4, hold: 0.45,
            label: this.phase === 'shout' ? 'Hold to shout at the wall' : 'Hold to answer the echo', act: () => this.shout() });
        }
      }
    }
    if (hourOpen && !this.running) this.game.frameBlips.push(this.blip);
    if (!this.running) { this.setHud(''); return; }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'echo-canyon-shout' });
      this.game.hud.toast('TIME UP', `Gates ${this.gateIdx}/4`);
      this.endRun(false); return;
    }

    // Echo lands: play it and send a wave from the wall toward the player.
    if (this.phase === 'echo' && !this.echoPlayed && this.game.time >= this.echoAt) {
      this.echoPlayed = true; this.echoWave = 0;
      this.playSnd(ECHO_SND, 0.8);
      this.echoRing?.set(CX, GY + 0.16, WALL_Z + 1, 1);
      this.echoRing?.setColor(0xaee9ff);
      this.echoRing?.setVisible(true);
    }
    if (this.echoWave >= 0) {
      this.echoWave += d;
      const s = 1 + this.echoWave * 14;
      this.echoRing?.set(CX, GY + 0.16, WALL_Z + 1 + this.echoWave * 6, s);
      if (this.echoWave > 1.6) { this.echoWave = -1; this.echoRing?.setVisible(false); }
    }
    // Lowering animation for the just-opened gate.
    if (this.gateAnim > 0) {
      this.gateAnim = Math.max(0, this.gateAnim - d * 2.2);
      const justOpened = Math.max(0, this.gateIdx - 1);
      if (justOpened >= 0) this.placeGate(justOpened, 1 - this.gateAnim);
    }
    if (this.phase === 'shout') {
      const secs = Math.ceil(this.timeLeft);
      if (this.lastEchoT !== secs) { this.lastEchoT = secs; this.setHud(`GATE ${this.gateIdx + 1}/4 - ${secs}s left - hold E to shout`); }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, gate: this.gateIdx, phase: this.phase, timeLeft: Math.round(this.timeLeft), earlyShouts: this.earlyShouts, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && (m.geometry as THREE.BufferGeometry).userData?.shared !== true) m.geometry.dispose(); });
    this.gates?.dispose();
    for (const r of this.rings) r.remove();
    for (const o of this.gateOrbs) o.remove();
    this.echoRing?.remove();
    this.hud?.remove();
    delete (this.game as any).echoCanyonShout;
  }
}
