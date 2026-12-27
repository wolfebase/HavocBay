/**
 * S2139 - Rope Tug Slack: pull when it is taut, ease when it is not.
 * Two tractors face off on the far-east coast field at (1760, 886), joined
 * by a rope whose tension cycles slack -> rising -> taut. Pulling (offer or
 * throttle on your tractor) while taut wins ground; pulling while slack
 * winds up a snap that throws you back and costs 10 s. Easing on slack
 * clears the strain. A taut beat that passes with no pull is a missed
 * beat: -10 s and the rival takes ground. Win 4 tugs in 5 minutes for
 * PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1760, CZ = 886;
const NEAR = 300;
const HALF_SPAN = 16; // tractors start this far either side of CX
const GOAL = 10; // progress needed to win one tug
const TUG_WINS = 4;
const SESSION_S = 300;
const CYCLE = 3.4; // tension cycle seconds
const TAUT_FROM = 2.2, TAUT_TO = 3.4; // taut window inside the cycle
const ROPE_N = 13;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _col = new THREE.Color();
const _pos = new THREE.Vector3();
const _zAxis = new THREE.Vector3(0, 0, 1);
const _scl = new THREE.Vector3(1, 1, 1);

export class RopeTugSlack implements System {
  static anchor = { x: CX, z: CZ, r: 150 };

  private group = new THREE.Group();
  private ring!: InstHandle;
  private lampOrb!: InstHandle;
  private rope!: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a3c', size: 10 };
  private disposed = false;
  private gy = 0;
  private ropeDirty = true;
  private lastTautShown = -1;

  private active = false;
  private wins = 0;
  private progress = 0;
  private timeLeft = SESSION_S;
  private phase = 0;
  private taut = false;
  private pulledThisBeat = false;
  private slackPullT = 0;
  private checkAcc = 0;
  private lastPhaseWasTaut = false;
  private shownTractors = false;
  private playerTractor: Vehicle | null = null;
  private rivalTractor: Vehicle | null = null;
  private fallbackTractors: THREE.Group | null = null;
  private fallbackShown = false;

  constructor(private game: Game) {
    (game as any).ropeTugSlack = this;
    this.group.name = 'rope-tug-slack';
    this.game.gfx.scene.add(this.group);
    try {
      const y = game.city.heightAt(CX, CZ);
      if (Number.isFinite(y)) this.gy = y;
    } catch { /* flat fallback */ }
    this.buildDressing();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 4, color: 0xff8a3c, owner: this.group });
    this.lampOrb = inst.add('orb', { x: CX, y: this.gy + 5, z: CZ, scale: 0.5, color: 0x66ff88, owner: this.group });
    this.rope = inst.batch('box', ROPE_N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.18, 0.18, 1) });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildDressing() {
    const y = this.gy;
    props.add(this.group, 'gantry', { x: CX, z: CZ - 12, rotY: Math.PI / 2, text: 'ROPE TUG', color: 0xff8a3c });
    props.add(this.group, 'neon', { x: CX - 10, y: y + 4.2, z: CZ - 12, text: 'TUG', color: 0xff8a3c });
    props.add(this.group, 'crates', { x: CX + 11, y, z: CZ + 8, rotY: 0.4, color: 0xff8a3c });
    props.add(this.group, 'crates', { x: CX - 12, y, z: CZ + 9, rotY: -0.3, color: 0x2fd8ff });
    props.add(this.group, 'cones', { x: CX - 20, y, z: CZ + 6, rotY: Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: CX + 14, y, z: CZ - 9, rotY: -Math.PI / 4 });
    props.add(this.group, 'lamp', { x: CX - 14, y, z: CZ - 9 });
    props.add(this.group, 'barrels', { x: CX + 7, y, z: CZ + 11, color: 0xff8a3c });
  }

  private makeFallbackTractors() {
    if (this.fallbackShown) return;
    this.fallbackShown = true;
    const g = new THREE.Group();
    for (const side of [-1, 1]) {
      const parts: THREE.BufferGeometry[] = [];
      const body = new THREE.BoxGeometry(2.2, 1.1, 3.6).toNonIndexed();
      body.translate(0, 1.1, 0);
      const hood = new THREE.BoxGeometry(1.6, 0.8, 1.4).toNonIndexed();
      hood.translate(0, 1.5, side * 1.6);
      const cab = new THREE.BoxGeometry(1.7, 1.2, 1.4).toNonIndexed();
      cab.translate(0, 2.1, -side * 1.1);
      const wheelF = new THREE.CylinderGeometry(0.75, 0.75, 0.4, 10).rotateZ(Math.PI / 2).toNonIndexed();
      wheelF.translate(-1.1, 0.75, side * 1.2);
      const wheelB = wheelF.clone();
      wheelB.translate(2.2, 0, -2.4);
      parts.push(body, hood, cab, wheelF, wheelB);
      const geo = mergeGeometries(parts, false);
      if (!geo) continue;
      parts.forEach((p) => p.dispose());
      const mesh = new THREE.Mesh(geo, mats.std({ color: side < 0 ? 0x2a6fd8 : 0xd83a2a, roughness: 0.6, metalness: 0.3 }));
      mesh.position.set(CX + side * HALF_SPAN, this.gy, CZ);
      mesh.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
      mesh.castShadow = false;
      g.add(mesh);
    }
    this.fallbackTractors = g;
    this.group.add(g);
  }

  private ensureTractors() {
    const sv = this.game.spawnVehicle;
    if (typeof sv !== 'function') { this.makeFallbackTractors(); return; }
    const kind = 'tractor' in VEHICLE_SPECS ? 'tractor' : 'truck';
    if (!this.playerTractor || this.playerTractor.destroyed) {
      try {
        this.playerTractor = sv.call(this.game, kind, new THREE.Vector3(CX - HALF_SPAN, this.gy + 0.9, CZ), Math.PI / 2, 0x2a6fd8);
        this.playerTractor.input.handbrake = true;
      } catch { this.playerTractor = null; }
    }
    if (!this.rivalTractor || this.rivalTractor.destroyed) {
      try {
        this.rivalTractor = sv.call(this.game, kind, new THREE.Vector3(CX + HALF_SPAN, this.gy + 0.9, CZ), -Math.PI / 2, 0xd83a2a);
        this.rivalTractor.input.handbrake = true;
      } catch { this.rivalTractor = null; }
    }
    if (!this.playerTractor || !this.rivalTractor) this.makeFallbackTractors();
    this.shownTractors = true;
    this.placeTractors();
  }

  private placeTractors() {
    const shift = this.progress * 0.4;
    for (const [v, side] of [[this.playerTractor, -1], [this.rivalTractor, 1]] as const) {
      if (!v || v.destroyed) continue;
      try {
        v.body.setTranslation({ x: CX + side * HALF_SPAN + shift, y: this.gy + 0.9, z: CZ }, true);
        v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        v.input.handbrake = true;
        v.input.throttle = 0;
      } catch { /* body gone */ }
    }
    this.ropeDirty = true;
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 18;
  }

  start() {
    if (this.active || this.disposed) return;
    this.ensureTractors();
    this.active = true;
    this.wins = 0;
    this.progress = 0;
    this.timeLeft = SESSION_S;
    this.phase = 0;
    this.taut = false;
    this.pulledThisBeat = false;
    this.slackPullT = 0;
    this.lastPhaseWasTaut = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'rope-tug-slack', text: 'Win 4 tugs - pull on taut, ease on slack' });
    this.game.hud.toast('ROPE TUG', 'Pull on TAUT - ease on SLACK');
    this.placeTractors();
  }

  stop() {
    if (!this.active) return;
    this.end(false, 'Tug called off');
  }

  private end(won: boolean, why: string) {
    this.active = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'rope tug' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rope-tug-slack' });
      this.game.hud.toast('TUG WON', `+${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rope-tug-slack' });
      this.game.hud.toast('TUG OVER', why);
    }
    this.playSound();
    this.placeTractors();
  }

  private playSound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _pos.set(CX, this.gy + 1, CZ) }); } catch { /* no audio */ }
  }

  private pull() {
    this.progress = Math.min(GOAL, this.progress + 2.6);
    this.pulledThisBeat = true;
    this.slackPullT = 0;
    this.playSound();
    this.placeTractors();
    if (this.progress >= GOAL) this.winTug();
  }

  private ease() {
    this.progress = Math.min(GOAL, this.progress + 0.3);
    this.slackPullT = 0;
    this.placeTractors();
  }

  private snap() {
    this.progress = Math.max(-GOAL, this.progress - 3);
    this.timeLeft -= 10;
    this.slackPullT = 0;
    this.game.hud.toast('SLACK SNAP', '-10 seconds - ease first');
    this.playSound();
    this.placeTractors();
    if (this.timeLeft <= 0) this.end(false, 'Out of time');
  }

  private winTug() {
    this.wins++;
    this.progress = 0;
    this.pulledThisBeat = false;
    this.game.hud.toast('TUG WON', `${this.wins} of ${TUG_WINS}`);
    this.playSound();
    if (this.wins >= TUG_WINS) { this.end(true, ''); return; }
    this.placeTractors();
  }

  private missedBeat() {
    this.timeLeft -= 10;
    this.progress = Math.max(-GOAL, this.progress - 2.2);
    this.game.hud.toast('MISSED BEAT', '-10 seconds');
    this.playSound();
    this.placeTractors();
    if (this.timeLeft <= 0) this.end(false, 'Out of time');
  }

  private updateRope() {
    const ax = this.playerTractor && !this.playerTractor.destroyed ? this.playerTractor.position.x : CX - HALF_SPAN + this.progress * 0.4;
    const az = this.playerTractor && !this.playerTractor.destroyed ? this.playerTractor.position.z : CZ;
    const ay = this.gy + 1.2;
    const bx = this.rivalTractor && !this.rivalTractor.destroyed ? this.rivalTractor.position.x : CX + HALF_SPAN + this.progress * 0.4;
    const bz = this.rivalTractor && !this.rivalTractor.destroyed ? this.rivalTractor.position.z : CZ;
    const by = this.gy + 1.2;
    const sag = this.taut ? 0.15 : 1.1;
    for (let i = 0; i < ROPE_N; i++) {
      const t = i / (ROPE_N - 1), t2 = Math.min(1, t + 0.08);
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      const y = ay + (by - ay) * t - Math.sin(t * Math.PI) * sag;
      const yn = ay + (by - ay) * t2 - Math.sin(t2 * Math.PI) * sag;
      _dir.set(ax + (bx - ax) * t2 - x, yn - y, az + (bz - az) * t2 - z);
      const len = Math.max(0.001, _dir.length());
      _dir.multiplyScalar(1 / len);
      _q.setFromUnitVectors(_zAxis, _dir);
      _m.compose(_pos.set(x, y, z), _q, _scl.set(1, 1, len * 1.15));
      this.rope.setMatrixAt(i, _m);
      this.rope.setColorAt(i, _col.setHex(this.taut ? 0xff4444 : 0x66ff88));
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (!this.shownTractors) this.ensureTractors();
    this.game.frameBlips.push(this.blip);
    const open = this.isOpen();
    const p = this.game.player.position;
    const pdx = p.x - CX, pdz = p.z - CZ;
    const pNear = pdx * pdx + pdz * pdz < 144;

    if (!this.active) {
      if (open && pNear && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'rope-tug-slack', x: CX, y: this.gy + 1, z: CZ, r: 9, priority: 3, vehicleOk: true,
          label: `Start rope tug - 4 tugs, ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }

    // --- live tug: 10 Hz tension check only ---
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.phase = (this.phase + 0.1) % CYCLE;
      const wasTaut = this.lastPhaseWasTaut;
      this.taut = this.phase >= TAUT_FROM && this.phase < TAUT_TO;
      if (wasTaut && !this.taut) {
        // a taut beat just ended
        if (this.pulledThisBeat) {
          this.progress = Math.max(-GOAL, this.progress - 1.0); // rival recovers a little
          this.placeTractors();
        } else {
          this.missedBeat();
          if (!this.active) return;
        }
        this.pulledThisBeat = false;
      }
      this.lastPhaseWasTaut = this.taut;
      if ((this.taut ? 1 : 0) !== this.lastTautShown) {
        this.lastTautShown = this.taut ? 1 : 0;
        this.lampOrb.setColor(this.taut ? 0xff4444 : 0x66ff88);
        this.ropeDirty = true;
      }
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }

    // throttle channel: driving your tractor is a pull too
    const v = this.game.player.vehicle;
    if (v && v === this.playerTractor && !v.destroyed && v.input.throttle > 0.35) {
      if (this.taut) {
        if (!this.pulledThisBeat) this.pull();
      } else {
        this.slackPullT += d;
        if (this.slackPullT >= 0.45) this.snap();
      }
    } else if (!this.taut) {
      this.slackPullT = Math.max(0, this.slackPullT - d * 2);
    }

    // one offer: pulls on taut, eases on slack
    if (!this.game.dead && pNear) {
      (this.game as any).interact?.offer({
        id: 'rope-tug-slack-live', x: CX, y: this.gy + 1, z: CZ, r: 12, priority: 3, vehicleOk: true,
        label: this.taut ? 'PULL! Rope is taut' : 'EASE - rope is slack',
        act: () => { if (!this.active) return; if (this.taut) this.pull(); else this.ease(); },
      });
    }
    if (this.ropeDirty) { this.updateRope(); this.ropeDirty = false; }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`${this.taut ? 'TAUT - PULL' : 'SLACK - EASE'}  Tug ${this.wins + 1}/${TUG_WINS}  ${secs}s`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, wins: this.wins,
      progress: Math.round(this.progress * 10) / 10, taut: this.taut,
      timeLeft: Math.round(this.timeLeft), open: this.isOpen(),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const v of [this.playerTractor, this.rivalTractor]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    }
    this.playerTractor = null;
    this.rivalTractor = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring.remove();
    this.lampOrb.remove();
    this.rope.dispose();
    this.hud?.remove();
    delete (this.game as any).ropeTugSlack;
  }
}
