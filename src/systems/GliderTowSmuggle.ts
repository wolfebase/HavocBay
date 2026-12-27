/**
 * S2125 - Glider Tow Smuggle: release at altitude, not at the gate.
 * East-coast airfield flat at (1350, 676), ground from city.heightAt.
 * The fun is a tow that cannot be hurried: the tow plane drags the glider
 * up on a fixed rope, so release only once you are high enough to glide
 * to the drop. Release low and you are in the field (-10 s); fly low
 * over the checkpoint and you add 10 heat. Deliver 4 crates in 5 minutes
 * for PAY.heist. 10:00-18:00, on foot at the pad.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1350, CZ = 676;
const DROP_X = 1530, DROP_Z = 676;
const CHECK_X = 1440, CHECK_Z = 676;
const NEAR = 300;
const OPEN_FROM = 10, OPEN_TO = 18;
const RUN_TIME = 300;
const NEED = 4;
const CEIL = 48;
const RELEASE_MIN = 25;
const CHECK_HIGH = 18;
const ROPE_LEN = 14;
const BASE_FALLBACK = 2;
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

type Phase = 'idle' | 'tow' | 'glide';

export class GliderTowSmuggle implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private glider = new THREE.Group();
  private towPlane = new THREE.Group();
  private disposed = false;
  private base = BASE_FALLBACK;
  private phase: Phase = 'idle';
  private px = CX; private py = 0; private pz = CZ;
  private tx = CX; private ty = 0; private tz = CZ;
  private yaw = Math.PI / 2;
  private speed = 0;
  private towT = 0;
  private releaseAlt = 0;
  private ready = false;
  private doomed = false;
  private checkDone = false;
  private delivered = 0;
  private runLeft = RUN_TIME;
  private runStarted = false;
  private checkT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private padRing!: InstHandle;
  private dropRing!: InstHandle;
  private checkRing!: InstHandle;
  private crates: InstHandle[] = [];
  private ropeLine: THREE.Line | null = null;
  private ropeGeo: THREE.BufferGeometry | null = null;
  private ropeMat: THREE.Material | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).gliderTowSmuggle = this;
    this.group.name = 'glider-tow-smuggle';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* fallback */ }
    this.py = this.base + 1; this.ty = this.base + 2;
    this.buildApron();
    this.buildGlider();
    this.buildTowPlane();
    this.buildRope();
    this.buildDressing();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.gfx.scene.add(this.group);
    this.parked();
  }

  busy(): boolean { return this.phase !== 'idle'; }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase,
      altitude: this.phase === 'idle' ? 0 : +Math.max(0, this.py - this.ground(this.px, this.pz)).toFixed(1),
      delivered: this.delivered, timeLeft: Math.max(0, Math.round(this.runLeft)),
      ready: this.ready, releaseAlt: +this.releaseAlt.toFixed(1),
      x: +this.px.toFixed(1), z: +this.pz.toFixed(1), open: this.open(),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.base;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(name: string, vol = 0.5) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: vol, position: this._v.set(this.px, this.py, this.pz) }); } catch { /* no audio */ }
  }
  private addHeat(h: number) {
    try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ }
  }

  private buildApron() {
    const b = this.base;
    const parts: THREE.BufferGeometry[] = [
      box(34, 0.12, 16, CX, b + 0.06, CZ, 0x8f9094),
      box(34, 0.05, 0.7, CX, b + 0.13, CZ, 0xffd23f),
      box(8, 0.25, 6, CX, b + 0.12, CZ, 0x6a6f76),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildGlider() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(0.3, 0.16, 5.4, 8), 0, 0, 0, Math.PI / 2, 0, 0, 0xf2e8d0),
      part(new THREE.SphereGeometry(0.32, 8, 6), 0, 0.05, 2.8, 0, 0, 0, 0x9fd8ff),
      part(new THREE.BoxGeometry(11.5, 0.12, 1.6), 0, 0.35, 0.6, 0, 0, 0, 0xff5a2a),
      part(new THREE.BoxGeometry(2.6, 0.1, 1.1), 0, 0.25, -2.4, 0, 0, 0, 0xff8a4a),
      part(new THREE.BoxGeometry(0.1, 1.1, 1.0), 0, 0.6, -2.4, 0, 0, 0, 0xcc3322),
      part(new THREE.BoxGeometry(0.12, 0.6, 0.12), -0.5, -0.5, -1.6, 0, 0, 0, 0x333333),
      part(new THREE.BoxGeometry(0.12, 0.6, 0.12), 0.5, -0.5, -1.6, 0, 0, 0, 0x333333),
      box(0.7, 0.5, 0.7, -0.4, -0.7, 0.6, 0xb98a58),
      box(0.7, 0.5, 0.7, 0.4, -0.7, 0.6, 0xb98a58),
      box(0.7, 0.5, 0.7, -0.4, -0.7, -0.2, 0xd8a03c),
      box(0.7, 0.5, 0.7, 0.4, -0.7, -0.2, 0xd8a03c),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.glider.add(mesh);
    this.glider.name = 'glider-tow-smuggle-glider';
    this.group.add(this.glider);
  }

  private buildTowPlane() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(0.85, 0.7, 9, 12), 0, 1.15, 0, Math.PI / 2, 0, 0, 0xe8e4da),
      part(new THREE.SphereGeometry(0.85, 12, 8), 0, 1.15, 4.5, 0, 0, 0, 0xd8b84a),
      part(new THREE.BoxGeometry(1.5, 0.55, 1.6), 0, 1.65, 3.2, 0, 0, 0, 0x2a6fa8),
      part(new THREE.BoxGeometry(11, 0.16, 1.7), 0, 1.35, 1.2, 0, 0, 0, 0xd23c2a),
      part(new THREE.BoxGeometry(0.16, 1.5, 1.5), 0, 2.0, -4.2, 0, 0, 0, 0xd23c2a),
      part(new THREE.BoxGeometry(4.4, 0.12, 1.1), 0, 1.9, -4.2, 0, 0, 0, 0xe8e4da),
      part(new THREE.BoxGeometry(0.9, 0.9, 0.14), 0, 1.15, 5.65, 0, 0, 0, 0x222222),
    ];
    for (const sx of [-1, 1]) {
      parts.push(part(new THREE.CylinderGeometry(0.32, 0.32, 0.18, 10), sx * 1.35, 0.32, 1.2, 0, 0, Math.PI / 2, 0x15171a));
      parts.push(part(new THREE.CylinderGeometry(0.32, 0.32, 0.18, 10), sx * 0.55, 0.32, -3.4, 0, 0, Math.PI / 2, 0x15171a));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.towPlane.add(mesh);
    this.towPlane.name = 'glider-tow-smuggle-tow-plane';
    this.group.add(this.towPlane);
  }

  private buildRope() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9 * 3), 3));
    this.ropeGeo = geo; this.myGeos.push(geo);
    const mat = mats.uniqueBasic({ color: 0x2b2b2b });
    this.ropeMat = mat;
    const line = new THREE.Line(geo, mat);
    line.frustumCulled = false; line.visible = false;
    this.ropeLine = line;
    this.group.add(line);
  }

  private buildDressing() {
    const b = this.base;
    props.add(this.group, 'gantry', { x: CX - 8, y: b, z: CZ - 6, rotY: Math.PI / 2, text: 'GLIDER TOW', color: 0xffb020 });
    props.add(this.group, 'neon', { x: CX + 4, y: b + 4.4, z: CZ - 8, rotY: Math.PI, text: 'TOW', color: 0xffb020 });
    props.add(this.group, 'crates', { x: CX - 6, y: b, z: CZ + 8, rotY: 0.3, color: 0xd8a03c });
    props.add(this.group, 'crates', { x: DROP_X - 8, y: this.ground(DROP_X - 8, DROP_Z), z: DROP_Z + 8, rotY: -0.2, color: 0xb08040 });
    props.add(this.group, 'lamp', { x: CX - 12, y: b, z: CZ + 10, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 10, y: b, z: CZ - 9, rotY: -0.4, color: 0xffe9a0 });
    props.add(this.group, 'cones', { x: CX + 6, y: b, z: CZ + 7, rotY: Math.PI / 2, color: 0xff8a1e });
    props.add(this.group, 'cones', { x: DROP_X, y: this.ground(DROP_X, DROP_Z + 9), z: DROP_Z + 9, rotY: 0, color: 0x3cdc5a });
    this.padRing = inst.add('ring', { x: CX, y: b + 0.06, z: CZ, scale: 5, color: 0xffd23f, owner: this.group });
    this.dropRing = inst.add('ring', { x: DROP_X, y: this.ground(DROP_X, DROP_Z) + 0.06, z: DROP_Z, scale: 7, color: 0x3cdc5a, owner: this.group });
    this.checkRing = inst.add('ringThin', { x: CHECK_X, y: this.ground(CHECK_X, CHECK_Z) + 0.06, z: CHECK_Z, scale: 18, color: 0x35e0ff, owner: this.group });
    for (let i = 0; i < 4; i++) {
      this.crates.push(inst.add('box', { x: CX, y: b + 0.5, z: CZ, sx: 0.7, sy: 1, sz: 0.7, color: 0xd8a03c, owner: this.group, visible: false }));
    }
  }

  private parked() {
    this.phase = 'idle';
    this.px = CX; this.pz = CZ; this.py = this.base + 1;
    this.tx = CX + 8; this.tz = CZ - 4; this.ty = this.base + 1.15;
    this.yaw = Math.PI / 2; this.speed = 0; this.towT = 0;
    this.ready = false; this.doomed = false; this.checkDone = false; this.releaseAlt = 0;
    if (this.ropeLine) this.ropeLine.visible = false;
    for (const c of this.crates) c.setVisible(false);
    this.syncMeshes();
    this.setHud('');
  }

  private syncMeshes() {
    this.glider.position.set(this.px, this.py, this.pz);
    this.glider.rotation.set(0, this.yaw, 0);
    this.towPlane.position.set(this.tx, this.ty, this.tz);
    this.towPlane.rotation.set(0, Math.PI / 2, 0);
  }

  private freezePlayer(on: boolean) {
    const p = this.game.player;
    if (!p) return;
    p.frozen = on;
    if (on) p.velocity.set(0, 0, 0);
  }

  start() {
    if (this.phase !== 'idle' || this.disposed) return;
    const p = this.game.player;
    if (!p || p.vehicle || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('AIRFIELD CLOSED', 'Glider tows run 10:00 to 18:00'); return; }
    if (!this.runStarted) { this.runStarted = true; this.runLeft = RUN_TIME; this.delivered = 0; }
    this.phase = 'tow';
    this.towT = 0; this.checkT = 0; this.ready = false; this.doomed = false; this.checkDone = false;
    this.px = CX; this.pz = CZ; this.py = this.base + 1.2;
    this.tx = CX + ROPE_LEN + 4; this.tz = CZ; this.ty = this.base + 2.2;
    this.yaw = Math.PI / 2; this.speed = 12;
    this.freezePlayer(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'glider-tow-smuggle', text: 'Wait for altitude, then release' });
    this.game.hud.toast('TOWING', `Wait for 30 m, then release - ${NEED} crates, ${PAY.heist} dollars`);
    this.sound('confirmation_001.ogg');
  }

  stop() {
    if (this.phase === 'idle') return;
    this.endFlight(false, 'TOW CALLED OFF', 'Back on the ground');
  }

  private release() {
    if (this.phase !== 'tow') return;
    this.releaseAlt = Math.max(0, this.py - this.ground(this.px, this.pz));
    this.phase = 'glide';
    this.checkDone = false;
    if (this.ropeLine) this.ropeLine.visible = false;
    if (this.releaseAlt < RELEASE_MIN) {
      this.doomed = true;
      this.runLeft = Math.max(0, this.runLeft - 10);
      this.game.hud.toast('TOO LOW!', 'Released at the gate - the field, not the drop. -10 s');
      this.sound('back_001.ogg');
    } else {
      this.game.hud.toast('RELEASED!', 'High enough - glide to the green drop, stay high over the checkpoint');
      this.sound('bong_001.ogg', 0.7);
    }
  }

  private endFlight(ok: boolean, big: string, small: string) {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    const wasDoomed = this.doomed;
    this.freezePlayer(false);
    const p = this.game.player;
    if (p) {
      p.teleport(this._v.set(CX, this.ground(CX, CZ) + 0.1, CZ));
      p.facing = Math.PI / 2;
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'glider-tow-smuggle' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'glider tow smuggle' });
      this.game.hud.toast(big, `${small} +${PAY.heist} dollars`);
      this.sound('bong_001.ogg', 0.8);
      this.runStarted = false; this.delivered = 0;
    } else if (!wasDoomed || big !== 'IN THE FIELD') {
      this.game.hud.toast(big, small);
    } else {
      this.game.hud.toast(big, small);
    }
    this.parked();
  }

  private failFlight(big: string, small: string) {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.freezePlayer(false);
    const p = this.game.player;
    if (p) { p.teleport(this._v.set(CX, this.ground(CX, CZ) + 0.1, CZ)); p.facing = Math.PI / 2; }
    this.game.bus.emit('mission', { kind: 'fail', id: 'glider-tow-smuggle' });
    this.game.hud.toast(big, small);
    this.parked();
  }

  private stepTow(d: number) {
    this.towT += d;
    this.speed = Math.min(22, this.speed + 3.5 * d);
    if (this.tx >= CHECK_X + 30) { this.tx = CHECK_X + 30; this.speed = 0; }
    else this.tx += this.speed * d;
    const ceilY = this.ground(this.tx, this.tz) + CEIL;
    this.ty = Math.min(ceilY, this.ty + 6.5 * d);
    this.px = this.tx - ROPE_LEN;
    this.pz = this.tz;
    this.py = Math.max(this.ground(this.px, this.pz) + 1.2, this.ty - 1.2);
    this.yaw = Math.PI / 2;
    // altitude check, 10 Hz only while towed
    this.checkT -= d;
    if (this.checkT <= 0) {
      this.checkT = 0.1;
      const alt = this.py - this.ground(this.px, this.pz);
      if (alt >= 30) {
        if (!this.ready) this.game.hud.toast('RELEASE NOW', 'High enough to make the drop');
        this.ready = true;
      } else this.ready = false;
    }
    this.syncMeshes();
    this.syncRope();
    this.syncCrates();
    this.placePlayer();
    if (this.towT > 45) { this.failFlight('TOW DRAGGED ON', 'The tow plane banked home - try again'); return; }
  }

  private stepGlide(d: number) {
    const inp = this.game.input;
    if (inp) {
      this.yaw += inp.axis('KeyA', 'KeyD') * 1.1 * d;
      const want = inp.down('KeyW') ? 32 : inp.down('KeyS') ? 15 : 26;
      this.speed += (want - this.speed) * Math.min(1, 1.5 * d);
    }
    this.px += Math.sin(this.yaw) * this.speed * d;
    this.pz += Math.cos(this.yaw) * this.speed * d;
    this.py -= (this.doomed ? 5.5 : 2.2) * d;
    const gy = this.ground(this.px, this.pz);
    // checkpoint: low pass = heat, once per glide
    if (!this.checkDone && (this.px - CHECK_X) ** 2 + (this.pz - CHECK_Z) ** 2 < 18 * 18) {
      this.checkDone = true;
      if (this.py - gy < CHECK_HIGH) {
        this.addHeat(10);
        this.game.hud.toast('CHECKPOINT LOW!', 'Seen below 18 m - 10 heat');
        this.sound('back_001.ogg');
      } else this.game.hud.toast('HIGH AND CLEAN', 'Checkpoint cleared unseen');
    }
    this.syncMeshes();
    this.syncCrates();
    this.placePlayer();
    if (this.py <= gy + 0.6) {
      const inDrop = (this.px - DROP_X) ** 2 + (this.pz - DROP_Z) ** 2 < 49;
      if (inDrop && !this.doomed) {
        this.delivered++;
        this.game.hud.toast(`CRATE ${this.delivered}/${NEED} DROPPED`, this.delivered >= NEED ? 'All crates delivered!' : 'Back to the pad for the next tow');
        if (this.delivered >= NEED) { this.endFlight(true, 'SMUGGLE COMPLETE', `${NEED} crates in ${Math.round(RUN_TIME - this.runLeft)} s`); return; }
        this.parked();
      } else if (this.doomed) {
        this.failFlight('IN THE FIELD', 'Too low on release - that crate is lost. -10 s already charged');
      } else if (inDrop) {
        this.failFlight('TOUCHED DOWN SHORT', 'The drop wanted a clean landing');
      } else {
        this.failFlight('IN THE FIELD', 'You landed away from the green drop ring');
      }
      return;
    }
    const dx = this.px - CX, dz = this.pz - CZ;
    if (dx * dx + dz * dz > 340 * 340) this.failFlight('LOST THE DROP', 'Too far from the airfield - tow aborted');
  }

  private placePlayer() {
    const p = this.game.player;
    if (!p) return;
    p.teleport(this._v.set(this.px, this.py, this.pz));
    p.facing = this.yaw;
  }

  private syncRope() {
    const line = this.ropeLine, geo = this.ropeGeo;
    if (!line || !geo) return;
    line.visible = this.phase === 'tow';
    if (this.phase !== 'tow') return;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const ax = this.tx - 4.6, ay = this.ty + 1.1, az = this.tz;
    const bx = this.px + 2.7, by = this.py, bz = this.pz;
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      pos.setXYZ(i, ax + (bx - ax) * t, ay + (by - ay) * t - 0.25 * Math.sin(Math.PI * t), az + (bz - az) * t);
    }
    pos.needsUpdate = true;
  }

  private syncCrates() {
    const off = [[-0.4, 0.6], [0.4, 0.6], [-0.4, -0.2], [0.4, -0.2]];
    for (let i = 0; i < 4; i++) {
      this.crates[i].setVisible(this.phase !== 'idle');
      if (this.phase !== 'idle') this.crates[i].setTRS(this.px + off[i][0], this.py - 0.9, this.pz + off[i][1], 0.7, 1, 0.7, this.yaw);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near || this.phase !== 'idle';
    if (!near && this.phase === 'idle') { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player;
    if (this.phase !== 'idle') {
      if (!p || p.vehicle || p.health <= 0 || this.game.dead) { this.failFlight('FLIGHT ABORTED', 'Back on solid ground'); return; }
      if (this.runStarted) {
        this.runLeft -= d;
        if (this.runLeft <= 0) { this.failFlight('TIME UP', `${this.delivered}/${NEED} crates delivered`); return; }
      }
      if (this.phase === 'tow') {
        this.stepTow(d);
        if (this.busy()) (this.game as any).interact?.offer({
          id: 'glider-tow-smuggle-release', x: this.px, y: this.py, z: this.pz, r: 8, priority: 4,
          label: this.ready ? 'Release the glider - high enough!' : 'Release (too low - risky)',
          act: () => this.release(),
        });
      }
      else this.stepGlide(d);
      if (!this.busy()) return;
      this.blip.x = this.phase === 'glide' ? DROP_X : this.px;
      this.blip.z = this.phase === 'glide' ? DROP_Z : this.pz;
      this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      const alt = Math.max(0, Math.round(this.py - this.ground(this.px, this.pz)));
      if (this.phase === 'tow') this.setHud(this.ready ? `TOW ${alt} m - RELEASE NOW` : `TOW ${alt} m - WAIT FOR 30 m`);
      else this.setHud(`GLIDE ${alt} m - ${this.delivered}/${NEED} CRATES - ${Math.max(0, Math.ceil(this.runLeft))} s`);
      return;
    }
    // idle: offer on foot at the pad
    if (p && !p.vehicle && !this.game.dead && this.open() &&
        (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'glider-tow-smuggle-start', x: CX, y: this.base + 1, z: CZ, r: 6, priority: 3,
        label: this.runStarted ? `Next tow - ${this.delivered}/${NEED} crates` : `Glider tow - ${NEED} crates, ${PAY.heist} dollars`,
        act: () => this.start(),
      });
      this.setHud(this.runStarted ? `${this.delivered}/${NEED} crates - ${Math.max(0, Math.ceil(this.runLeft))} s left` : `TOW - wait for 30 m, release, stay high at the checkpoint - ${PAY.heist} dollars`);
    } else if (p && !p.vehicle && !this.open() && (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2 < 36) {
      this.setHud('TOWS 10:00-18:00');
    } else this.setHud('');
    if (near) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.game.frameBlips.push(this.blip); }
  }

  dispose() {
    this.disposed = true;
    if (this.phase !== 'idle') this.freezePlayer(false);
    this.phase = 'idle';
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    for (const c of this.crates) c.remove();
    this.crates.length = 0;
    this.padRing?.remove(); this.dropRing?.remove(); this.checkRing?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    if (this.ropeMat) this.ropeMat.dispose();
    delete (this.game as any).gliderTowSmuggle;
  }
}
