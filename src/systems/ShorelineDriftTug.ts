import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -520, CZ = -740;
const NEAR = 300;
const GOAL = 4, RUN_T = 300, PENALTY = 10;
const OPEN_H = 9, CLOSE_H = 17;

export class ShorelineDriftTug implements System {
  static anchor = { x: CX, z: CZ, r: 150 };

  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#3cdcff', size: 8 };

  private gy = 11;
  private waterZ = CZ + 12;   // first water south (+z) of the stall, or fallback
  private shoreZ = CZ;         // 12 m off the waterline when water is found
  private offshoreZ = CZ + 30;
  private log: THREE.Mesh | null = null;
  private logGeo: THREE.BufferGeometry | null = null;
  private ring: InstHandle | null = null;
  private crates: InstBatch | null = null;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _s = new THREE.Vector3();
  private _e = new THREE.Euler();

  private active = false;
  private grabbed = false;
  private done = 0;
  private timeLeft = RUN_T;
  private logZ = 0;
  private swellT = 0;
  private period = 8;
  private lastPhase = -1;
  private lastRingColor = -1;

  constructor(private game: Game) {
    (game as any).shorelineDriftTug = this;
    this.group.name = 'shoreline-drift-tug';
    game.gfx.scene.add(this.group);
    this.gy = this.groundAt(CX, CZ);
    this.findWaterline();
    this.shoreZ = Math.min(this.waterZ - 12, CZ + 4);
    this.offshoreZ = this.waterZ + 18;
    this.logZ = this.offshoreZ;
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud not ready */ }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'drift-tug', name: 'DRIFT TUG', glyph: 'D', bg: '#17607a',
        rows: () => [{ t: 'Shoreline Drift Tug', s: this.active ? `${this.done}/${GOAL} logs - ${Math.ceil(this.timeLeft)}s` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - haul ${GOAL} logs` }],
      });
    } catch { /* phone app optional */ }
  }

  private groundAt(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 11;
  }
  private isWater(x: number, z: number): boolean {
    try { return (this.game as any).city?.isWater?.(x, z) === true; } catch { return false; }
  }
  private findWaterline() {
    for (let d = 4; d <= 48; d += 4) if (this.isWater(CX, CZ + d)) { this.waterZ = CZ + d; return; }
    this.waterZ = CZ + 12;
  }

  private build() {
    const gy = this.groundAt(CX, this.shoreZ);
    props.add(this.group, 'stall', { x: CX, y: gy, z: this.shoreZ, rotY: Math.PI, text: 'DRIFT TUG', color: 0x1f8fb8 });
    props.add(this.group, 'lamp', { x: CX + 4.5, y: this.groundAt(CX + 4.5, this.shoreZ), z: this.shoreZ + 1.5, color: 0xffd27a });
    props.add(this.group, 'neon', { x: CX - 3, y: this.groundAt(CX - 3, this.shoreZ) + 3.6, z: this.shoreZ + 2.4, rotY: Math.PI, text: 'DRIFT', color: 0x35e0ff });
    props.add(this.group, 'barrels', { x: CX + 6.5, y: this.groundAt(CX + 6.5, this.shoreZ), z: this.shoreZ - 1, color: 0x1f8fb8 });
    props.add(this.group, 'bench', { x: CX - 6, y: this.groundAt(CX - 6, this.shoreZ), z: this.shoreZ - 1.5, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'cones', { x: CX + 2.5, y: this.groundAt(CX + 2.5, this.waterZ), z: this.waterZ, color: 0xff8a2a });

    // crate batch (R3): stacked shipping crates by the stall
    this.crates = inst.batch('box', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1.1, 1.1, 1.1) });
    const spots: [number, number, number, number][] = [
      [CX + 3.2, this.groundAt(CX + 3.2, this.shoreZ - 3.5) + 0.55, this.shoreZ - 3.5, 0.2],
      [CX + 4.5, this.groundAt(CX + 4.5, this.shoreZ - 3.5) + 0.55, this.shoreZ - 3.2, -0.15],
      [CX + 3.8, this.groundAt(CX + 3.8, this.shoreZ - 3.35) + 1.65, this.shoreZ - 3.35, 0.1],
      [CX - 4.8, this.groundAt(CX - 4.8, this.shoreZ - 3) + 0.55, this.shoreZ - 3, 0.3],
      [CX - 6, this.groundAt(CX - 6, this.shoreZ - 3) + 0.55, this.shoreZ - 3.4, -0.2],
      [CX - 5.4, this.groundAt(CX - 5.4, this.shoreZ - 3.2) + 1.65, this.shoreZ - 3.2, 0.05],
    ];
    for (let i = 0; i < spots.length; i++) {
      const [x, y, z, r] = spots[i];
      this._e.set(0, r, 0); this._q.setFromEuler(this._e);
      this._m.compose(new THREE.Vector3(x, y, z), this._q, this._s.set(1, 1, 1));
      this.crates.setMatrixAt(i, this._m);
      this.crates.setColorAt(i, i % 2 ? new THREE.Color(0x8a6a40) : new THREE.Color(0x5d7d8a));
    }

    // one drift log: tapered cylinder with bark tones, knot ring, rope end
    const parts: THREE.BufferGeometry[] = [];
    const trunk = new THREE.CylinderGeometry(0.42, 0.5, 5.2, 10).rotateZ(Math.PI / 2).toNonIndexed();
    parts.push(trunk);
    const knot = new THREE.CylinderGeometry(0.46, 0.46, 0.3, 10).rotateZ(Math.PI / 2).translate(-1.1, 0, 0).toNonIndexed();
    parts.push(knot);
    const stub = new THREE.CylinderGeometry(0.12, 0.16, 0.7, 7).translate(2.9, 0.15, 0.1).toNonIndexed();
    parts.push(stub);
    const geo = this.merge(parts);
    if (geo) {
      this.logGeo = geo;
      this.log = new THREE.Mesh(geo, mats.std({ color: 0x7a5230, roughness: 0.9 }));
      this.log.castShadow = false;
      this.log.position.set(CX, this.groundAt(CX, this.logZ) + 0.5, this.logZ);
      this.group.add(this.log);
    }
    this.ring = inst.add('ring', { x: CX, y: this.groundAt(CX, this.waterZ) + 0.15, z: this.waterZ, scale: 3, color: 0x35e0ff, owner: this.group });
  }

  private merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
    // manual merge: all parts already toNonIndexed, same attributes (position/normal/uv)
    let total = 0;
    for (const p of parts) total += p.attributes.position.count;
    const pos = new Float32Array(total * 3), nor = new Float32Array(total * 3), uv = new Float32Array(total * 2);
    let o = 0;
    for (const p of parts) {
      const n = p.attributes.position.count;
      pos.set(p.attributes.position.array as Float32Array, o * 3);
      nor.set(p.attributes.normal.array as Float32Array, o * 3);
      if (p.attributes.uv) uv.set(p.attributes.uv.array as Float32Array, o * 2);
      o += n; p.dispose();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    return g;
  }

  private open(): boolean {
    const h = this.game.gfx?.timeOfDay ?? 12;
    return h >= OPEN_H && h < CLOSE_H;
  }
  private phase(): number { return this.period > 0 ? (this.game.time % this.period) / this.period : 0; }
  private isCrest(p: number) { return p < 0.35; }
  private wind(): number {
    const w = (this.game as any).weather?.cur?.wind;
    return typeof w === 'number' && Number.isFinite(w) ? Math.max(0, Math.min(1, w)) : 0.15;
  }

  private startRun() {
    if (this.active) return;
    this.active = true; this.done = 0; this.timeLeft = RUN_T; this.grabbed = false;
    this.logZ = this.offshoreZ;
    this.game.bus.emit('mission', { kind: 'start', id: 'shoreline-drift-tug', text: 'Haul 4 drift logs ashore' });
    this.game.hud.toast('DRIFT TUG', `Haul ${GOAL} logs - grab on the crest`);
  }
  private endRun(ok: boolean) {
    this.active = false; this.grabbed = false;
    this.logZ = this.offshoreZ;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'drift tug' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'shoreline-drift-tug' });
      this.game.hud.toast('ASHORE!', `+${PAY.gig} dollars - 4 logs hauled`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shoreline-drift-tug' });
      this.game.hud.toast('TIDE WINS', 'The swell pushed the logs back out');
    }
    this.setHud('');
  }
  private haulCheck() {
    if (this.logZ <= this.shoreZ + 1) {
      this.done++; this.grabbed = false;
      this.game.hud.toast('LOG ASHORE', `${this.done}/${GOAL} logs`);
      if (this.done >= GOAL) this.endRun(true);
      else { this.logZ = this.offshoreZ; (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 }); }
    } else if (this.logZ > this.offshoreZ + 0.5) {
      this.grabbed = false;
      this.game.hud.toast('LOG SLIPPED', 'It rode back out - grab on the crest');
    }
  }

  private grab() {
    if (!this.active) this.startRun();
    const p = this.phase();
    if (!this.isCrest(p)) {
      this.timeLeft -= PENALTY;
      this.game.hud.toast('CREST MISSED', `-${PENALTY}s - wait for the swell crest`);
    }
    this.grabbed = true;
    this.swellT = 0;
  }
  private haul() {
    if (!this.grabbed) return;
    const p = this.phase();
    if (this.isCrest(p)) {
      this.logZ -= 4;
      this.game.hud.toast('CREST HAUL', 'The swell is doing the work');
    } else {
      this.logZ += 2;
      this.timeLeft -= PENALTY;
      this.game.hud.toast('TROUGH HAUL', `-${PENALTY}s - it dragged back out`);
    }
    this.haulCheck();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;

    const p = this.game.player?.position;
    const onFoot = !this.game.player?.vehicle && !this.game.dead;
    const open = this.open();

    if (open) this.game.frameBlips.push(this.blip);

    // swell state (cheap, every frame only for ring/log bob)
    const ph = this.phase();
    if (this.log) {
      const baseY = this.groundAt(CX, this.logZ);
      this.log.position.set(CX + Math.sin(this.game.time * 0.5) * 0.6, baseY + 0.5 + Math.sin(this.game.time * 1.4) * 0.12, this.logZ);
      this.log.rotation.y = Math.sin(this.game.time * 0.3) * 0.15;
    }
    const rc = this.isCrest(ph) ? 0x3cdc5a : ph < 0.7 ? 0xff5533 : 0x35e0ff;
    if (rc !== this.lastRingColor) { this.lastRingColor = rc; this.ring?.setColor(rc); }
    if (this.ring && ph !== this.lastPhase) { this.lastPhase = ph; this.ring.set(CX, this.groundAt(CX, this.waterZ) + 0.15, this.waterZ + Math.sin(ph * Math.PI * 2) * 1.2, 3); }

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endRun(false); }
      else {
        this.setHud(`DRIFT TUG ${this.done}/${GOAL} - ${Math.ceil(this.timeLeft)}s - ${this.isCrest(ph) ? 'CREST: HAUL!' : ph < 0.7 ? 'TROUGH: HOLD' : 'SWELL RISING'}`);
        // 1 Hz swell check only while a tug is grabbed
        if (this.grabbed) {
          this.swellT += dt;
          if (this.swellT >= 1) {
            this.swellT = 0;
            this.period = 8 - this.wind() * 2; // stronger weather -> faster swell
            if (this.isCrest(ph)) this.logZ -= 3;
            else if (ph < 0.7) this.logZ += 2; // trough drags it back out
            else this.logZ -= 1;
            this.haulCheck();
          }
        }
      }
    } else if (open && onFoot && p && (p.x - CX) ** 2 + (p.z - this.shoreZ) ** 2 < 81) {
      this.setHud('DRIFT TUG - grab the log on the crest');
    } else if (!this.active) this.setHud('');

    // one offer: grab when loose, haul when holding (tap or E)
    if (open && onFoot && p && (p.x - CX) ** 2 + (p.z - this.logZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'shoreline-drift-tug', x: CX, y: 1, z: this.logZ, r: 6, priority: 3,
        label: this.grabbed ? (this.isCrest(ph) ? 'Haul! Crest' : 'Haul (trough - risky)') : 'Grab the drift log',
        act: () => (this.grabbed ? this.haul() : this.grab()),
      });
    }
  }

  stop() { if (this.active) this.endRun(false); }
  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, done: this.done, grabbed: this.grabbed, logZ: Math.round(this.logZ), open: this.open(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)), waterZ: this.waterZ, shoreZ: this.shoreZ };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && m.geometry !== this.logGeo) m.geometry.dispose(); });
    if (this.logGeo) this.logGeo.dispose();
    this.ring?.remove(); this.ring = null;
    this.crates?.dispose(); this.crates = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).shorelineDriftTug;
  }
}
