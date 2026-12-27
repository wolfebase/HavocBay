/**
 * S1318 - Ridge Hang Glider Chase. Ridge launch pad at (1080, -880), ground
 * sampled from game.city.heightAt (flat ridge at y 20 if it is missing).
 * 09:00-17:00, on foot: an interact offer launches a 4-minute chase. Fly a
 * hang glider through 4 thermal hoops in order; hold to ride a thermal for
 * 1 s (PAY.petty each, double if under 40 s), thermals fade every 25 s and a
 * rival glider races the same rings. Finish pays PAY.big.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 1080, CZ = -880;
const NEAR = 400;
const CHASE_TIME = 240;
const OPEN_FROM = 9, OPEN_TO = 17;
const RIDE_DIST = 16, RIDE_ALT = 15;
const FADE_CYCLE = 25, FADE_AT = 17;
const RINGS: ReadonlyArray<readonly [number, number]> = [
  [1000, -920], [1140, -940], [1180, -820], [980, -800],
];
const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv');
  return tint(n, hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0, ry = 0, rz = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, rz, hex);
}

export class RidgeHangGliderChase implements System {
  static anchor = { x: CX, z: CZ, r: 170 };

  private group = new THREE.Group();
  private rings!: InstBatch;
  private playerGlider = new THREE.Group();
  private rivalGlider = new THREE.Group();
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private base = 20;
  private ringY: number[] = [];
  private active = false;
  private left = CHASE_TIME;
  private ringIdx = 0;
  private ringT = 0;
  private totalT = 0;
  private px = CX; private py = 0; private pz = CZ;
  private yaw = Math.PI * 0.75;
  private speed = 26;
  private bank = 0;
  private rivalIdx = 0;
  private rx = CX + 14; private ry = 0; private rz = CZ;
  private rivalYaw = 0;
  private rivalWait = 0;
  private overtaken: boolean[] = [false, false, false, false];
  private fading = false;
  private hzAcc = 0;
  private geomList: THREE.BufferGeometry[] = [];
  private matList: THREE.Material[] = [];
  private finished = false;

  constructor(private game: Game) {
    (game as any).ridgeHangGliderChase = this;
    this.base = this.ground(CX, CZ);
    for (const [x, z] of RINGS) this.ringY.push(this.ground(x, z) + 38);
    this.group.name = 'ridge-hang-glider-chase';
    this.buildPad();
    this.buildGliders();
    this.rings = inst.batch('hoop', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(14, 14, 14) });
    this.rings.visible = false;
    this.playerGlider.visible = false;
    this.rivalGlider.visible = false;
    this.playerGlider.name = 'ridge-hang-glider-player';
    this.rivalGlider.name = 'ridge-hang-glider-rival';
    this.game.gfx.scene.add(this.group);
    this.group.add(this.playerGlider, this.rivalGlider);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  busy() { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, ring: this.ringIdx, rival: this.rivalIdx,
      timeLeft: Math.max(0, Math.round(this.left)), x: +this.px.toFixed(1), y: +this.py.toFixed(1), z: +this.pz.toFixed(1),
      fading: this.fading, finished: this.finished };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat ridge */ }
    return 20;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private gliderGeo(main: number): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(0.3, 0.16, 5, 8), 0, 0, 0, Math.PI / 2, 0, 0, main),
      part(new THREE.SphereGeometry(0.32, 8, 6), 0, 0.05, 2.4, 0, 0, 0, 0x9fd8ff),
      part(new THREE.BoxGeometry(10.5, 0.12, 1.5), 0, 0.35, 0.6, 0, 0, 0, main),
      part(new THREE.BoxGeometry(2.4, 0.1, 1.0), 0, 0.25, -2.3, 0, 0, 0, main),
      part(new THREE.BoxGeometry(0.1, 1.0, 0.9), 0, 0.6, -2.3, 0, 0, 0, main),
      part(new THREE.BoxGeometry(0.12, 0.6, 0.12), -0.5, -0.5, -1.5, 0, 0, 0, 0x222222),
      part(new THREE.BoxGeometry(0.12, 0.6, 0.12), 0.5, -0.5, -1.5, 0, 0, 0, 0x222222),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) this.geomList.push(geo);
    return geo!;
  }

  private buildGliders() {
    const mk = (main: number, name: string) => {
      const geo = this.gliderGeo(main);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.3 }));
      mesh.name = name; mesh.castShadow = false;
      return mesh;
    };
    this.playerGlider.add(mk(0xff7a1a, 'ridge-player-wing'));
    this.rivalGlider.add(mk(0x2fa8ff, 'ridge-rival-wing'));
  }

  private buildPad() {
    const gy = this.base;
    const parts: THREE.BufferGeometry[] = [
      box(14, 0.4, 8, CX, gy + 0.2, CZ, 0x8a8f96),
      box(14.4, 0.25, 8.4, CX, gy + 0.05, CZ, 0x6a6f78),
      box(0.3, 2.4, 0.3, CX - 6, gy + 1.4, CZ - 3.6, 0x8a6a42),
      box(0.3, 2.4, 0.3, CX + 6, gy + 1.4, CZ - 3.6, 0x8a6a42),
      box(0.3, 2.4, 0.3, CX - 6, gy + 1.4, CZ + 3.6, 0x8a6a42),
      box(0.3, 2.4, 0.3, CX + 6, gy + 1.4, CZ + 3.6, 0x8a6a42),
      box(13, 0.25, 0.25, CX, gy + 2.7, CZ - 3.6, 0xb03a2a),
      box(13, 0.25, 0.25, CX, gy + 2.7, CZ + 3.6, 0xb03a2a),
      box(5, 1.4, 0.18, CX, gy + 1.5, CZ + 4.2, 0xffd23f),
      cyl(0.1, 0.13, 6.5, CX + 9, gy + 3.25, CZ - 5, 0x8a8f99, 6),
      cyl(0.3, 0.36, 0.3, CX + 9, gy + 6.6, CZ - 5, 0xff4444, 8),
      box(2.2, 0.8, 0.15, CX - 9, gy + 1.2, CZ + 3, 0x2e7d9e),
    ];
    // parked gliders on the deck
    for (const [ox, oy, oz, hex] of [[-4, gy + 0.5, CZ - 1, 0x2fa84f], [4, gy + 0.5, CZ + 1, 0xf2d23f]] as const) {
      parts.push(box(9, 0.1, 1.3, ox, oy + 0.3, oz, hex, 0.4));
      parts.push(box(0.25, 0.25, 4.4, ox, oy, oz, hex, 0.4));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geomList.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    mesh.name = 'ridge-hang-glider-pad';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private placeRings() {
    for (let i = 0; i < 4; i++) {
      const [x, z] = RINGS[i];
      _q.setFromAxisAngle(_up, Math.atan2(x - this.px, z - this.pz));
      _m.compose(_p.set(x, this.ringY[i], z), _q, _s.set(1, 1, 1));
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(i < this.ringIdx ? 0x3cdc5a : i === this.ringIdx ? 0xffd23f : 0x88aaff));
    }
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private startChase() {
    if (this.active) return;
    this.active = true; this.finished = false;
    this.left = CHASE_TIME; this.ringIdx = 0; this.ringT = 0; this.totalT = 0;
    this.px = CX; this.pz = CZ; this.py = this.base + 9;
    this.yaw = Math.atan2(RINGS[0][0] - CX, RINGS[0][1] - CZ);
    this.speed = 26; this.bank = 0;
    this.rivalIdx = 0; this.rx = CX + 16; this.rz = CZ + 8; this.ry = this.base + 12;
    this.rivalWait = 0;
    this.overtaken = [false, false, false, false];
    this.fading = false; this.hzAcc = 0;
    const p = this.game.player;
    p.frozen = true; p.velocity.set(0, 0, 0);
    this.rings.visible = true;
    this.playerGlider.visible = true;
    this.rivalGlider.visible = true;
    this.placeRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'ridge-hang-glider-chase', text: 'Ride 4 thermals, out-fly the rival' });
    this.game.hud.toast('THERMAL CHASE!', '4 rings in order - hold at each ring to ride the lift');
  }

  private endChase(ok: boolean, big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    const p = this.game.player;
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(_p.set(this.px, this.ground(this.px, this.pz) + 0.1, this.pz));
    p.facing = this.yaw;
    this.playerGlider.visible = false;
    this.rivalGlider.visible = false;
    this.rings.visible = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'ridge-hang-glider-chase' });
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'Ridge hang glider chase' });
      this.game.hud.toast(big, small + ` +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ridge-hang-glider-chase' });
      this.game.hud.toast(big, small);
    }
  }

  private rideThermal() {
    if (!this.active || this.ringIdx >= 4) return;
    const idx = this.ringIdx;
    const fast = this.ringT < 40;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'Thermal ride' });
    this.py += 12;
    this.ringIdx++; this.ringT = 0;
    this.placeRings();
    if (this.fading) {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('FADED THERMAL!', `Mid-fade ride costs 10 seconds - +${pay} dollars`);
    } else {
      this.game.hud.toast(`THERMAL ${idx + 1}/4!`, `+${pay} dollars${fast ? ' (under 40 seconds: double)' : ''} - climb!`);
    }
    this.game.shake = Math.max(this.game.shake ?? 0, 0.01);
    if (this.ringIdx >= 4) {
      this.finished = true;
      const ahead = this.rivalIdx < 4;
      this.endChase(true, ahead ? 'CHASE WON!' : 'CHASE COMPLETE!', ahead ? 'All 4 thermals - you out-flew the rival' : 'All 4 thermals (the rival beat you to the last one)');
    }
  }

  private updateRival(dt: number) {
    if (this.rivalIdx >= 4) return;
    if (this.rivalWait > 0) { this.rivalWait -= dt; return; }
    const [tx, tz] = RINGS[this.rivalIdx];
    const ty = this.ringY[this.rivalIdx];
    const dx = tx - this.rx, dy = ty - this.ry, dz = tz - this.rz;
    const d = Math.hypot(dx, dy, dz) || 1;
    const sp = 24;
    this.rx += (dx / d) * sp * dt; this.ry += (dy / d) * sp * dt; this.rz += (dz / d) * sp * dt;
    this.rivalYaw = Math.atan2(dx, dz);
    if (d < 8) {
      this.rivalIdx++;
      this.rivalWait = 4;
      if (this.rivalIdx > this.ringIdx && this.rivalIdx - 1 < 4 && !this.overtaken[this.rivalIdx - 1]) {
        this.overtaken[this.rivalIdx - 1] = true;
        this.left = Math.max(0, this.left - 10);
        this.game.hud.toast('OVERTAKEN!', 'The rival took a ring first - 10 seconds lost');
      }
    }
    this.rivalGlider.position.set(this.rx, this.ry, this.rz);
    this.rivalGlider.rotation.set(0, this.rivalYaw, -0.15);
  }

  private updateChase(dt: number) {
    const g = this.game, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endChase(false, 'CHASE ABORTED', 'Back on solid ground'); return; }
    this.left -= dt; this.totalT += dt; this.ringT += dt;
    if (this.left <= 0) { this.left = 0; this.endChase(false, 'OUT OF TIME', 'The 4-minute thermal window closed'); return; }
    const turn = g.input.axis('KeyA', 'KeyD');
    this.yaw += turn * 0.85 * dt;
    const want = g.input.down('KeyW') ? 34 : g.input.down('KeyS') ? 17 : 26;
    this.speed += (want - this.speed) * Math.min(1, 1.4 * dt);
    this.bank += ((turn * -0.5) - this.bank) * Math.min(1, 6 * dt);
    this.px += Math.sin(this.yaw) * this.speed * dt;
    this.pz += Math.cos(this.yaw) * this.speed * dt;
    const gy = this.ground(this.px, this.pz);
    const [tx, tz] = RINGS[this.ringIdx];
    const inRing = this.ringIdx < 4 && Math.hypot(this.px - tx, this.pz - tz) < RIDE_DIST && Math.abs(this.py - this.ringY[this.ringIdx]) < RIDE_ALT;
    let lift = -2.2;
    if (this.ringIdx < 4 && Math.hypot(this.px - tx, this.pz - tz) < 22 && this.py > gy + 12 && this.py < gy + 75) lift = 3.8;
    this.py += lift * dt;
    if (inRing) {
      (g as any).interact?.offer({
        id: 'ridge-thermal-ride', x: tx, y: this.ringY[this.ringIdx], z: tz, r: RIDE_DIST + 6,
        priority: 5, hold: 1, label: `Ride the thermal - ${this.fading ? 'fading, -10 seconds' : 'hold to climb'}`,
        act: () => this.rideThermal(),
      });
    }
    if (this.py <= gy + 0.6) { this.endChase(false, 'CRASH LANDED', 'You sank into the ridge - the rival keeps the day'); return; }
    if (this.py > gy + 130) this.py = gy + 130;
    p.teleport(_p.set(this.px, this.py, this.pz));
    p.facing = this.yaw;
    this.playerGlider.position.set(this.px, this.py, this.pz);
    this.playerGlider.rotation.set(0, this.yaw, this.bank);
    this.updateRival(dt);
    this.hzAcc += dt;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      this.fading = (this.ringT % FADE_CYCLE) > FADE_AT;
      const h = this.ringIdx;
      this.rings.setColorAt(h, _c.setHex(this.fading ? 0xff5533 : 0xffd23f));
      this.setHud(`THERMALS ${this.ringIdx}/4  RIVAL ${Math.min(4, this.rivalIdx)}/4  ${Math.ceil(this.left)}s${this.fading ? '  THERMAL FADING' : ''}  A/D steer  W/S speed`);
    }
    this.blip.x = tx; this.blip.z = tz; this.blip.color = this.fading ? '#ff5533' : '#ffd23f';
    g.frameBlips.push(this.blip);
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game;
    const cam = g.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (this.active) { this.updateChase(dt); return; }
    if (camFar) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = g.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 80) return;
    g.frameBlips.push(this.blip);
    if (!g.player.vehicle && !g.dead && Math.hypot(p.x - CX, p.z - CZ) < 5) {
      if (this.open()) {
        (g as any).interact?.offer({
          id: 'ridge-hang-glider-launch', x: CX, y: this.base + 1, z: CZ, r: 4, priority: 4,
          label: `Launch the thermal chase - finish pays ${PAY.big} dollars`,
          act: () => this.startChase(),
        });
      } else {
        this.setHud('Thermal chase 09:00-17:00');
      }
    } else if (this.lastHud) this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.rings.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const geo of this.geomList) geo.dispose();
    for (const m of this.matList) m.dispose();
    this.hud?.remove();
    delete (this.game as any).ridgeHangGliderChase;
  }
}
