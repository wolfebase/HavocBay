/**
 * S406 — The Doppelganger. Between 03:00 and 04:00 a clone of the player
 * spawns on the spot, dressed identically, and replays the player's last
 * 60 seconds of movement with a 10 s delay. It picks 3 blipped targets
 * (a roof, a car park, a pier end or crossings); press E to claim one
 * before the clone gets there. Claim all 3 for 200 dollars. If the clone
 * reaches the player first: -100 dollars and -10 HP, then it dissolves.
 * Sprinting within 5 m scares it 10 m back, once per approach.
 * One CharacterModel + one InstancedMesh of rings; outside the window the
 * only work is a 10 Hz trail recording. debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { CharacterModel, MODELS } from '../entities/CharacterModel';

const TRAIL_N = 600; // 60 s at 10 Hz
const SAMPLE_DT = 0.1;
const DELAY = 100; // 10 s, in samples
const WIN_START = 3, WIN_END = 4;
const CLAIM_PAY = 200, CATCH_PAY = -100, CATCH_HP = 10;
const PITCH = 82;

interface Target { x: number; z: number; y: number; name: string; claimed: 0 | 1 | 2 } // 0 open, 1 player, 2 clone

export class Doppelganger implements System {
  private root = new THREE.Group();
  private rings!: THREE.InstancedMesh;
  private cloneRing = new THREE.Mesh(
    new THREE.RingGeometry(0.55, 0.75, 28).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x59d8ff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }),
  );
  private clone: CharacterModel | null = null;
  private active = false;
  private doneTonight = false;
  private prevTod = -1;
  private targets: Target[] = [];
  private clonePos = new THREE.Vector3();
  private cloneYaw = 0;
  private cloneSpeed = 0;
  private idleTime = 0;
  private scareArmed = true;
  private sampleT = 0;
  private head = 0; // next write slot
  private count = 0; // samples recorded (capped at TRAIL_N)
  private trail = new Float32Array(TRAIL_N * 4); // x, y, z, yaw
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).doppelganger = this;
    this.root.name = 'doppelganger';
    this.root.visible = false;
    this.cloneRing.visible = false;
    this.cloneRing.position.y = 0.06;
    this.root.add(this.cloneRing);
    const geo = new THREE.RingGeometry(1.15, 1.5, 32).rotateX(-Math.PI / 2);
    this.rings = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false,
    }), 3);
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rings.visible = false;
    this.root.add(this.rings);
    this.game.gfx.scene.add(this.root);
  }

  debug() {
    return {
      active: this.active,
      visible: this.active && this.root.visible,
      claims: this.targets.filter((t) => t.claimed === 1).length,
      clone: this.active && !!this.clone,
    };
  }

  stop() {
    if (!this.active) return;
    this.targets = [];
    this.doneTonight = true;
    this.dissolve();
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }

  private pickTargets(): Target[] {
    const p = this.game.player.position;
    const cands: { x: number; z: number; y: number; name: string; score: number }[] = [];
    const roofs = (this.game.city.baseJumpRoofs ?? []).slice().sort((a, b) =>
      Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z));
    if (roofs.length) cands.push({ x: roofs[0].x, z: roofs[0].z, y: roofs[0].roofY, name: 'ROOFTOP', score: 0 });
    cands.push({ x: 262, z: 640, y: this.groundY(262, 640), name: 'PIER END', score: 1 });
    const sx = Math.round(p.x / PITCH) * PITCH, sz = Math.round(p.z / PITCH) * PITCH;
    cands.push({ x: sx, z: sz, y: this.groundY(sx, sz), name: 'CAR PARK', score: 2 });
    cands.push({ x: sx + PITCH, z: sz, y: this.groundY(sx + PITCH, sz), name: 'EAST CROSSING', score: 3 });
    cands.push({ x: sx, z: sz + PITCH, y: this.groundY(sx, sz + PITCH), name: 'SOUTH CROSSING', score: 4 });
    cands.push({ x: sx - PITCH, z: sz, y: this.groundY(sx - PITCH, sz), name: 'WEST CROSSING', score: 5 });
    const out: Target[] = [];
    for (const c of cands.sort((a, b) => a.score - b.score)) {
      if (out.length >= 3) break;
      if (out.some((t) => Math.hypot(t.x - c.x, t.z - c.z) < 30)) continue;
      out.push({ x: c.x, z: c.z, y: c.y, name: c.name, claimed: 0 });
    }
    while (out.length < 3) { // never leave the race short: offset the first pick
      const b = out[0] ?? { x: sx, z: sz, y: 0.18 };
      out.push({ x: b.x + PITCH, z: b.z + PITCH, y: this.groundY(b.x + PITCH, b.z + PITCH), name: 'FAR CROSSING', claimed: 0 });
    }
    return out;
  }

  private spawn() {
    this.active = true;
    this.targets = this.pickTargets();
    this.clonePos.copy(this.game.player.position);
    this.cloneYaw = this.game.player.facing;
    this.cloneSpeed = 0;
    this.idleTime = 0;
    this.scareArmed = true;
    if (!this.clone) {
      this.clone = new CharacterModel(MODELS.man);
      this.clone.lodFixed = 0;
      this.root.add(this.clone.object);
      try {
        const look = (this.game.player as any).character?.look;
        if (look) this.clone.applyLook(look);
      } catch { /* default look queued by the model itself */ }
    }
    this.clone.object.visible = true;
    this.root.visible = true;
    this.rings.visible = true;
    this.cloneRing.visible = true;
    const col = new THREE.Color();
    for (let i = 0; i < 3; i++) this.rings.setColorAt(i, col.set(0xffd23a));
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    this.game.bus.emit('toast', { big: 'YOUR DOUBLE', small: 'Claim all 3 marks before it does' });
  }

  private dissolve() {
    this.active = false;
    this.root.visible = false;
    this.rings.visible = false;
    this.cloneRing.visible = false;
    if (this.clone) this.clone.object.visible = false;
  }

  private endRound(win: boolean, caught: boolean) {
    if (win) {
      this.game.bus.emit('cash', { amount: CLAIM_PAY, reason: 'outran your double' });
      this.game.bus.emit('toast', { big: 'YOU BEAT YOUR DOUBLE', small: `+${CLAIM_PAY} dollars` });
    } else if (caught) {
      this.game.bus.emit('cash', { amount: CATCH_PAY, reason: 'caught by your double' });
      this.game.bus.emit('toast', { big: 'CAUGHT BY YOUR DOUBLE', small: `-100 dollars, -${CATCH_HP} HP` });
    } else {
      this.game.bus.emit('toast', { big: 'YOUR DOUBLE TOOK THEM ALL', small: 'No pay tonight' });
    }
    this.doneTonight = true;
    this.dissolve();
  }

  private claim(i: number, byPlayer: boolean) {
    const t = this.targets[i];
    if (!t || t.claimed !== 0) return;
    t.claimed = byPlayer ? 1 : 2;
    const col = new THREE.Color(byPlayer ? 0x59e06a : 0xff4444);
    this.rings.setColorAt(i, col);
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    this.game.bus.emit('toast', byPlayer
      ? { big: `MARK CLAIMED: ${t.name}`, small: `${this.targets.filter((x) => x.claimed === 1).length} of 3` }
      : { big: `YOUR DOUBLE TOOK ${t.name}`, small: 'Race the rest' });
    const mine = this.targets.filter((x) => x.claimed === 1).length;
    const theirs = this.targets.filter((x) => x.claimed === 2).length;
    if (mine === 3) this.endRound(true, false);
    else if (theirs === 3) this.endRound(false, false);
  }

  private sampleAt(slot: number): number { return this.trail[((slot % TRAIL_N) + TRAIL_N) % TRAIL_N * 4]; }

  update(dt: number) {
    const g = this.game;
    const tod = g.gfx.timeOfDay;
    // Always record the player's trail (10 Hz, preallocated) so a 03:00 spawn has 60 s of history.
    this.sampleT += dt;
    if (this.sampleT >= SAMPLE_DT) {
      this.sampleT = 0;
      const p = g.player.position;
      const o = this.head * 4;
      this.trail[o] = p.x; this.trail[o + 1] = p.y; this.trail[o + 2] = p.z; this.trail[o + 3] = g.player.facing;
      this.head = (this.head + 1) % TRAIL_N;
      if (this.count < TRAIL_N) this.count++;
    }
    const inWindow = tod >= WIN_START && tod < WIN_END;
    if (tod < 2.5) this.doneTonight = false;
    if (inWindow && !this.active && !this.doneTonight) this.spawn();
    if ((!inWindow || g.player.health <= 0) && this.active) this.dissolve();
    if (!this.active || !this.clone) return;
    if (this.prevTod >= 0 && this.prevTod >= WIN_END && tod < WIN_START) this.doneTonight = false;
    this.prevTod = tod;

    const p = g.player.position;
    if (Math.hypot(p.x - this.clonePos.x, p.z - this.clonePos.z) > 600) return; // clone waits, no work

    // Catch: the clone reaching the player ends the night.
    const dp = Math.hypot(p.x - this.clonePos.x, p.z - this.clonePos.z);
    if (dp < 1.3) {
      g.player.health = Math.max(0, g.player.health - CATCH_HP);
      g.shake = Math.max(g.shake, 0.6);
      this.endRound(false, true);
      return;
    }
    // Sprinting close scares it back 10 m, once per approach.
    if (dp < 5 && !this.scareArmed && g.input.down('ShiftLeft') && g.player.moveSpeed > 5.5) {
      this._v.set(this.clonePos.x - p.x, 0, this.clonePos.z - p.z).normalize().multiplyScalar(10);
      this.clonePos.add(this._v);
      this.clonePos.y = this.groundY(this.clonePos.x, this.clonePos.z);
      this.scareArmed = true;
      g.bus.emit('toast', { big: 'SCARED OFF', small: 'Your double recoils' });
    }
    if (dp > 9) this.scareArmed = true;

    // Desired point: replay of the trail 10 s behind, unless the player has
    // stood still — then the double hunts the nearest open mark like a wanderer.
    g.player.moveSpeed < 0.3 ? (this.idleTime += dt) : (this.idleTime = 0);
    let dx = this.clonePos.x, dz = this.clonePos.z, wantSpeed = 0;
    let nearIdx = -1, nd = Infinity;
    for (let i = 0; i < this.targets.length; i++) {
      const d = Math.hypot(this.targets[i].x - this.clonePos.x, this.targets[i].z - this.clonePos.z);
      if (this.targets[i].claimed === 0 && d < nd) { nd = d; nearIdx = i; }
    }
    if (this.idleTime > 2.5 && nearIdx >= 0) {
      dx = this.targets[nearIdx].x; dz = this.targets[nearIdx].z; wantSpeed = 3.4;
    } else if (this.count > DELAY + 10) {
      const idx = this.head - DELAY - 1; // latest sample still 10 s old
      const a = (idx % TRAIL_N + TRAIL_N) % TRAIL_N, b = (a + 1) % TRAIL_N;
      dx = this.sampleAt(a); dz = this.sampleAt(a + 2);
      wantSpeed = Math.hypot(this.sampleAt(b) - dx, this.sampleAt(b + 2) - dz) / SAMPLE_DT;
      wantSpeed = THREE.MathUtils.clamp(wantSpeed, 0, 5);
      // Replay yaw only matters when actually moving along it.
      if (wantSpeed > 0.3) this.cloneYaw = this.sampleAt(a + 3);
    }
    const vx = dx - this.clonePos.x, vz = dz - this.clonePos.z;
    const dist = Math.hypot(vx, vz);
    if (dist > 0.05) {
      const sp = Math.min(wantSpeed || 3.4, dist / Math.max(dt, 1e-4));
      this.cloneSpeed = sp;
      this.clonePos.x += (vx / dist) * sp * dt;
      this.clonePos.z += (vz / dist) * sp * dt;
      const targetYaw = Math.atan2(vx, vz);
      let d = targetYaw - this.cloneYaw;
      this.cloneYaw += Math.atan2(Math.sin(d), Math.cos(d)) * Math.min(1, 10 * dt);
    } else this.cloneSpeed = 0;
    this.clonePos.y = this.groundY(this.clonePos.x, this.clonePos.z);
    // Hunting arrival claims the mark for the clone.
    if (this.idleTime > 2.5 && nearIdx >= 0 && nd < 3) { this.claim(nearIdx, false); if (!this.active) return; }
    this.clone.object.position.copy(this.clonePos);
    this.clone.object.rotation.y = this.cloneYaw;
    this.clone.locomote(this.cloneSpeed);
    this.clone.update(dt);
    this.cloneRing.position.set(this.clonePos.x, this.clonePos.y + 0.06, this.clonePos.z);

    // Pulsing rings + minimap blips for open marks.
    const pulse = 1 + Math.sin(g.time * 4) * 0.12;
    for (let i = 0; i < 3; i++) {
      const t = this.targets[i];
      const s = t.claimed === 0 ? pulse : 0.001;
      this._e.set(0, 0, 0); this._q.setFromEuler(this._e);
      this._m.compose(this._v.set(t.x, t.y + 0.07, t.z), this._q, this._s.set(s, 1, s));
      this.rings.setMatrixAt(i, this._m);
      if (t.claimed === 0) g.frameBlips.push({ x: t.x, z: t.z, color: '#ffd23a', size: 12 });
    }
    this.rings.instanceMatrix.needsUpdate = true;

    // Player claims via E on the nearest open mark.
    if (g.player.vehicle) return;
    const interact = (g as any).interact as { offer?: (o: any) => void } | undefined;
    if (!interact?.offer) return;
    let best = -1, bd = 4;
    for (let i = 0; i < 3; i++) {
      const t = this.targets[i];
      if (t.claimed !== 0) continue;
      const d = Math.hypot(p.x - t.x, p.z - t.z);
      if (d < bd) { bd = d; best = i; }
    }
    if (best >= 0) interact.offer({
      id: 'doppelganger-' + best, x: this.targets[best].x, y: this.targets[best].y + 1, z: this.targets[best].z, r: 4,
      priority: 4, label: `E - Claim ${this.targets[best].name}`,
      act: () => this.claim(best, true),
    });
  }
}
