import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 800, CZ = -1738;
const NEAR = 300;
const PIVOT_H = 15;
const LEN = 13;
const TARGET_THETA = 0.62;
const APEX_TOL = 0.7;
const APEX_MIN = 0.55;
const RUN_S = 300;
const NEED = 4;
const _dir = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class RidgeAnchorSwing implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 107;
  private px = CX; private pz = CZ;
  private ring!: InstHandle;
  private targets!: InstBatch;
  private rope!: THREE.Mesh;
  private seat!: THREE.Group;
  private seatMat = mats.unique({ color: 0x1c2b4a, roughness: 0.5, metalness: 0.5, emissive: 0x2266ff, emissiveIntensity: 0.35 });
  private mode: 'idle' | 'swing' | 'fly' = 'idle';
  private theta = -0.35;
  private vel = 0;
  private hits = 0;
  private left = RUN_S;
  private pumpCd = 0;
  private fx = 0; private fy = 0; private fz = 0;
  private flyT = 0;
  private clean = false;
  private blip: Blip = { x: CX, z: CZ, color: '#3cd8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).ridgeAnchorSwing = this;
    this.group.name = 'ridge-anchor-swing';
    game.gfx.scene.add(this.group);
    try { const y = game.city?.heightAt?.(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.px = CX; this.pz = CZ;
    this.build();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.6, color: 0xffd23f, owner: this.group });
    const tx = CX + LEN * Math.sin(TARGET_THETA);
    this.targets = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    const spots: [number, number, number][] = [
      [tx, this.groundY(tx, CZ) + 0.06, CZ],
      [tx - 4.2, this.groundY(tx - 4.2, CZ) + 0.06, CZ],
      [tx + 4.2, this.groundY(tx + 4.2, CZ) + 0.06, CZ],
      [tx, this.groundY(tx, CZ + 4.2) + 0.06, CZ + 4.2],
    ];
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(spots[i][0], spots[i][1], spots[i][2]);
      this.targets.setMatrixAt(i, _m);
      this.targets.setColorAt(i, new THREE.Color(0x3cdc5a));
    }
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (w: number, h: number, d: number, x: number, y: number, z: number, col: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) g.rotateY(ry);
      g.translate(x, y, z);
      parts.push(tint(g, col));
    };
    put(0.6, PIVOT_H, 0.6, CX - 4.5, this.gy + PIVOT_H / 2, CZ, 0x5a6068);
    put(0.6, PIVOT_H, 0.6, CX + 4.5, this.gy + PIVOT_H / 2, CZ, 0x5a6068);
    put(0.6, PIVOT_H, 0.6, CX - 4.5, this.gy + PIVOT_H / 2, CZ - 1.6, 0x4a5058);
    put(0.6, PIVOT_H, 0.6, CX + 4.5, this.gy + PIVOT_H / 2, CZ - 1.6, 0x4a5058);
    put(10.4, 0.7, 1.0, CX, this.gy + PIVOT_H, CZ - 0.8, 0x2f8f5b);
    put(10.4, 0.5, 0.5, CX, this.gy + PIVOT_H - 1.4, CZ - 0.8, 0xd8322a);
    put(1.4, 1.0, 1.4, CX - 4.5, this.gy + 0.5, CZ, 0x8a5a3a);
    put(1.4, 1.0, 1.4, CX + 4.5, this.gy + 0.5, CZ, 0x8a5a3a);
    put(1.6, 0.4, 2.4, CX, this.gy + 0.2, CZ + 2.2, 0x9aa0a8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.45 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const ropeGeo = new THREE.CylinderGeometry(0.07, 0.07, 1, 6);
    this.rope = new THREE.Mesh(ropeGeo, mats.std({ color: 0xc9a44a, roughness: 0.7 }));
    this.rope.castShadow = false;
    this.group.add(this.rope);
    this.seat = new THREE.Group();
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.12, 0.7), this.seatMat);
    board.position.y = 0;
    const back = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.8, 0.1), this.seatMat);
    back.position.set(0, 0.45, -0.32);
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.3, 8), mats.std({ color: 0xdddddd, metalness: 0.8, roughness: 0.3 }));
    bar.rotation.z = Math.PI / 2; bar.position.set(0, 0.55, 0.28);
    this.seat.add(board, back, bar);
    this.group.add(this.seat);
    this.syncSeat();
    props.add(this.group, 'gantry', { x: CX - 3, y: this.gy, z: CZ - 12, rotY: 0.3, text: 'SWING', color: 0x3cd8ff });
    props.add(this.group, 'crates', { x: CX - 8.5, y: this.gy, z: CZ + 4, rotY: 0.4, color: 0x8a5a3a });
    props.add(this.group, 'crates', { x: CX + 9, y: this.gy, z: CZ + 4.5, rotY: -0.3, color: 0x8a5a3a });
    props.add(this.group, 'neon', { x: CX, y: this.gy + 8.6, z: CZ - 1.4, text: 'SWING', color: 0x3cd8ff });
    props.add(this.group, 'lamp', { x: CX - 6, y: this.gy, z: CZ + 6, color: 0xffd23f });
    props.add(this.group, 'cones', { x: CX + 6, y: this.gy, z: CZ - 5, rotY: 0.2, color: 0xff7722 });
  }

  private syncSeat() {
    const sx = CX + LEN * Math.sin(this.theta);
    const sy = this.gy + PIVOT_H - LEN * Math.cos(this.theta);
    this.seat.position.set(sx, sy, CZ);
    this.seat.rotation.z = -this.theta * 0.7;
    _dir.set(sx - CX, sy - (this.gy + PIVOT_H), CZ - CZ);
    _mid.set(CX, this.gy + PIVOT_H, CZ).add(_dir).multiplyScalar(0.5);
    this.rope.position.copy(_mid);
    this.rope.scale.set(1, LEN, 1);
    _q.setFromUnitVectors(_up, _dir.normalize());
    this.rope.quaternion.copy(_q);
    const p = this.game.player;
    if (p && this.mode === 'swing') {
      p.position.set(sx, sy + 0.1, CZ);
      p.velocity?.set(0, 0, 0);
      p.facing = Math.PI / 2;
    }
  }

  busy(): boolean { return this.mode !== 'idle'; }
  start() { this.begin(); }
  stop() { this.endRun(false, 'Swing ended'); }

  private begin() {
    if (this.mode !== 'idle' || this.disposed) return;
    if (this.game.player?.vehicle || this.game.dead) return;
    this.mode = 'swing'; this.theta = -0.35; this.vel = 0;
    this.hits = 0; this.left = RUN_S; this.pumpCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'ridge-anchor-swing', text: 'Pump and release at the apex' });
    this.game.hud.toast('RIDGE ANCHOR', `Pump on the way down, release at the east apex - ${NEED} clean in ${RUN_S / 60} min`);
    this.syncSeat();
  }

  private endRun(ok: boolean, why: string) {
    if (this.mode === 'idle') return;
    this.mode = 'idle'; this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'ridge-anchor-swing' });
    if (ok) this.game.hud.toast('APEX MASTER', `${PAY.big} dollars - four clean releases`);
    else this.game.hud.toast('SWING OVER', why);
    const p = this.game.player;
    if (p) { p.position.set(CX, this.groundY(CX, CZ) + 0.1, CZ); p.velocity?.set(0, 0, 0); }
  }

  private pump() {
    if (this.mode !== 'swing' || this.pumpCd > 0) return;
    const down = this.vel * this.theta < 0;
    if (!down) { this.pumpCd = 0.25; return; }
    this.pumpCd = 0.35;
    this.vel += Math.sign(this.vel) * 0.35;
    if (Math.abs(this.vel) > 2.0) this.vel = Math.sign(this.vel) * 2.0;
    this.game.hud.toast('PUMP', 'Height built');
  }

  private release() {
    if (this.mode !== 'swing') return;
    const t = this.theta, v = this.vel;
    this.clean = t >= APEX_MIN && Math.abs(v) < APEX_TOL;
    const down = v * t < 0;
    if (!this.clean) this.left -= 10;
    this.fx = LEN * v * Math.cos(t);
    this.fy = LEN * v * Math.sin(t);
    this.fz = 0;
    this.mode = 'fly'; this.flyT = 0;
    if (!this.clean) {
      const short = t < 0.35 || (v * t > 0 && t < APEX_MIN);
      this.game.hud.toast(short ? 'TOO SHORT' : 'TOO LATE', short ? 'Released before the apex - 10 s off' : 'Past the apex into the slope - 10 s off');
    } else {
      this.game.hud.toast('APEX RELEASE', 'Clean - land on the green pad');
    }
    this.syncSeat();
  }

  private land() {
    const p = this.game.player;
    const tx = CX + LEN * Math.sin(TARGET_THETA);
    const d = Math.hypot(p.position.x - tx, p.position.z - CZ);
    if (this.clean && d < 5) {
      this.hits++;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'apex release' });
      this.game.hud.toast(`APEX ${this.hits}/${NEED}`, `+${PAY.score} dollars`);
      if (this.hits >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.big, reason: 'ridge anchor swing' });
        this.endRun(true, '');
        return;
      }
    } else if (this.clean) {
      this.game.hud.toast('MISSED PAD', 'Apex release, short of the pad - pump again');
    }
    this.mode = 'swing'; this.theta = -0.35; this.vel = 0;
    this.syncSeat();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.mode !== 'idle') this.endRun(false, 'Left the ridge'); this.setHud(''); return; }
    this.pumpCd = Math.max(0, this.pumpCd - dt);
    if (this.mode === 'idle') {
      this.setHud('');
      if (this.open() && !this.game.player?.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'ridge-anchor-swing', x: CX, y: this.gy + 1, z: CZ, r: 4, priority: 4,
            label: `Ride the Ridge Anchor - ${NEED} apex releases, ${PAY.big} dollars`,
            act: () => this.begin(),
          });
        }
      }
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.endRun(false, `Time up - ${this.hits}/${NEED} clean`); return; }
    const w = (this.game as any).weather;
    const windX = typeof w?.wind?.x === 'number' ? w.wind.x : 0;
    const rain = typeof w?.cur?.rain === 'number' ? w.cur.rain : (w?.raining === true ? 0.7 : 0);
    if (this.mode === 'swing') {
      const inp = this.game.input;
      if (inp.pressed('Space')) { inp.consume('Space'); this.pump(); }
      if (inp.pressed('ShiftLeft') || inp.pressed('ShiftRight')) { inp.consume('ShiftLeft'); this.release(); }
      const down = this.vel * this.theta < 0;
      (this.game as any).interact?.offer({
        id: 'ridge-anchor-swing-action', x: CX, y: this.gy + PIVOT_H, z: CZ, r: 40, priority: 5,
        label: down ? 'Pump the swing' : 'Release at the apex',
        act: () => { if (down) this.pump(); else this.release(); },
      });
      const damp = 0.06 + rain * 0.12;
      this.vel += (-(9.81 / LEN) * Math.sin(this.theta) - damp * this.vel + windX * 0.008) * dt;
      this.theta += this.vel * dt;
      if (Math.abs(this.theta) > 1.15) { this.theta = Math.sign(this.theta) * 1.15; this.vel *= -0.4; }
      this.syncSeat();
      const pct = Math.round(((Math.abs(this.theta) - 0.4) / (TARGET_THETA - 0.4)) * 100);
      this.setHud(`SWING ${this.hits}/${NEED} - ${Math.ceil(this.left)}s - ${Math.max(0, Math.min(100, pct))}% to apex`);
    } else {
      this.flyT += dt;
      this.fy -= 24 * dt;
      const p = this.game.player;
      p.position.x += this.fx * dt;
      p.position.y += this.fy * dt;
      p.position.z += this.fz * dt;
      p.velocity?.set(this.fx, this.fy, this.fz);
      const gy = this.groundY(p.position.x, p.position.z);
      if (p.position.y <= gy + 0.4 || this.flyT > 4) { p.position.y = gy + 0.4; this.land(); }
      this.setHud(`SWING ${this.hits}/${NEED} - ${Math.ceil(this.left)}s - flying`);
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.mode !== 'idle', visible: this.group.visible, mode: this.mode, hits: this.hits, left: Math.max(0, Math.ceil(this.left)), theta: +this.theta.toFixed(3), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.mode = 'idle';
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.rope?.geometry.dispose();
    this.seatMat.dispose();
    this.ring?.remove();
    this.targets?.dispose();
    this.hud?.remove();
    delete (this.game as any).ridgeAnchorSwing;
  }
}
