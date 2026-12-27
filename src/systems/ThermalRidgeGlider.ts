/**
 * S2113 - Thermal Ridge Glider. North ridge slope at (835, -1418), ground ~94 m.
 * Air you cannot see: 4 invisible thermal columns lift the glider, 2 look-alike
 * warm patches are sinks, and open air sinks gently. Circle a column, climb,
 * leave before it collapses, visit all 4 in 5 minutes for PAY.big.
 * 10:00-17:00, launch on foot from the pad 12 m off the ridge track.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 835, CZ = -1418;
const PAD = { x: 847, z: -1418 };
const NEAR = 300;
const OPEN_FROM = 10, OPEN_TO = 17;
const FLIGHT_TIME = 300;
const COL_R = 14, SINK_R = 12;
const CEIL = 85; // metres above local ground
const COLS = [
  { x: 790, z: -1360 }, { x: 885, z: -1380 }, { x: 805, z: -1480 }, { x: 890, z: -1460 },
];
const SINKS = [
  { x: 840, z: -1370 }, { x: 845, z: -1470 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const col = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const part = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) => {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  if (g.index) g = g.toNonIndexed(); g.deleteAttribute('uv');
  return tint(g, hex);
};
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) =>
  part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);

interface ColState { visited: boolean; inside: boolean; entryAlt: number; stay: number; collapsed: number; cd: number }
interface SinkState { inside: boolean; cd: number }

export class ThermalRidgeGlider implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private frontRing!: InstHandle;
  private glider = new THREE.Group();
  private parked = new THREE.Group();
  private rings!: InstBatch;
  private puffs!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private base = 94;
  private blip: Blip = { x: PAD.x, z: PAD.z, color: '#ffd23f', size: 8 };
  private flying = false;
  private px = 0; private py = 0; private pz = 0;
  private yaw = Math.PI; private speed = 20; private bank = 0;
  private left = FLIGHT_TIME; private visited = 0;
  private cols: ColState[] = COLS.map(() => ({ visited: false, inside: false, entryAlt: 0, stay: 0, collapsed: 0, cd: 0 }));
  private sinks: SinkState[] = SINKS.map(() => ({ inside: false, cd: 0 }));
  private inLift = false; private inSink = false;
  private checkT = 0; private hudT = 0; private puffT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).thermalRidgeGlider = this;
    this.group.name = 'thermal-ridge-glider';
    this.liveGroup.name = 'thermal-ridge-glider-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* fallback */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildGlider();
    this.buildPad();
    this.buildMarkers();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.glider);
    this.liveGroup.add(this.parked);
  }

  busy(): boolean { return this.flying; }

  debug() {
    return {
      active: this.flying, visible: this.group.visible, flying: this.flying,
      visited: this.visited, timeLeft: Math.max(0, Math.round(this.left)),
      inLift: this.inLift, inSink: this.inSink,
      altitude: this.flying ? +Math.max(0, this.py - this.base).toFixed(1) : 0,
      x: +this.px.toFixed(1), z: +this.pz.toFixed(1), open: this.open(),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fall through */ }
    return this.base;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildGlider() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(0.32, 0.18, 5.2, 8), 0, 0, 0, Math.PI / 2, 0, 0, 0xf2e8d0),
      part(new THREE.SphereGeometry(0.34, 8, 6), 0, 0.05, 2.7, 0, 0, 0, 0x9fd8ff),
      part(new THREE.BoxGeometry(11, 0.12, 1.5), 0, 0.35, 0.6, 0, 0, 0, 0xff5a2a),
      part(new THREE.BoxGeometry(2.6, 0.1, 1.1), 0, 0.25, -2.4, 0, 0, 0, 0xff8a4a),
      part(new THREE.BoxGeometry(0.1, 1.1, 1.0), 0, 0.6, -2.4, 0, 0, 0, 0xcc3322),
      part(new THREE.BoxGeometry(0.12, 0.6, 0.12), -0.5, -0.5, -1.6, 0, 0, 0, 0x333333),
      part(new THREE.BoxGeometry(0.12, 0.6, 0.12), 0.5, -0.5, -1.6, 0, 0, 0, 0x333333),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.3 }));
    mesh.name = 'thermal-ridge-glider-mesh';
    this.glider.add(mesh);
    // parked display glider on the pad, nose up the slope
    const parkedMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    parkedMesh.castShadow = true;
    this.parked.add(parkedMesh);
    const gy = this.ground(PAD.x - 6, PAD.z + 4);
    this.parked.position.set(PAD.x - 6, gy + 0.4, PAD.z + 4);
    this.parked.rotation.y = -0.4;
    this.glider.visible = false;
  }

  private buildPad() {
    const gy = this.ground(PAD.x, PAD.z);
    // At rest: only the GLIDER sign and a 2.5 m ring on the launch pad.
    props.add(this.group, 'sign', { x: PAD.x, y: gy, z: PAD.z, text: 'GLIDER', color: 0xff8a2a });
    this.frontRing = inst.add('ring', { x: PAD.x, y: gy + 0.12, z: PAD.z, scale: 2.5, color: 0xffd23f, owner: this.group });
    props.add(this.liveGroup, 'gantry', { x: PAD.x + 2, y: gy, z: PAD.z - 6, rotY: 0, text: 'THERMAL RIDGE', color: 0xff8a2a });
    props.add(this.liveGroup, 'neon', { x: PAD.x, y: gy + 4.4, z: PAD.z + 3, rotY: Math.PI, text: 'THERMAL', color: 0xffa23f });
    props.add(this.liveGroup, 'crates', { x: PAD.x - 4, y: gy, z: PAD.z - 3, rotY: 0.2, color: 0xb08040 });
    props.add(this.liveGroup, 'crates', { x: PAD.x + 7, y: gy, z: PAD.z + 2, rotY: -0.15, color: 0x8a6a3a });
    props.add(this.liveGroup, 'lamp', { x: PAD.x + 4, y: gy, z: PAD.z + 5, color: 0xffd9a0 });
    props.add(this.liveGroup, 'bench', { x: PAD.x - 3, y: gy, z: PAD.z + 6, rotY: 0.3 });
    props.add(this.liveGroup, 'floodlight', { x: PAD.x + 8, y: gy, z: PAD.z - 4, rotY: -0.4, color: 0xffe9a0 });
    // launch slab, merged, hugs the slope
    const parts: THREE.BufferGeometry[] = [
      box(6, 0.25, 4, PAD.x, gy + 0.12, PAD.z, 0x9aa0a8),
      box(6.4, 0.12, 0.4, PAD.x, gy + 0.28, PAD.z - 2.1, 0xffd23f),
      box(6.4, 0.12, 0.4, PAD.x, gy + 0.28, PAD.z + 2.1, 0xffd23f),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const slab = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    slab.receiveShadow = true;
    this.liveGroup.add(slab);
  }

  private buildMarkers() {
    // 4 true columns + 2 decoy sink patches: same faint amber ring, same size.
    // The only tell is the air itself - and the rising heat puffs over true columns.
    this.rings = inst.batch('ring', 6, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(14, 1, 14) });
    const all = [...COLS, ...SINKS];
    for (let i = 0; i < all.length; i++) {
      _m.makeTranslation(all[i].x, this.ground(all[i].x, all[i].z) + 0.15, all[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0xffb84d));
    }
    // rising heat puffs, 3 per true column, only shown when close
    this.puffs = inst.batch('orb', 12, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.5, 0.5, 0.5) });
    this.puffs.visible = false;
    for (let i = 0; i < 12; i++) this.puffs.setColorAt(i, _c.setHex(0xffe9b0));
  }

  private start() {
    const p = this.game.player;
    if (!p || p.vehicle || this.game.dead) return;
    if (!this.open()) {
      this.game.hud.toast('RIDGE CLOSED', 'Thermals run 10:00 to 17:00');
      return;
    }
    const w: any = (this.game as any).weather;
    if (w?.raining === true || w?.name === 'storm' || (w?.cur && (w.cur.rain > 0.6 || w.cur.storm > 0.3))) {
      this.game.hud.toast('NO LIFT IN STORM', 'Wait for the rain to ease');
      return;
    }
    this.flying = true;
    this.liveGroup.visible = true;
    this.left = FLIGHT_TIME; this.visited = 0;
    this.px = PAD.x; this.pz = PAD.z; this.py = this.ground(PAD.x, PAD.z) + 1.5;
    this.yaw = Math.PI; this.speed = 20; this.bank = 0;
    this.cols.forEach((c) => { c.visited = false; c.inside = false; c.entryAlt = 0; c.stay = 0; c.collapsed = 0; c.cd = 0; });
    this.sinks.forEach((s) => { s.inside = false; s.cd = 0; });
    this.inLift = false; this.inSink = false; this.checkT = 0;
    p.frozen = true; p.velocity.set(0, 0, 0);
    this.parked.visible = false;
    this.glider.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'thermal-ridge-glider', text: 'Find 4 thermal columns' });
    this.game.hud.toast('THERMAL RIDGE', 'A/D steer, W/S speed - find the lift, leave before it sinks');
  }

  private end(ok: boolean, big: string, small: string, pay: number) {
    const p = this.game.player;
    this.flying = false;
    this.glider.visible = false;
    this.liveGroup.visible = false;
    this.parked.visible = true;
    this.setHud('');
    if (p) {
      p.frozen = false; p.velocity.set(0, 0, 0);
      p.teleport(new THREE.Vector3(this.px, this.ground(this.px, this.pz) + 0.1, this.pz));
      p.facing = this.yaw;
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'thermal-ridge-glider' });
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'thermal ridge glider' });
    this.game.hud.toast(big, small + (pay > 0 ? ` +${pay} dollars` : ''));
  }

  private weatherLift(): number {
    const w: any = (this.game as any).weather;
    if (!w) return 1;
    if (w.cur) {
      if (w.cur.storm > 0.3) return 0.35;
      if (w.cur.rain > 0.3) return 0.55;
      if (w.cur.overcast > 0.5) return 0.8;
    }
    return w.name === 'clear' ? 1 : 0.85;
  }

  private checkAir() {
    const gy = this.ground(this.px, this.pz);
    const alt = this.py - gy;
    let lift = -2.2, sinkHit = false, liftHit = false;
    const w: any = (this.game as any).weather;
    if (w?.wind) this.px += w.wind.x * 0.6 * 0.1; // 10 Hz drift from real weather wind
    if (w?.wind) this.pz += w.wind.z * 0.6 * 0.1;
    for (let i = 0; i < COLS.length; i++) {
      const c = COLS[i], s = this.cols[i];
      const d2 = (this.px - c.x) ** 2 + (this.pz - c.z) ** 2;
      const inside = d2 < COL_R * COL_R && alt > 4 && alt < CEIL + 20;
      if (inside && !s.inside) { s.inside = true; s.entryAlt = alt; s.stay = 0; }
      if (!inside && s.inside) {
        // left the column: climbed enough = visited, otherwise a miss
        if (!s.visited) {
          if (alt - s.entryAlt >= 8) this.visit(i);
          else if (alt > 8) { this.left -= 10; this.game.hud.toast('COLUMN MISS', 'You drifted through - 10 seconds lost'); }
        }
        s.inside = false;
      }
      if (inside) {
        s.stay += 0.1;
        if (s.collapsed > 0) { s.collapsed -= 0.1; lift = -5; sinkHit = true; }
        else if (s.stay > 6 && !s.visited) {
          // staying too long: the column dies under you
          s.collapsed = 4; s.stay = 0;
          this.game.hud.toast('COLUMN COLLAPSED', 'Leave a thermal before it sinks');
        } else if (!s.collapsed) { lift = 4.6 * this.weatherLift(); liftHit = true; }
        if (s.visited) { lift = -1.2; } // a used column gives nothing more
      }
      if (s.cd > 0) s.cd -= 0.1;
    }
    for (let i = 0; i < SINKS.length; i++) {
      const c = SINKS[i], s = this.sinks[i];
      const inside = (this.px - c.x) ** 2 + (this.pz - c.z) ** 2 < SINK_R * SINK_R && alt > 4 && alt < CEIL + 20;
      if (inside && !s.inside) {
        s.inside = true;
        if (s.cd <= 0) {
          s.cd = 12; this.left -= 10;
          this.game.hud.toast('SINK PATCH', 'That warm patch was a lie - 10 seconds lost');
        }
      }
      if (inside) { lift = -6; sinkHit = true; }
      if (!inside) s.inside = false;
      if (s.cd > 0) s.cd -= 0.1;
    }
    this.inLift = liftHit && lift > 0;
    this.inSink = sinkHit;
    this.py += lift * 0.1;
  }

  private visit(i: number) {
    const s = this.cols[i];
    if (s.visited) return;
    s.visited = true; this.visited++;
    this.game.shake = Math.max(this.game.shake ?? 0, 0.02);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.visited >= COLS.length) {
      this.game.hud.toast('ALL 4 COLUMNS!', 'Land on the ridge to bank the pay');
    } else {
      this.game.hud.toast(`THERMAL ${this.visited}/4`, 'Climb, then leave before it sinks');
    }
  }

  private stepFlight(d: number) {
    const p = this.game.player;
    if (!p || p.vehicle || p.health <= 0 || this.game.dead) { this.end(false, 'FLIGHT ABORTED', 'Back on solid ground', 0); return; }
    this.left -= d;
    if (this.left <= 0) { this.end(this.visited >= COLS.length, this.visited >= COLS.length ? 'OUT OF TIME' : 'TIME UP', `${this.visited}/4 columns`, 0); return; }
    const inp = this.game.input;
    if (inp) {
      this.yaw += inp.axis('KeyA', 'KeyD') * 1.1 * d;
      const want = inp.down('KeyW') ? 30 : inp.down('KeyS') ? 13 : 20;
      this.speed += (want - this.speed) * Math.min(1, 1.6 * d);
    }
    this.bank += (((inp?.axis('KeyA', 'KeyD') ?? 0) * -0.55) - this.bank) * Math.min(1, 6 * d);
    this.px += Math.sin(this.yaw) * this.speed * d;
    this.pz += Math.cos(this.yaw) * this.speed * d;
    // keep the flight over the ridge: gentle turn back at the edge
    const dx = this.px - CX, dz = this.pz - CZ;
    if (Math.hypot(dx, dz) > 170) this.yaw += Math.atan2(-dx, -dz) * 0.02;
    this.checkT -= d;
    if (this.checkT <= 0) { this.checkT = 0.1; this.checkAir(); }
    const gy = this.ground(this.px, this.pz);
    if (this.py <= gy + 0.6) {
      this.py = gy + 0.6;
      const ok = this.visited >= COLS.length;
      this.end(ok, ok ? 'RIDGE MASTERED' : 'TOUCHED DOWN', `${this.visited}/4 columns`, ok ? PAY.big : this.visited * 200);
      return;
    }
    if (this.py > gy + CEIL) this.py = gy + CEIL;
    p.teleport(new THREE.Vector3(this.px, this.py, this.pz));
    p.facing = this.yaw;
    this.glider.position.set(this.px, this.py, this.pz);
    this.glider.rotation.set(0, this.yaw, this.bank);
    this.hudT -= d;
    if (this.hudT <= 0) {
      this.hudT = 0.15;
      const alt = Math.round(this.py - gy);
      this.setHud(this.inLift ? `LIFT!  ${this.visited}/4 COLUMNS  ${alt} m  ${Math.ceil(this.left)} s`
        : this.inSink ? `SINKING!  ${this.visited}/4 COLUMNS  ${alt} m  ${Math.ceil(this.left)} s`
        : `${this.visited}/4 COLUMNS  ${alt} m  ${Math.ceil(this.left)} s`);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.flying) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.flying) {
      this.stepFlight(d);
      if (!this.flying) return;
      this.puffs.visible = true;
      this.puffT += d;
      if (this.puffT >= 0.08) {
        this.puffT = 0;
        for (let i = 0; i < 12; i++) {
          const c = COLS[i >> 2], k = i & 3;
          const gy = this.ground(c.x, c.z);
          const frac = ((this.game.time * 0.14 + k * 0.27) % 1);
          const s = 0.4 + frac * 0.7;
          _m.makeScale(s, s, s).setPosition(c.x + Math.sin(this.game.time * 2 + i) * 3, gy + 4 + frac * 55, c.z + Math.cos(this.game.time * 1.7 + i) * 3);
          this.puffs.setMatrixAt(i, _m);
        }
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.puffs.visible = false;
    // idle: offer on foot at the pad, open hours only
    const p = this.game.player;
    if (p && !p.vehicle && !this.game.dead && this.open() &&
        (p.position.x - PAD.x) ** 2 + (p.position.z - PAD.z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'thermal-ridge-launch', x: PAD.x, y: this.ground(PAD.x, PAD.z) + 1, z: PAD.z, r: 6, priority: 3,
        label: `Launch the glider - find 4 thermals, ${PAY.big} dollars`,
        act: () => this.start(),
      });
    }
    if (near) this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.disposed = true;
    if (this.flying) {
      this.flying = false;
      const p = this.game.player;
      if (p) { p.frozen = false; p.velocity.set(0, 0, 0); }
    }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.glider);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.glider.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.parked.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.frontRing?.remove();
    this.rings?.dispose();
    this.puffs?.dispose();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).thermalRidgeGlider;
  }
}
