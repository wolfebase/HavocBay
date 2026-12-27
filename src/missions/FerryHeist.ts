/**
 * S284 - The Midnight Ferry cargo heist: buy a deckhand pass at the hut on the
 * carnival deck (berth: west rail), ride one of the S47 FerryFleet boats to Puerto
 * Fortuna (stops: world/FerryStops) - the fleet itself is reused, never re-spawned - cut the
 * marked cargo hold under a patrolling crewman's lamp, grab up to 6 crates
 * against a 90 s timer, then run the haul home to the pier (262, 530).
 * Cut: hold E 5 s on the hold; in the lamp cone the hold resets and heat
 * rises. Haul: 2 crew search the deck, a crewman touching you for 1.2 s
 * busts you at the police station. Cooldown 10 real minutes.
 * Crates + hold marker one InstancedMesh, crew one InstancedMesh, hut one
 * merged DressKit mesh = 3 draws. debug(): { active, visible, phase, haul }.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { JETTY_LAND, JETTY_SEG, PIER_BERTH } from '../world/FerryStops';

const HUT = { x: 250, z: 620 };
const BANK = { x: 262, z: 530 };
const PASS = 25, CUT_TIME = 5, HAUL_TIME = 90, GETAWAY_TIME = 300, CATCH_TIME = 1.2;
const HOLD_L = { lx: -1.5, lz: -5.5 };
const CRATE_L: { lx: number; lz: number }[] = [
  { lx: -2, lz: -3 }, { lx: 0, lz: -3 }, { lx: 2, lz: -3 },
  { lx: -2, lz: 2 }, { lx: 0, lz: 2 }, { lx: 2, lz: 2 },
];
const CRATE_COLS = [0xd9a419, 0x2e8b8b, 0xb03a2e, 0x4a8a4a, 0x7a4a9e, 0x2e6da8];

type Phase = 'idle' | 'board' | 'cut' | 'haul' | 'getaway';
interface FerryLike { x: number; z: number; yaw: number; state: string; seg: number; dir: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry) { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; }
function personGeometry(): THREE.BufferGeometry {
  const torso = new THREE.CapsuleGeometry(0.24, 0.5, 4, 8); torso.translate(0, 1.0, 0);
  const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.58, 0);
  return mergeGeometries([tint(flat(torso), 0xe07b26), tint(flat(head), 0xf0c8a0)], false)!;
}

export class FerryHeist implements System {
  private group = new THREE.Group();
  private hint = document.createElement('div');
  private objective = document.createElement('div');
  private crates!: THREE.InstancedMesh;
  private crew!: THREE.InstancedMesh;
  private phase: Phase = 'idle';
  private ferryIdx = -1;
  private prevFx = 0; private prevFz = 0;
  private cut = 0;
  private haul = 0; private timer = 0; private getawayT = 0;
  private taken: boolean[] = [];
  private values: number[] = [];
  private catchT = 0; private lampWarned = false;
  private crewOff = [0, 4.5, -4.5]; private crewDir = [1, -1, 1];
  private cooldownUntil = 0;
  private visible = false;
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion();
  private _e = new THREE.Euler(); private _p = new THREE.Vector3(); private _s = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).ferryHeist = this;
    const ui = document.getElementById('ui') ?? document.body;
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    this.objective.style.cssText = 'position:fixed;left:50%;top:110px;transform:translateX(-50%);font-family:"Bebas Neue",sans-serif;font-size:22px;letter-spacing:3px;color:#ffd76a;text-shadow:0 0 12px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    ui.append(this.hint, this.objective);
    this.build();
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.visible, phase: this.phase, haul: this.haul,
      cut: +this.cut.toFixed(2), timer: Math.max(0, Math.round(this.timer)),
      cratesLeft: this.taken.filter((x) => !x).length, ferry: this.ferryIdx,
      cooldown: Math.max(0, Math.round((this.cooldownUntil - Date.now()) / 1000)),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private onCooldown() { return Date.now() < this.cooldownUntil; }
  private ferries(): FerryLike[] {
    try { const f = (this.game as any).ferries?.ferries as FerryLike[] | undefined; return f ?? []; } catch { return []; }
  }
  private ferry(): FerryLike | null { const l = this.ferries(); return this.ferryIdx >= 0 ? l[this.ferryIdx] ?? null : null; }
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch {}
    return -0.6;
  }
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch {}
    return 0.18;
  }
  private toWorld(f: FerryLike, lx: number, lz: number): { x: number; z: number } {
    const s = Math.sin(f.yaw), c = Math.cos(f.yaw);
    return { x: f.x + s * lz + c * lx, z: f.z + c * lz - s * lx };
  }
  private toLocal(f: FerryLike, x: number, z: number): { lx: number; lz: number } {
    const dx = x - f.x, dz = z - f.z, s = Math.sin(f.yaw), c = Math.cos(f.yaw);
    return { lx: c * dx - s * dz, lz: s * dx + c * dz };
  }
  private build() {
    const gy = this.ground(HUT.x, HUT.z);
    const k = new DressKit(256);
    k.box(HUT.x, gy, HUT.z, 5, 2.8, 4, 0x6a5a3a);
    k.box(HUT.x, gy + 2.8, HUT.z, 5.6, 0.22, 4.6, 0x8a2a20, 0, 0.8);
    k.box(HUT.x, gy + 1.5, HUT.z - 2.05, 4.2, 1.1, 0.1, 0xffd9a0, 0, 1.2);
    k.box(HUT.x + 1.6, gy, HUT.z, 0.8, 1.1, 0.8, 0x2c333a);
    k.prism(HUT.x - 2, gy, HUT.z - 1.4, 0.12, 3.1, 0x2c333a, 6);
    k.box(HUT.x - 2, gy + 3.1, HUT.z - 1.4, 1.6, 0.5, 0.5, 0xffd45a, 0, 1.6);
    k.box(HUT.x, gy, HUT.z + 3.2, 1.2, 0.15, 0.8, 0x9aa4ad);
    k.flush(this.group, 'ferryheist-hut', sharedDressMaterial(), 420, true);
    // 6 haul crates + 1 gold hold marker, all in one InstancedMesh.
    this.crates = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1.15, 1.15, 1.15),
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, metalness: 0.25 }),
      CRATE_L.length + 1);
    this.crates.name = 'ferryheist-crates'; this.crates.frustumCulled = false;
    this.crates.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < CRATE_L.length; i++) this.crates.setColorAt(i, new THREE.Color(CRATE_COLS[i]));
    this.crates.setColorAt(CRATE_L.length, new THREE.Color(0xffd76a));
    if (this.crates.instanceColor) this.crates.instanceColor.needsUpdate = true;
    this.group.add(this.crates);
    this.crew = new THREE.InstancedMesh(personGeometry(),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 3);
    this.crew.name = 'ferryheist-crew'; this.crew.frustumCulled = false;
    this.crew.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.crew);
    this.hideProps();
  }

  private poseAt(mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, yaw: number, scale: number) {
    this._e.set(0, yaw, 0); this._q.setFromEuler(this._e);
    this._s.set(scale, scale, scale);
    this._m.compose(this._p.set(x, y, z), this._q, this._s);
    mesh.setMatrixAt(i, this._m);
  }
  private hideProps() {
    for (let i = 0; i <= CRATE_L.length; i++) this.poseAt(this.crates, i, 0, -10, 0, 0, 0.001);
    this.crates.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 3; i++) this.poseAt(this.crew, i, 0, -10, 0, 0, 0.001);
    this.crew.instanceMatrix.needsUpdate = true;
  }

  private poseDeck(f: FerryLike, t: number, dt: number) {
    const deckY = this.waterY(f.x, f.z) + 1.6;
    // Crew patrol their deck lanes.
    const active = this.phase === 'cut' ? 1 : 3;
    for (let i = 0; i < 3; i++) {
      if (i >= active) { this.poseAt(this.crew, i, 0, -10, 0, 0, 0.001); continue; }
      this.crewOff[i] += this.crewDir[i] * dt * (1.9 + i * 0.35);
      if (this.crewOff[i] > 7) { this.crewOff[i] = 7; this.crewDir[i] = -1; }
      if (this.crewOff[i] < -7) { this.crewOff[i] = -7; this.crewDir[i] = 1; }
      const lx = [-1.8, 0, 1.8][i];
      const w = this.toWorld(f, lx, this.crewOff[i]);
      this.poseAt(this.crew, i, w.x, deckY, w.z, f.yaw + (this.crewDir[i] > 0 ? 0 : Math.PI), 1);
    }
    this.crew.instanceMatrix.needsUpdate = true;
    if (this.phase === 'cut') {
      const w = this.toWorld(f, HOLD_L.lx, HOLD_L.lz);
      this.poseAt(this.crates, CRATE_L.length, w.x, deckY + 0.05, w.z, f.yaw, 1.08 + Math.sin(t * 6) * 0.08);
      for (let i = 0; i < CRATE_L.length; i++) this.poseAt(this.crates, i, 0, -10, 0, 0, 0.001);
    } else if (this.phase === 'haul') {
      for (let i = 0; i < CRATE_L.length; i++) {
        if (this.taken[i]) { this.poseAt(this.crates, i, 0, -10, 0, 0, 0.001); continue; }
        const w = this.toWorld(f, CRATE_L[i].lx, CRATE_L[i].lz);
        this.poseAt(this.crates, i, w.x, deckY + 0.58, w.z, f.yaw + i * 0.12, 1);
      }
      this.poseAt(this.crates, CRATE_L.length, 0, -10, 0, 0, 0.001);
    }
    this.crates.instanceMatrix.needsUpdate = true;
  }

  private cancelFerryRide() {
    const ff = (this.game as any).ferries;
    if (ff?.riding) {
      ff.riding = null; ff.rideDeparted = false;
      if (this.game.player.frozen) this.game.player.frozen = false;
      this.game.bus.emit('cash', { amount: 5, reason: 'ferry fare refund (deckhand pass)' });
    }
  }

  private board() {
    const f = this.ferry(); if (!f) return;
    this.cancelFerryRide();
    const w = this.toWorld(f, 0, 5);
    this.game.player.teleport(new THREE.Vector3(w.x, this.waterY(f.x, f.z) + 1.4, w.z));
    this.game.player.facing = f.yaw;
    this.prevFx = f.x; this.prevFz = f.z;
    this.phase = 'cut'; this.cut = 0; this.catchT = 0; this.lampWarned = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-heist', text: 'Deckhand' });
    this.game.bus.emit('toast', { big: 'ABOARD', small: 'Deckhand pass paid. HOLD E on the gold hold - mind the lamp.' });
  }

  private startHaul() {
    this.phase = 'haul'; this.timer = HAUL_TIME; this.haul = 0;
    this.taken = CRATE_L.map(() => false);
    this.values = CRATE_L.map(() => 300 + Math.floor(Math.random() * 601));
    this.game.bus.emit('mission', { kind: 'objective', id: 'ferry-heist', text: 'Grab the crates' });
    this.game.bus.emit('toast', { big: 'HOLD CUT', small: 'Six crates, 90 seconds. The crew is searching the deck.' });
  }

  private stepAshoreAtJetty() {
    this.game.player.teleport(new THREE.Vector3(JETTY_LAND.x, JETTY_LAND.y, JETTY_LAND.z));
  }

  private startGetaway() {
    this.phase = 'getaway'; this.getawayT = GETAWAY_TIME;
    this.game.frameBlips.push({ x: BANK.x, z: BANK.z, color: '#ff5a4a' });
    this.game.bus.emit('mission', { kind: 'objective', id: 'ferry-heist', text: 'Reach the pier' });
    this.game.bus.emit('toast', { big: 'GETAWAY', small: `Haul ${this.haul} dollars. Reach the pier by boat for full pay, on foot for half.` });
  }

  private end(success: boolean, full: boolean) {
    const amount = success ? Math.round(this.haul * (full ? 1 : 0.5)) : 0;
    if (amount > 0) this.game.bus.emit('cash', { amount, reason: 'ferry heist haul' });
    this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'ferry-heist', text: success ? `+${amount}` : 'haul lost' });
    this.game.bus.emit('toast', { big: success ? (full ? 'HAUL BANKED' : 'ESCAPED ON FOOT') : 'HEIST FAILED', small: success ? `+${amount} dollars. Next heist in 10 minutes.` : 'The haul is gone. Try again when you are ready.' });
    this.phase = 'idle'; this.ferryIdx = -1; this.haul = 0; this.cut = 0; this.timer = 0;
    if (success) this.cooldownUntil = Date.now() + 600000;
    this.hideProps(); this.hint.style.opacity = '0'; this.objective.style.opacity = '0';
  }

  private failCaught() {
    this.game.bus.emit('crime', { kind: 'ferry-heist-caught', heat: 100, position: this.game.player.position.clone() });
    if (this.game.player.vehicle) this.game.player.exit();
    const spot = (this.game as any).civic?.respawnPoint?.('busted') as THREE.Vector3 | undefined;
    this.game.player.teleport(spot ?? new THREE.Vector3(101, 0.18, -141.2));
    this.end(false, false);
  }

  private carryPlayer(f: FerryLike) {
    const p = this.game.player;
    const dx = f.x - this.prevFx, dz = f.z - this.prevFz;
    this.prevFx = f.x; this.prevFz = f.z;
    if (Math.abs(dx) > 0.0005 || Math.abs(dz) > 0.0005) {
      const t = p.body.translation();
      p.body.setTranslation({ x: t.x + dx, y: t.y, z: t.z + dz }, true);
    }
    const loc = this.toLocal(f, p.position.x, p.position.z);
    if (Math.abs(loc.lx) > 2.6 || Math.abs(loc.lz) > 8.6) {
      const cl = this.toWorld(f, THREE.MathUtils.clamp(loc.lx, -2.6, 2.6), THREE.MathUtils.clamp(loc.lz, -8.6, 8.6));
      const t = p.body.translation();
      p.body.setTranslation({ x: cl.x, y: t.y, z: cl.z }, true);
    }
  }

  private finishHaul(f: FerryLike) {
    if (f.seg === JETTY_SEG) { this.ferryIdx = -1; this.stepAshoreAtJetty(); this.startGetaway(); }
    else {
      this.phase = 'getaway'; this.getawayT = GETAWAY_TIME; // still aboard - wait for the Fortuna docking
      this.game.bus.emit('toast', { big: 'HOLD SECURE', small: 'Stay aboard - we dock at Fortuna, then run.' });
    }
  }

  private crewNear(f: FerryLike): boolean {
    const p = this.game.player.position;
    for (let i = 0; i < (this.phase === 'cut' ? 1 : 3); i++) {
      const w = this.toWorld(f, [-1.8, 0, 1.8][i], this.crewOff[i]);
      if (Math.hypot(p.x - w.x, p.z - w.z) < 2.2) return true;
    }
    return false;
  }
  private inLampCone(f: FerryLike): boolean {
    const p = this.game.player.position;
    const c = this.toWorld(f, -1.8, this.crewOff[0]);
    const dx = p.x - c.x, dz = p.z - c.z;
    if (Math.hypot(dx, dz) > 4.5) return false;
    const fx = Math.sin(f.yaw + (this.crewDir[0] > 0 ? 0 : Math.PI));
    const fz = Math.cos(f.yaw + (this.crewDir[0] > 0 ? 0 : Math.PI));
    return (dx * fx + dz * fz) / Math.max(0.001, Math.hypot(dx, dz)) > 0.25;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay;
    const nearHut = Math.hypot(p.x - HUT.x, p.z - HUT.z) < 6;
    const f = this.ferry();
    const nearFerry = f ? Math.hypot(p.x - f.x, p.z - f.z) : 9999;
    this.visible = this.phase !== 'idle' || nearHut || nearFerry < 600;
    if (this.phase !== 'idle') this.cancelFerryRide();

    if (this.phase === 'idle') {
      const night = tod >= 20 || tod < 3;
      if (nearHut && !g.player.vehicle && night) {
        this.hint.textContent = this.onCooldown()
          ? `HEIST ON COOL-DOWN - ${Math.ceil((this.cooldownUntil - Date.now()) / 1000)} s`
          : `E - Deckhand pass (${PASS} dollars) - midnight ferry heist`;
        this.hint.style.opacity = '1';
        if (g.input.pressed('KeyE') && !this.onCooldown()) {
          if (g.player.cash < PASS) g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Deckhand pass is ${PASS} dollars` });
          else {
            g.bus.emit('cash', { amount: -PASS, reason: 'ferry deckhand pass' });
            this.phase = 'board';
            g.bus.emit('toast', { big: 'DECKHAND PASS', small: 'Board a docked ferry at the west rail of the carnival deck.' });
          }
        }
      } else {
        this.hint.textContent = nearHut && !night ? 'FERRY HEIST RUNS 20:00-03:00' : '';
        this.hint.style.opacity = this.hint.textContent ? '1' : '0';
      }
      this.objective.style.opacity = '0';
      return;
    }
    if (p.x === 0 && p.z === 0) return;

    if (this.phase === 'board') {
      // Pick the nearest docked-at-pier ferry.
      const list = this.ferries();
      let best = -1, bd = 25;
      list.forEach((ff, i) => { const d = Math.hypot(p.x - ff.x, p.z - ff.z); if (d < bd && ff.state === 'dwell' && Math.hypot(ff.x - PIER_BERTH[0], ff.z - PIER_BERTH[1]) < 12) { bd = d; best = i; } });
      this.ferryIdx = best;
      this.hint.textContent = best >= 0 ? 'E - Board the ferry (deckhand)' : 'Wait for a ferry to dock at the pier berth';
      this.hint.style.opacity = '1';
      this.objective.textContent = 'BOARD THE FERRY AT THE PIER';
      this.objective.style.opacity = '1';
      if (best >= 0 && !g.player.vehicle && g.input.pressed('KeyE')) this.board();
      return;
    }

    if (!f) { this.end(false, false); return; }
    if (this.phase === 'cut' || this.phase === 'haul') {
      this.carryPlayer(f);
      this.poseDeck(f, g.time, dt);
      // Docked at Fortuna: cut/haul window closes - bank what we have, or fail.
      if (f.state === 'dwell' && f.seg === JETTY_SEG) {
        this.ferryIdx = -1; this.stepAshoreAtJetty();
        if (this.phase === 'haul' && this.haul > 0) this.startGetaway();
        else { this.end(false, false); return; }
      }
      // Catch by a crewman.
      if (this.crewNear(f)) {
        this.catchT += dt;
        if (this.catchT >= CATCH_TIME) { this.failCaught(); return; }
      } else this.catchT = Math.max(0, this.catchT - dt * 2);
      this.objective.textContent = this.phase === 'cut'
        ? `CUT THE HOLD - HOLD E ${Math.ceil(Math.max(0, CUT_TIME - this.cut))} s`
        : `HAUL ${this.haul} dollars - ${this.taken.filter((x) => !x).length} crates - ${Math.ceil(this.timer)} s`;
      this.objective.style.opacity = '1';

      if (this.phase === 'cut') {
        const loc = this.toLocal(f, p.x, p.z);
        const nearHold = Math.abs(loc.lx - HOLD_L.lx) < 2.2 && Math.abs(loc.lz - HOLD_L.lz) < 2.2;
        if (this.inLampCone(f) && this.cut > 0 && !this.lampWarned) {
          this.lampWarned = true;
          this.cut = 0;
          g.bus.emit('crime', { kind: 'ferry-hold-lamp', heat: 100, position: p.clone() });
          g.bus.emit('toast', { big: 'LAMP SPOT!', small: 'The crewman saw you. Cut resets - one more star.' });
          g.shake += 0.08;
        } else if (!this.inLampCone(f)) this.lampWarned = false;
        this.hint.textContent = nearHold ? (this.cut > 0 ? `HOLD E - CUTTING ${Math.round((this.cut / CUT_TIME) * 100)}%` : 'HOLD E - Cut the cargo hold (5 s)') : 'Walk the deck to the gold hold marker';
        this.hint.style.opacity = '1';
        if (nearHold && !g.player.vehicle && g.input.down('KeyE')) {
          this.cut += dt;
          if (this.cut >= CUT_TIME) { this.startHaul(); return; }
        } else this.cut = Math.max(0, this.cut - dt * 1.5);
        return;
      }
      // haul
      this.timer -= dt;
      let near = -1;
      for (let i = 0; i < CRATE_L.length; i++) {
        if (this.taken[i]) continue;
        const w = this.toWorld(f, CRATE_L[i].lx, CRATE_L[i].lz);
        if (Math.hypot(p.x - w.x, p.z - w.z) < 2.1) { near = i; break; }
      }
      this.hint.textContent = near >= 0 ? `E - Grab crate (${this.values[near]} dollars)` : `Grab crates - ${Math.ceil(this.timer)} s left`;
      this.hint.style.opacity = '1';
      if (near >= 0 && g.input.pressed('KeyE')) {
        this.taken[near] = true; this.haul += this.values[near];
        g.bus.emit('toast', { big: `CRATE +${this.values[near]}`, small: `${this.taken.filter((x) => !x).length} left` });
        if (this.taken.every(Boolean)) { this.finishHaul(f); return; }
      }
      if (this.timer <= 0) {
        if (this.haul > 0) this.finishHaul(f);
        else this.end(false, false);
        return;
      }
      return;
    }

    if (this.phase === 'getaway') {
      // Still aboard: ride to the Fortuna docking before the getaway clock starts.
      if (this.ferryIdx >= 0) {
        const wf = this.ferry();
        if (!wf) { this.ferryIdx = -1; }
        else {
          this.carryPlayer(wf); this.hideProps();
          if (wf.state === 'dwell' && wf.seg === JETTY_SEG) {
            this.ferryIdx = -1; this.stepAshoreAtJetty(); this.getawayT = GETAWAY_TIME;
            this.game.bus.emit('toast', { big: 'ASHORE', small: `Reach the pier - ${Math.ceil(GETAWAY_TIME)} s` });
          } else {
            this.hint.textContent = 'Stay aboard - docking at Fortuna';
            this.hint.style.opacity = '1';
            this.objective.textContent = `GETAWAY - haul ${this.haul} dollars - docking at Fortuna`;
            this.objective.style.opacity = '1';
            return;
          }
        }
      }
      this.hideProps();
      this.getawayT -= dt;
      const d = Math.hypot(p.x - BANK.x, p.z - BANK.z);
      this.hint.textContent = d < 20 ? 'Bank it!' : 'Reach the pier';
      this.hint.style.opacity = '1';
      this.objective.textContent = `GETAWAY - haul ${this.haul} dollars - ${Math.ceil(this.getawayT)} s`;
      this.objective.style.opacity = '1';
      if (this.getawayT <= 0) { this.end(false, false); return; }
      if (d < 14) this.end(true, !!g.player.vehicle);
    }
  }
}
