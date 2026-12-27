/**
 * S2200 Canyon Echo Run - drive by the echo, not the sight.
 * A horn blast echoes off the canyon wall; the delay tells you how far
 * the next bend is. Long echo = brake, short echo = commit. Driving
 * blind into a bend (no horn, or a horn too late) costs 10 seconds.
 * Clear 4 bends in 5 minutes on the ridge track at (190,-1324) for
 * PAY.gig. Perf: 1 spawned car, 1 bend batch (R3), 1 blip, echo
 * checks only on horn input, camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';

// clearing: 80
const CX = 190, CZ = -1324;
const NEAR = 300;
const DURATION = 300;
const OPEN_H = 10, CLOSE_H = 18;
const ECHO_SPEED = 18; // m/s: scaled so delays are hearable (30 m -> 1.7 s)
const HORN_COOL = 1.6;
const LONG_M = 18;
const GATE_R = 7;
const BLIND_COST = 10;

// Ridge track heading north (-z), gentle slope: [x, z] of each bend gate.
const BENDS: readonly (readonly [number, number])[] = [
  [218, -1298], [164, -1332], [222, -1368], [186, -1406],
];
const START: readonly [number, number] = [190, -1276];
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = flat(new THREE.BoxGeometry(w, h, d));
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(g, hex);
}

export class CanyonEchoRun implements System {
  static anchor = { x: CX, z: CZ, r: 150 };

  private group = new THREE.Group();
  private startRing: InstHandle;
  private bends: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7fe7ff', size: 9 };
  private disposed = false;
  private car: Vehicle | null = null;
  private fallbackCar: THREE.Group | null = null;
  private baseY = 65;

  private running = false;
  private timeLeft = DURATION;
  private cleared = 0;
  private hornCool = 0;
  private brakeHold = 0;
  private hornAge = -1; // seconds since last horn, -1 = never this run
  private echoAt = -1;  // timeLeft value when pending echo arrives
  private echoDist = 0;
  private echoHeard = false; // echo for current bend arrived before gate
  private warnedLate = false;

  constructor(private game: Game) {
    (game as any).canyonEchoRun = this;
    this.group.name = 'canyon-echo-run';
    try { const y = game.city?.heightAt(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.baseY = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: this.baseY + 0.15, z: CZ, scale: 3, color: 0x7fe7ff, owner: this.group });
    this.bends = inst.batch('hoop', BENDS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.4, 1.4, 1.4) });
    for (let i = 0; i < BENDS.length; i++) {
      _m.makeTranslation(BENDS[i][0], this.yAt(BENDS[i][0], BENDS[i][1]) + 1.4, BENDS[i][1]);
      this.bends.setMatrixAt(i, _m);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9feaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private yAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.baseY;
  }

  private build() {
    // Canyon walls: merged rock slabs flanking the track, built once.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i <= 4; i++) {
      const z = START[1] - i * 34;
      const cx = 190 + Math.sin(i * 1.1) * 26;
      const y = this.yAt(cx, z);
      parts.push(box(46, 9 + (i % 2) * 4, 5, cx - 34, y + 4, z, 0x8a5a44, 0.15));
      parts.push(box(46, 10 + ((i + 1) % 2) * 4, 5, cx + 34, y + 4.5, z, 0x7d5240, -0.12));
      parts.push(box(3, 3, 3, cx - 34, y + 0.5, z + 6, 0x9c6b4e, 0.4));
      parts.push(box(3, 3, 3, cx + 34, y + 0.5, z - 6, 0x9c6b4e, -0.3));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Start dressing: gantry + neon + cones, 12 m off the track line.
    props.add(this.group, 'gantry', { x: CX, z: CZ - 6, rotY: Math.PI / 2, text: 'ECHO RUN' });
    props.add(this.group, 'neon', { x: CX + 12, y: this.baseY + 4.2, z: CZ, text: 'ECHO', color: 0x35e0ff });
    props.add(this.group, 'cones', { x: CX - 12, z: CZ + 4, rotY: 0.3, color: 0xff8a2a });
    props.add(this.group, 'crates', { x: CX + 12, z: CZ + 6, rotY: -0.25, color: 0xd8a24a });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private playerCar(): Vehicle | null {
    const v = this.game.player?.vehicle ?? null;
    if (v && !v.destroyed) return v;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle === this.car) return this.car;
    return null;
  }

  private spawnCar() {
    if (typeof this.game.spawnVehicle !== 'function') { this.makeFallback(); return; }
    try {
      const y = this.yAt(START[0], START[1]);
      this.car = this.game.spawnVehicle('sports', new THREE.Vector3(START[0], y + 1.2, START[1]), Math.PI, 0x2fd8ff);
    } catch { this.makeFallback(); }
  }

  private makeFallback() {
    if (this.fallbackCar) return;
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.6, 4.2), mats.std({ color: 0x2fd8ff, roughness: 0.4, metalness: 0.5 }));
    body.position.y = 0.6; g.add(body);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.55, 2), mats.std({ color: 0x101418, roughness: 0.3 }));
    cab.position.set(0, 1.15, -0.3); g.add(cab);
    g.position.set(START[0], this.yAt(START[0], START[1]), START[1]);
    g.rotation.y = Math.PI;
    this.group.add(g);
    this.fallbackCar = g;
  }

  private horn() {
    const car = this.playerCar();
    if (!this.running || !car || this.hornCool > 0) return;
    this.hornCool = HORN_COOL;
    this.hornAge = 0;
    const next = BENDS[this.cleared];
    if (!next) return;
    const dx = next[0] - car.position.x, dz = next[1] - car.position.z;
    this.echoDist = Math.round(Math.hypot(dx, dz));
    this.echoAt = this.timeLeft - this.echoDist / ECHO_SPEED;
    this.echoHeard = false;
    this.warnedLate = false;
    this.game.hud.toast('HORN!', 'Listening for the echo...');
    const pos = new THREE.Vector3(car.position.x, car.position.y + 1, car.position.z);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: pos });
    this.setHud(`HORN BLAST - waiting for echo... ${this.cleared}/4 bends`);
  }

  private brake() {
    if (!this.running) return;
    const car = this.playerCar();
    if (!car) return;
    this.brakeHold = 1.2;
    this.setHud(`BRAKING - ${Math.round(car.speedKmh)} km/h  ${this.cleared}/4 bends`);
  }

  private start() {
    if (this.running || !this.open()) return;
    this.spawnCar();
    this.running = true;
    this.timeLeft = DURATION;
    this.cleared = 0;
    this.hornCool = 0; this.hornAge = -1; this.echoAt = -1; this.echoHeard = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'canyon-echo', text: 'Echo Run: horn before each bend' });
    this.game.hud.toast('ECHO RUN', 'Horn before each bend. Long echo: brake. Short: go!');
    this.setHud('HORN BEFORE THE BEND - 5:00');
  }

  private stop(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle?.(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'canyon-echo' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'canyon echo run' });
      this.game.hud.toast('ALL 4 BENDS BY EAR', `+${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'canyon-echo' });
    }
  }

  private penalise(msg: string) {
    this.timeLeft = Math.max(0, this.timeLeft - BLIND_COST);
    this.game.hud.toast(msg, `-${BLIND_COST} seconds`);
    if (this.timeLeft <= 0) this.stop(false);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);

    // Start offer (vehicleOk so a driver can take it from the gantry).
    const p = this.game.player?.position;
    if (p && !this.running && this.open() && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      (this.game as any).interact?.offer({
        id: 'canyon-echo-start', x: CX, y: this.baseY + 1, z: CZ, r: 10, priority: 3, vehicleOk: true,
        label: `Start Echo Run - ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (!this.running) { this.setHud(''); return; }

    this.frameBlip();
    this.hornCool = Math.max(0, this.hornCool - d);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }

    const car = this.playerCar();
    if (!car) {
      this.setHud(`ECHO RUN - get in the cyan car  ${this.cleared}/4 bends`);
      return;
    }
    if (this.hornAge >= 0) this.hornAge += d;
    // Echo arrives: only on its own timer, not per frame allocations.
    if (this.echoAt >= 0 && this.timeLeft <= this.echoAt) {
      this.echoAt = -1;
      this.echoHeard = true;
      const long = this.echoDist >= LONG_M;
      const pos = new THREE.Vector3(car.position.x, car.position.y + 1, car.position.z);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: pos });
      this.game.hud.toast(long ? `ECHO ${this.echoDist}m - LONG` : `ECHO ${this.echoDist}m - SHORT`, long ? 'BRAKE NOW' : 'COMMIT - GO!');
      this.setHud(`${long ? 'LONG ECHO' : 'SHORT ECHO'} - ${this.echoDist}m - ${long ? 'brake' : 'commit'}  ${this.cleared}/4`);
    }

    // Horn + brake tap offers while driving the run.
    if (this.hornCool <= 0) {
      (this.game as any).interact?.offer({
        id: 'canyon-echo-horn', x: car.position.x, y: car.position.y + 1, z: car.position.z, r: 8, priority: 5, vehicleOk: true,
        label: 'Horn - listen for the echo',
        act: () => this.horn(),
      });
    }
    (this.game as any).interact?.offer({
      id: 'canyon-echo-brake', x: car.position.x, y: car.position.y + 1, z: car.position.z, r: 8, priority: 2, vehicleOk: true,
      label: 'Brake',
      act: () => this.brake(),
    });

    // Bend gate check.
    const next = BENDS[this.cleared];
    if (!next) { this.stop(true); return; }
    const gdx = next[0] - car.position.x, gdz = next[1] - car.position.z;
    if (gdx * gdx + gdz * gdz < GATE_R * GATE_R) {
      if (this.hornAge < 0) {
        this.penalise('BLIND BEND!'); // never horned this bend
      } else if (!this.echoHeard) {
        if (!this.warnedLate) { this.warnedLate = true; this.penalise('LATE HORN!'); }
      } else if (car.speedKmh > 65 && this.echoDist >= LONG_M) {
        this.penalise('TOO FAST ON A LONG ECHO');
      }
      this.cleared++;
      this.hornAge = -1; this.echoHeard = false; this.echoAt = -1; this.warnedLate = false;
      if (this.cleared >= BENDS.length) { this.stop(true); return; }
      this.bends.setColorAt(this.cleared - 1, new THREE.Color(0x35e07a));
      this.bends.instanceMatrix.needsUpdate = true;
      this.game.hud.toast(`BEND ${this.cleared}/4`, this.cleared >= BENDS.length ? 'Run clear!' : 'Next bend: horn now');
    } else if (this.echoHeard && this.hornAge > 0) {
      const dist = Math.hypot(gdx, gdz);
      if (dist < 10 && car.speedKmh > 60) {
        this.setHud(`SHORT ECHO - ${Math.round(dist)}m - ease off  ${this.cleared}/4`);
      }
    }
    if (this.echoAt < 0 && this.hornAge >= 0) {
      const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
      this.setHud(`ECHO RUN ${mm}:${String(ss).padStart(2, '0')} - ${this.cleared}/4 bends`);
    }
  }

  fixedUpdate(dt: number) {
    if (!this.running || this.brakeHold <= 0) return;
    const car = this.playerCar();
    if (!car) { this.brakeHold = 0; return; }
    this.brakeHold -= dt;
    car.input.throttle = -1;
    car.input.handbrake = true;
  }

  private frameBlip() {
    const target = BENDS[this.cleared] ?? [CX, CZ];
    this.blip.x = target[0]; this.blip.z = target[1];
    this.blip.color = this.echoHeard ? '#35e07a' : '#7fe7ff';
    this.game.frameBlips.push(this.blip);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      cleared: this.cleared,
      timeLeft: Math.round(this.timeLeft),
      echoDist: this.echoDist,
      echoHeard: this.echoHeard,
      car: !!this.car || !!this.fallbackCar,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.startRing.remove();
    this.bends.dispose();
    this.hud?.remove();
    delete (this.game as any).canyonEchoRun;
  }
}
