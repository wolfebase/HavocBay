/**
 * S584 — Night Scooter Share. Four neon rental pads. Pay PAY.petty for a
 * 3-minute rental (spawned as the smallest car shell, painted cyan: there is
 * no scooter kind in VEHICLE_SPECS, and ScootShare exposes no public rental
 * API — its rent() is private and dock-slot based, so spawnVehicle is the
 * primary path with a rentScooter?.() fallback), then thread 5 glowing
 * checkpoints in 120 s for PAY.gig. The rental returns itself on expiry or
 * when the player exits the vehicle. One merged pad mesh, two inst batches,
 * one vehicle at a time. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const PADS: [number, number][] = [[-41, -41], [69, 70], [205, -205], [292, 480]];
const RENT_TIME = 180, RACE_TIME = 120, RIDE_RADIUS = 9;
const CYAN = 0x22d3ee, GOLD = 0xffd23e, MAGENTA = 0xff3e8a;
const HIT_SOUND = '/assets/audio/kenney-interface-sounds/bong_001.ogg';
const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

interface Checkpoint { x: number; z: number; y: number; }
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

export class NightScooterShare implements System {
  static anchor = { x: 70, z: 135, r: 720 }; // pads span the whole city; the build is one merged mesh
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private padRings: ReturnType<typeof inst.add>[] = [];
  private hoops: InstBatch;
  private rings: InstBatch;
  private blip: Blip = { x: 0, z: 0, color: '#22d3ee', size: 10 };
  private vehicle: Vehicle | null = null;
  private rented = false;
  private racing = false;
  private finished = false;
  private checkpoints: Checkpoint[] = [];
  private hit = 0;
  private rentalLeft = 0;
  private raceLeft = 0;
  private wasDriving = false;
  private pulse = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).nightScooters = this;
    this.group.name = 'night-scooter-share';
    game.gfx.scene.add(this.group);
    this.buildPads();
    this.hoops = inst.batch('hoopEmber', 5, { owner: this.group, color: CYAN });
    this.rings = inst.batch('ring', 5, { owner: this.group, color: CYAN });
    this.hideCheckpoints();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a5f3fc;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.rented) this.endRental('You got hurt'); });
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private isNight(): boolean { const h = this.game.gfx.timeOfDay; return h < 6 || h >= 19; }

  private buildPads() {
    const parts: THREE.BufferGeometry[] = [];
    PADS.forEach(([x, z], i) => {
      const y = this.groundY(x, z), yaw = i * Math.PI / 2;
      part(parts, new THREE.BoxGeometry(4.6, 0.12, 3.4), 0x2b343c, x, y + 0.06, z, yaw);
      part(parts, new THREE.BoxGeometry(4.7, 0.06, 0.35), CYAN, x, y + 0.14, z - 1.75, yaw);
      part(parts, new THREE.BoxGeometry(4.7, 0.06, 0.35), CYAN, x, y + 0.14, z + 1.75, yaw);
      part(parts, new THREE.BoxGeometry(0.09, 2.8, 0.09), 0x9aa0aa, x + 2.1, y + 1.4, z - 1.3, yaw);
      part(parts, new THREE.BoxGeometry(1.5, 0.9, 0.08), 0x101820, x + 2.1, y + 2.45, z - 1.3, yaw);
      part(parts, new THREE.BoxGeometry(1.3, 0.18, 0.1), GOLD, x + 2.1, y + 2.65, z - 1.24, yaw);
      part(parts, new THREE.BoxGeometry(1.3, 0.18, 0.1), CYAN, x + 2.1, y + 2.38, z - 1.24, yaw);
      const h = inst.add('ring', { x, y: y + 0.18, z, scale: 3, color: i % 2 ? GOLD : CYAN, owner: this.group });
      this.padRings.push(h);
    });
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }));
    mesh.name = 'night-scooter-pads'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private makeCourse(origin: [number, number]): Checkpoint[] {
    const [ox, oz] = origin;
    const steps: [number, number][] = [[150, 50], [170, -130], [-80, -190], [-190, 90], [60, 210]];
    const rot = Math.atan2(ox, oz) || 0;
    return steps.map(([dx, dz]) => {
      const x = THREE.MathUtils.clamp(ox + dx * Math.cos(rot) - dz * Math.sin(rot), -650, 650);
      const z = THREE.MathUtils.clamp(oz + dx * Math.sin(rot) + dz * Math.cos(rot), -650, 650);
      return { x, z, y: this.groundY(x, z) };
    });
  }

  private rent(pad: [number, number]) {
    if (this.rented || this.game.dead || this.game.player.vehicle) return;
    const alt = (this.game as any).scooters;
    if (typeof alt?.rentScooter === 'function') { try { alt.rentScooter(pad[0], pad[1]); return; } catch { /* fall through */ } }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to rent`); return; }
    const kind = 'scooter' in VEHICLE_SPECS ? 'scooter' : 'hatchback-sports' in VEHICLE_SPECS ? 'hatchback-sports' : 'sedan';
    const course = this.makeCourse(pad);
    const first = course[0];
    const yaw = Math.atan2(first.x - pad[0], first.z - pad[1]);
    const sx = pad[0] + Math.sin(yaw) * 4, sz = pad[1] + Math.cos(yaw) * 4;
    const v = this.game.spawnVehicle(kind, new THREE.Vector3(sx, this.groundY(sx, sz) + 0.9, sz), yaw, CYAN);
    v.input.handbrake = true;
    this.vehicle = v; this.rented = true; this.racing = true; this.finished = false;
    this.checkpoints = course; this.hit = 0;
    this.rentalLeft = RENT_TIME; this.raceLeft = RACE_TIME; this.wasDriving = false; this.pulse = 0;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'night scooter rental' });
    this.game.bus.emit('mission', { kind: 'start', id: 'night-scooter-race', text: 'Thread 5 lights in 2 minutes' });
    this.game.hud.toast('NIGHT SCOOTER RENTED', `Get on it, then hit 5 lights in ${RACE_TIME} seconds`);
    this.showCheckpoints();
  }

  private showCheckpoints() {
    for (let i = 0; i < this.checkpoints.length; i++) {
      const c = this.checkpoints[i];
      this.rings.setMatrixAt(i, _m.makeTranslation(c.x, c.y + 0.1, c.z).scale(_v.set(5, 1, 5)));
      this.hoops.setMatrixAt(i, _m.makeTranslation(c.x, c.y + 1.4, c.z).scale(_v.set(3.5, 3.5, 3.5)));
      _c.setHex(CYAN); this.rings.setColorAt(i, _c); this.hoops.setColorAt(i, _c);
    }
    this.rings.count = 5; this.hoops.count = 5;
  }
  private hideCheckpoints() { this.rings.count = 0; this.hoops.count = 0; }

  private hitCheckpoint() {
    const c = this.checkpoints[this.hit]; if (!c) return;
    this.hit++;
    (this.game as any).audio?.play(HIT_SOUND, { volume: 0.6, position: new THREE.Vector3(c.x, c.y + 1, c.z) });
    if (this.hit >= this.checkpoints.length) this.finishRace(); else this.game.hud.toast(`LIGHT ${this.hit} OF 5`, `${this.checkpoints.length - this.hit} to go`);
  }

  private finishRace() {
    this.racing = false; this.finished = true;
    const night = this.isNight(), pay = night ? PAY.gig : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: 'night scooter race' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'night-scooter-race' });
    if (this.game.wanted.level >= 2) this.game.wanted.addHeat(-50);
    this.game.hud.toast(night ? 'NIGHT RUSH COMPLETE' : 'RACE COMPLETE', `${pay} dollars banked`);
    this.hideCheckpoints();
  }

  private failRace() {
    this.racing = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'night-scooter-race' });
    this.game.hud.toast('LIGHTS OUT', 'Too slow — the scooter is yours for a while longer');
    this.hideCheckpoints();
  }

  private endRental(reason: string) {
    if (!this.rented) return;
    if (this.racing) { this.racing = false; this.game.bus.emit('mission', { kind: 'abandon', id: 'night-scooter-race' }); }
    const v = this.vehicle;
    this.vehicle = null; this.rented = false; this.finished = false; this.wasDriving = false;
    this.hideCheckpoints(); this.setHud('');
    if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    else if (v && !v.destroyed && this.game.player.vehicle === v) { try { this.game.player.exit(); } catch { /* keep going */ } this.game.removeVehicle(v); }
    if (reason) this.game.hud.toast('SCOOTER RETURNED', reason);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private fmt(t: number): string { t = Math.max(0, Math.ceil(t)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    let nearPad = -1, nearD = 1e9;
    for (let i = 0; i < PADS.length; i++) { const d = (p.x - PADS[i][0]) ** 2 + (p.z - PADS[i][1]) ** 2; if (d < nearD) { nearD = d; nearPad = i; } }
    this.group.visible = this.rented || nearD < 400 * 400;
    if (!this.group.visible && !this.rented) { this.setHud(''); return; }

    if (!this.rented && !g.dead && !g.player.vehicle && g.player.health > 0 && nearD < 25) {
      (g as any).interact?.offer({
        id: 'night-scooter-rent', x: PADS[nearPad][0], y: 1, z: PADS[nearPad][1], r: 5, priority: 3,
        label: `Rent night scooter - ${PAY.petty} dollars, 5 lights in 2 minutes`,
        act: () => this.rent(PADS[nearPad]),
      });
    }

    if (!this.rented) { this.setHud(''); return; }
    const v = this.vehicle;
    if (!v || v.destroyed) { this.endRental('Scooter wrecked'); return; }
    const driving = g.player.vehicle === v;
    if (this.wasDriving && !driving) { this.endRental('You stepped off — scooter returned'); return; }
    this.wasDriving = driving;
    this.rentalLeft -= dt;
    if (this.rentalLeft <= 0) { this.endRental('Rental time up'); return; }

    if (this.racing) {
      this.raceLeft -= dt;
      if (this.raceLeft <= 0) this.failRace();
      else {
        const c = this.checkpoints[this.hit];
        if (c && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < RIDE_RADIUS * RIDE_RADIUS) this.hitCheckpoint();
        if (this.racing) {
          this.pulse += dt * 6;
          const c2 = this.checkpoints[this.hit];
          if (c2) {
            const s = 4.6 + Math.sin(this.pulse) * 0.5;
            this.rings.setMatrixAt(this.hit, _m.makeTranslation(c2.x, c2.y + 0.1, c2.z).scale(_v.set(s, 1, s)));
            _c.setHex(this.isNight() ? MAGENTA : GOLD); this.hoops.setColorAt(this.hit, _c);
            this.blip.x = c2.x; this.blip.z = c2.z; this.blip.color = '#ff3e8a'; g.frameBlips.push(this.blip);
          }
          this.setHud(`${this.isNight() ? 'NIGHT RUSH' : 'SCOOTER RACE'}  LIGHT ${this.hit}/5  ${this.fmt(this.raceLeft)}  RENTAL ${this.fmt(this.rentalLeft)}${driving ? '' : '  — GET ON THE SCOOTER'}`);
        }
      }
    } else {
      this.setHud(`${this.finished ? 'RACE BANKED' : 'FREE RIDE'}  RENTAL ${this.fmt(this.rentalLeft)}${driving ? '' : '  — GET BACK ON THE SCOOTER'}`);
    }
  }

  debug() {
    return { active: this.rented, visible: this.group.visible, rented: this.rented, checkpoints: this.hit, racing: this.racing, rentalLeft: Math.round(this.rentalLeft), raceLeft: Math.round(this.raceLeft) };
  }

  dispose() {
    this.disposed = true;
    if (this.vehicle && !this.vehicle.destroyed) {
      if (this.game.player.vehicle === this.vehicle) { try { this.game.player.exit(); } catch { /* keep going */ } }
      try { this.game.removeVehicle(this.vehicle); } catch { /* gone */ }
    }
    this.vehicle = null; this.rented = false; this.racing = false;
    this.hideCheckpoints();
    this.padRings.forEach((h) => h.remove());
    this.hoops.dispose(); this.rings.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null; this.setHud('');
    delete (this.game as any).nightScooters;
  }
}
