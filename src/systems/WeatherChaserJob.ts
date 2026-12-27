/**
 * S1475 - Weather Chaser Job: photograph the storm before it eats you.
 * A storm cell follows the streets in a fixed round of corners from the
 * photo bureau at (70, -258), on the pavement 12 m off both the x=82 and
 * z=-246 streets. Start a 4-minute chase and 3 photo points hang on the
 * cell, 14 m out on the street or its pavement: get inside 14 m of a
 * point but stay outside 6 m of the cell core and shoot it for PAY.job;
 * all 3 pays a PAY.gig bonus. Inside 6 m the wind shoves the car sideways
 * and costs 10 s. The round can be done on foot or in the press car.
 * Real storm weather via game.weather when present; the storm marker
 * and photo car are the fallback either way.
 * At rest only the bureau sign and a lamp stay at (70, -258); the cloud,
 * beam and rings appear only while a chase is on.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const HOME_X = 70, HOME_Z = -258; // NEW PLACE stays: sign with a lamp only until a chase starts
const NEAR = 320;
const RUN_SECONDS = 240;
const POINTS = 3;
const SHOT_R = 5;
const NEAR_CORNER = 18; // the storm counts as being at a corner within this
const PLACES: [number, number][] = [[94.5, -315.5], [151.5, -315.5], [151.5, -258.5]]; // inner pavement of corners 1, 2, 3
const CORE_R = 6;
const CELL_SPEED = 3.2;
const CORNERS: [number, number][] = [[82, -246], [82, -328], [164, -328], [164, -246]];
const CAR_KINDS = ['suv', 'sports', 'sedan', 'van'];

interface Shot { done: boolean; }

export class WeatherChaserJob implements System {
  static anchor = { x: HOME_X, z: HOME_Z, r: 150 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private stormRing!: InstHandle;
  private stormBeam!: InstHandle;
  private pointRings: InstHandle[] = [];
  private pointOrbs: InstHandle[] = [];
  private stormMesh: THREE.Mesh | null = null;
  private stormMat: THREE.MeshBasicMaterial | null = null;
  private stormGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: HOME_X, z: HOME_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private shots: Shot[] = [{ done: false }, { done: false }, { done: false }];
  private cellX = CORNERS[0][0];
  private cellZ = CORNERS[0][1];
  private dirX = 0;
  private dirZ = -1;
  private cornerIdx = 1;
  private timeLeft = 0;
  private chaseT = 0;
  private caught = false;
  private pressCar: Vehicle | null = null;
  private prevWeather: string | null = null;
  private chases = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).weatherChaserJob = this;
    this.group.name = 'weather-chaser-job';
    game.gfx.scene.add(this.group);
    this.buildHome();
    this.buildStorm();
    this.homeRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 3, color: 0xbf9a3f, owner: this.group, visible: false });
    this.stormRing = inst.add('ring', { x: this.cellX, y: 0.06, z: this.cellZ, scale: 12, color: 0x7fc4ff, owner: this.group, visible: false });
    this.stormBeam = inst.add('beam', { x: this.cellX, y: 0, z: this.cellZ, sx: 0.8, sy: 16, sz: 0.8, color: 0x7fc4ff, owner: this.group, visible: false });
    for (let i = 0; i < POINTS; i++) {
      this.pointRings.push(inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 2.5, color: 0x3cdc5a, owner: this.group, visible: false }));
      this.pointOrbs.push(inst.add('orb', { x: HOME_X, y: 4, z: HOME_Z, scale: 0.45, color: 0x3cdc5a, owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endChase(false, 'You went down - chase over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'weather-chaser', name: 'STORM CHASE', glyph: 'S', bg: '#14304a',
        rows: () => [
          { t: 'Storm Chaser', s: this.active ? `${this.shotCount()}/${POINTS} shots - ${Math.ceil(this.timeLeft)}s left` : this.isOpen() ? 'Open 12:00-18:00 - at the bureau ring' : 'Closed - opens 12:00', c: '#7fc4ff' },
          { t: 'Start a chase', s: this.active ? 'Chase live' : `4 minutes - each shot ${PAY.job} dollars, all 3 pay ${PAY.gig} dollars`, act: () => { if (!this.active) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 18;
  }

  private shotCount(): number {
    let n = 0;
    for (const s of this.shots) if (s.done) n++;
    return n;
  }

  private buildHome() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    // Bureau sign board on two posts, camera on a tripod, rain gauge.
    add(HOME_X - 3, 1.6, HOME_Z, 0.25, 3.2, 0.25); add(HOME_X + 3, 1.6, HOME_Z, 0.25, 3.2, 0.25);
    add(HOME_X, 2.9, HOME_Z, 7, 1.1, 0.18);
    add(HOME_X, 1.6, HOME_Z - 1.2, 0.22, 3.2, 0.22);
    add(HOME_X - 0.9, 0.7, HOME_Z - 1.2, 0.18, 1.4, 0.18); add(HOME_X + 0.9, 0.7, HOME_Z - 1.2, 0.18, 1.4, 0.18);
    add(HOME_X, 1.9, HOME_Z - 1.2, 0.7, 0.45, 0.4); add(HOME_X, 1.9, HOME_Z - 1.55, 0.28, 0.28, 0.35);
    add(HOME_X + 3.6, 0.9, HOME_Z + 1, 0.3, 1.8, 0.3); add(HOME_X + 3.6, 0.15, HOME_Z + 1, 0.5, 0.3, 0.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x3a6a8a, roughness: 0.6, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    props.add(this.group, 'lamp', { x: HOME_X, z: HOME_Z + 1.5, color: 0xffd98a }); // the lamp that stays with the sign, on the kerb 12 m off street x=82
  }

  private buildStorm() {
    this.stormGeo = new THREE.SphereGeometry(1, 20, 12);
    this.stormMat = mats.uniqueBasic({ color: 0x2a4a66, transparent: true, opacity: 0.4, depthWrite: false, fog: false });
    this.stormMesh = new THREE.Mesh(this.stormGeo, this.stormMat);
    this.stormMesh.visible = false; // cloud only while a job is on
    this.stormMesh.castShadow = false;
    this.stormMesh.scale.set(17, 5, 17);
    this.stormMesh.position.set(this.cellX, 10, this.cellZ);
    this.stormMesh.userData.noBatch = true;
    this.group.add(this.stormMesh);
  }

  /** Face the next corner of the street round. */
  private aim() {
    const t = CORNERS[this.cornerIdx];
    const dx = t[0] - this.cellX, dz = t[1] - this.cellZ;
    const len = Math.hypot(dx, dz) || 1;
    this.dirX = dx / len; this.dirZ = dz / len;
  }

  /** Photo place i: the pavement at corner i + 1 of the round. A picture works only while the storm is at that corner. */
  private pointPos(i: number, out: { x: number; z: number }) { out.x = PLACES[i][0]; out.z = PLACES[i][1]; }
  private stormAt(i: number): boolean { const c = CORNERS[i + 1]; return Math.hypot(this.cellX - c[0], this.cellZ - c[1]) < NEAR_CORNER; }
  /** seconds until the storm is at corner i + 1 */
  private eta(i: number): number {
    if (this.stormAt(i)) return 0;
    let k = this.cornerIdx, m = Math.hypot(CORNERS[k][0] - this.cellX, CORNERS[k][1] - this.cellZ);
    while (k !== i + 1) { const n = (k + 1) % CORNERS.length; m += Math.hypot(CORNERS[n][0] - CORNERS[k][0], CORNERS[n][1] - CORNERS[k][1]); k = n; }
    return Math.max(0, m - NEAR_CORNER) / CELL_SPEED;
  }

  start(force = false) {
    if (this.disposed || this.active || this.game.dead) return;
    if (!force && !this.isOpen()) return;
    const w = (this.game as any).weather;
    if (w) {
      this.prevWeather = typeof w.name === 'string' ? w.name : null;
      try { if (typeof w.setWeather === 'function') w.setWeather('storm', true); } catch { /* local storm marker is the fallback */ }
    }
    this.active = true;
    this.shots = [{ done: false }, { done: false }, { done: false }];
    this.timeLeft = RUN_SECONDS;
    this.chaseT = 0;
    this.caught = false;
    // Cell starts at the first corner and follows the street round.
    this.cellX = CORNERS[0][0]; this.cellZ = CORNERS[0][1];
    this.cornerIdx = 1; this.aim();
    if (!this.game.player.vehicle) this.spawnPressCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'weather-chaser', text: 'Chase the storm cell - 3 shots in 4 minutes, stay out of the core' });
    this.game.hud.toast('STORM CHASE', `take the car or run - 3 photo points ride the cell - each ${PAY.job} dollars, all 3 pay ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() { this.endChase(false, '', true); }

  busy(): boolean { return this.active; }

  private spawnPressCar() {
    let kind: string | null = null;
    for (const k of CAR_KINDS) if (k in VEHICLE_SPECS) { kind = k; break; }
    if (!kind) return;
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(HOME_X - 8, 0.9, HOME_Z - 6), Math.PI / 2, 0xffd23f);
      v.input.handbrake = true;
      this.pressCar = v;
    } catch { this.pressCar = null; }
  }

  private takePhoto(i: number) {
    if (!this.active || this.shots[i].done) return;
    const p = this.game.player.position;
    const pt = { x: 0, z: 0 };
    this.pointPos(i, pt);
    const dPoint = Math.hypot(p.x - pt.x, p.z - pt.z);
    const dCell = Math.hypot(p.x - this.cellX, p.z - this.cellZ);
    if (dPoint > SHOT_R || dCell <= CORE_R || !this.stormAt(i)) return;
    this.shots[i].done = true;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'storm photo' });
    this.game.hud.toast(`PHOTO ${this.shotCount()}/${POINTS} BANKED`, `+${PAY.job} dollars - ${Math.round(dCell)} m from the core`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.shotCount() >= POINTS) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'storm chase complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'weather-chaser', text: `All 3 storm photos - +${PAY.gig} dollars bonus` });
      this.game.hud.toast('STORM SET!', `All 3 photos - +${PAY.gig} dollars bonus`);
      this.cleanupChase();
    }
  }

  private cleanupChase() {
    this.active = false;
    this.chases++;
    const car = this.pressCar; this.pressCar = null;
    if (car && !car.destroyed && this.game.player.vehicle !== car) {
      try { car.input.throttle = 0; car.input.steer = 0; car.input.handbrake = true; this.game.removeVehicle(car); } catch { /* gone */ }
    }
    if (this.prevWeather) {
      try {
        const w = (this.game as any).weather;
        if (w && typeof w.setWeather === 'function' && w.name === 'storm') w.setWeather(this.prevWeather, true);
      } catch { /* leave weather alone */ }
    }
    this.prevWeather = null;
    for (let i = 0; i < POINTS; i++) { this.pointRings[i].setVisible(false); this.pointOrbs[i].setVisible(false); }
    this.setHud('');
  }

  private endChase(ok: boolean, why: string, silent = false) {
    if (!this.active) return;
    this.cleanupChase();
    if (!silent && !ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'weather-chaser', text: why });
      this.game.hud.toast('CHASE OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camNearHome = Math.hypot(cam.x - HOME_X, cam.z - HOME_Z) < NEAR;
    this.group.visible = camNearHome || this.active;
    if (!this.group.visible) return;
    if (!this.active) {
      // At rest only the sign and lamp stay: no cloud, beam or rings.
      this.hideStorm();
      this.homeRing.setVisible(false);
      if (this.isOpen()) {
        this.blip.x = HOME_X; this.blip.z = HOME_Z; this.blip.color = '#ffd23f'; this.blip.size = 9;
        if (camNearHome) this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        if (!this.game.dead && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'weather-chaser-start', x: HOME_X, y: 1, z: HOME_Z, r: 6, priority: 4, vehicleOk: true,
            label: `Storm chase - 3 photos in 4 minutes, finish pays ${PAY.gig} dollars`,
            act: () => this.start(),
          });
          this.setHud(`STORM CHASE - 12:00-18:00 - hover on the storm edge, shoot all 3 for ${PAY.gig} dollars`);
        } else this.setHud('');
      } else {
        this.setHud('');
        if (camNearHome && (this.game.player.position.x - HOME_X) ** 2 + (this.game.player.position.z - HOME_Z) ** 2 < 36) {
          this.setHud('STORM CHASE opens 12:00-18:00');
        }
      }
      return;
    }
    // ---- live chase ----
    this.timeLeft -= d;
    this.chaseT += d;
    if (this.timeLeft <= 0) { this.endChase(false, 'The cell passed - out of time'); return; }
    // Cell follows the street round, corner to corner.
    const t = CORNERS[this.cornerIdx];
    const dx = t[0] - this.cellX, dz = t[1] - this.cellZ;
    const dist = Math.hypot(dx, dz), step = CELL_SPEED * d;
    if (dist <= step) {
      this.cellX = t[0]; this.cellZ = t[1];
      this.cornerIdx = (this.cornerIdx + 1) % CORNERS.length; this.aim();
    } else {
      this.cellX += this.dirX * step;
      this.cellZ += this.dirZ * step;
    }
    const p = this.game.player.position;
    const dCell = Math.hypot(p.x - this.cellX, p.z - this.cellZ);
    // Wind shove inside the core: push along the weather wind, else across the drift.
    const v = this.game.player.vehicle;
    if (dCell < CORE_R) {
      if (v && !v.destroyed) {
        let wx = -this.dirZ, wz = this.dirX;
        const w = (this.game as any).weather;
        if (w && w.wind && typeof w.wind.x === 'number') { wx = w.wind.x; wz = w.wind.z; }
        const len = Math.hypot(wx, wz) || 1;
        const mag = v.spec.mass * 26 * d;
        try { v.body.applyImpulse({ x: (wx / len) * mag, y: 0, z: (wz / len) * mag }, true); } catch { /* body gone */ }
      }
      if (!this.caught) {
        this.caught = true;
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('SWALLOWED BY THE CORE', 'Wind shove - 10 s lost. Hover on the edge!');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      }
    } else if (dCell > CORE_R + 4) this.caught = false;
    this.showStorm(1 + (dCell < CORE_R * 2 ? 0.25 : 0));
    this.homeRing.setVisible(true); // run only
    // Photo points, offers and the single nearest blip.
    let bestIdx = -1, bestD = Infinity;
    for (let i = 0; i < POINTS; i++) {
      const pt = { x: 0, z: 0 };
      this.pointPos(i, pt);
      const done = this.shots[i].done;
      this.pointRings[i].set(pt.x, 0.06, pt.z, done ? 2.5 : 2.5 + Math.sin(this.game.time * 5 + i) * 0.3);
      this.pointRings[i].setColor(done ? 0x3cdc5a : 0xffd23f);
      this.pointRings[i].setVisible(true);
      this.pointOrbs[i].set(pt.x, 4, pt.z, 0.45);
      this.pointOrbs[i].setColor(done ? 0x3cdc5a : 0xffd23f);
      this.pointOrbs[i].setVisible(true);
      if (done) continue;
      const dp = this.eta(i); // the corner the storm reaches next
      if (dp < bestD) { bestD = dp; bestIdx = i; }
      if (!this.game.dead && this.stormAt(i) && Math.hypot(p.x - pt.x, p.z - pt.z) <= SHOT_R && dCell > CORE_R) {
        (this.game as any).interact?.offer({
          id: 'weather-chaser-photo-' + i, x: pt.x, y: 1, z: pt.z, r: SHOT_R, priority: 4, vehicleOk: true,
          label: `Shoot storm photo ${i + 1}/3 - +${PAY.job} dollars (stay outside the core!)`,
          act: () => this.takePhoto(i),
        });
      }
    }
    if (bestIdx >= 0) {
      const pt = { x: 0, z: 0 };
      this.pointPos(bestIdx, pt);
      this.blip.x = pt.x; this.blip.z = pt.z; this.blip.color = '#ffd23f'; this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    if (this.pressCar && !this.game.player.vehicle && dCell > 60) this.setHud(`STORM CHASE ${this.shotCount()}/${POINTS} - take the car or run, the cell is ${Math.round(dCell)} m away`);
    else this.setHud(`STORM CHASE ${this.shotCount()}/${POINTS} - ${mins}:${String(secs).padStart(2, '0')} left - cell ${Math.round(dCell)} m away${dCell <= CORE_R ? ' - IN THE CORE!' : bestIdx < 0 ? '' : bestD <= 0 ? ' - AT THE CORNER: shoot from the ring!' : ` - be at the marked corner in ${Math.ceil(bestD)}s`}`);
  }

  private showStorm(pulse: number) {
    if (this.stormMesh) {
      this.stormMesh.visible = true;
      this.stormMesh.position.set(this.cellX, 10, this.cellZ);
      this.stormMesh.scale.set(17 * pulse, 5, 17 * pulse);
    }
    this.stormRing.set(this.cellX, 0.06, this.cellZ, 12 * pulse);
    this.stormRing.setVisible(true);
    this.stormBeam.set(this.cellX, 0, this.cellZ, 1);
    this.stormBeam.setVisible(true);
  }

  private hideStorm() {
    if (this.stormMesh) this.stormMesh.visible = false;
    this.stormRing.setVisible(false);
    this.stormBeam.setVisible(false);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      shots: this.shotCount(), timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      cell: { x: Math.round(this.cellX), z: Math.round(this.cellZ) },
      open: this.isOpen(), chases: this.chases, wins: this.wins, pressCar: !!this.pressCar,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.active) this.cleanupChase();
    for (const h of this.pointRings) h.remove();
    for (const h of this.pointOrbs) h.remove();
    try { this.homeRing.remove(); this.stormRing.remove(); this.stormBeam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.stormGeo) m.geometry.dispose(); });
    this.stormGeo?.dispose(); this.stormMat?.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).weatherChaserJob;
  }
}
