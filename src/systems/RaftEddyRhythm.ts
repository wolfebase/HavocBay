import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -54, CZ = 2074;
const NEAR = 400;
const PERIOD = 1.6; // seconds per beat
const RUN_TIME = 300; // 5 minutes
const NEED = 4;
const EDDIES = 5;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(color);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class RaftEddyRhythm implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private raft: THREE.Mesh | null = null;
  private lampArm = new THREE.Group();
  private lampMat = mats.unique({ color: 0x2a1f08, emissive: 0xffd27a, emissiveIntensity: 1.2 });
  private fireMat = mats.unique({ color: 0x1a0d04, emissive: 0xff7a22, emissiveIntensity: 1.6 });
  private eddies: InstBatch | null = null;
  private beatRing = null as ReturnType<typeof inst.add> | null;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#22d3ee', size: 9 };

  private groundY = 0;
  private waterY = 0;
  private ex: number[] = [];
  private ez: number[] = [];

  private running = false;
  private runTime = 0;
  private timeLeft = RUN_TIME;
  private progress = 0; // 0..NEED, integer crossings = eddies caught
  private caught = 0;
  private brightCatches = 0;
  private pendingBright = false;
  private lastPaddleAt = 0;
  private swirlWarned = false;
  private acc1 = 0;
  private prevH = -1;
  private lastDay = -1e9;
  private beatTick = 0;

  constructor(private game: Game) {
    (game as any).raftEddyRhythm = this;
    this.group.name = 'raft-eddy-rhythm';
    this.game.gfx.scene.add(this.group);
    try { this.groundY = this.game.city.heightAt(CX, CZ + 12); if (!Number.isFinite(this.groundY)) this.groundY = 2; } catch { this.groundY = 2; }
    try { const w = this.game.city.waterLevel(CX, CZ); this.waterY = w !== null && Number.isFinite(w) ? w : 0; } catch { /* sea level fallback */ }
    for (let i = 0; i < EDDIES; i++) {
      this.ex.push(CX + (i - 2) * 18);
      this.ez.push(CZ + (i % 2 ? -10 : 10));
    }
    this.build();
    this.eddies = inst.batch('ring', EDDIES, { owner: this.group, base: _m.makeScale(4, 4, 4) });
    for (let i = 0; i < EDDIES; i++) this.placeEddy(i);
    this.beatRing = inst.add('ring', { x: this.ex[0], y: this.waterY + 0.15, z: this.ez[0], scale: 3, color: 0x22d3ee, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
  }

  private build() {
    const gy = this.groundY;
    // exactly 6 PropKit props, all on the shore (z >= CZ+3 land side, never in the lanes)
    props.add(this.group, 'stall', { x: -42, y: gy, z: CZ, text: 'RAFT RIDE', color: 0x22d3ee });
    props.add(this.group, 'neon', { x: -42, y: gy + 4.2, z: CZ - 0.4, text: 'RAFT', color: 0x22d3ee });
    props.add(this.group, 'lamp', { x: -48, y: gy, z: CZ + 3 });
    props.add(this.group, 'desk', { x: -38, y: gy, z: CZ + 6, rotY: 0.3, text: 'TICKETS' });
    props.add(this.group, 'floodlight', { x: -46, y: gy, z: CZ + 10, rotY: 0.5, color: 0x22d3ee });
    props.add(this.group, 'cones', { x: -44, y: gy, z: CZ + 11, rotY: 0.2, color: 0xff7a22 });
    const vmat = mats.std({ vertexColors: true, roughness: 0.85 });
    // ---- shore dock: planks, posts, rails, rope coil, fire barrel, coral (one merged mesh) ----
    const dock: THREE.BufferGeometry[] = [];
    const plank = (x: number, y: number, z: number, w: number, d: number, c: number) => {
      const g = new THREE.BoxGeometry(w, 0.14, d); g.translate(x, y, z); dock.push(tint(g, c));
    };
    for (let k = 0; k < 6; k++) plank(CX, this.waterY + 0.55, CZ + 13 - k * 1.9, 2.6, 1.5, k % 2 ? 0x9a6a38 : 0x7d5529);
    for (const dx of [-1.1, 1.1]) for (const dz of [13, 9.5, 6, 3.5]) {
      const g = new THREE.CylinderGeometry(0.14, 0.14, 1.6, 6); g.translate(CX + dx, this.waterY - 0.2, CZ + dz); dock.push(tint(g, 0x5d4023));
    }
    for (const dz of [12, 8, 4]) for (const dx of [-1.25, 1.25]) {
      const g = new THREE.BoxGeometry(0.1, 0.1, 1.9); g.translate(CX + dx, this.waterY + 1.15, CZ + dz); dock.push(tint(g, 0xb98a52));
    }
    const coil = new THREE.TorusGeometry(0.45, 0.09, 6, 14).rotateX(Math.PI / 2); coil.translate(CX + 0.7, this.waterY + 0.66, CZ + 12.6); dock.push(tint(coil, 0xd8c48a));
    const coil2 = new THREE.TorusGeometry(0.32, 0.08, 6, 12).rotateX(Math.PI / 2); coil2.translate(CX + 0.7, this.waterY + 0.76, CZ + 12.6); dock.push(tint(coil2, 0xcbb877));
    const barrel = new THREE.CylinderGeometry(0.34, 0.3, 0.85, 10); barrel.translate(CX - 0.8, this.waterY + 1.05, CZ + 12.4); dock.push(tint(barrel, 0x4a4f55));
    const rim = new THREE.TorusGeometry(0.32, 0.05, 6, 12).rotateX(Math.PI / 2); rim.translate(CX - 0.8, this.waterY + 1.48, CZ + 12.4); dock.push(tint(rim, 0x2c2f33));
    for (let i = 0; i < 4; i++) { // coral at the water edge, turquoise shore
      const g = new THREE.ConeGeometry(0.28, 0.8 + (i % 3) * 0.25, 7);
      g.translate(CX - 3.5 + i * 2.2, this.waterY + 0.3, CZ + 2 - (i % 2) * 2); dock.push(tint(g, i % 2 ? 0xff7a9a : 0x2fd8c8));
    }
    const dgeo = mergeGeometries(dock, false); dock.forEach((g) => g.dispose());
    if (dgeo) { const dm = new THREE.Mesh(dgeo, vmat); dm.castShadow = false; this.group.add(dm); }
    // fire glow disc on top of the barrel (unique emissive material, flickers)
    const fire = new THREE.Mesh(new THREE.SphereGeometry(0.26, 10, 8), this.fireMat);
    fire.position.set(CX - 0.8, this.waterY + 1.55, CZ + 12.4); fire.scale.y = 0.55; this.group.add(fire);
    // swinging dock lamp: pivot at the dock head post, arm + bulb on one unique emissive material
    this.lampArm.position.set(CX + 1.25, this.waterY + 1.9, CZ + 4);
    const armGeo = new THREE.BoxGeometry(0.08, 1.5, 0.08); armGeo.translate(0, -0.75, 0);
    const arm = new THREE.Mesh(armGeo, vmat); arm.castShadow = false; this.lampArm.add(arm);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.lampMat);
    bulb.position.set(0, -1.55, 0); this.lampArm.add(bulb);
    const shadeGeo = new THREE.ConeGeometry(0.42, 0.28, 10, 1, true); shadeGeo.translate(0, -1.38, 0);
    this.lampArm.add(new THREE.Mesh(shadeGeo, vmat));
    this.group.add(this.lampArm);
    // ---- raft: 5 lashed logs, deck, canvas awning on 4 posts, two paddles (one merged mesh) ----
    const parts: THREE.BufferGeometry[] = [];
    for (let i = -2; i <= 2; i++) {
      const g = new THREE.CylinderGeometry(0.32, 0.32, 4.4, 8).rotateX(Math.PI / 2); // logs along z
      g.translate(i * 0.72, 0, 0); parts.push(tint(g, i % 2 ? 0x9a6a38 : 0x7d5529));
    }
    for (const dz of [-1.6, 0, 1.6]) { // lashings binding the logs
      const flat = new THREE.BoxGeometry(3.4, 0.12, 0.28); flat.translate(0, 0.3, dz); parts.push(tint(flat, 0xd8c48a));
    }
    const deck = new THREE.BoxGeometry(3.2, 0.1, 2.2); deck.translate(0, 0.38, 0); parts.push(tint(deck, 0xb98a52));
    for (const dx of [-1.45, 1.45]) for (const dz of [-1.5, 1.5]) {
      const g = new THREE.CylinderGeometry(0.05, 0.05, 1.5, 6); g.translate(dx, 1.1, dz); parts.push(tint(g, 0x7d5529));
    }
    const awn = new THREE.BoxGeometry(3.8, 0.08, 3.2).rotateX(-0.22); awn.translate(0, 1.95, 0); parts.push(tint(awn, 0xf2e3c2));
    const trim = new THREE.BoxGeometry(3.85, 0.12, 0.14); trim.translate(0, 1.85, 1.62); parts.push(tint(trim, 0x22d3ee));
    for (const side of [-1, 1]) { // two paddles, blades in the water
      const s = new THREE.CylinderGeometry(0.05, 0.05, 2.3, 6).rotateX(1.15); s.translate(side * 1.1, 0.6, 0.4); parts.push(tint(s, 0xd8d2c4));
      const b = new THREE.BoxGeometry(0.5, 0.08, 0.75); b.translate(side * 1.1, -0.15, 1.5); parts.push(tint(b, 0x22d3ee));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.raft = new THREE.Mesh(geo, vmat);
    this.raft.castShadow = false;
    this.group.add(this.raft);
  }

  private placeEddy(i: number) {
    if (!this.eddies) return;
    _m.makeTranslation(this.ex[i], this.waterY + 0.12, this.ez[i]);
    this.eddies.setMatrixAt(i, _m);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  private raining(): boolean {
    try { return (this.game as any).weather?.raining === true; } catch { return false; }
  }

  private beatPhase(): number {
    const t = this.running ? this.runTime : this.game.time;
    return ((t % PERIOD) + PERIOD) % PERIOD / PERIOD;
  }

  private isBright(): boolean {
    const p = this.beatPhase();
    return p < 0.12 || p > 0.88; // pulse at its peak: a Beat Catch pays double
  }

  private onBeat(): boolean {
    const p = this.beatPhase();
    const w = this.raining() ? 0.15 : 0.22; // rain narrows the window, strengthens the current
    return p < w || p > 1 - w;
  }

  private start() {
    if (this.running || !this.open()) return;
    this.running = true;
    this.runTime = 0;
    this.timeLeft = RUN_TIME;
    this.progress = 0;
    this.caught = 0;
    this.brightCatches = 0;
    this.pendingBright = false;
    this.lastPaddleAt = 0;
    this.swirlWarned = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'raft-eddy-rhythm', text: 'Ride 4 eddies on the beat' });
    this.game.hud.toast('RAFT RIDE', 'Paddle on the beat - the current rows between eddies');
  }

  stop() { this.finish(false, 'Run called off'); }

  private finish(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'raft-eddy-rhythm' });
    if (ok) {
      const pay = PAY.gig + this.brightCatches * 60;
      this.game.bus.emit('cash', { amount: pay, reason: 'raft eddy rhythm' });
      this.game.hud.toast('FOUR EDDIES!', `+${pay} dollars${this.brightCatches ? ` - ${this.brightCatches} beat catch${this.brightCatches > 1 ? 'es' : ''} x2` : ''}`);
    } else {
      this.game.hud.toast('RAFT RIDE OVER', why);
    }
  }

  busy(): boolean { return this.running; }

  private paddle() {
    if (!this.running) return;
    if (this.onBeat()) {
      this.progress = Math.min(NEED, this.progress + 0.38);
      this.lastPaddleAt = this.runTime;
      this.swirlWarned = false;
      if (this.isBright()) { // bright pulse: the next eddy you cross pays double
        this.pendingBright = true;
        this.game.hud.toast('BEAT CATCH!', 'Bright pulse - next eddy pays double');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 });
      } else {
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
      }
    } else {
      this.pendingBright = false;
      this.progress = Math.max(0, this.progress - 0.3); // against the beat: pushed backwards
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('OFF BEAT', '-10 seconds, raft pushed back');
    }
  }

  private updateRaft(dt: number) {
    const t = this.running ? this.runTime : this.game.time;
    const i = Math.min(EDDIES - 2, Math.max(0, Math.floor(this.progress)));
    const f = this.progress - i;
    const x = this.ex[i] + (this.ex[i + 1] - this.ex[i]) * f;
    const z = this.ez[i] + (this.ez[i + 1] - this.ez[i]) * f;
    const heading = Math.atan2(this.ex[i + 1] - this.ex[i], this.ez[i + 1] - this.ez[i]);
    const bob = Math.sin(t * 2.1 + i) * 0.07;
    if (this.raft) {
      this.raft.position.set(x, this.waterY + 0.25 + bob, z);
      this.raft.rotation.y = heading + Math.sin(t * 1.3 + i) * 0.08;
      this.raft.rotation.z = Math.sin(t * 2.1 + i) * 0.03;
    }
    // dock lamp swings on the beat; its one unique material flares bright on the peak
    this.lampArm.rotation.z = Math.sin(t * 1.7) * 0.18;
    this.lampArm.rotation.x = Math.cos(t * 1.3) * 0.1;
    this.lampMat.emissiveIntensity = this.isBright() ? 3.2 : this.onBeat() ? 1.6 : 0.7;
    this.fireMat.emissiveIntensity = 1.4 + Math.sin(t * 11) * 0.35 + Math.sin(t * 23) * 0.2;
    if (this.beatRing) {
      const pulse = this.isBright() ? 5.4 : this.onBeat() ? 4.2 : 3.1;
      this.beatRing.set(x, this.waterY + 0.15, z, pulse);
      this.beatRing.setColor(this.isBright() ? 0xaef3ff : this.onBeat() ? 0x3cdc5a : 0x22d3ee);
    }
    if (this.eddies) {
      const bright = this.isBright();
      for (let k = 0; k < EDDIES; k++) {
        const isNext = k === this.caught + 1;
        const done = k <= this.caught ? 0x3cdc5a : isNext ? (bright ? 0xaef3ff : this.onBeat() ? 0x3cdc5a : 0xffd23f) : 0x2a6f80;
        const s = isNext ? (bright ? 1.35 : this.onBeat() ? 1.1 : 0.85) : 0.9; // batch base adds x4
        _m.makeScale(s, s, s); _m.setPosition(this.ex[k], this.waterY + 0.12, this.ez[k]);
        this.eddies.setMatrixAt(k, _m);
        this.eddies.setColorAt(k, _c.setHex(done));
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.running) this.runTime += d;
    this.updateRaft(d);
    // 1 Hz beat check: swirl + HUD refresh
    this.acc1 += dt;
    if (this.acc1 >= 1) {
      this.acc1 -= 1;
      this.beatTick++;
      const h = this.game.gfx.timeOfDay;
      if (this.prevH >= 0 && h < this.prevH && this.game.time - this.lastDay > 300) this.lastDay = this.game.time;
      this.prevH = h;
      if (this.running) {
        if (this.runTime - this.lastPaddleAt > 4.8 && !this.swirlWarned) {
          this.swirlWarned = true;
          this.progress = Math.max(0, Math.floor(this.progress)); // swirled back to the last eddy
          this.timeLeft = Math.max(0, this.timeLeft - 10);
          this.lastPaddleAt = this.runTime;
          this.game.hud.toast('SWIRL!', '-10 seconds - paddle on the beat');
        }
      }
    }
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x + 42) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'raft-eddy-start', x: -42, y: this.groundY + 1, z: CZ, r: 6, priority: 3,
            label: `Ride the eddies - ${PAY.gig} dollars`,
            act: () => this.start(),
          });
        }
      }
      this.setHud('');
      this.game.frameBlips.push(this.blip);
      return;
    }
    // running: paddles are tap offers anywhere near the course (phones)
    (this.game as any).interact?.offer({
      id: 'raft-eddy-paddle', x: CX, y: this.waterY + 1, z: CZ, r: 120, priority: 4,
      label: this.onBeat() ? 'PADDLE - ON THE BEAT!' : 'Paddle...', act: () => this.paddle(),
    });
    this.game.frameBlips.push(this.blip);
    // current carries you hands-free; rain strengthens it
    this.progress += d * (this.raining() ? 0.075 : 0.05);
    const whole = Math.floor(this.progress);
    if (whole > this.caught && whole <= NEED) {
      this.caught = whole;
      if (this.pendingBright && this.runTime - this.lastPaddleAt < 2) {
        this.brightCatches++;
        this.game.hud.toast(`BEAT CATCH x2 - EDDY ${this.caught} OF ${NEED}`, 'Caught on the bright pulse');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7 });
      } else {
        this.game.hud.toast(`EDDY ${this.caught} OF ${NEED}`, 'The current carries you on');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55 });
      }
      this.pendingBright = false;
    }
    this.timeLeft = Math.max(0, this.timeLeft - d);
    if (this.caught >= NEED) { this.finish(true, ''); return; }
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
    if (this.game.dead) { this.finish(false, 'Run over'); return; }
    const beat = this.isBright() ? 'BRIGHT! x2' : this.onBeat() ? 'BEAT!' : 'wait...';
    this.setHud(`EDDIES ${this.caught}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${beat}${this.brightCatches ? ` x2:${this.brightCatches}` : ''}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, eddies: this.caught, brightCatches: this.brightCatches, bright: this.isBright(), timeLeft: Math.ceil(this.timeLeft), progress: this.progress, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.eddies?.dispose();
    this.beatRing?.remove();
    this.lampMat.dispose();
    this.fireMat.dispose();
    this.hud?.remove();
    delete (this.game as any).raftEddyRhythm;
  }
}
