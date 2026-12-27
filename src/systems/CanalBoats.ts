/**
 * S384 - Canal pedal boats and the watertaxi rank. Six dinghy-style pedal
 * boats and three ferry-style watertaxis ride the storm canal at z = -287
 * (dry trough, floor -5 m, so the Boat buoyancy samples the SEA_Y fallback
 * through waterLevelAt). Real Boat physics via the existing boat controller:
 * E at the rank hut hires a pedal boat for $10 (10 min, a 400 m+ lap from
 * east end to west end pays 50-100), E beside a watertaxi starts a 5-minute
 * shift picking up 8 marked peds in order (hold E 2 s at each, 150-300).
 * Rank hut and stop poles are one merged vertex-coloured mesh; boats are
 * the shared BoatModel hulls. Work is skipped > 600 m from the canal.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { Boat, BOAT_DEFS, type BoatDef } from '../entities/Boat';

const CZ = -287;
const RANK_X = 20, RANK_Z = -271.5;
const PEDAL_COST = 10, PEDAL_TIME = 600;
const SHIFT_TIME = 300;
const EAST_X = 140, WEST_X = -220;
const STOPS: number[] = [-230, -180, -120, -60, 13, 60, 120, 150];
const MAX_DIST = 600;

const _seat = new THREE.Vector3();
const _rankPos = new THREE.Vector3(RANK_X, 0, CZ);

export class CanalBoats implements System {
  private boats: Boat[] = [];
  private pedals: Boat[] = [];
  private taxis: Boat[] = [];
  private active: Boat | null = null;
  private mode: 'pedal' | 'shift' | null = null;
  private modeT = 0;
  private dist = 0;
  private eastSeen = false;
  private laps = 0;
  private stopIdx = 0;
  private riders = 0;
  private holdT = 0;
  private visible = false;
  private hint: HTMLDivElement;
  private prevCamDist = 6.5;
  private rankAcc = 1;
  private rankPedal = false;
  private rankTaxi = false;
  private stopBlip: Blip = { x: 0, z: CZ, color: '#ffd45a', size: 1.4 };
  private lastHint: string | null = null;

  constructor(private game: Game) {
    (game as any).canalBoats = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bfe9ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try { this.spawn(); } catch (e) { console.warn('canal boats failed', e); }
    this.buildKit();
  }

  debug() {
    return {
      active: !!this.active, visible: this.visible,
      boats: this.pedals.length + this.taxis.length,
      pedals: this.pedals.length, taxis: this.taxis.length,
      mode: this.mode, laps: this.laps, riders: this.riders,
      stop: this.stopIdx, timeLeft: Math.max(0, Math.ceil(this.modeT)),
    };
  }

  private pedalDef(i: number): BoatDef {
    const base = BOAT_DEFS.find((d) => d.id === 'row')!;
    const hulls = [0xe9e4d6, 0x2fb8e6, 0xffd45a, 0x3fe07a, 0xff7ab0, 0xff9a4a];
    return { ...base, id: `canal-pedal-${i}`, name: `Canal Pedal ${i + 1}`,
      w: 1.8, l: 4.2, mass: 200, thrust: 2800, top: 4.5, seatY: 0.55,
      style: { kind: 'dinghy', hull: hulls[i % hulls.length], stripe: 0x1d4f6a, deck: 0x9a7a52, engines: 0 } };
  }
  private taxiDef(i: number): BoatDef {
    const base = BOAT_DEFS.find((d) => d.id === 'ferry')!;
    const stripes = [0x1a7a8a, 0xe07b26, 0x2fb8e6];
    return { ...base, id: `canal-watertaxi-${i}`, name: `Watertaxi ${i + 1}`,
      w: 3.0, l: 8.5, mass: 1500, thrust: 13000, top: 13, seatY: 1.0,
      style: { kind: 'ferry', hull: 0xf2f4f6, stripe: stripes[i % stripes.length], deck: 0x8a8f94, engines: 0 } };
  }

  private spawn() {
    for (let i = 0; i < 6; i++) {
      const x = -190 + i * 62, yaw = i % 2 ? -Math.PI / 2 : Math.PI / 2;
      const b = new Boat(this.game, this.pedalDef(i), new THREE.Vector3(x, -0.5, CZ + (i % 2 ? 2.5 : -2.5)), yaw);
      b.moored = true; this.pedals.push(b); this.boats.push(b);
    }
    for (let i = 0; i < 3; i++) {
      const b = new Boat(this.game, this.taxiDef(i), new THREE.Vector3(-30 + i * 24, -0.5, CZ), Math.PI / 2);
      b.driver = 'ai'; b.moored = false; this.taxis.push(b); this.boats.push(b);
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      const c = new THREE.Color(hex); const n = g.attributes.position.count;
      const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(g);
    };
    // rank hut on the north bank
    for (const s of [-2.4, 2.4]) box(0.3, 2.6, 0.3, RANK_X + s, 1.3, RANK_Z, 0, 0x6a4630);
    box(6.4, 0.18, 3.4, RANK_X, 2.7, RANK_Z, 0, 0x8a3030);
    box(5.4, 1.1, 0.18, RANK_X, 1.55, RANK_Z + 1.55, 0, 0xffd45a);
    box(5.4, 0.9, 1.2, RANK_X, 0.45, RANK_Z + 0.7, 0, 0x2a6f8a);
    box(0.5, 1.1, 0.5, RANK_X - 3.4, 0.55, RANK_Z, 0, 0x3a3c40);
    box(0.5, 1.1, 0.5, RANK_X + 3.4, 0.55, RANK_Z, 0, 0x3a3c40);
    // stop poles with flags on the north bank
    STOPS.forEach((x, i) => {
      box(0.18, 2.8, 0.18, x, 1.4, CZ + 14.5, 0, 0x8a8f94);
      box(1.5, 0.7, 0.08, x + 0.75, 2.5, CZ + 14.5, 0, i % 2 ? 0x2fd65a : 0xffd45a);
    });
    // mooring posts along both banks
    for (let x = -246; x <= 164; x += 41) {
      if (Math.abs(x - Math.round(x / 82) * 82) < 10) continue; // never on a street bridge
      box(0.4, 0.9, 0.4, x, 0.45, CZ - 14.2, 0, 0x3a3c40);
      box(0.4, 0.9, 0.4, x, 0.45, CZ + 14.2, 0, 0x3a3c40);
    }
    const merged = mergeGeometries(parts);
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'canal-boats-rank'; mesh.frustumCulled = false; mesh.castShadow = false;
    this.game.gfx.scene.add(mesh);
  }

  private nearCanal(p: THREE.Vector3): boolean {
    const cx = THREE.MathUtils.clamp(p.x, -246, 164);
    return Math.hypot(cx - p.x, CZ - p.z) < MAX_DIST;
  }

  fixedUpdate(dt: number) {
    const g = this.game;
    for (const b of this.boats) {
      if (b === this.active) {
        const inp = g.input;
        if (g.dead) { b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; }
        else {
          b.input.throttle = inp.axis('KeyS', 'KeyW');
          b.input.steer = inp.axis('KeyA', 'KeyD');
          b.input.brake = inp.down('Space');
          b.input.boost = inp.down('ShiftLeft');
        }
      } else if (this.taxis.includes(b) && b.driver === 'ai') {
        this.driveTaxi(b);
      } else { b.input.throttle = 0; b.input.steer = 0; }
      b.fixedUpdate(dt, g.time);
    }
  }

  private driveTaxi(b: Boat) {
    const dir = (b as any)._dir ?? ((b as any)._dir = 1);
    const target = dir > 0 ? EAST_X : WEST_X;
    const dx = target - b.position.x;
    const wantYaw = dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    const err = Math.atan2(Math.sin(wantYaw - b.yaw), Math.cos(wantYaw - b.yaw));
    b.input.steer = THREE.MathUtils.clamp(-err * 1.4, -1, 1);
    b.input.throttle = Math.abs(err) > 1.2 ? 0.2 : 0.35;
    if ((dir > 0 && b.position.x > EAST_X + 4) || (dir < 0 && b.position.x < WEST_X - 4)) (b as any)._dir = -dir;
  }

  private enter(b: Boat, mode: 'pedal' | 'shift') {
    const g = this.game, p = g.player;
    this.active = b; this.mode = mode; this.modeT = mode === 'pedal' ? PEDAL_TIME : SHIFT_TIME;
    this.dist = 0; this.eastSeen = false; this.stopIdx = 0; this.riders = 0; this.holdT = 0;
    b.driver = 'player'; b.moored = false; b.body.wakeUp();
    (g as any).flying = b; (g as any).boating = b;
    p.body.setEnabled(false);
    this.prevCamDist = g.camDist; g.camDist = 6;
    g.camYaw = b.yaw + Math.PI;
    g.hud.toast(mode === 'pedal' ? 'PEDAL BOAT HIRED' : 'WATERTAXI SHIFT',
      mode === 'pedal' ? 'W/S pedal - A/D steer - lap east to west for cash - F to leave' : 'Hold E 2s at each marked stop - F to quit', 5);
  }

  private exit(failShift = false) {
    const g = this.game, p = g.player, b = this.active;
    if (!b) return;
    const z = b.position.z + (b.position.z < CZ ? -18 : 18);
    const x = THREE.MathUtils.clamp(b.position.x, -460, 460);
    const y = Math.max(0.2, g.city.heightAt(x, z));
    p.body.setEnabled(true);
    p.body.setTranslation({ x, y: y + 0.9, z }, true);
    p.velocity.set(0, 0, 0); p.position.set(x, y + 0.9, z); p.mesh.visible = true;
    b.driver = this.taxis.includes(b) ? 'ai' : null;
    b.input.throttle = 0; b.input.steer = 0; b.input.brake = true;
    b.moored = this.pedals.includes(b);
    this.active = null; this.mode = null; this.modeT = 0; this.holdT = 0;
    (g as any).flying = null; (g as any).boating = null; (g as any).craftExitT = g.time;
    g.camDist = this.prevCamDist;
    if (failShift) g.hud.toast('SHIFT OVER', 'The watertaxi pulls away - no fare', 3);
  }

  private pay(amount: number, reason: string) {
    this.game.bus.emit('cash', { amount, reason });
    this.game.hud.toast('PAID', `+${amount} dollars - ${reason}`, 4);
  }

  update(dt: number) {
    const g = this.game, p = g.player;
    for (const b of this.boats) b.syncMesh(dt);
    const near = this.nearCanal(p.position);
    this.visible = near || !!this.active;
    if (!near && !this.active) {
      if (this.lastHint !== '') { this.lastHint = ''; this.hint.textContent = ''; this.hint.style.opacity = '0'; }
      return;
    }
    if (this.active) this.updateRide(dt);
    this.updatePrompt(dt);
  }

  private updateRide(dt: number) {
    const g = this.game, p = g.player, b = this.active!;
    const seat = b.local(0, b.def.seatY, -b.hl * 0.1, _seat);
    p.body.setTranslation({ x: seat.x, y: seat.y + 0.9, z: seat.z }, false);
    p.position.copy(seat); p.velocity.set(0, 0, 0); p.moveSpeed = 0; p.grounded = true; p.facing = b.yaw;
    p.mesh.visible = true; p.mesh.position.copy(seat); p.mesh.rotation.y = b.yaw;
    this.modeT -= dt;
    if (this.mode === 'pedal') {
      this.dist += Math.abs(b.speed) * dt;
      if (b.position.x >= EAST_X) this.eastSeen = true;
      if (this.eastSeen && b.position.x <= WEST_X) {
        this.laps++;
        const pay = 50 + Math.min(50, Math.round(this.dist / 8));
        this.pay(pay, 'canal lap'); this.eastSeen = false; this.dist = 0;
      }
      if (this.modeT <= 0) { this.exit(); g.hud.toast('HIRE OVER', 'The pedal boat is yours no more', 3); return; }
    } else if (this.mode === 'shift') {
      const sx = STOPS[this.stopIdx];
      if (sx !== undefined && Math.hypot(b.position.x - sx, b.position.z - CZ) < 9) {
        if (g.input.down('KeyE')) {
          this.holdT += dt;
          if (this.holdT >= 2) {
            this.riders++; this.stopIdx++; this.holdT = 0;
            g.hud.toast('PED UP', `${this.riders} / 8 - next stop ${this.stopIdx < STOPS.length ? STOPS[this.stopIdx] : 'done'}`, 2);
          }
        } else this.holdT = Math.max(0, this.holdT - dt * 2);
        this.stopBlip.x = sx; this.stopBlip.z = CZ;
        g.frameBlips.push(this.stopBlip);
      } else this.holdT = 0;
      if (this.riders >= 8) {
        const pay = 150 + Math.round(150 * Math.max(0, this.modeT / SHIFT_TIME));
        this.pay(pay, 'watertaxi shift'); this.exit(); return;
      }
      if (this.modeT <= 0) { this.exit(true); return; }
    }
    if (g.input.pressed('KeyF')) { this.exit(this.mode === 'shift'); return; }
    if (g.dead) this.exit();
  }

  private scanRank() {
    const g = this.game, p = g.player;
    this.rankPedal = false; this.rankTaxi = false;
    if (this.active || p.vehicle || (g as any).flying || g.dead) return;
    if (Math.hypot(p.position.x - RANK_X, p.position.z - RANK_Z) < 7 && this.pedals.some((b) => b.driver === null)) {
      this.rankPedal = true;
      return;
    }
    for (const b of this.taxis) {
      if (Math.hypot(b.position.x - p.position.x, b.position.z - p.position.z) < b.hl + 3) { this.rankTaxi = true; break; }
    }
  }

  private updatePrompt(dt: number) {
    const g = this.game, p = g.player;
    this.rankAcc += dt;
    if (this.rankAcc >= 1) { this.rankAcc = 0; this.scanRank(); }
    let text = '';
    if (this.active) {
      if (this.mode === 'pedal') text = `PEDAL BOAT - ${Math.ceil(this.modeT)}s left · lap ${this.laps} · ${Math.round(this.dist)} m · F leave`;
      else {
        const sx = STOPS[this.stopIdx];
        text = `WATERTAXI ${this.riders}/8 · ${Math.ceil(this.modeT)}s${sx !== undefined && Math.hypot(p.position.x - sx, p.position.z - CZ) < 9 ? ` · HOLD E ${this.holdT.toFixed(1)}/2s` : ` · next stop x=${sx}`}`;
      }
    } else if (this.rankPedal) {
      text = `E - hire a pedal boat ($${PEDAL_COST})`;
    } else if (this.rankTaxi) {
      text = 'E - watertaxi shift (5 min, 8 pickups)';
    }
    if (text !== this.lastHint) {
      this.lastHint = text;
      this.hint.textContent = text;
      this.hint.style.opacity = text ? '1' : '0';
    }
    if (g.input.pressed('KeyE') && !this.active && !(p.vehicle ?? (g as any).flying) && !g.dead) {
      if (Math.hypot(p.position.x - RANK_X, p.position.z - RANK_Z) < 7) {
        const b = this.pedals.find((q) => q.driver === null);
        if (b) {
          if (p.cash < PEDAL_COST) { g.hud.toast('NOT ENOUGH CASH', `Hire is ${PEDAL_COST} dollars`, 2); return; }
          g.bus.emit('cash', { amount: -PEDAL_COST, reason: 'pedal boat hire' });
          if (b.position.distanceToSquared(_rankPos) > 40 * 40) { b.reset(); b.moored = false; }
          this.enter(b, 'pedal');
        }
        return;
      }
      for (const b of this.taxis) {
        if (Math.hypot(b.position.x - p.position.x, b.position.z - p.position.z) < b.hl + 3) { this.enter(b, 'shift'); return; }
      }
    }
  }
}
