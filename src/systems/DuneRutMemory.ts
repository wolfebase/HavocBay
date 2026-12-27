/**
 * S2109 - Dune Rut Memory. A 4-corner dune loop east of the country road at
 * (348, -581), open 09:00-18:00. The fun is a track you write with your tyres:
 * cells you drive over stay packed and fast, fresh soft sand drags, so
 * lap 2 is won by following lap 1 - until rain washes the line out after
 * 45 s of rain: ruts soften gradually (less grip, darker batch) and then
 * vanish, so you re-cut the line in the dry windows. 3 laps in 5 minutes
 * pays PAY.job. A fresh-sand dig and a rain washout each cost 10 s.
 * One buggy (game.spawnVehicle, 'suv'), one rut batch rebuilt only on lap
 * change, rut checks 10 Hz while in the buggy, rain checked 1 Hz.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 348, CZ = -581;
const NEAR = 300, LIMIT = 300, LAPS = 3, WP_R = 9;
const OPEN_H = 9, CLOSE_H = 18;
const RUT_CAP = 420;
const WASH_S = 45; // seconds of rain before packed ruts wash away
const WPS = [
  { x: 348, z: -600 }, // start / finish
  { x: 430, z: -600 },
  { x: 430, z: -562 }, // the lane of the north row runs at z -532..-549
  { x: 348, z: -562 },
];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _dry = new THREE.Color(0x9a7a4e);
const _wet = new THREE.Color(0x6e5a3e);

export class DuneRutMemory implements System {
  static anchor = { x: CX, z: -581, r: 150 };
  private group = new THREE.Group();
  private sandGroup = new THREE.Group(); // sand sheet: run only
  private disposed = false;
  private running = false;
  private lap = 1; private wp = 1; private elapsed = 0;
  private buggy: import('../entities/Vehicle').Vehicle | null = null;
  private fallback = false;
  private fallbackMesh: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private ruts = new Set<string>(); // "cellX,cellZ" packed cells
  private rutPts: { x: number; z: number }[] = [];
  private rutBatch: InstBatch | null = null;
  private hoops: InstHandle[] = [];
  private rings: InstHandle[] = [];
  private blip: Blip = { x: WPS[0].x, z: WPS[0].z, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private tickAcc = 0; private secAcc = 0;
  private inRut = false; private rutSeen = false;
  private freshT = 0; private digCd = 0;
  private rainT = 0; private rainWarned = false; private toneStep = -1; private washes = 0; private rainingNow = false;
  private outGrace = 0; private lastX = 0; private lastZ = 0;

  constructor(private game: Game) {
    (game as any).duneRutMemory = this;
    this.group.name = 'dune-rut-memory';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.sandGroup.name = 'dune-rut-sand-run';
    this.sandGroup.visible = false;
    this.group.add(this.sandGroup);
    this.buildSand();
    this.buildDressing();
    this.buildMarkers();
    this.rutBatch = inst.batch('shadow', RUT_CAP, { owner: this.group, color: 0x9a7a4e });
    this.rutBatch.count = 0;
    this.spawnBuggy();
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false, 'You went down'); });
  }

  debug() {
    return { active: this.running, visible: this.group.visible, lap: this.lap, wp: this.wp + 1, ruts: this.ruts.size, inRut: this.inRut, raining: this.raining(), rainT: Math.round(this.rainT), washes: this.washes, timeLeft: this.running ? Math.max(0, Math.ceil(LIMIT - this.elapsed)) : LIMIT, open: this.open(), buggy: !!this.buggy, fallback: this.fallback };
  }

  /** Rain from game.weather (no `raining` flag on Weather: use name / blended cur). */
  private raining(): boolean {
    const w: any = (this.game as any).weather;
    if (!w) return false;
    if (w.raining === true) return true;
    if (w.cur) return w.cur.rain > 0.3 || w.cur.storm > 0.15;
    return w.name === 'rain' || w.name === 'storm';
  }

  /** Grip of a packed rut, fading 1.35 -> 0.85 as rain soaks it, then it washes away. */
  private rutPower(): number {
    return 1.35 - 0.5 * Math.min(1, this.rainT / WASH_S);
  }

  busy() { return this.running; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private gy(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ } return 0; }

  private buildSand() {
    const geo = new THREE.PlaneGeometry(112, 62, 28, 16);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.getAttribute('position');
    const cols = new Float32Array(pos.count * 3);
    const pale = new THREE.Color(0xeed9a3), mid = new THREE.Color(0xdcc086), dark = new THREE.Color(0xb99c66);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) + CX + 41, z = pos.getZ(i) - 583;
      pos.setY(i, this.gy(x, z) + 0.07);
      const n = Math.sin(x * 0.11 + z * 0.07) * 0.5 + Math.sin(x * 0.031 - z * 0.043) * 0.5 + 0.5;
      c.lerpColors(pale, mid, n * 0.7).lerp(dark, Math.max(0, n - 0.72) * 1.6);
      cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    geo.computeVertexNormals();
    geo.translate(CX + 41, 0, -583);
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 1 }));
    mesh.name = 'dune-rut-sand'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.sandGroup.add(mesh);
  }

  private buildDressing() {
    // Idle dressing: one wooden sign with two tyres beside the start line.
    props.add(this.group, 'sign', { x: CX - 6, y: this.gy(CX - 6, -608), z: -608, rotY: 0.15, text: 'DUNE RUT', color: 0xc9a86a });
    props.add(this.group, 'tyres', { x: CX - 4.5, y: this.gy(CX - 4.5, -608), z: -608, rotY: 0.3, color: 0xc9a86a });
    props.add(this.group, 'crates', { x: CX + 8, y: this.gy(CX + 8, -608), z: -608, rotY: -0.3, color: 0xc9a86a });
    props.add(this.group, 'cones', { x: CX - 10, y: this.gy(CX - 10, -594), z: -594, rotY: 0.9, color: 0xf0621c });
    props.add(this.group, 'lamp', { x: CX + 12, y: this.gy(CX + 12, -602), z: -602, rotY: 0.2 });
  }

  private buildMarkers() {
    for (let i = 0; i < WPS.length; i++) {
      const w = WPS[i], y = this.gy(w.x, w.z);
      const nxt = WPS[(i + 1) % WPS.length];
      const rotY = Math.atan2(nxt.x - w.x, nxt.z - w.z);
      const hoop = inst.add('hoop', { x: w.x, y: y + 0.15, z: w.z, scale: 4.2, rotY, color: i === 0 ? 0xffd23f : 0x3cdc5a, owner: this.group });
      const ring = inst.add('ring', { x: w.x, y: y + 0.1, z: w.z, scale: 5.2, color: i === 0 ? 0xffd23f : 0x3cdc5a, owner: this.group });
      hoop.setVisible(false); ring.setVisible(false);
      this.hoops.push(hoop); this.rings.push(ring);
    }
  }

  private spawnBuggy() {
    if (this.buggy && !this.buggy.destroyed) return;
    try {
      const v = this.game.spawnVehicle('suv', new THREE.Vector3(CX, this.gy(CX, -600) + 0.9, -600), Math.PI / 2, 0xff9f2e);
      v.input.handbrake = true;
      this.buggy = v; this.fallback = false;
    } catch {
      this.fallback = true; this.buildFallback();
    }
  }

  private buildFallback() {
    if (this.fallbackMesh) return;
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      g.toNonIndexed(); const n = g.getAttribute('position').count;
      const c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      g.translate(x, y, z); parts.push(g);
    };
    add(new THREE.BoxGeometry(1.8, 0.7, 3.6), 0, 0.6, 0, 0xff9f2e);
    add(new THREE.BoxGeometry(1.4, 0.7, 1.4), 0, 1.2, -0.3, 0x2b3a55);
    for (const [sx, sz] of [[-0.95, 1.2], [0.95, 1.2], [-0.95, -1.2], [0.95, -1.2]])
      add(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 10), sx, 0.42, sz, 0x1c1c1c);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.fallbackMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6 }));
    this.fallbackMesh.position.set(CX, this.gy(CX, -600), -600);
    this.fallbackMesh.name = 'dune-rut-buggy-fallback';
    this.group.add(this.fallbackMesh);
  }

  private start() {
    if (this.running || !this.open()) return;
    // Fresh buggy at the start line unless the player is already driving it.
    if (this.buggy && !this.buggy.destroyed && this.game.player.vehicle !== this.buggy) {
      try { this.game.removeVehicle(this.buggy); } catch { /* already gone */ }
      this.buggy = null;
    }
    this.spawnBuggy();
    if (!this.buggy && !this.fallback) return;
    this.running = true; this.lap = 1; this.wp = 1; this.elapsed = 0;
    this.sandGroup.visible = true;
    this.ruts.clear(); this.rutPts.length = 0; this.rutSeen = false;
    this.freshT = 0; this.digCd = 0; this.rainT = 0; this.rainWarned = false; this.toneStep = -1; this.washes = 0; this.outGrace = 0;
    this.tickAcc = 0; this.secAcc = 0; this.lastHud = '';
    if (this.rutBatch) this.rutBatch.count = 0;
    this.refreshMarkers();
    this.game.bus.emit('mission', { kind: 'start', id: 'dune-rut-memory', text: '3 laps - follow your own ruts' });
    this.game.hud.toast('DUNE RUT', `3 laps in ${LIMIT / 60} minutes - cut a line, then follow it`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, -600) });
  }

  private stop(finished: boolean, reason: string) {
    if (!this.running) return;
    this.running = false;
    this.sandGroup.visible = false;
    this.refreshMarkers();
    if (this.buggy && !this.buggy.destroyed) delete (this.buggy as any).powerScale;
    this.setHud('');
    this.game.bus.emit('mission', { kind: finished ? 'pass' : 'fail', id: 'dune-rut-memory', text: reason });
    if (finished) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'dune rut memory' });
      this.game.hud.toast('RUTS PAID!', `3 laps in ${Math.round(this.elapsed)}s - +${PAY.job} dollars`);
    } else this.game.hud.toast('RUT RUN OVER', reason);
  }

  /** Rebuild the rut batch from every packed cell - only called on lap change. */
  private rebuildRuts() {
    if (!this.rutBatch) return;
    const n = Math.min(this.rutPts.length, RUT_CAP);
    const soft = Math.min(1, this.rainT / WASH_S);
    _c.lerpColors(_dry, _wet, soft);
    const sz = 2.6 - 0.4 * soft;
    for (let i = 0; i < n; i++) {
      const p = this.rutPts[i];
      _p.set(p.x, this.gy(p.x, p.z) + 0.12, p.z); _s.set(sz, 1, sz);
      _m.compose(_p, _q.identity(), _s);
      this.rutBatch.setMatrixAt(i, _m);
      this.rutBatch.setColorAt(i, _c);
    }
    this.rutBatch.count = n;
    this.rutSeen = true;
    this.toneStep = Math.floor(this.rainT / 5);
  }

  /** 1 Hz while rain softens ruts: darken / shrink the visible batch only (no rebuild, no allocations). */
  private refreshRutTone() {
    if (!this.rutBatch) return;
    const step = Math.floor(this.rainT / 5);
    if (step === this.toneStep) return;
    this.toneStep = step;
    const soft = Math.min(1, this.rainT / WASH_S);
    _c.lerpColors(_dry, _wet, soft);
    const sz = 2.6 - 0.4 * soft;
    const n = this.rutBatch.count;
    for (let i = 0; i < n; i++) {
      const p = this.rutPts[i];
      if (!p) break;
      _p.set(p.x, this.gy(p.x, p.z) + 0.12, p.z); _s.set(sz, 1, sz);
      _m.compose(_p, _q.identity(), _s);
      this.rutBatch.setMatrixAt(i, _m);
      this.rutBatch.setColorAt(i, _c);
    }
  }

  private refreshMarkers() {
    for (let i = 0; i < WPS.length; i++) {
      const col = this.running && i === this.wp ? 0xffd23f : i === 0 ? 0xffd23f : 0x3cdc5a;
      this.hoops[i]?.setVisible(this.running); this.rings[i]?.setVisible(this.running);
      this.hoops[i]?.setColor(col); this.rings[i]?.setColor(col);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** 10 Hz: stamp ruts, set power, detect digs / washouts. Only while in the buggy. */
  private rutTick(dt: number) {
    const v = this.buggy;
    const inBuggy = !!v && !v.destroyed && this.game.player.vehicle === v;
    if (!inBuggy) {
      if (this.fallback) { /* on foot fallback: stamp from the player below */ }
      else {
        this.outGrace += dt;
        if (this.outGrace > 8) this.stop(false, 'You left the buggy');
        return;
      }
    }
    this.outGrace = 0;
    const pos = inBuggy ? v!.position : this.game.player.position;
    const speed = inBuggy ? Math.abs(v!.speed) : this.game.player.velocity?.length() ?? 0;
    // Stamp a cell when moving through fresh ground inside the field.
    if (speed > 4 && pos.x > 336 && pos.x < 442 && pos.z < -550 && pos.z > -612) {
      const key = `${Math.floor(pos.x / 4)},${Math.floor(pos.z / 4)}`;
      if (!this.ruts.has(key)) {
        this.ruts.add(key);
        if (this.rutPts.length < RUT_CAP * 3) this.rutPts.push({ x: pos.x, z: pos.z });
      }
    }
    this.inRut = this.ruts.has(`${Math.floor(pos.x / 4)},${Math.floor(pos.z / 4)}`) && this.rutPts.length > 2;
    if (v && inBuggy) (v as any).powerScale = this.inRut ? this.rutPower() : 0.62;
    // Fresh-sand dig: sustained slow grind off the ruts costs 10 s.
    this.digCd -= dt;
    if (!this.inRut && speed > 8 && this.rutPts.length > 2) {
      this.freshT += dt;
      if (this.freshT > 5 && this.digCd <= 0) {
        this.freshT = 0; this.digCd = 15; this.elapsed += 10;
        this.game.hud.toast('FRESH-SAND DIG', '+10s - the soft sand ate your tyres');
      }
    } else this.freshT = Math.max(0, this.freshT - dt * 2);
  }

  /** 1 Hz rain check: soak ruts for 45 s, then wash them away; dry spells ease the soak slowly. */
  private rainTick() {
    this.rainingNow = this.raining();
    if (this.rainingNow) {
      this.rainT += 1;
      if (!this.rainWarned && this.ruts.size > 0) {
        this.rainWarned = true;
        this.game.hud.toast('RAIN', `Ruts wash away in ${WASH_S} seconds of rain`);
      }
      if (this.rainT >= WASH_S) {
        this.rainT = 0; this.toneStep = -1;
        if (this.ruts.size > 0) {
          this.washes++;
          this.elapsed += 10;
          this.ruts.clear(); this.rutPts.length = 0; this.inRut = false;
          if (this.rutBatch) this.rutBatch.count = 0;
          if (this.buggy && !this.buggy.destroyed) delete (this.buggy as any).powerScale;
          this.game.hud.toast('RUT WASHOUT', 'Rain wiped the track - +10s, cut a fresh line');
        }
      }
    } else {
      this.rainT = Math.max(0, this.rainT - 0.25);
      if (this.rainT === 0) this.rainWarned = false;
    }
    this.refreshRutTone();
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near && !this.running) return;
    const p = this.game.player.position;
    if (!this.running) {
      if (near && this.open() && !this.game.dead && Math.hypot(p.x - CX, p.z + 600) < 7) {
        this.setHud(`DUNE RUT - 3 laps, finish pays ${PAY.job} dollars`);
        (this.game as any).interact?.offer({
          id: 'dune-rut-start', x: CX, y: 1, z: -600, r: 7, priority: 5, vehicleOk: true,
          label: `Dune rut run - 3 laps in ${LIMIT / 60} min, pays ${PAY.job} dollars`,
          act: () => this.start(),
        });
      } else this.setHud('');
      if (near) this.game.frameBlips.push(this.blip);
      return;
    }
    this.elapsed += dt;
    if (this.elapsed >= LIMIT) { this.stop(false, '5 minutes up'); return; }
    // Rain wash checked 1 Hz (existing batch only, no allocations).
    this.secAcc += dt;
    if (this.secAcc >= 1) { this.secAcc = 0; this.rainTick(); }
    // Lap / waypoint progress from the buggy (or the player in fallback mode).
    const pos = this.buggy && !this.buggy.destroyed && this.game.player.vehicle === this.buggy ? this.buggy.position : this.game.player.position;
    const w = WPS[this.wp];
    if (Math.hypot(pos.x - w.x, pos.z - w.z) < WP_R) {
      this.wp++;
      if (this.wp >= WPS.length) {
        this.wp = 1; this.lap++;
        this.rebuildRuts(); // ruts only rebuild here, on lap change
        this.game.hud.toast(`LAP ${Math.min(this.lap, LAPS)}`, this.ruts.size === 0 ? 'Rain took the ruts - cut a fresh line' : this.lap >= 2 ? 'Your ruts are packed - follow them' : 'Ruts packed - follow your own line');
        if (this.lap > LAPS) { this.stop(true, `3 laps in ${Math.round(this.elapsed)}s`); return; }
      }
      this.refreshMarkers();
    }
    // Rut physics / stamping at 10 Hz, only while driving.
    this.tickAcc += dt;
    if (this.tickAcc >= 0.1) { const d = this.tickAcc; this.tickAcc = 0; this.rutTick(d); }
    const nxt = WPS[this.wp];
    this.blip.x = nxt.x; this.blip.z = nxt.z;
    this.blip.color = this.inRut ? '#3cdc5a' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    const rutWord = this.inRut ? (this.rainT > WASH_S / 2 ? 'SOFT RUT' : 'PACKED RUT') : 'FRESH SAND';
    const rainWord = this.rainingNow && this.rainT > 0 ? ` - RAIN ${Math.max(0, Math.ceil(WASH_S - this.rainT))}s` : this.rainT > 0 ? ` - SOFT ${Math.round(this.rainT)}s` : '';
    this.setHud(`LAP ${Math.min(this.lap, LAPS)}/${LAPS} - ${Math.max(0, Math.ceil(LIMIT - this.elapsed))}s left - ${rutWord}${rainWord}`);
  }

  dispose() {
    this.disposed = true;
    if (this.running && this.buggy && !this.buggy.destroyed) delete (this.buggy as any).powerScale;
    if (this.buggy && !this.buggy.destroyed && this.game.player.vehicle !== this.buggy) {
      try { this.game.removeVehicle(this.buggy); } catch { /* already gone */ }
    }
    this.buggy = null;
    this.rutBatch?.dispose(); this.rutBatch = null;
    for (const h of this.hoops) h.remove();
    for (const h of this.rings) h.remove();
    this.hoops.length = 0; this.rings.length = 0;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).duneRutMemory;
  }
}
