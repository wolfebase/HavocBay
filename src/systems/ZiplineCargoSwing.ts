/**
 * S2076 - Zipline Cargo Swing: brake the load, not the line.
 * Mount Havoc north ridge, pad at (-820, -1320) 12 m off the ridge track, cable
 * running east 72 m to a drop bin. The fun is a swinging load on a fixed cable:
 * the crate swings below the trolley and the wind pushes it, so you brake when
 * the crate swings toward the drop and let it run when it swings away. A crate
 * that arrives swinging hard hits the ground and breaks. 4 clean drops in
 * 5 minutes pays PAY.gig; a broken crate or a wind push costs 10 s. 09:00-18:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -820, CZ = -1320;          // ridge pad / cable start
const DROP_X = CX + 72;               // drop bin, east along the ridge
const OPEN_FROM = 9, OPEN_TO = 18;
const TIME_LIMIT = 300;
const NEAR = 300;
const L = 6.2;                        // pendulum length (cable to crate centre)
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); n.deleteAttribute('uv'); return n; }
  g.deleteAttribute('uv'); return g;
};
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}

type Phase = 'idle' | 'ride' | 'settle';
type CrateState = 'pad' | 'active' | 'drop' | 'fallen';

export class ZiplineCargoSwing implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private myGeos: THREE.BufferGeometry[] = [];
  private phase: Phase = 'idle';
  private startY = 6;
  private dropY = 6;
  private cableY = 16;
  private trolley = new THREE.Group();
  private pivot = new THREE.Group();
  private lever: THREE.Mesh | null = null;
  private cableGeo: THREE.BufferGeometry | null = null;
  private crates: { mesh: THREE.Mesh; state: CrateState }[] = [];
  private padRing!: InstHandle;
  private dropRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  // run state
  private timeLeft = TIME_LIMIT;
  private delivered = 0;
  private broken = 0;
  private s = 0;                      // 0..1 along the cable
  private speed = 0;                  // m/s along the cable
  private theta = 0;                  // swing angle, + toward the drop
  private omega = 0;
  private thetaZ = 0;                 // small lateral sway, visual only
  private braking = false;            // brake lever toggled by the offer
  private settleT = 0;
  private settleBroken = false;
  private acc10 = 0;                  // 10 Hz swing / wind check
  private windX = 2.5;
  private windZ = 0.8;
  private windMag = 2.7;
  private gustIn = 16;
  private lastBrakeKey = false;

  constructor(private game: Game) {
    (game as any).ziplineCargoSwing = this;
    this.group.name = 'zipline-cargo-swing';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.startY = y; } catch { /* fallback */ }
    try { const y = game.city.heightAt(DROP_X, CZ); if (Number.isFinite(y)) this.dropY = y; } catch { /* fallback */ }
    this.cableY = Math.max(this.startY, this.dropY) + 10;
    this.build();
    this.game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase,
      delivered: this.delivered, broken: this.broken, timeLeft: Math.round(Math.max(0, this.timeLeft)),
      theta: +this.theta.toFixed(3), speed: +this.speed.toFixed(2), braking: this.braking,
      wind: +this.windMag.toFixed(1), open: this.open(),
    };
  }

  busy(): boolean { return this.phase !== 'idle'; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }

  private build() {
    const sy = this.startY, dy = this.dropY, cy = this.cableY;
    // towers + drop bin + pad deck, one merged vertex-coloured mesh
    const parts: THREE.BufferGeometry[] = [];
    for (const tx of [CX, DROP_X]) {
      const gy = tx === CX ? sy : dy;
      for (const dx of [-1.1, 1.1]) for (const dz of [-1.1, 1.1])
        parts.push(part(new THREE.BoxGeometry(0.35, cy - gy, 0.35), tx + dx, gy + (cy - gy) / 2, CZ + dz, 0x4a4f55));
      parts.push(part(new THREE.BoxGeometry(3.6, 0.5, 3.6), tx, cy - 0.25, CZ, 0x2f343a));
      parts.push(part(new THREE.BoxGeometry(4.6, 0.3, 0.3), tx, cy + 0.15, CZ, 0xffb020));
    }
    parts.push(part(new THREE.BoxGeometry(5, 0.25, 4), CX, sy + 0.12, CZ, 0x8f9094));
    for (const dx of [-1.4, 1.4]) parts.push(part(new THREE.BoxGeometry(0.3, 1, 2.8), DROP_X + dx, dy + 0.5, CZ, 0x6b6f75));
    for (const dz of [-1.4, 1.4]) parts.push(part(new THREE.BoxGeometry(2.8, 1, 0.3), DROP_X, dy + 0.5, CZ + dz, 0x6b6f75));
    parts.push(part(new THREE.BoxGeometry(3.4, 0.18, 2.4), DROP_X, dy + 1.05, CZ, 0x3cdc5a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // cable: one line, slight sag
    const pos = new Float32Array(9 * 3);
    for (let i = 0; i < 9; i++) {
      const t = i / 8;
      pos[i * 3] = CX + (DROP_X - CX) * t;
      pos[i * 3 + 1] = cy - Math.sin(Math.PI * t) * 1.1;
      pos[i * 3 + 2] = CZ;
    }
    this.cableGeo = new THREE.BufferGeometry();
    this.cableGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.myGeos.push(this.cableGeo);
    const cable = new THREE.Line(this.cableGeo, mats.uniqueBasic({ color: 0x1c1e22 }));
    cable.frustumCulled = false;
    this.group.add(cable);
    // dressing: gantry, crates, ZIP neon, lights
    props.add(this.group, 'gantry', { x: CX - 4, z: CZ + 5, rotY: 0.3, text: 'ZIP LINE', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 5, z: CZ + 4.5, rotY: 0.4, color: 0xd8a03c });
    props.add(this.group, 'neon', { x: CX - 3, y: sy + 3.4, z: CZ - 5, text: 'ZIP', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 3, z: CZ + 5, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: DROP_X + 4, z: CZ + 4, rotY: -0.4, color: 0x35e0ff });
    props.add(this.group, 'barrels', { x: DROP_X - 4.5, z: CZ + 4.5, rotY: 0.2, color: 0x2f7ad8 });
    this.padRing = inst.add('ring', { x: CX, y: sy + 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.dropRing = inst.add('ring', { x: DROP_X, y: dy + 0.06, z: CZ, scale: 4, color: 0x3cdc5a, owner: this.group });
    // trolley platform + brake lever + pendulum pivot (rope + crate hang here)
    const platGeo = mergeGeometries([
      part(new THREE.BoxGeometry(1.4, 0.18, 2.2), 0, 0, 0, 0x3a3f46),
      part(new THREE.BoxGeometry(0.16, 0.16, 0.5), -0.5, 0.15, 0.9, 0x8a8f96),
      part(new THREE.BoxGeometry(0.16, 0.16, 0.5), 0.5, 0.15, 0.9, 0x8a8f96),
      part(new THREE.BoxGeometry(1.2, 0.5, 0.08), 0, -0.35, -1.05, 0xd8a03c),
    ], false);
    if (platGeo) {
      this.myGeos.push(platGeo);
      this.trolley.add(new THREE.Mesh(platGeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 })));
    }
    const leverGeo = new THREE.BoxGeometry(0.12, 1, 0.12);
    this.myGeos.push(leverGeo);
    this.lever = new THREE.Mesh(leverGeo, mats.basic({ color: 0xff4444 }));
    this.lever.position.set(0.45, 0.5, -0.9);
    this.trolley.add(this.lever);
    const ropeGeo = new THREE.CylinderGeometry(0.05, 0.05, L, 6);
    this.myGeos.push(ropeGeo);
    const rope = new THREE.Mesh(ropeGeo, mats.std({ color: 0x222222, roughness: 0.7 }));
    rope.position.y = -L / 2;
    this.pivot.add(rope);
    this.trolley.add(this.pivot);
    this.group.add(this.trolley);
    // 4 crate meshes, stacked at the pad until used
    const crateGeo = mergeGeometries([
      part(new THREE.BoxGeometry(1.15, 1.15, 1.15), 0, 0, 0, 0xc98a3a),
      part(new THREE.BoxGeometry(1.2, 0.14, 1.2), 0, 0.5, 0, 0x8a5a22),
      part(new THREE.BoxGeometry(1.2, 0.14, 1.2), 0, -0.5, 0, 0x8a5a22),
      part(new THREE.BoxGeometry(0.14, 1.2, 1.2), 0.5, 0, 0, 0x8a5a22),
      part(new THREE.BoxGeometry(0.14, 1.2, 1.2), -0.5, 0, 0, 0x8a5a22),
      part(new THREE.BoxGeometry(0.5, 0.5, 0.06), 0, 0.1, 0.6, 0x35e0ff),
    ], false);
    if (crateGeo) {
      this.myGeos.push(crateGeo);
      const mat = mats.std({ vertexColors: true, roughness: 0.8 });
      for (let i = 0; i < 4; i++) {
        const mesh = new THREE.Mesh(crateGeo, mat);
        mesh.castShadow = false;
        this.crates.push({ mesh, state: 'pad' });
        this.placePad(i);
        this.group.add(mesh);
      }
    }
    this.syncTrolley();
  }

  private cablePoint(s: number, out: _vT): _vT {
    out.x = CX + (DROP_X - CX) * s;
    out.y = this.cableY - Math.sin(Math.PI * s) * 1.1;
    out.z = CZ;
    return out;
  }

  private placePad(i: number) {
    const c = this.crates[i]; if (!c) return;
    c.state = 'pad';
    this.group.add(c.mesh);
    c.mesh.position.set(CX - 2.2 + (i % 2) * 1.4, this.startY + 0.6 + Math.floor(i / 2) * 1.2, CZ + 2.6);
    c.mesh.rotation.set(0, i * 0.35, 0);
  }

  private syncTrolley() {
    this.cablePoint(this.s, _v);
    this.trolley.position.set(_v.x, _v.y - 0.4, CZ);
    this.pivot.rotation.z = -this.theta;
    this.pivot.rotation.x = this.thetaZ;
    if (this.lever) this.lever.rotation.x = this.braking ? -0.7 : 0.15;
  }

  private sound(name: string, vol = 0.5) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: vol, position: _v.set(CX, this.cableY, CZ) }); } catch { /* no audio */ }
  }

  private start() {
    if (this.phase !== 'idle') return;
    if (!this.open()) { this.game.hud.toast('ZIP LINE CLOSED', 'Runs 09:00 to 18:00'); return; }
    const first = this.crates.find((c) => c.state === 'pad');
    if (!first) return;
    this.phase = 'ride';
    this.timeLeft = TIME_LIMIT;
    this.delivered = 0; this.broken = 0;
    this.gustIn = 14 + Math.random() * 8;
    this.game.bus.emit('mission', { kind: 'start', id: 'zipline-cargo-swing', text: 'Drop 4 crates clean - brake the swing' });
    this.game.hud.toast('ZIP LINE LIVE', `4 crates in 5 minutes - pays ${PAY.gig} dollars`);
    this.sound('confirmation_001.ogg');
    this.beginTrip(first);
  }

  private beginTrip(c: { mesh: THREE.Mesh; state: CrateState }) {
    c.state = 'active';
    this.pivot.add(c.mesh);
    c.mesh.position.set(0, -L - 0.6, 0);
    c.mesh.rotation.set(0, 0, 0);
    this.s = 0; this.speed = 0;
    this.theta = 0.55; this.omega = 0.5; this.thetaZ = 0.06;
    this.braking = false;
  }

  private penalty(sec: number, big: string, small: string) {
    this.timeLeft = Math.max(0, this.timeLeft - sec);
    this.game.hud.toast(big, `${small} -${sec} s`);
    this.sound('back_001.ogg');
  }

  private arrive() {
    this.phase = 'settle';
    this.settleT = 1.4;
    this.settleBroken = Math.abs(this.theta) > 0.30 || Math.abs(this.omega) > 0.6;
    if (this.settleBroken) this.broken++;
    else this.delivered++;
    if (this.settleBroken) {
      this.penalty(10, 'CRATE BROKEN!', 'It hit the ground swinging - reset the load');
      this.game.bus.emit('mission', { kind: 'objective', id: 'zipline-cargo-swing', text: `Crate broken - ${this.delivered}/4 clean` });
    } else {
      this.game.hud.toast('CRATE DOWN', `${this.delivered}/4 clean - keep the swing small`);
      this.game.bus.emit('mission', { kind: 'objective', id: 'zipline-cargo-swing', text: `${this.delivered}/4 crates delivered` });
      this.sound('bong_001.ogg', 0.6);
    }
  }

  private finish(ok: boolean, why: string) {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'zipline-cargo-swing' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'zipline cargo swing' });
      this.game.hud.toast('ZIP LINE COMPLETE', `All 4 crates clean - +${PAY.gig} dollars`);
      this.sound('bong_001.ogg', 0.7);
    } else this.game.hud.toast('ZIP LINE ENDED', why);
    this.s = 0; this.theta = 0; this.omega = 0; this.speed = 0; this.braking = false;
    for (let i = 0; i < this.crates.length; i++) {
      if (this.crates[i].state === 'drop') continue;
      this.placePad(i);
    }
    this.syncTrolley();
    try { this.game.player.teleport(_v.set(CX, this.startY + 0.2, CZ + 3)); } catch { /* gone */ }
  }

  private endSettle() {
    const active = this.crates.find((c) => c.state === 'active');
    if (active) {
      const slot = this.crates.indexOf(active);
      if (this.settleBroken) {
        active.state = 'fallen';
        this.group.add(active.mesh);
        active.mesh.position.set(DROP_X + 1.2, this.dropY + 0.55, CZ + 2.2);
        active.mesh.rotation.set(0.25, 0.6, -0.15);
      } else {
        active.state = 'drop';
        this.group.add(active.mesh);
        active.mesh.position.set(DROP_X - 0.8 + (slot % 2) * 1.4, this.dropY + 1.65 + Math.floor(slot / 2) * 1.2, CZ);
        active.mesh.rotation.set(0, slot * 0.3, 0);
      }
    }
    if (this.delivered >= 4) { this.finish(true, ''); return; }
    if (this.timeLeft <= 0) { this.finish(false, 'Time up - not all four crates made it'); return; }
    const next = this.crates.find((c) => c.state === 'pad' || c.state === 'fallen');
    if (!next) { this.finish(false, 'No crates left to run'); return; }
    this.beginTrip(next);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearPad = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 30;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    // start offer (on foot, at the pad, in hours)
    if (onFoot && this.open() && this.phase === 'idle' && nearPad) {
      (this.game as any).interact?.offer({
        id: 'zipline-cargo-start', x: CX, y: this.startY + 1, z: CZ, r: 5, priority: 4,
        label: `Ride the ZIP line - 4 crates, ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (this.phase === 'ride' || this.phase === 'settle') {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false, 'Time up - not all four crates made it'); this.setHud(''); return; }
      if (!this.open()) { this.finish(false, 'The ridge closed for the day'); this.setHud(''); return; }
      // brake: keyboard S / Down holds, or the tap offer toggles the lever
      const keyBrake = this.game.input.down('KeyS') || this.game.input.down('ArrowDown');
      this.lastBrakeKey = keyBrake;
      const braking = this.braking || keyBrake;
      this.acc10 += d;
      if (this.acc10 >= 0.1) { // 10 Hz swing / wind check only in a run
        this.acc10 = 0;
        const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
        if (w) { this.windX = w.x; this.windZ = w.z; this.windMag = Math.hypot(w.x, w.z); }
        else { this.windX = 2.5 + Math.sin(this.game.time * 0.13) * 1.2; this.windZ = Math.cos(this.game.time * 0.09) * 0.8; this.windMag = Math.hypot(this.windX, this.windZ); }
        if (this.phase === 'ride') {
          this.gustIn -= 0.1;
          if (this.gustIn <= 0) {
            this.gustIn = 14 + Math.random() * 8;
            if (this.windMag > 1.2) {
              this.omega += (this.windX >= 0 ? 1 : -1) * 0.55;
              this.thetaZ += Math.sign(this.windZ || 1) * 0.08;
              this.penalty(10, 'WIND PUSH!', 'A gust shoved the load - brake into it');
            }
          }
        }
      }
      if (this.phase === 'ride') {
        // trolley speed: braking is slow, letting it run is fast
        const target = braking ? 1.3 : 4.2;
        this.speed += (target - this.speed) * Math.min(1, d * 3);
        this.s = Math.min(1, this.s + (this.speed * d) / (DROP_X - CX));
        // pendulum: gravity, damping (braking calms it), wind push
        const damp = braking ? 1.6 : 0.12;
        this.omega += (-(9.81 / L) * Math.sin(this.theta) - damp * this.omega + (this.windX * 0.06) * Math.cos(this.theta)) * d;
        this.theta += this.omega * d;
        this.theta = Math.max(-1.1, Math.min(1.1, this.theta));
        this.thetaZ += (-this.thetaZ * 1.4 + this.windZ * 0.02) * d;
        this.thetaZ = Math.max(-0.35, Math.min(0.35, this.thetaZ));
        if (this.s >= 1) this.arrive();
      } else {
        // settle: crate drops into the bin / onto the ground, swing dies fast
        this.settleT -= d;
        this.theta *= Math.max(0, 1 - 4 * d);
        this.omega = 0;
        if (this.settleT <= 0) { this.endSettle(); if (!this.busy()) { this.setHud(''); return; } }
      }
      this.syncTrolley();
      // ride the trolley: player stands on the platform, facing down the cable
      try {
        this.cablePoint(this.s, _v);
        this.game.player.teleport(_v.set(_v.x, _v.y - 1.5, CZ + 1.4));
        this.game.player.facing = Math.PI / 2;
      } catch { /* player gone */ }
      // brake toggle offer (phones tap; desktop also has S)
      const towardDrop = this.theta > 0.12 && this.omega > 0.15;
      (this.game as any).interact?.offer({
        id: 'zipline-cargo-brake', x: _v.x, y: this.cableY, z: CZ + 1.4, r: 6, priority: 7,
        label: braking ? 'Release the brake' : towardDrop ? 'BRAKE - swinging toward the drop' : 'Brake the line',
        act: () => { this.braking = !this.braking; },
      });
      this.blip.x = DROP_X; this.blip.z = CZ; this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      const left = Math.max(0, Math.ceil(this.timeLeft));
      const hint = this.phase === 'settle' ? 'DROPPING' : braking ? 'BRAKING' : towardDrop ? 'BRAKE NOW' : this.theta < -0.12 ? 'LET IT RUN' : 'ROLLING';
      this.setHud(`ZIP LINE ${this.delivered}/4 - ${left}s - ${hint}`);
    } else {
      if (this.open() && onFoot && nearPad)
        this.setHud(`ZIP LINE - 4 crates, ${PAY.gig} dollars`);
      else this.setHud('');
      if (this.open() && !this.game.dead) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f';
        this.game.frameBlips.push(this.blip);
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.padRing?.remove(); this.dropRing?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) { try { g.dispose(); } catch { /* already gone */ } }
    this.myGeos.length = 0;
    delete (this.game as any).ziplineCargoSwing;
  }
}

type _vT = { x: number; y: number; z: number };
