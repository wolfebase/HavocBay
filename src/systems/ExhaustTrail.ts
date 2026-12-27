import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 246, CZ = -164;          // start gate, on the x=246 road (show spot looks here)
const NEAR = 300;
const CHASE = 240;                  // seconds
const PUFF_LIFE = 6;                // seconds a puff stays readable
const PUFF_MAX = 40;
const PUFF_EVERY = 0.32;            // seconds between puffs
const SECTION_R = 14;
const FRESH_R = 16;                 // rival this close to a section refreshes its smoke
const LOST_R = 26;                  // player this close to live smoke counts as following
const LOST_LIMIT = 8;               // seconds off the trail before a penalty
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _fresh = new THREE.Color(0xd9dee4);
const _old = new THREE.Color(0x4d545c);

interface Section { x: number; z: number; done: boolean; freshAt: number; }
interface Puff { x: number; y: number; z: number; age: number; alive: boolean; }

// Road rectangle: start gate -> west -> south -> east -> back. Each corner is one section.
const ROUTE: readonly (readonly [number, number])[] = [
  [246, -164], [164, -164], [164, -246], [246, -246], [246, -164],
];

export class ExhaustTrail implements System {
  static anchor = { x: 246, z: -123, r: 150 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private lampMat: THREE.MeshStandardMaterial;
  private lamp: THREE.Mesh;
  private puffs: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#bcd6ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private rival: Vehicle | null = null;
  private ghost: THREE.Group | null = null;
  private ghostYaw = 0;
  private ghostPos = new THREE.Vector3(CX, 0.5, CZ);
  private wp = 1;
  private puffTimer = 0;
  private puffIdx = 0;
  private puffArr: Puff[] = [];
  private sections: Section[] = [];
  private got = 0;
  private lostT = 0;
  private hz = 0;                   // 1 Hz accumulator
  private staleCd = 0;
  private prevHour = -1;
  private fogged = false;
  private best = 0;

  constructor(private game: Game) {
    (game as any).exhaustTrail = this;
    this.group.name = 'exhaust-trail';
    game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x1a2030, emissive: 0x9fc8ff, emissiveIntensity: 1.6 });
    this.lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 3.2, 10), this.lampMat);
    this.lamp.position.set(CX, 1.6, CZ);
    this.lamp.castShadow = false;
    this.group.add(this.lamp);
    const lampHead = new THREE.Mesh(new THREE.SphereGeometry(0.42, 12, 8), mats.basic({ color: 0xcfe4ff }));
    lampHead.position.set(CX, 3.3, CZ);
    this.group.add(lampHead);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 5, color: 0xbcd6ff, owner: this.group });
    this.puffs = inst.batch('sphere', PUFF_MAX, { owner: this.group, color: 0xcfd6dd });
    this.puffs.visible = false;
    for (let i = 0; i < PUFF_MAX; i++) { this.puffArr.push({ x: 0, y: 0, z: 0, age: 99, alive: false }); _m.makeTranslation(0, -10, 0); this.puffs.setMatrixAt(i, _m); }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfe4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(localStorage.getItem('havocbay-exhaust-trail') ?? 0) || 0; } catch { /* first run */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    const w = (this.game as any).weather;
    if (w && typeof w.setWeather === 'function') { try { w.setWeather('fog'); this.fogged = true; } catch { /* keep going */ } }
    this.sections = ROUTE.slice(1).map(([x, z]) => ({ x, z, done: false, freshAt: -99 }));
    this.got = 0; this.timeLeft = CHASE; this.lostT = 0; this.wp = 1; this.puffTimer = 0;
    for (const p of this.puffArr) { p.alive = false; p.age = 99; }
    this.active = true;
    this.spawnRival();
    this.puffs.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'exhaust-trail', text: 'Follow the exhaust smoke' });
    this.game.hud.toast('EXHAUST TRAIL', 'Fog hides the rival - drive the smoke');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop(win: boolean) {
    if (!this.active) return;
    this.active = false;
    this.clearPuffs();
    this.clearRival();
    this.setHud('');
    if (win) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'exhaust-trail' });
      this.game.hud.toast('TRAIL BANKED', `${PAY.gig} dollars`);
      if (this.got > this.best) { this.best = this.got; try { localStorage.setItem('havocbay-exhaust-trail', String(this.best)); } catch { /* private */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'exhaust-trail' });
    }
    if (this.fogged) { this.fogged = false; try { (this.game as any).weather?.setWeather?.('clear'); } catch { /* ignore */ } }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, sections: this.got, timeLeft: Math.round(this.timeLeft), puffs: this.countPuffs(), best: this.best };
  }

  private countPuffs(): number { let n = 0; for (const p of this.puffArr) if (p.alive) n++; return n; }

  private spawnRival() {
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ), Math.PI, 0x14181f);
      v.driver = 'ai'; v.input.handbrake = false;
      this.rival = v;
    } catch { this.rival = null; }
    if (!this.rival) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.6, 4.2), mats.std({ color: 0x14181f, roughness: 0.4, metalness: 0.6 }));
      body.position.y = 0.55; body.castShadow = false;
      const cab = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.55, 2), mats.std({ color: 0x2b3548, roughness: 0.2, metalness: 0.4 }));
      cab.position.set(0, 1.1, -0.3); cab.castShadow = false;
      g.add(body, cab);
      g.position.set(CX, 0, CZ);
      this.group.add(g);
      this.ghost = g;
    }
  }

  private clearRival() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.rival.input.throttle = 0; this.rival.input.steer = 0; this.rival.input.handbrake = true; this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.rival = null;
    if (this.ghost) { this.ghost.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); this.group.remove(this.ghost); this.ghost = null; }
  }

  private clearPuffs() {
    for (const p of this.puffArr) { p.alive = false; p.age = 99; }
    for (let i = 0; i < PUFF_MAX; i++) { _m.makeTranslation(0, -10, 0); this.puffs.setMatrixAt(i, _m); }
    this.puffs.visible = false;
  }

  private emitPuff(x: number, z: number, yaw: number) {
    const p = this.puffArr[this.puffIdx]; this.puffIdx = (this.puffIdx + 1) % PUFF_MAX;
    p.x = x - Math.sin(yaw) * 2.4; p.z = z - Math.cos(yaw) * 2.4; p.y = 0.7; p.age = 0; p.alive = true;
    for (const s of this.sections) {
      if (!s.done && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < FRESH_R * FRESH_R) s.freshAt = this.game.time;
    }
  }

  private driveRival(dt: number) {
    const target = ROUTE[this.wp];
    if (!target) return;
    if (this.rival && !this.rival.destroyed) {
      const v = this.rival;
      const dx = target[0] - v.position.x, dz = target[1] - v.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 8) { this.wp = (this.wp + 1) % ROUTE.length; return; }
      const off = Math.atan2(dx, dz) - v.yaw;
      v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.7));
      v.input.throttle = Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) > 0.9 ? 0.45 : 0.85;
      v.input.handbrake = false;
      // Fog hides the car: only reveal it when the player is close enough to see it anyway.
      const pd = Math.hypot(this.game.player.position.x - v.position.x, this.game.player.position.z - v.position.z);
      v.mesh.visible = pd < 18;
      return;
    }
    if (this.ghost) {
      const dx = target[0] - this.ghostPos.x, dz = target[1] - this.ghostPos.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 6) { this.wp = (this.wp + 1) % ROUTE.length; return; }
      const want = Math.atan2(dx, dz);
      const off = Math.atan2(Math.sin(want - this.ghostYaw), Math.cos(want - this.ghostYaw));
      this.ghostYaw += off * Math.min(1, dt * 2.2);
      const speed = Math.abs(off) > 0.8 ? 9 : 17;
      this.ghostPos.x += Math.sin(this.ghostYaw) * speed * dt;
      this.ghostPos.z += Math.cos(this.ghostYaw) * speed * dt;
      this.ghost.position.set(this.ghostPos.x, 0, this.ghostPos.z);
      this.ghost.rotation.y = this.ghostYaw;
      const pd = Math.hypot(this.game.player.position.x - this.ghostPos.x, this.game.player.position.z - this.ghostPos.z);
      this.ghost.visible = pd < 18;
    }
  }

  private stepPuffs(dt: number): boolean {
    let near = false;
    const px = this.game.player.position.x, pz = this.game.player.position.z;
    for (let i = 0; i < PUFF_MAX; i++) {
      const p = this.puffArr[i];
      if (!p.alive) continue;
      p.age += dt;
      if (p.age >= PUFF_LIFE) { p.alive = false; _m.makeTranslation(0, -10, 0); this.puffs.setMatrixAt(i, _m); continue; }
      if ((p.x - px) ** 2 + (p.z - pz) ** 2 < LOST_R * LOST_R) near = true;
      const k = p.age / PUFF_LIFE;
      const s = 0.55 + p.age * 0.42;
      _m.makeTranslation(p.x, p.y + p.age * 0.12, p.z).scale(_s.set(s, s * 0.7, s));
      this.puffs.setMatrixAt(i, _m);
      _c.copy(_fresh).lerp(_old, k);
      this.puffs.setColorAt(i, _c);
    }
    return near;
  }

  private checkSections() {
    const p = this.game.player.position;
    for (const s of this.sections) {
      if (s.done || (s === this.sections[this.sections.length - 1] && this.got < this.sections.length - 1)) continue; // the start corner is the last one
      if ((p.x - s.x) ** 2 + (p.z - s.z) ** 2 > SECTION_R * SECTION_R) continue;
      if (this.game.time - s.freshAt < PUFF_LIFE + 0.5) {
        s.done = true; this.got++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'fresh exhaust section' });
        this.game.hud.toast(`SECTION ${this.got}/${this.sections.length}`, `Fresh smoke - +${PAY.job} dollars`);
        if (this.got >= this.sections.length) {
          this.game.bus.emit('cash', { amount: PAY.gig, reason: 'exhaust trail complete' });
          this.stop(true);
        }
      } else if (this.game.time > this.staleCd) {
        this.staleCd = this.game.time + 4;
        this.game.hud.toast('SMOKE DIED', 'The puffs faded - wait for the rival to loop back');
      }
      break;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private isNight(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 3;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const hour = this.game.gfx.timeOfDay;
    if (hour >= 0 && this.prevHour >= 0 && hour < 3 && this.prevHour >= 20) { /* new night: nothing to reset */ }
    this.prevHour = hour;
    // Idle beacon pulses so the start is findable in fog.
    this.ring.set(CX, 0.06, CZ, this.active ? 4 : 5 + Math.sin(this.game.time * 2.4) * 0.8);
    this.ring.setColor(this.active ? 0x9fc8ff : 0xbcd6ff);
    this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 3) * 0.5;
    if (!this.active) {
      this.setHud('');
      if (this.isNight() && !this.game.player.vehicle && !this.game.dead && (this.game.player.position.x - CX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 324) {
        (this.game as any).interact?.offer({
          id: 'exhaust-trail-start', x: CX, y: 1, z: CZ, r: 18, priority: 3, vehicleOk: true,
          label: `Follow the exhaust trail - ${PAY.job} dollars per corner`,
          act: () => this.start(),
        });
      } else if (this.isNight() && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'exhaust-trail-start-far', x: CX, y: 1, z: CZ, r: 18, priority: 3, vehicleOk: true,
          label: 'Start the exhaust trail chase',
          act: () => this.start(),
        });
      }
      return;
    }
    // Chase.
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); this.game.hud.toast('OUT OF TIME', 'The trail went cold'); return; }
    this.driveRival(d);
    this.puffTimer -= d;
    if (this.puffTimer <= 0) {
      this.puffTimer = PUFF_EVERY;
      if (this.rival && !this.rival.destroyed) this.emitPuff(this.rival.position.x, this.rival.position.z, this.rival.yaw);
      else if (this.ghost) this.emitPuff(this.ghostPos.x, this.ghostPos.z, this.ghostYaw);
    }
    const nearPuff = this.stepPuffs(d);
    // 1 Hz: lost-trail penalty + section check.
    this.hz += d;
    if (this.hz >= 1) {
      this.hz = 0;
      if (nearPuff) this.lostT = 0;
      else {
        this.lostT += 1;
        if (this.lostT >= LOST_LIMIT) {
          this.lostT = 0; this.timeLeft = Math.max(0, this.timeLeft - 10);
          try { this.game.wanted?.addHeat?.(25); } catch { /* wanted not ready */ }
          this.game.hud.toast('TRAIL LOST', '-10 seconds, +25 heat');
          this.game.bus.emit('crime', { kind: 'lost-trail', heat: 25, position: this.game.player.position.clone() });
        }
      }
      this.checkSections();
    }
    const next = this.sections.find((s) => !s.done);
    if (next) this.blip.x = next.x, this.blip.z = next.z;
    this.game.frameBlips.push(this.blip);
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`EXHAUST TRAIL ${this.got}/${this.sections.length} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${this.lostT ? ` - smoke fading ${this.lostT}/8` : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRival();
    this.clearPuffs();
    this.puffs.dispose();
    this.ring.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.lampMat.dispose();
    this.group.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    if (this.fogged) { this.fogged = false; try { (this.game as any).weather?.setWeather?.('clear'); } catch { /* ignore */ } }
    delete (this.game as any).exhaustTrail;
  }
}
