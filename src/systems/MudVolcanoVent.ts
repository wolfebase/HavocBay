import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 630, CZ = -425;
const VENT_X = 642, VENT_Z = -425;
const NEAR = 300;
const GOAL = 4, RUN_TIME = 300;
const OPEN_H = 10, CLOSE_H = 18;
const TAPS_PER_JUG = 4;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

export class MudVolcanoVent implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private running = false;
  private jugs = 0;
  private fill = 0;
  private timeLeft = RUN_TIME;
  private phase = 0;
  private drain = 0;
  private lastTapAt = -10;
  private lockout = 0;
  private blowouts = 0;
  private fallTaps = 0;
  private tickAcc = 0;
  private elapsed = 0;
  private gy = 0;
  private stallY = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: VENT_X, z: VENT_Z, color: '#ff9a3d', size: 9 };
  private ring!: InstHandle;
  private beam!: InstHandle;
  private mudMat = mats.uniqueBasic({ color: 0x8a4a1f, transparent: true, opacity: 0.92 });
  private steam!: InstBatch;
  private jugBatch!: InstBatch;

  constructor(private game: Game) {
    (game as any).mudVolcanoVent = this;
    this.group.name = 'mud-volcano-vent';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(VENT_X, VENT_Z); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    try { const y = this.game.city.heightAt(VENT_X, VENT_Z - 12); if (Number.isFinite(y)) this.stallY = y; } catch { this.stallY = this.gy; }
    this.build();
    this.refreshJugs();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb37a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* streamed out */ }
    return this.gy;
  }

  private raining(): boolean {
    const w = (this.game as any).weather as { raining?: boolean; name?: string; cur?: { rain?: number } } | undefined;
    return !!w && (w.raining === true || w.name === 'rain' || w.name === 'storm' || (typeof w.cur?.rain === 'number' && w.cur.rain > 0.3));
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  busy(): boolean { return this.running; }

  private build() {
    const gy = this.gy;
    // One volcano: cone + crater rim + vent pipe merged into a single mesh.
    const parts: THREE.BufferGeometry[] = [];
    const cone = new THREE.CylinderGeometry(1.25, 7.2, 3.2, 14); cone.translate(0, 1.6, 0); parts.push(cone);
    const rim = new THREE.CylinderGeometry(1.7, 1.3, 0.55, 14); rim.translate(0, 3.35, 0); parts.push(rim);
    const pipe = new THREE.CylinderGeometry(0.18, 0.22, 1.7, 8); pipe.translate(1.55, 0.85, 0.4); parts.push(pipe);
    const cap = new THREE.SphereGeometry(0.3, 8, 6); cap.translate(1.55, 1.75, 0.4); parts.push(cap);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const rock = new THREE.Mesh(geo, mats.std({ color: 0x6b4a33, roughness: 0.95 }));
      rock.castShadow = false; rock.receiveShadow = true;
      rock.position.set(VENT_X, gy, VENT_Z);
      rock.matrixAutoUpdate = false; rock.updateMatrix();
      this.group.add(rock);
    }
    // Scattered mud rocks, one merged mesh.
    const rocks: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const g = new THREE.DodecahedronGeometry(0.28 + (i % 3) * 0.12, 0);
      g.translate(Math.cos(a) * (4.6 + (i % 2) * 0.8), 0.18, Math.sin(a) * (4.6 + (i % 2) * 0.8));
      rocks.push(g);
    }
    const rgeo = mergeGeometries(rocks, false);
    rocks.forEach((g) => g.dispose());
    if (rgeo) {
      const mesh = new THREE.Mesh(rgeo, mats.std({ color: 0x7a5a40, roughness: 1 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.position.set(VENT_X, gy, VENT_Z);
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Glowing mud pool in the crater.
    const pool = new THREE.Mesh(new THREE.CircleGeometry(1.1, 20).rotateX(-Math.PI / 2), this.mudMat);
    pool.position.set(VENT_X, gy + 3.68, VENT_Z);
    pool.receiveShadow = false;
    this.group.add(pool);
    // Dressing: stall, lamp and neon 12 m off the flat.
    props.add(this.group, 'stall', { x: VENT_X, y: this.stallY, z: VENT_Z - 12, rotY: 0, text: 'MUD JUGS', color: 0xff8a3d });
    props.add(this.group, 'lamp', { x: VENT_X - 4, y: gy, z: VENT_Z - 4, color: 0xffd23f });
    props.add(this.group, 'neon', { x: VENT_X - 1, y: gy + 4.2, z: VENT_Z - 8.5, rotY: 0, text: 'VENT', color: 0xff8a3d });
    props.add(this.group, 'crates', { x: VENT_X + 5, y: gy, z: VENT_Z - 11, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: VENT_X - 6.5, y: gy, z: VENT_Z - 9, rotY: -0.2, color: 0x8a4a1f });
    props.add(this.group, 'bench', { x: VENT_X + 3.5, y: gy, z: VENT_Z + 4.5, rotY: Math.PI, color: 0x8a6a40 });
    this.ring = inst.add('ring', { x: VENT_X, y: gy + 0.07, z: VENT_Z, scale: 3.2, color: 0xff9a3d, owner: this.group });
    this.beam = inst.add('beam', { x: VENT_X + 1.55, y: gy + 1.7, z: VENT_Z + 0.4, sx: 0.5, sy: 1.4, sz: 0.5, color: 0xff9a3d, owner: this.group });
    this.steam = inst.batch('orb', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45), color: 0xd8c8b8 });
    this.jugBatch = inst.batch('box', GOAL, { owner: this.group, base: new THREE.Matrix4().makeScale(0.38, 0.55, 0.38) });
  }

  private refreshJugs() {
    for (let i = 0; i < GOAL; i++) {
      _q.setFromAxisAngle(_up, i * 0.4);
      _p.set(VENT_X - 4 + i * 1.3, this.gy + 0.3, VENT_Z + 4.6);
      _s.set(1, 1, 1);
      _m.compose(_p, _q, _s);
      this.jugBatch.setMatrixAt(i, _m);
      const filled = i < this.jugs || (i === this.jugs && this.fill >= 1);
      const partial = i === this.jugs && this.fill > 0 && this.fill < 1;
      this.jugBatch.setColorAt(i, _c.setHex(filled ? 0xffb84d : partial ? 0xcc7a33 : 0x8a6a40));
    }
    this.jugBatch.visible = true;
  }

  private pressure(): number {
    const target = 0.5 + 0.5 * Math.sin(this.phase);
    return Math.max(0.05, Math.min(1, target - this.drain));
  }

  private rising(): boolean { return Math.cos(this.phase) > 0; }

  start() {
    if (this.disposed || this.running) return;
    if (!this.open()) { this.game.hud.toast('VENT CLOSED', `The vent runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const p = this.game.player;
    if (!p || p.vehicle) { this.game.hud.toast('ON FOOT', 'Park up and tap the vent on foot'); return; }
    this.running = true; this.jugs = 0; this.fill = 0; this.timeLeft = RUN_TIME;
    this.phase = -Math.PI / 2; this.drain = 0; this.lockout = 0; this.blowouts = 0; this.fallTaps = 0; this.tickAcc = 0;
    this.refreshJugs();
    this.game.bus.emit('mission', { kind: 'start', id: 'mud-volcano-vent', text: 'Fill 4 mud jugs - tap on the rise only' });
    this.game.hud.toast('VENT OPEN', `Fill ${GOAL} jugs in ${RUN_TIME / 60} min - tap on the rise, wait on the fall`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
  }

  private blowout() {
    this.blowouts++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.fill = 0; this.drain = 0.6; this.lockout = 1.5;
    try { (this.game as any).wanted?.addHeat?.(30); } catch { /* wanted optional */ }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.8, position: _p.set(VENT_X, this.gy + 2, VENT_Z) });
    this.game.hud.toast('BLOWOUT!', 'Too fast - the crater buries the jug, -10 seconds');
    this.refreshJugs();
  }

  private tap() {
    if (!this.running) { this.start(); return; }
    if (this.lockout > 0) return;
    if (this.game.time - this.lastTapAt < 1) { this.blowout(); return; }
    this.lastTapAt = this.game.time;
    if (this.rising()) {
      this.drain += 0.22;
      this.fill += 0.25;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(VENT_X, this.gy + 2, VENT_Z) });
      if (this.fill >= 1) {
        this.fill = 0; this.jugs++;
        this.game.hud.toast(`JUG ${this.jugs}/${GOAL}`, this.jugs >= GOAL ? 'All jugs full' : 'Jug sealed - next one');
        this.refreshJugs();
        if (this.jugs >= GOAL) {
          this.running = false;
          this.game.bus.emit('cash', { amount: PAY.big, reason: 'mud volcano vent' });
          this.game.bus.emit('mission', { kind: 'pass', id: 'mud-volcano-vent' });
          this.game.hud.toast('FOUR JUGS FILLED', `+${PAY.big} dollars${this.blowouts === 0 ? ' - no blowout' : ''}`);
          this.setHud('');
        }
      }
    } else {
      this.fallTaps++;
      this.drain += 0.08;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('ON THE FALL', 'Wait for the rise - -10 seconds');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private tick() {
    const p = this.pressure();
    this.beam.setTRS(VENT_X + 1.55, this.gy + 1.7, VENT_Z + 0.4, 0.5, this.rising() ? 0.3 + p * 2.6 : 0.3 + p * 1.4, 0.5);
    this.beam.setColor(this.rising() ? 0x3ddc84 : 0xff5544);
    this.ring.setColor(this.rising() ? 0x3ddc84 : 0xff5544);
    this.mudMat.opacity = 0.82 + p * 0.18;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.elapsed += dt;
    // Steam puffs off the crater, always visible when near so the spot reads.
    for (let i = 0; i < 6; i++) {
      const t = ((this.elapsed * 0.45 + i / 6) % 1);
      _q.identity();
      _p.set(VENT_X + Math.sin(i * 2.1 + this.elapsed) * 0.5, this.gy + 3.8 + t * 3.2, VENT_Z + Math.cos(i * 1.7) * 0.5);
      _s.set(0.6 + t * 1.4, 0.6 + t * 1.4, 0.6 + t * 1.4);
      _m.compose(_p, _q, _s);
      this.steam.setMatrixAt(i, _m);
      this.steam.setColorAt(i, _c.setHex(this.running && this.rising() ? 0xffd9a8 : 0xd8c8b8));
    }
    this.steam.visible = true;
    if (this.running) {
      this.timeLeft -= dt;
      if (this.lockout > 0) this.lockout -= dt;
      const period = this.raining() ? 7.5 : 6.5;
      this.phase += dt * (Math.PI * 2 / period);
      this.drain = Math.max(0, this.drain - dt * (this.raining() ? 0.03 : 0.05));
      this.tickAcc += dt;
      if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.tick(); }
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const mm = Math.floor(secs / 60), ss = String(secs % 60).padStart(2, '0');
      this.setHud(`JUG ${this.jugs}/${GOAL} - ${Math.round(this.pressure() * 100)}% ${this.rising() ? 'RISE - TAP' : 'FALL - WAIT'} - ${mm}:${ss}${this.raining() ? ' - RAIN' : ''}`);
      if (this.timeLeft <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'mud-volcano-vent' });
        this.game.hud.toast('TIME UP', `Only ${this.jugs} of ${GOAL} jugs filled`);
        this.stop();
        return;
      }
    } else {
      this.ring.setColor(0xff9a3d);
    }
    const p = this.game.player;
    if (p && !this.game.dead && !p.vehicle) {
      const nearVent = (p.position.x - VENT_X) ** 2 + (p.position.z - VENT_Z) ** 2 < 49;
      if (nearVent) {
        if (this.running) {
          (this.game as any).interact?.offer({
            id: 'mud-volcano-vent', x: VENT_X, y: this.gy + 2, z: VENT_Z, r: 6, priority: 4,
            label: `Tap vent - ${this.rising() ? 'RISE' : 'FALL'} - jug ${this.jugs + 1}/${GOAL}`,
            act: () => this.tap(),
          });
        } else if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'mud-volcano-vent', x: VENT_X, y: this.gy + 2, z: VENT_Z, r: 6, priority: 3,
            label: `Start venting - ${GOAL} jugs pays ${PAY.big} dollars`,
            act: () => this.start(),
          });
          this.setHud(`VENT - ${GOAL} jugs in ${RUN_TIME / 60} min pays ${PAY.big} dollars`);
        } else {
          this.setHud(`VENT opens ${OPEN_H}:00-${CLOSE_H}:00`);
        }
      } else if (!this.running) this.setHud('');
    } else if (!this.running) this.setHud('');
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      jugs: this.jugs, fill: Math.round(this.fill * 100) / 100, pressure: Math.round(this.pressure() * 100) / 100,
      rising: this.rising(), open: this.open(), raining: this.raining(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      blowouts: this.blowouts, fallTaps: this.fallTaps, x: VENT_X, z: VENT_Z,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.mudMat.dispose();
    this.ring?.remove();
    this.beam?.remove();
    this.steam?.dispose();
    this.jugBatch?.dispose();
    this.hud?.remove();
    delete (this.game as any).mudVolcanoVent;
  }
}
