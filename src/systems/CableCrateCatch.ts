/**
 * S2426 - Cable Crate Catch: cut it, catch it, mind the swing.
 * Clearing at (1424, -86), 09:00-18:00. A crate rides a cable from a
 * gantry crane; hold E at the cab to cut it and the cable slips, so the crate
 * swings on a pendulum and sinks. Catch it in the net by holding E where it
 * will be, not where it is. 4 minutes, 6 crates: a catch banks PAY.petty,
 * 5 catches pays PAY.job, all 6 pays PAY.score; a ground hit costs PAY.petty
 * and the crate is out for 20 s. One gantry, 6 instanced crates, camera
 * > 300 m does no work.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 1424, CZ = -86;
const OPEN_H = 9, CLOSE_H = 18, ROUND_T = 240, NEAR = 300;
const HANG_Z = CZ - 6;
const CAB_X = CX - 17, CAB_Z = HANG_Z;
const NET_Z = HANG_Z;
const OUT_T = 20, CATCH_HOLD = 0.6, CUT_HOLD = 1.0;

interface Crate {
  x: number; len: number; state: 'hooked' | 'swinging' | 'caught' | 'out';
  theta: number; omega: number; slip: number; t: number; dir: number;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3(1, 1, 1);
const _v = new THREE.Vector3();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class CableCrateCatch implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private cratesBatch!: InstBatch;
  private cables: THREE.Group[] = [];
  private riggers: CharacterModel[] = [];
  private selRing!: InstHandle;
  private netRing!: InstHandle;
  private beam!: InstHandle;
  private crates: Crate[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private left = 0;
  private catches = 0;
  private crashes = 0;
  private sel = 0;
  private selCool = 0;
  private jobPaid = false;
  private scorePaid = false;
  private gy = 15.2;

  constructor(private game: Game) {
    (game as any).cableCrateCatch = this;
    this.group.name = 'cable-crate-catch';
    game.gfx.scene.add(this.group);
    this.gy = this.groundY(CX, CZ);
    for (let i = 0; i < 6; i++) {
      this.crates.push({ x: CX - 12.5 + i * 5, len: 7.6 + (i % 3) * 0.25, state: 'hooked', theta: 0, omega: 0, slip: 0, t: 0, dir: i % 2 ? -1 : 1 });
    }
    this.build();
    this.selRing = inst.add('ring', { x: CX - 12.5, y: this.gy + 0.08, z: HANG_Z, scale: 1.6, color: 0xffd23f, owner: this.group });
    this.netRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: NET_Z, scale: 5, color: 0x3ee06a, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: this.gy, z: HANG_Z, scale: 1, color: 0xff8a2a, owner: this.group });
    this.beam.setVisible(false);
    this.spawnRiggers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'cable-crate', name: 'CABLE CATCH', glyph: 'C', bg: '#8a5a2a',
        rows: () => [
          { t: 'Cable Crate Catch', s: this.active ? `Catches ${this.catches}/6 - ${Math.ceil(this.left)}s left` : this.open() ? `Entry ${PAY.petty} dollars, 5 catches pays ${PAY.job} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffd23f' },
          { t: 'Start a round', s: this.active ? 'Round live' : `Entry ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private groundY(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return 15.2;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    const gy = this.gy, parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, rx = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const cyl = (x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8, rx = 0, rz = 0) => {
      const g = new THREE.CylinderGeometry(r, r * 1.1, h, seg);
      if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    // Ground pad, gantry legs, top beam, braces, cab, counterweight, net frame.
    box(CX, gy + 0.06, CZ - 2, 40, 0.12, 26, 0x6f6250);
    box(CX, gy + 0.1, CZ - 2, 36, 0.08, 22, 0x8a7a5e);
    for (const sx of [-13, 13]) {
      box(CX + sx, gy + 4.5, HANG_Z - 1.6, 0.7, 9, 0.7, 0xd8542e);
      box(CX + sx, gy + 4.5, HANG_Z + 1.6, 0.7, 9, 0.7, 0xd8542e);
      box(CX + sx, gy + 9, HANG_Z, 0.8, 0.8, 4.2, 0xb84424);
      box(CX + sx, gy + 5.2, HANG_Z, 0.5, 6.4, 0.5, 0x3a4148, 0, sx < 0 ? 0.5 : -0.5);
    }
    box(CX, gy + 9.3, HANG_Z, 29, 0.7, 0.8, 0xd8542e);
    box(CX, gy + 9.95, HANG_Z, 29, 0.35, 0.5, 0xffd23f);
    for (let i = 0; i < 6; i++) box(CX - 12.5 + i * 5, gy + 8.85, HANG_Z, 0.35, 0.35, 0.35, 0x22262b);
    box(CAB_X, gy + 1.5, CAB_Z, 3.4, 3, 2.6, 0x2f6f8f);
    box(CAB_X, gy + 2.5, CAB_Z + 1.35, 3, 0.9, 0.1, 0x9fe8ff);
    box(CAB_X, gy + 3.2, CAB_Z, 3.8, 0.3, 3, 0xd8542e);
    box(CX + 15.5, gy + 1.2, HANG_Z, 2, 2.4, 2, 0x4a5058);
    // Catch net: posts, rails and a sagging mesh surface at waist height.
    for (const sx of [-8.5, 8.5]) for (const sz of [-1.4, 1.4]) {
      box(CX + sx, gy + 0.55, NET_Z + sz, 0.22, 1.1, 0.22, 0x3a4148);
    }
    box(CX, gy + 1.1, NET_Z - 1.4, 17.4, 0.18, 0.18, 0xffd23f);
    box(CX, gy + 1.1, NET_Z + 1.4, 17.4, 0.18, 0.18, 0xffd23f);
    box(CX, gy + 1.1, NET_Z, 0.18, 0.18, 2.9, 0x3a4148);
    cyl(CX - 10.5, gy + 0.8, NET_Z + 2.5, 0.1, 1.6, 0xffd23f, 6, 0, 0.5);
    cyl(CX + 10.5, gy + 0.8, NET_Z + 2.5, 0.1, 1.6, 0xffd23f, 6, 0, -0.5);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
      mesh.name = 'cable-catch-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    const netGeo = new THREE.PlaneGeometry(17, 2.8, 14, 2);
    netGeo.rotateX(-Math.PI / 2);
    const netMat = mats.uniqueBasic({ color: 0x9fd8ff, transparent: true, opacity: 0.55 }); netMat.wireframe = true;
    const net = new THREE.Mesh(netGeo, netMat);
    net.position.set(CX, gy + 1.02, NET_Z); net.userData.noBatch = true;
    this.group.add(net);
    // Cables: one pivot group per crate, cylinder hangs from the beam.
    const cableGeo = new THREE.CylinderGeometry(0.045, 0.045, 8.6, 6);
    const cableMat = mats.std({ color: 0x22262b, roughness: 0.5, metalness: 0.6 });
    for (const c of this.crates) {
      const pivot = new THREE.Group();
      pivot.position.set(c.x, gy + 9, HANG_Z);
      const cable = new THREE.Mesh(cableGeo, cableMat);
      cable.position.y = -4.3;
      const hook = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), mats.std({ color: 0xffd23f, roughness: 0.4, metalness: 0.5 }));
      hook.position.y = -8.6;
      pivot.add(cable, hook);
      pivot.userData.cable = cable; pivot.userData.hook = hook;
      this.group.add(pivot);
      this.cables.push(pivot);
    }
    // 6 crates in one prop batch, one draw call. prop('crate') is foot-at-y, so update() places the foot at cy - 0.55.
    this.cratesBatch = inst.batch(prop('crate'), 6, { owner: this.group });
    props.add(this.group, 'gantry', { x: CX, y: gy, z: CZ + 14, text: 'CABLE\nCATCH', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 19, y: gy, z: CZ + 7, rotY: 0.3 });
    props.add(this.group, 'pallets', { x: CX + 18, y: gy, z: CZ + 7, rotY: -0.2 });
    props.add(this.group, 'lamp', { x: CX - 13, y: gy, z: CZ + 8 });
    props.add(this.group, 'floodlight', { x: CX + 13, y: gy, z: CZ - 13, rotY: -2.2, color: 0xffd23f });
  }

  private spawnRiggers() {
    const spots: [number, number, number][] = [
      [CX - 11, HANG_Z + 4, 2.6], [CX - 3, HANG_Z + 4.5, 2.9], [CX + 6, HANG_Z - 4, -0.4], [CX + 14, HANG_Z + 4, 2.5],
    ];
    for (let i = 0; i < spots.length; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('worker', i % 2 === 1, () => 0.15 + i * 0.13));
        m.object.position.set(spots[i][0], this.gy, spots[i][1]);
        m.object.rotation.y = spots[i][2];
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.riggers.push(m);
      } catch { /* no riggers this visit */ }
    }
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  start(): boolean {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return false;
    if (!this.open()) { this.game.hud.toast('CABLE CATCH', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return false; }
    if (Math.hypot(this.game.player.position.x - CAB_X, this.game.player.position.z - CAB_Z) > 8) {
      this.game.hud.toast('CABLE CATCH', 'Go to the crane cab first');
      return false;
    }
    if (!charge(this.game, PAY.petty, 'cable catch entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return false;
    }
    this.active = true; this.left = ROUND_T; this.catches = 0; this.crashes = 0;
    this.sel = 0; this.jobPaid = false; this.scorePaid = false;
    for (const c of this.crates) { c.state = 'hooked'; c.theta = 0; c.omega = 0; c.slip = 0; c.t = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'cable-crate-catch', text: 'Catch 6 swinging crates in the net' });
    this.game.hud.toast('CABLE CATCH', `6 crates in 4 minutes - cut at the cab, catch at the net`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
    return true;
  }

  stop(ok = false, why = '') { this.end(ok, why); }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    for (const c of this.crates) { c.state = 'hooked'; c.theta = 0; c.omega = 0; c.slip = 0; c.t = 0; }
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'cable-crate-catch', text: `All 6 crates caught` });
      this.game.hud.toast('ALL 6 CAUGHT!', `Every crate in the net`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cable-crate-catch', text: why || 'Round over' });
      this.game.hud.toast('CABLE CATCH OVER', why || `Catches ${this.catches}/6`);
    }
    this.setHud('');
  }

  private cut(i: number) {
    const c = this.crates[i];
    if (!this.active || c.state !== 'hooked') return;
    c.state = 'swinging';
    c.theta = 0.42 * c.dir;
    c.omega = 0.8 + (9 - c.len) * 0.22; // swing speed from cut height
    c.slip = 0; c.t = 0;
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
    this.game.hud.toast('CABLE CUT!', 'Run to the net - catch it where it will be');
  }

  private catchCrate(c: Crate) {
    if (!this.active || c.state !== 'swinging') return;
    const p = this.game.player.position;
    const [cx, cy] = this.cratePos(c);
    if (Math.hypot(p.x - cx, p.z - HANG_Z) > 3.6 || cy > this.gy + 2.8) {
      this.game.hud.toast('MISSED!', 'It was not low and near you - wait for the swing');
      return;
    }
    c.state = 'caught'; c.t = 0;
    this.catches++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crate caught in the net' });
    this.game.hud.toast(`CAUGHT ${this.catches}/6`, `+${PAY.petty} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    if (this.catches >= 5 && !this.jobPaid) {
      this.jobPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'five crates caught' });
      this.game.hud.toast('FIVE CATCHES!', `Bonus +${PAY.job} dollars`);
    }
    if (this.catches >= 6 && !this.scorePaid) {
      this.scorePaid = true;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'all six crates caught' });
      this.game.hud.toast('PERFECT RUN!', `Bonus +${PAY.score} dollars`);
      this.end(true, 'All 6 crates caught');
    }
  }

  private crash(c: Crate) {
    c.state = 'out'; c.t = OUT_T; this.crashes++;
    takeUpTo(this.game, PAY.petty, 'crate smashed on the ground');
    this.game.hud.toast('CRASHED!', `Crate hit the ground - ${PAY.petty} dollars, out ${OUT_T}s`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
  }

  private cratePos(c: Crate): [number, number] {
    const L = c.len + c.slip;
    return [c.x + L * Math.sin(c.theta), this.gy + 9 - L * Math.cos(c.theta)];
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    let swinging = 0;
    for (const c of this.crates) if (c.state === 'swinging') swinging++;
    return { active: this.active, visible: this.visible, catches: this.catches, crashes: this.crashes, swinging, selected: this.sel, timeLeft: Math.max(0, Math.round(this.left * 10) / 10), open: this.open(), x: CX, z: CZ };
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 140) for (const r of this.riggers) r.update(d);

    // Pendulum physics (hooked sway, cut swing with cable slip, timers).
    let swingingLow: Crate | null = null;
    for (const c of this.crates) {
      c.t -= d;
      if (c.state === 'hooked') {
        c.theta = 0.045 * Math.sin(this.game.time * 1.3 + c.x * 0.7);
      } else if (c.state === 'swinging') {
        const L = c.len + c.slip;
        c.omega += (-(9.8 / L) * Math.sin(c.theta) - 0.05 * c.omega) * d;
        c.theta += c.omega * d;
        if (c.theta > 0.9) { c.theta = 0.9; c.omega = Math.min(0, c.omega); }
        if (c.theta < -0.9) { c.theta = -0.9; c.omega = Math.max(0, c.omega); }
        c.slip = Math.min(1.3, c.slip + d * 0.14);
        const [, cy] = this.cratePos(c);
        if (cy - 0.55 <= this.gy + 0.04) this.crash(c);
        else if (cy < this.gy + 2.4 && !swingingLow) swingingLow = c;
      } else if ((c.state === 'caught' || c.state === 'out') && c.t <= 0) {
        c.state = 'hooked'; c.theta = 0; c.omega = 0; c.slip = 0;
      }
    }
    // Sync crates + cables (6 matrices each, only while near).
    for (let i = 0; i < this.crates.length; i++) {
      const c = this.crates[i];
      const L = c.len + c.slip;
      const [cx, cy] = this.cratePos(c);
      _e.set(0, 0, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(cx, cy - 0.55, HANG_Z), _q, _s.set(1.1, 1.1, 1.1));
      this.cratesBatch.setMatrixAt(i, _m);
      const pivot = this.cables[i];
      pivot.rotation.z = -c.theta;
      const cable = pivot.userData.cable as THREE.Mesh;
      cable.scale.y = L / 8.6; cable.position.y = -L / 2;
      const hook = pivot.userData.hook as THREE.Mesh;
      hook.position.y = -L;
    }


    const atCab = Math.hypot(p.x - CAB_X, p.z - CAB_Z) < 6;
    this.selRing.set(this.crates[this.sel].x, this.gy + 0.08, HANG_Z, 1.6 + Math.sin(this.game.time * 4) * 0.2);
    this.selRing.setColor(this.active ? 0xffd23f : 0x9fd8ff);
    this.selRing.setVisible(true);
    this.netRing.setVisible(!!swingingLow || this.active);
    this.netRing.setColor(swingingLow ? 0xff8a2a : 0x3ee06a);
    if (swingingLow) {
      const [cx, cy] = this.cratePos(swingingLow);
      this.beam.setTRS(cx, this.gy + 0.05, HANG_Z, 1.4, 2.6, 1.4, 0);
      this.beam.setColor(0xff8a2a);
      this.beam.setVisible(true);
    } else this.beam.setVisible(false);
    if (Math.hypot(p.x - CX, p.z - CZ) < 50) this.game.frameBlips.push(this.blip);

    if (!this.active) {
      if (!this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CAB_X, p.z - CAB_Z) < 5.5) {
        (this.game as any).interact?.offer({
          id: 'cable-crate-start', x: CAB_X, y: this.gy + 1, z: CAB_Z, r: 5, priority: 4,
          label: this.open() ? `Cable catch round - entry ${PAY.petty} dollars, 5 catches pays ${PAY.job} dollars` : `Cable Catch (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open() && Math.hypot(p.x - CAB_X, p.z - CAB_Z) < 12
        ? `CABLE CATCH - entry ${PAY.petty} dollars, 6 crates, catch them in the net`
        : '');
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false, `Out of time - ${this.catches}/6 catches`); return; }
    // A/D (phone stick) picks the next hooked crate while standing at the cab.
    this.selCool -= d;
    if (atCab && this.selCool <= 0) {
      const ax = this.game.input.axis('KeyA', 'KeyD');
      if (Math.abs(ax) > 0.5) {
        this.selCool = 0.22;
        const step = ax > 0 ? 1 : -1;
        for (let k = 1; k <= 6; k++) {
          const j = (this.sel + step * k + 12) % 6;
          if (this.crates[j].state === 'hooked') { this.sel = j; break; }
        }
      }
    }
    if (!this.game.dead && !this.game.player.vehicle) {
      if (atCab && this.crates[this.sel].state === 'hooked') {
        (this.game as any).interact?.offer({
          id: `cable-crate-cut-${this.sel}`, x: CAB_X, y: this.gy + 1, z: CAB_Z, r: 5.5, priority: 6, hold: CUT_HOLD,
          label: `Cut crate ${this.sel + 1} - hold, catch it in the net`,
          act: () => this.cut(this.sel),
        });
      }
      // Catch only when a swinging crate is low and passing near the player.
      for (const c of this.crates) {
        if (c.state !== 'swinging') continue;
        const [cx, cy] = this.cratePos(c);
        if (cy < this.gy + 2.8 && Math.hypot(p.x - cx, p.z - HANG_Z) < 3.6) {
          (this.game as any).interact?.offer({
            id: 'cable-crate-catch', x: cx, y: this.gy + 1, z: HANG_Z, r: 3.6, priority: 9, hold: CATCH_HOLD,
            label: 'CATCH IT - hold!',
            act: () => this.catchCrate(c),
          });
          break;
        }
      }
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(swingingLow
      ? `CATCH IT ${this.catches}/6 - low and swinging - ${mins}:${String(secs).padStart(2, '0')} left`
      : `CRATES ${this.catches}/6 - cut crate ${this.sel + 1} at the cab - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.cratesBatch?.dispose(); } catch { /* already gone */ }
    try { this.selRing.remove(); this.netRing.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).cableCrateCatch;
  }
}
