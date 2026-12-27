/**
 * S2042 - Dam Gate Diver. Dive when the water answers: opening a gate takes
 * 3 s to surge down the chute, so you dive on the gate you opened two
 * seconds ago. Catch 4 surges in 4 minutes for PAY.big; a dry chute or a
 * missed surge costs 10 s. Hours 10:00-18:00, on foot on the Havoc
 * Reservoir dam walkway. Rain shortens the delay and lengthens the window.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 250, CZ = -960;
const GATE_X = 250, GATE_Z = -960;          // gate in the dam face
const LEVER_X = 242, LEVER_Z = -948;        // gate lever on the walkway
const DIVE_X = 250, DIVE_Z = -948;          // dive lip, 12 m from the dam face
const POOL_X = 250, POOL_Z = -938;          // pool at the foot of the chute
const OPEN = 10, CLOSE = 18;
const ROUND_T = 240, NEED = 4, PENALTY = 10, NEAR2 = 300 * 300;
const DRY = 0x9aa8b0, SURGE = 0x35e0ff;

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry: number, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  n.rotateY(ry); n.translate(x, y, z);
  return tint(n, hex);
}

export class DamGateDiver implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // duplicate dam face, deck, chute, pool, gate: run only
  private gate!: THREE.Mesh;
  private splash!: THREE.Mesh;
  private splashMat = mats.uniqueBasic({ color: SURGE, transparent: true, opacity: 0.0, depthWrite: false });
  private gateRing!: InstHandle;
  private diveRing!: InstHandle;
  private disposed = false;
  private gy = 28;

  private running = false;
  private caught = 0;
  private timeLeft = 0;
  private phase: 'idle' | 'pending' | 'surging' | 'inwater' = 'idle';
  private surgeLeft = 0;      // whole seconds until the surge arrives (1 Hz tick)
  private windowLeft = 0;     // whole seconds the surge stays up
  private gateTarget = 0;     // 0 closed, 1 open
  private splashT = 0;
  private acc = 0;            // 1 Hz surge check
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: DIVE_X, z: DIVE_Z, color: '#35e0ff', size: 9 };
  private best = 0;

  constructor(private game: Game) {
    (game as any).damGateDiver = this;
    this.gy = this.ground(CX, CZ);
    this.group.name = 'dam-gate-diver';
    this.group.userData.hero = true;
    this.runGroup.name = 'dam-gate-diver-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-dam-gate-diver') ?? '{}').best) || 0; } catch { /* first run */ }
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 28; // reservoir walkway / water level 28
  }

  private build() {
    const gy = this.gy;
    // No-run visitor sees only the real dam plus one diver's bench with a
    // tank and a wooden sign; the duplicate face, deck and chute are run only.
    props.add(this.group, 'bench', { x: LEVER_X, y: gy, z: DIVE_Z + 4, rotY: Math.PI / 2 });
    props.add(this.group, 'tank', { x: LEVER_X + 3, y: gy, z: DIVE_Z + 4, text: 'DIVE', color: 0x5f8fa8 });
    props.add(this.group, 'sign', { x: DIVE_X, y: gy, z: DIVE_Z, rotY: Math.PI / 2, text: 'DAM GATE', color: 0x6b4a2e });

    // Dam face, walkway deck, chute walls and pool lip - one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(26, 7, 1.4), CX, gy + 3.5, GATE_Z - 0.7, 0, 0x8a8f96));          // dam face
    parts.push(part(new THREE.BoxGeometry(26, 0.8, 1.4), CX, gy + 7.4, GATE_Z - 0.7, 0, 0x6d7278));          // cap
    parts.push(part(new THREE.BoxGeometry(30, 0.5, 16), CX, gy - 0.25, -952, 0, 0x9aa0a8));               // deck
    parts.push(part(new THREE.BoxGeometry(30, 1.1, 0.8), CX, gy + 0.55, -944, 0, 0x7d838c));              // deck edge
    for (let i = 0; i < 6; i++) { // chute walls stepping down from gate to pool
      const z = -959 + i * 3.4, y = gy + 2.2 - i * 0.85;
      parts.push(part(new THREE.BoxGeometry(0.8, 1.6, 3.6), DIVE_X - 2.6, y, z, 0, 0x6d7278));
      parts.push(part(new THREE.BoxGeometry(0.8, 1.6, 3.6), DIVE_X + 2.6, y, z, 0, 0x6d7278));
      parts.push(part(new THREE.BoxGeometry(4.4, 0.35, 3.4), DIVE_X, y - 0.85, z, 0, 0x4e7a8a));
    }
    parts.push(part(new THREE.CylinderGeometry(5.2, 5.8, 0.6, 16), POOL_X, gy - 3.6, POOL_Z, 0, 0x2f6f8a)); // pool
    parts.push(part(new THREE.CylinderGeometry(4.2, 4.6, 0.4, 16), POOL_X, gy - 3.3, POOL_Z, 0, 0x35b6d8));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.BoxGeometry(0.6, 1.2, 0.6), LEVER_X - 3 + i * 2.2, gy + 0.6, DIVE_Z + 6.5, 0.2 * i, 0xff9a2e));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }

    // The one gate mesh: slides up out of the chute when opened.
    this.gate = new THREE.Mesh(new THREE.BoxGeometry(4.2, 4.6, 0.35), mats.std({ color: 0x2a6fd8, roughness: 0.45, metalness: 0.7 }));
    this.gate.position.set(GATE_X, gy + 3.4, GATE_Z);
    this.gate.castShadow = false;
    this.runGroup.add(this.gate);

    // The one splash patch at the pool.
    const sg = new THREE.CircleGeometry(4.6, 20).rotateX(-Math.PI / 2);
    this.splash = new THREE.Mesh(sg, this.splashMat);
    this.splash.position.set(POOL_X, gy - 3.1, POOL_Z);
    this.splash.renderOrder = 2;
    this.runGroup.add(this.splash);

    this.gateRing = inst.add('ring', { x: LEVER_X, y: gy + 0.1, z: LEVER_Z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.diveRing = inst.add('ring', { x: DIVE_X, y: gy + 0.1, z: DIVE_Z, scale: 2.6, color: SURGE, owner: this.group });
    this.gateRing.setVisible(false); // run only
    this.diveRing.setVisible(false);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  busy(): boolean { return this.running; }

  start() { if (!this.running) this.startRun(); }
  stop() { this.endRun(false); }
  cancel() { this.endRun(false); }

  private weather(): { rain: number; storm: number } {
    const w = (this.game as any).weather;
    if (!w || typeof w !== 'object') return { rain: 0, storm: 0 };
    const c = w.cur;
    if (c && typeof c.rain === 'number') return { rain: Math.max(0, Math.min(1, c.rain)), storm: Math.max(0, Math.min(1, c.storm ?? 0)) };
    return { rain: w.raining ? 1 : 0, storm: 0 };
  }

  private startRun() {
    if (!this.open()) { this.game.hud.toast('DAM GATE DIVER', `Opens ${OPEN}:00 - ${CLOSE}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.running = true; this.caught = 0; this.timeLeft = ROUND_T;
    this.phase = 'idle'; this.surgeLeft = 0; this.windowLeft = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'dam-gate-diver', text: 'Open a gate, wait 3 s for the surge, then dive' });
    this.game.hud.toast('DAM GATE DIVER', `Catch ${NEED} surges in ${ROUND_T / 60} min - wait for the water`);
    this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private endRun(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.phase = 'idle'; this.surgeLeft = 0; this.windowLeft = 0;
    this.gateTarget = 0; this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'dam-gate-diver' });
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'dam gate diver' });
      this.game.hud.toast('ALL FOUR SURGES CAUGHT', `+${PAY.big} dollars - you read the water`);
      const left = Math.round(this.timeLeft);
      if (left > this.best) { this.best = left; try { localStorage.setItem('havocbay-dam-gate-diver', JSON.stringify({ best: this.best })); } catch { /* private */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dam-gate-diver' });
      this.game.hud.toast('SHIFT OVER', 'The gates close. Try again when the walkway opens.');
    }
  }

  private penalty(big: string, small: string) {
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.game.hud.toast(big, small);
    this.say('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  private openGate() {
    if (!this.running) { this.startRun(); return; }
    if (this.phase !== 'idle') { this.game.hud.toast('GATE ALREADY OPEN', this.phase === 'pending' ? 'Surge is coming - get to the lip' : 'Surge is up - dive now'); return; }
    const wx = this.weather();
    this.phase = 'pending';
    this.surgeLeft = wx.rain > 0.4 ? 2 : 3;          // rain feeds the reservoir: faster answer
    this.windowLeft = wx.rain > 0.4 ? 5 : 4;
    this.gateTarget = 1;
    this.game.hud.toast('GATE OPEN', `Surge in ${this.surgeLeft} s - run to the dive lip`);
    this.say('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private dive() {
    if (!this.running) { this.startRun(); return; }
    if (this.phase === 'surging') {
      this.caught++;
      this.phase = 'inwater';
      this.splashT = 1.4;
      this.gateTarget = 0;
      this.game.hud.toast(`SURGE CAUGHT ${this.caught}/${NEED}`, this.caught >= NEED ? 'Shift complete' : 'Back to the gate - open it again');
      this.say('/assets/audio/kenney-interface-sounds/drop_001.ogg');
      try { this.game.bus.emit('splash', { position: new THREE.Vector3(POOL_X, this.gy - 3, POOL_Z), speed: 4 }); } catch { /* no splash event */ }
      const p = this.game.player.position;
      p.set(POOL_X, this.gy - 3.1, POOL_Z + 2.4);
      if (this.caught >= NEED) this.endRun(true);
      return;
    }
    // Dry chute (pending or idle) costs the run time.
    this.splashT = 0.8;
    this.penalty('DRY CHUTE', `No surge yet - ${PENALTY} s lost, open a gate and wait`);
    this.phase = this.phase === 'pending' ? 'pending' : 'idle';
  }

  /** 1 Hz surge check: pending -> surging, surging -> missed. */
  private tickSurge() {
    if (!this.running) return;
    if (this.phase === 'pending') {
      this.surgeLeft--;
      if (this.surgeLeft <= 0) {
        this.phase = 'surging';
        this.splashT = Math.max(this.splashT, 1.2);
        this.game.hud.toast('SURGE UP', 'Dive now - the chute is running');
        this.say('/assets/audio/kenney-interface-sounds/confirmation_002.ogg');
      }
    } else if (this.phase === 'surging') {
      this.windowLeft--;
      if (this.windowLeft <= 0) {
        this.phase = 'idle'; this.gateTarget = 0;
        this.penalty('MISSED SURGE', `The water passed you by - ${PENALTY} s lost`);
      }
    } else if (this.phase === 'inwater') {
      this.phase = 'idle'; // climbed out, gate can be opened again
    }
  }

  private say(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* no audio */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR2;
    if (!this.group.visible) return;

    this.runGroup.visible = this.running;
    this.gateRing.setVisible(this.running);
    this.diveRing.setVisible(this.running);
    // Gate slide + splash decay: cheap, no allocations.
    const gyNow = this.gy;
    const gyTarget = gyNow + 3.4 + this.gateTarget * 4.6;
    if (Math.abs(this.gate.position.y - gyTarget) > 0.01) this.gate.position.y += (gyTarget - this.gate.position.y) * Math.min(1, d * 4);
    if (this.splashT > 0) {
      this.splashT -= d;
      const k = this.phase === 'surging' ? 1 : Math.max(0, this.splashT);
      this.splashMat.opacity = Math.max(0, Math.min(0.85, 0.45 + 0.3 * Math.sin(this.game.time * 6) * k));
      const s = 0.7 + 0.5 * (1 - Math.max(0, this.splashT));
      this.splash.scale.set(s, 1, s);
    } else if (this.splashMat.opacity > 0) this.splashMat.opacity = Math.max(0, this.splashMat.opacity - d * 2);
    this.splashMat.color.setHex(this.phase === 'surging' ? SURGE : DRY);
    this.diveRing.setColor(this.phase === 'surging' ? 0xffd23f : SURGE);
    this.gateRing.setColor(this.phase === 'pending' ? 0xff9a2e : 0xffd23f);

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearLever = onFoot && (p.x - LEVER_X) ** 2 + (p.z - LEVER_Z) ** 2 < 36;
    const nearDive = onFoot && (p.x - DIVE_X) ** 2 + (p.z - DIVE_Z) ** 2 < 36;

    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRun(false); return; }
      this.acc += d;
      if (this.acc >= 1) { this.acc = 0; this.tickSurge(); }
      const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
      const state = this.phase === 'pending' ? `SURGE IN ${Math.max(0, this.surgeLeft)}s` : this.phase === 'surging' ? `SURGE UP ${Math.max(0, this.windowLeft)}s - DIVE` : this.phase === 'inwater' ? 'IN THE POOL' : 'OPEN THE GATE';
      this.setHud(`DIVE ${this.caught}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} - ${state}`);
      this.blip.x = this.phase === 'pending' || this.phase === 'surging' ? DIVE_X : LEVER_X;
      this.blip.z = DIVE_Z;
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud(nearLever || nearDive ? (this.open() ? `DAM GATE DIVER - catch ${NEED} surges, ${PAY.big} dollars` : `Opens ${OPEN}:00 - ${CLOSE}:00`) : '');
      if ((nearLever || nearDive) && this.open()) this.game.frameBlips.push(this.blip);
    }

    // One offer at a time: gate lever first, dive lip second (arbiter shows one).
    const it = (this.game as any).interact;
    if (it && typeof it.offer === 'function') {
      if (nearLever) {
        it.offer({
          id: 'dam-gate-diver-gate', x: LEVER_X, y: gyNow + 1, z: LEVER_Z, r: 6, priority: 3,
          label: this.running ? (this.phase === 'idle' ? 'Open the gate - surge in 3 s' : 'Gate already open') : `Start dive shift - ${NEED} surges, ${PAY.big} dollars`,
          act: () => this.openGate(),
        });
      } else if (nearDive) {
        it.offer({
          id: 'dam-gate-diver-dive', x: DIVE_X, y: gyNow + 1, z: DIVE_Z, r: 6, priority: 3,
          label: this.running ? (this.phase === 'surging' ? 'DIVE - surge is up' : 'Dive (dry chute costs 10 s)') : 'Start dive shift at the gate',
          act: () => this.dive(),
        });
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      caught: this.caught, phase: this.phase, timeLeft: Math.round(this.timeLeft),
      surgeLeft: this.surgeLeft, windowLeft: this.windowLeft, open: this.open(), gy: this.gy,
      weather: this.weather(), best: this.best,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.splashMat.dispose();
    this.gateRing?.remove();
    this.diveRing?.remove();
    this.hud?.remove();
    delete (this.game as any).damGateDiver;
  }
}
