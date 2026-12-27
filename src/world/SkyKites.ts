/**
 * Sky Kites - Sunset Shore kite festival, launch hut at (262, 520) on the sand.
 * 36 festival kites (one InstancedMesh) morph between ring, V and wave over
 * the bay, each trailing ribbon segments on a second InstancedMesh shared with
 * the pennant / bunting flags. The fun is: the tail is the steering - a kite
 * only holds while its ribbon tail streams behind it. Launch the 5-dollar gold
 * kite and keep it streaming: A/D steer, W/S trim, keep moving. A sagging tail
 * costs 10 seconds of flight; 3 clean 2-second holds pay PAY.job.
 * At rest only a KITES sign and one 3 m ring at (262, 520); the festival
 * kites, ribbons and pennants appear only while a flight is live.
 * No per-frame allocations.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const N = 36;              // festival kites (instance 0 is the player's)
const SEG = 5;             // ribbon segments per kite
const PEN = 12;            // pennant / bunting flags sharing the ribbon mesh
const RIB = (N + 1) * SEG;
const CX = 262, CZ = 590;  // festival airspace centre
const LAUNCH_X = 262, LAUNCH_Z = 520;
const MAX_DIST = 600;
const COST = 5, MAX_TIME = 60, HOLD_NEED = 3, HOLD_TIME = 2.2, SAG_COST = 10;
const CORAL = 0xff5a4e;
const COLOURS = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xf2b705, 0x9b3bd6, 0x12c2c2, 0xff7a1a, 0xf5f0e6];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { if (g.index) { const n = g.toNonIndexed(); g.dispose(); n.deleteAttribute('uv'); return n; } g.deleteAttribute('uv'); return g; };

/** Diamond kite with wooden cross sticks, +Y up, facing +Z. */
function kiteGeometry(): THREE.BufferGeometry {
  const pos = [0, 1.5, 0, -1.35, 0.25, 0, 0, -1.7, 0, 0, 1.5, 0, 0, -1.7, 0, 1.35, 0.25, 0];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(new Array(pos.length / 3).fill(1).flatMap(() => [1, 1, 1]), 3));
  geo.computeVertexNormals();
  const hStick = tint(flat(new THREE.BoxGeometry(2.7, 0.09, 0.05)), 0x8a5a34); hStick.translate(0, 0.25, 0.03);
  const vStick = tint(flat(new THREE.BoxGeometry(0.09, 3.2, 0.05)), 0x8a5a34); vStick.translate(0, -0.1, 0.03);
  const out = mergeGeometries([geo, hStick, vStick], false)!;
  geo.dispose(); hStick.dispose(); vStick.dispose();
  return out;
}

export class SkyKites implements System {
  static anchor = { x: LAUNCH_X, z: LAUNCH_Z, r: 80 };
  readonly position = new THREE.Vector3(CX, 34, CZ);
  private group = new THREE.Group();
  private disposed = false;
  private kites!: THREE.InstancedMesh;
  private ribbons!: THREE.InstancedMesh;
  private ring: InstHandle;
  private hud: HTMLDivElement;
  private lastHud = '';
  private px = new Float32Array(N + 1); private py = new Float32Array(N + 1); private pz = new Float32Array(N + 1);
  private vx = new Float32Array(N + 1); private vy = new Float32Array(N + 1); private vz = new Float32Array(N + 1);
  private phase = new Float32Array(N + 1);
  private form = 0; private formT = 10;
  private flying = false; private flightT = 0; private paid = false; private payCd = 0;
  private holds = 0; private holdAcc = 0; private holdCd = 0; private tailStream = 0;
  private sagAcc = 0; private sagged = false; private launches = 0; private payouts = 0;
  private steer = 0; private trimH = 22;
  private windAng = 0.6; private windMag = 4;
  private lastPx = 0; private lastPz = 0; private playerSpeed = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).skyKites = this;
    this.group.name = 'sky-kites';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }

    const rng = mulberry32(1156);
    this.kites = new THREE.InstancedMesh(kiteGeometry(), mats.std({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }), N + 1);
    this.kites.name = 'sky-kites'; this.kites.frustumCulled = false;
    this.kites.visible = false; this.kites.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i <= N; i++) {
      this.phase[i] = rng() * Math.PI * 2;
      this.px[i] = CX + (rng() - 0.5) * 90; this.py[i] = 30 + rng() * 10; this.pz[i] = CZ + (rng() - 0.5) * 60;
      this.tmp.setHex(i === 0 ? 0xffd25a : COLOURS[i % COLOURS.length]);
      this.kites.setColorAt(i, this.tmp);
    }
    if (this.kites.instanceColor) this.kites.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.kites);

    this.ribbons = new THREE.InstancedMesh(new THREE.BoxGeometry(0.55, 0.35, 0.02),
      mats.std({ roughness: 0.6, side: THREE.DoubleSide }), RIB + PEN);
    this.ribbons.visible = false;
    this.ribbons.name = 'sky-kite-ribbons'; this.ribbons.frustumCulled = false;
    this.ribbons.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < RIB + PEN; i++) { this.tmp.setHex(COLOURS[i % COLOURS.length]); this.ribbons.setColorAt(i, this.tmp); }
    if (this.ribbons.instanceColor) this.ribbons.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.ribbons);

    // At rest: only the KITES sign and one 3 m ring at (262, 520).
    props.add(this.group, 'sign', { x: LAUNCH_X, z: LAUNCH_Z, text: 'KITES', color: CORAL });
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: LAUNCH_X, y: 0.05, z: LAUNCH_Z, scale: 1.5, color: 0xffd25a, owner: this.group });
  }

  debug() {
    return { active: this.kites.visible, visible: this.group.visible, kites: N, flying: this.flying, flight: +this.flightT.toFixed(1), holds: this.holds, tail: +this.tailStream.toFixed(2), paid: this.paid, launches: this.launches, payouts: this.payouts };
  }

  busy() { return this.flying; }

  private setHud(s: string) {
    if (s === this.lastHud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private slot(i: number, t: number, ax: number, az: number, out: { x: number; y: number; z: number }) {
    if (this.form === 0) {
      const a = (i / N) * Math.PI * 2 + t * 0.045;
      out.x = ax + Math.cos(a) * 56; out.z = az + Math.sin(a) * 34;
      out.y = 34 + Math.sin(t * 0.7 + this.phase[i]) * 2.2;
    } else if (this.form === 1) {
      const row = Math.ceil(i / 2), side = i === 0 ? 0 : i % 2 ? -1 : 1;
      out.x = ax + side * row * 4.2; out.z = az - row * 5.2 + Math.sin(t * 0.8 + this.phase[i]) * 0.8;
      out.y = 32 + row * 0.5 + Math.sin(t * 0.9 + this.phase[i]) * 1.6;
    } else {
      const col = i % 12, row = Math.floor(i / 12);
      out.x = ax - 58 + col * 10.5; out.z = az - 18 + row * 18;
      out.y = 33 + Math.sin(t * 1.1 + col * 0.55) * 3.5 + Math.sin(t * 0.6 + this.phase[i]) * 1.2;
    }
  }

  private placeKite(i: number, pitch: number, roll: number, scale: number) {
    this.euler.set(pitch, Math.atan2(this.vx[i], this.vz[i]), roll, 'YXZ');
    if (Math.hypot(this.vx[i], this.vz[i]) < 0.4) this.euler.y = this.windAng;
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.px[i], this.py[i], this.pz[i]);
    this.scl.set(scale, scale, scale);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.kites.setMatrixAt(i, this.mat);
  }

  private placeRibbon(idx: number, x: number, y: number, z: number, roll: number, scale: number) {
    this.euler.set(0, this.windAng, roll, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(x, y, z);
    this.scl.set(scale, scale, scale);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.ribbons.setMatrixAt(idx, this.mat);
  }

  private zeroKite(i: number) {
    this.scl.set(0, 0, 0);
    this.mat.compose(this.pos.set(0, -60, 0), this.quat.identity(), this.scl);
    this.kites.setMatrixAt(i, this.mat);
    for (let s = 0; s < SEG; s++) this.ribbons.setMatrixAt(i * SEG + s, this.mat);
  }

  private launch() {
    if (this.game.player.cash < COST) { this.game.hud.toast('KITE FLYING', `A kite costs ${COST} dollars`); return; }
    if (this.payCd > 0) { this.game.hud.toast('KITE RESTING', `Next kite in ${Math.ceil(this.payCd)} seconds`); return; }
    this.game.bus.emit('cash', { amount: -COST, reason: 'kite launch' });
    this.flying = true; this.flightT = 0; this.paid = false;
    this.holds = 0; this.holdAcc = 0; this.holdCd = 0; this.tailStream = 0; this.sagAcc = 0; this.sagged = false;
    this.steer = 0; this.trimH = 22;
    this.px[0] = LAUNCH_X; this.py[0] = 8; this.pz[0] = LAUNCH_Z;
    this.vx[0] = this.vy[0] = this.vz[0] = 0;
    this.launches++;
    this.game.hud.toast('KITE UP!', `Keep the tail streaming - 3 holds pay ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: this.position });
  }

  private reel(reason: string) {
    if (!this.flying) return;
    this.flying = false; this.payCd = 8; this.zeroKite(0);
    if (this.paid) this.game.hud.toast('KITE REELED IN', reason);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.flying = false;
    if (this.kites) { this.game.gfx.scene.remove(this.kites); this.kites.geometry.dispose(); this.kites.dispose(); }
    if (this.ribbons) { this.game.gfx.scene.remove(this.ribbons); this.ribbons.geometry.dispose(); this.ribbons.dispose(); }
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).skyKites;
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const t = this.game.time, p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - LAUNCH_X, cam.z - LAUNCH_Z) > MAX_DIST) {
      if (this.flying) this.reel('Too far from the shore - kite lands');
      this.group.visible = false; this.kites.visible = false; this.ribbons.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true; this.kites.visible = this.flying; this.ribbons.visible = this.flying;
    this.payCd = Math.max(0, this.payCd - dt);
    this.holdCd = Math.max(0, this.holdCd - dt);
    this.playerSpeed = dt > 0 ? Math.min(12, Math.hypot(p.x - this.lastPx, p.z - this.lastPz) / dt) : 0;
    this.lastPx = p.x; this.lastPz = p.z;

    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w) {
      const want = Math.atan2(w.x, w.z);
      let diff = want - this.windAng;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.windAng += diff * Math.min(1, dt * 0.5);
      this.windMag += (THREE.MathUtils.clamp(Math.hypot(w.x, w.z), 1.5, 11) - this.windMag) * Math.min(1, dt * 0.5);
    } else {
      this.windAng += Math.sin(t * 0.05) * 0.06 * dt;
      this.windMag = 4 + Math.sin(t * 0.4) * 1.5;
    }
    this.formT -= dt;
    if (this.formT <= 0) { this.form = (this.form + 1) % 3; this.formT = 16 + Math.random() * 6; }
    const wx = Math.sin(this.windAng), wz = Math.cos(this.windAng);
    const ax = CX + Math.sin(t * 0.07) * 28, az = CZ + Math.cos(t * 0.05) * 22;
    const slot = { x: 0, y: 0, z: 0 };

    if (this.flying) {
      if (this.game.player.vehicle) this.reel('You drove off - kite lands');
      else {
        this.flightT += dt;
        this.steer = THREE.MathUtils.clamp(this.steer + this.game.input.axis('KeyA', 'KeyD') * 6 * dt, -5, 5);
        this.trimH = THREE.MathUtils.clamp(this.trimH + this.game.input.axis('KeyS', 'KeyW') * 5 * dt, 16, 30);
        const f = this.game.player.facing;
        slot.x = p.x + Math.sin(f) * 7 + wx * 3 + Math.cos(f) * this.steer;
        slot.z = p.z + Math.cos(f) * 7 + wz * 3 - Math.sin(f) * this.steer;
        slot.y = Math.max(p.y + this.trimH, 14);
        const k = Math.min(1, 3.2 * dt);
        this.vx[0] += (slot.x - this.px[0]) * 2.2 * k - this.vx[0] * 0.5 * k;
        this.vy[0] += (slot.y - this.py[0]) * 2.2 * k - this.vy[0] * 0.5 * k;
        this.vz[0] += (slot.z - this.pz[0]) * 2.2 * k - this.vz[0] * 0.5 * k;
        this.px[0] += this.vx[0] * dt; this.py[0] += this.vy[0] * dt; this.pz[0] += this.vz[0] * dt;
        this.placeKite(0, -Math.asin(THREE.MathUtils.clamp(this.vy[0] / 12, -1, 1)) * 0.4, Math.sin(t * 2.1) * 0.12, 1.25);
        const kiteSpeed = Math.hypot(this.vx[0], this.vz[0]);
        const streamTarget = THREE.MathUtils.clamp((kiteSpeed * 0.55 + this.playerSpeed * 0.45 + this.windMag * 0.35 - 2.2) / 5, 0, 1);
        this.tailStream += (streamTarget - this.tailStream) * Math.min(1, dt * 2.5);
        for (let s = 0; s < SEG; s++) {
          const len = (1 + s * 0.75) * (0.45 + 0.75 * this.tailStream);
          this.placeRibbon(s, this.px[0] - wx * len + Math.sin(t * 2.4 + s * 1.3) * 0.22 * (s + 1) * (0.3 + this.tailStream),
            this.py[0] - 0.55 - s * (0.6 - 0.25 * this.tailStream), this.pz[0] - wz * len + Math.cos(t * 2.1 + s * 1.3) * 0.22 * (s + 1) * (0.3 + this.tailStream),
            0.18 * Math.sin(t * 2.6 + s), 0.55);
        }
        if (this.tailStream > 0.55) {
          this.sagAcc = 0; this.sagged = false;
          if (this.holdCd <= 0) {
            this.holdAcc += dt;
            if (this.holdAcc >= HOLD_TIME) {
              this.holdAcc = 0; this.holdCd = 1.2; this.holds++;
              this.game.hud.toast('TAIL HOLD!', `Clean hold ${this.holds}/${HOLD_NEED} - keep it streaming`);
              (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4 });
              if (this.holds >= HOLD_NEED && !this.paid) {
                this.paid = true; this.payouts++;
                this.game.bus.emit('cash', { amount: PAY.job, reason: 'kite tail hold' });
                this.game.bus.emit('mission', { kind: 'pass', id: 'sky-kites', text: `3 clean tail holds - +${PAY.job} dollars` });
                this.game.hud.toast('TAIL MASTER!', `3 clean holds. +${PAY.job} dollars`);
              }
            }
          }
        } else {
          this.holdAcc = 0;
          if (this.tailStream < 0.35) {
            this.sagAcc += dt;
            if (this.sagAcc >= 1 && !this.sagged) {
              this.sagged = true; this.flightT += SAG_COST;
              this.game.hud.toast('TAIL SAGGED!', `-${SAG_COST} seconds - keep moving, keep it streaming`);
              (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
            }
          }
        }
        if (this.flightT >= MAX_TIME) this.reel('Maximum flight - kite lands');
        else if (Math.hypot(p.x - LAUNCH_X, p.z - LAUNCH_Z) > 110) this.reel('Too far from the launch - kite lands');
      }
    }

    if (this.flying) for (let i = 1; i <= N; i++) {
      this.slot(i, t, ax, az, slot);
      const k = Math.min(1, 1.9 * dt);
      this.vx[i] += (slot.x - this.px[i]) * 1.9 * k - this.vx[i] * 0.55 * k;
      this.vy[i] += (slot.y - this.py[i]) * 1.9 * k - this.vy[i] * 0.55 * k;
      this.vz[i] += (slot.z - this.pz[i]) * 1.9 * k - this.vz[i] * 0.55 * k;
      this.px[i] += this.vx[i] * dt; this.py[i] += this.vy[i] * dt; this.pz[i] += this.vz[i] * dt;
      this.placeKite(i, -Math.asin(THREE.MathUtils.clamp(this.vy[i] / 12, -1, 1)) * 0.4, Math.sin(t * 1.7 + this.phase[i]) * 0.15, 1);
      for (let s = 0; s < SEG; s++) {
        const d = (1 + s * 0.75) * (0.7 + this.windMag * 0.06);
        this.placeRibbon(i * SEG + s, this.px[i] - wx * d + Math.sin(t * 2.4 + this.phase[i] + s) * 0.22 * (s + 1),
          this.py[i] - 0.55 - s * 0.5, this.pz[i] - wz * d + Math.cos(t * 2.1 + this.phase[i] + s) * 0.22 * (s + 1),
          0.18 * Math.sin(t * 2.6 + s), 0.55);
      }
    }

    if (this.flying) for (let j = 0; j < PEN; j++) { // 3 pole-top pennants + 9 bunting flags between the poles
      let x: number, y: number, z: number;
      if (j < 3) {
        const px0 = LAUNCH_X - 14 + j * 14 + 0.5;
        x = px0 - wx * 0.55; y = 6.4; z = LAUNCH_Z - 6 - wz * 0.55;
      } else {
        const b = j - 3, seg = Math.floor(b / 3), frac = (b % 3 + 1) / 4;
        x = LAUNCH_X - 14 + seg * 14 + frac * 14 - wx * 0.3;
        y = 6.3 - Math.sin(frac * Math.PI) * 0.8; z = LAUNCH_Z - 6 - wz * 0.3;
      }
      this.placeRibbon(RIB + j, x, y, z, Math.sin(t * 3.1 + j * 1.7) * 0.35, 1);
    }
    if (this.flying) { this.kites.instanceMatrix.needsUpdate = true; this.ribbons.instanceMatrix.needsUpdate = true; }
    this.position.set(this.flying ? this.px[0] : ax, this.flying ? this.py[0] : 34, this.flying ? this.pz[0] : az);

    const interact = (this.game as any).interact;
    const atLaunch = Math.hypot(p.x - LAUNCH_X, p.z - LAUNCH_Z) < 5;
    if (this.flying) {
      interact?.offer({ id: 'sky-kites-reel', x: p.x, y: p.y + 1, z: p.z, r: 4, priority: 3,
        label: `Reel in - holds ${this.holds}/${HOLD_NEED}`, act: () => this.reel('You reel the kite in') });
      this.setHud(`TAIL ${Math.round(this.tailStream * 100)}% ${this.tailStream > 0.55 ? 'STREAMING' : 'SAG - KEEP MOVING'} - holds ${this.holds}/${HOLD_NEED} - ${Math.max(0, Math.ceil(MAX_TIME - this.flightT))}s`);
    } else if (!this.game.player.vehicle && atLaunch && interact) {
      interact.offer({ id: 'sky-kites-launch', x: LAUNCH_X, y: 1, z: LAUNCH_Z, r: 5, priority: 3,
        label: `Launch gold kite - ${COST} dollars`, act: () => this.launch() });
      this.setHud(`KITES - gold kite ${COST} dollars, 3 tail holds pay ${PAY.job}`);
    } else this.setHud('');
  }
}
