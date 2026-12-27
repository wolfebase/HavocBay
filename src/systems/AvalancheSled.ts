import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 930, CZ = -1963;
const NEAR = 300;
const RUN_TIME = 300;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _c = new THREE.Color();

interface Pt { x: number; z: number; y: number; heading: number }

export class AvalancheSled implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private path: Pt[] = [];
  private totalLen = 0;
  private sled = new THREE.Group();
  private sledGeos: THREE.BufferGeometry[] = [];
  private checks!: InstBatch;
  private wave!: InstBatch;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private running = false;
  private runT = 0;
  private s = 0;
  private speed = 0;
  private waveS = -25;
  private waveSpeed = 0;
  private brakeAcc = 0;
  private brakeHeld = false;
  private holdT = 0;
  private touchCd = 0;
  private lat = 0;
  private windBase = 0;
  private windPhase = 0;
  private windNow = 0;
  private offCd = 0;
  private landingHot = false;
  private lastSwitch = 0;
  private switches = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7fe7ff', size: 9 };
  private startY = 95;

  constructor(private game: Game) {
    (game as any).avalancheSled = this;
    this.group.name = 'avalanche-sled';
    game.gfx.scene.add(this.group);
    this.buildPath();
    this.buildStart();
    this.buildSled();
    this.buildMarkers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 95;
  }

  private buildPath() {
    // 4 switchbacks: alternate in x, descend in +z. Start 12 m off the summit track line.
    const corners: [number, number][] = [[CX, CZ], [CX + 40, CZ + 48], [CX - 38, CZ + 96], [CX + 36, CZ + 144], [CX - 4, CZ + 192]];
    this.path.push({ x: corners[0][0], z: corners[0][1], y: this.ground(corners[0][0], corners[0][1]), heading: Math.atan2(corners[1][0] - corners[0][0], corners[1][1] - corners[0][1]) });
    this.startY = this.path[0].y;
    for (let i = 1; i < corners.length; i++) {
      const [x0, z0] = corners[i - 1], [x1, z1] = corners[i];
      const len = Math.hypot(x1 - x0, z1 - z0);
      const steps = Math.max(2, Math.round(len / 4));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps, x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
        this.path.push({ x, z, y: this.ground(x, z), heading: Math.atan2(x1 - x0, z1 - z0) });
      }
    }
    for (let i = 1; i < this.path.length; i++) this.totalLen += Math.hypot(this.path[i].x - this.path[i - 1].x, this.path[i].z - this.path[i - 1].z);
  }

  private posAt(s: number): Pt {
    const p = this.path;
    if (s <= 0) return p[0];
    let acc = 0;
    for (let i = 1; i < p.length; i++) {
      const seg = Math.hypot(p[i].x - p[i - 1].x, p[i].z - p[i - 1].z);
      if (acc + seg >= s) {
        const t = seg === 0 ? 0 : (s - acc) / seg;
        return { x: p[i - 1].x + (p[i].x - p[i - 1].x) * t, z: p[i - 1].z + (p[i].z - p[i - 1].z) * t, y: p[i - 1].y + (p[i].y - p[i - 1].y) * t, heading: p[i].heading };
      }
      acc += seg;
    }
    return p[p.length - 1];
  }

  private buildStart() {
    const gy = this.startY;
    const gz = CZ - 12; // dressing 12 m off the summit track, facing the first leg
    props.add(this.group, 'gantry', { x: CX, y: this.ground(CX, gz), z: gz, rotY: 0, text: 'SLED', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 7, y: this.ground(CX - 7, gz + 2), z: gz + 2, rotY: 0.35 });
    props.add(this.group, 'crates', { x: CX + 7.5, y: this.ground(CX + 7.5, gz + 2), z: gz + 2, rotY: -0.25 });
    props.add(this.group, 'neon', { x: CX + 1.5, y: this.ground(CX + 1.5, gz - 2) + 4.2, z: gz - 2, text: 'SLED', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 5.5, y: this.ground(CX - 5.5, gz - 3), z: gz - 3 });
    props.add(this.group, 'cones', { x: CX + 4, y: this.ground(CX + 4, gz + 4), z: gz + 4, rotY: 0.1 });
    this.startRing = inst.add('ring', { x: CX, y: gy + 0.08, z: CZ, scale: 3, color: 0x35e0ff, owner: this.group });
  }

  private buildSled() {
    const parts: THREE.BufferGeometry[] = [];
    const board = new THREE.BoxGeometry(2.1, 0.12, 0.7).toNonIndexed(); board.translate(0, 0.28, 0); parts.push(board);
    const nose = new THREE.ConeGeometry(0.36, 0.9, 4).toNonIndexed(); nose.rotateZ(Math.PI / 2); nose.rotateY(Math.PI / 4); nose.translate(1.45, 0.28, 0); parts.push(nose);
    for (const dz of [-0.32, 0.32]) {
      const runner = new THREE.BoxGeometry(2.6, 0.06, 0.1).toNonIndexed(); runner.translate(0, 0.06, dz); parts.push(runner);
      const riser = new THREE.BoxGeometry(0.08, 0.22, 0.1).toNonIndexed(); riser.translate(-1.15, 0.16, dz); parts.push(riser);
    }
    const bar = new THREE.BoxGeometry(0.08, 0.08, 1.1).toNonIndexed(); bar.translate(-0.7, 0.72, 0); parts.push(bar);
    const post = new THREE.BoxGeometry(0.08, 0.45, 0.08).toNonIndexed(); post.translate(-0.7, 0.48, 0); parts.push(post);
    const torso = new THREE.BoxGeometry(0.5, 0.75, 0.38).toNonIndexed(); torso.translate(-0.15, 0.85, 0); torso.rotateZ(-0.25); parts.push(torso);
    const head = new THREE.SphereGeometry(0.18, 8, 6).toNonIndexed(); head.translate(-0.05, 1.35, 0); parts.push(head);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.sledGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xe8382a, roughness: 0.5, metalness: 0.2 }));
      mesh.castShadow = false;
      this.sled.add(mesh);
      const padGeo = new THREE.BoxGeometry(0.7, 0.1, 0.55); this.sledGeos.push(padGeo);
      const pad = new THREE.Mesh(padGeo, mats.basic({ color: 0xffe9a8 })); pad.position.set(-0.1, 0.38, 0); this.sled.add(pad);
    }
    this.sled.name = 'avalanche-sled';
    this.sled.visible = false;
    this.group.add(this.sled);
  }

  private buildMarkers() {
    // One ring per switchback corner (4), one wave batch of snow chunks.
    this.checks = inst.batch('ring', 4, { owner: this.group, color: 0x7fe7ff });
    const corners = [this.path[Math.floor(this.path.length * 0.25)], this.path[Math.floor(this.path.length * 0.5)], this.path[Math.floor(this.path.length * 0.75)], this.path[this.path.length - 1]];
    for (let i = 0; i < 4; i++) {
      const c = corners[i];
      _p.set(c.x, c.y + 0.08, c.z); _s.set(2.4, 1, 2.4); _m.compose(_p, _q, _s);
      this.checks.setMatrixAt(i, _m);
    }
    this.wave = inst.batch('sphere', 14, { owner: this.group, color: 0xdff4ff });
    this.wave.visible = false;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 17;
  }

  private snowy(): boolean {
    try {
      const w = (this.game as any).weather;
      return w?.name === 'rain' || w?.name === 'storm' || w?.name === 'fog' || (typeof w?.cur?.rain === 'number' && w.cur.rain > 0.3);
    } catch { return false; }
  }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.running || !this.open()) return;
    const p = this.game.player;
    if (!p || p.vehicle || (this.game as any).dead) return;
    this.running = true;
    this.runT = RUN_TIME; this.s = 0; this.speed = 3; this.waveS = -25; this.waveSpeed = 2;
    this.brakeHeld = false; this.holdT = 0; this.touchCd = 0; this.lastSwitch = 0; this.switches = 0;
    this.lat = 0; this.windBase = (0.75 + Math.random() * 0.45) * (Math.random() < 0.5 ? -1 : 1); this.windPhase = Math.random() * Math.PI * 2; this.windNow = this.windBase; this.offCd = 0; this.landingHot = false;
    this.sled.visible = true;
    try { this.game.bus.emit('mission', { kind: 'start', id: 'avalanche-sled', text: 'Ride the cross-wind down 4 switchbacks, brake into the landing ring' }); } catch { /* optional */ }
    this.game.hud.toast('AVALANCHE SLED', `4 switchbacks in 5 minutes - pays ${PAY.big} dollars. Steer against the wind, hold brake for the ring`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.sled.visible = false;
    this.wave.visible = false;
    this.landingHot = false;
    this.setLandingRing(false);
    this.setHud('');
    try { this.game.bus.emit('mission', { kind: 'fail', id: 'avalanche-sled' }); } catch { /* optional */ }
  }

  private finish(win: boolean, missed = false) {
    const wasRunning = this.running;
    this.running = false;
    this.sled.visible = false;
    this.wave.visible = false;
    this.landingHot = false;
    this.setLandingRing(false);
    this.setHud('');
    if (!wasRunning) return;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'avalanche sled descent' });
      this.game.hud.toast('IN THE LANDING RING', `+${PAY.big} dollars - wind fought, ring banked`);
      try { this.game.bus.emit('mission', { kind: 'pass', id: 'avalanche-sled' }); } catch { /* optional */ }
    } else {
      this.game.hud.toast('AVALANCHE SLED', missed ? (this.speed > 14 ? 'Too fast for the ring - hold the brake' : 'Missed the landing ring - steer back to centre') : 'The wave took the run');
      try { this.game.bus.emit('mission', { kind: 'fail', id: 'avalanche-sled' }); } catch { /* optional */ }
    }
  }

  private brakeCheck() {
    // 10 Hz only: a hold is a real brake (decel is applied per frame in update);
    // releasing after a dab feathers the wave back.
    const held = !!(this.game as any).input?.down?.('Space') || !!(this.game as any).input?.down?.('KeyS');
    if (held) {
      this.holdT += 0.1;
    } else {
      if (this.brakeHeld && this.holdT >= 0.1) {
        this.waveSpeed = Math.max(1, this.waveSpeed - 2.2);
        this.speed = Math.max(4, this.speed - 1.2);
      }
      this.holdT = 0;
    }
    this.brakeHeld = held;
  }

  private setLandingRing(hot: boolean, pulse = 0) {
    if (!this.checks) return;
    const c = this.path[this.path.length - 1];
    if (!c) return;
    const sc = hot ? 3.2 + pulse * 0.35 : 2.4;
    _p.set(c.x, c.y + 0.08, c.z); _s.set(sc, 1, sc); _q.identity();
    _m.compose(_p, _q, _s);
    this.checks.setMatrixAt(3, _m);
    _c.setHex(hot ? 0xffd23f : 0x7fe7ff);
    this.checks.setColorAt(3, _c);
    this.checks.instanceMatrix.needsUpdate = true;
  }

  private updateWave(dt: number) {
    const snow = this.snowy();
    const target = this.speed * (snow ? 0.94 : 0.86) + (this.brakeHeld ? 1.2 : 0);
    this.waveSpeed += (target - this.waveSpeed) * Math.min(1, dt * 0.8);
    this.waveS += this.waveSpeed * dt;
    const gap = this.s - this.waveS;
    this.touchCd -= dt;
    if (gap < 3 && this.touchCd <= 0) {
      this.touchCd = 2;
      this.runT -= 10;
      this.waveS = this.s - 10;
      this.game.hud.toast('WAVE TOUCH', 'Caught by the snow - costs 10 s');
    }
    this.wave.visible = true;
    const w = this.posAt(Math.max(0, this.waveS));
    for (let i = 0; i < 14; i++) {
      const a = i / 14 * Math.PI * 2 + this.game.time * 0.7;
      const r = 1.2 + (i % 3) * 0.9;
      _p.set(w.x + Math.cos(a) * r, w.y + 0.7 + (i % 4) * 0.35, w.z + Math.sin(a) * r);
      _s.set(1.1 + (i % 3) * 0.35, 0.8, 1.1 + (i % 3) * 0.35);
      _q.identity();
      _m.compose(_p, _q, _s);
      this.wave.setMatrixAt(i, _m);
    }
    _c.setHex(0xdff4ff);
    this.wave.setColorAt(0, _c);
    this.wave.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const open = this.open();
    if (open) this.game.frameBlips.push(this.blip);

    const p = this.game.player;
    if (!this.running) {
      if (open && p && !p.vehicle && !(this.game as any).dead && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'avalanche-sled-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Feather the sled down - 4 switchbacks pay ${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud('AVALANCHE SLED 10:00-17:00 - steer against the wind, hold brake for the ring');
      } else this.setHud('');
      return;
    }

    if (!p || p.vehicle || (this.game as any).dead) { this.stop(); return; }
    const d = Math.min(dt, 0.05);
    this.runT -= d;
    if (this.runT <= 0) { this.finish(false); return; }

    this.brakeAcc += d;
    if (this.brakeAcc >= 0.1) { this.brakeAcc = 0; this.brakeCheck(); }

    // Cross-wind pushes sideways, harder the faster you go; A/D steers back.
    // A brake hold slows you, which cuts the wind push and restores steering.
    this.windNow = Math.max(-1.4, Math.min(1.4, this.windBase * (0.78 + 0.32 * Math.sin(this.game.time * 0.6 + this.windPhase) + 0.18 * Math.sin(this.game.time * 1.9 + this.windPhase * 1.7))));
    const steer = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyA', 'KeyD') : 0;
    const push = this.windNow * (0.35 + this.speed * 0.115) * (this.brakeHeld ? 0.65 : 1);
    this.lat += (push + steer * Math.max(1.9, 3.4 - this.speed * 0.06)) * d;
    if (this.lat > 9) this.lat = 9; else if (this.lat < -9) this.lat = -9;
    this.offCd -= d;
    if (Math.abs(this.lat) > 6.5) {
      this.speed = Math.max(4.5, this.speed - 3 * d);
      if (this.offCd <= 0) { this.offCd = 4; this.game.hud.toast('OFF LINE', 'The wind has blown you off the track - steer back'); }
    }
    // Gravity gains speed downhill; each switchback corner adds a kick. Braking holds it.
    const pos = this.posAt(this.s);
    const next = this.posAt(Math.min(this.totalLen, this.s + 1));
    const drop = Math.max(0, pos.y - next.y);
    if (this.brakeHeld) this.speed = Math.max(4.5, this.speed - 12 * d);
    else {
      this.speed = Math.min(22, this.speed + (2.2 + drop * 22) * d);
      this.speed = Math.min(22, this.speed + 0.6 * d);
    }
    this.s += this.speed * d;
    const sw = Math.floor(this.s / (this.totalLen / 4));
    if (sw > this.lastSwitch && sw <= 4) {
      this.lastSwitch = sw; this.switches = sw;
      if (sw < 4) { this.speed = Math.min(22, this.speed + 2); this.game.hud.toast('SWITCHBACK', `${sw} of 4 - steer against the wind`); }
    }
    this.updateWave(d);
    const at = this.posAt(this.s);
    const rx = Math.cos(at.heading), rz = -Math.sin(at.heading);
    const px = at.x + rx * this.lat, pz = at.z + rz * this.lat;
    this.sled.position.set(px, at.y + 0.05, pz);
    this.sled.rotation.y = at.heading + this.lat * 0.03;
    this.sled.rotation.z = Math.sin(this.game.time * 6) * 0.04 + this.lat * 0.012;
    p.position.set(px, at.y + 1, pz);
    p.facing = at.heading;
    if (this.s >= this.totalLen) { this.finish(Math.abs(this.lat) <= 3.2 && this.speed <= 14, true); return; }
    const remain = this.totalLen - this.s;
    const hot = remain <= 60;
    if (hot !== this.landingHot) { this.landingHot = hot; this.setLandingRing(hot); }
    else if (hot) this.setLandingRing(true, 0.5 + 0.5 * Math.sin(this.game.time * 5));
    const arrow = this.windNow > 0.25 ? '>>>' : this.windNow < -0.25 ? '<<<' : '-';
    if (hot) this.setHud(`LANDING ${Math.ceil(remain)}m - WIND ${arrow} - hold brake, steer to ring`);
    else this.setHud(`SLED ${this.switches}/4 - ${Math.ceil(this.runT)}s - WIND ${arrow} - ${this.lat > 2.5 ? 'DRIFT R' : this.lat < -2.5 ? 'DRIFT L' : 'ON LINE'}`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, switches: this.switches, speed: Math.round(this.speed), waveGap: Math.round(this.s - this.waveS), open: this.open(), runT: Math.max(0, Math.ceil(this.runT)), lat: Math.round(this.lat * 10) / 10, wind: Math.round(this.windNow * 100) / 100, braking: this.brakeHeld };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.checks?.dispose(); this.wave?.dispose();
    this.startRing?.remove(); this.startRing = null;
    for (const g of this.sledGeos) g.dispose();
    this.sledGeos.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).avalancheSled;
  }
}
