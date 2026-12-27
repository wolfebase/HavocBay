import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 205, CZ = -164;
const NEAR = 280;
const RUN_S = 180;
const SLOW_KMH = 8;
const BURST_KMH = 20;
const STOP_LIMIT_S = 5;
const OPEN_H = 11, CLOSE_H = 19;
// Road loop: east on z=-164, north on x=246, west on z=-82.
const CONES: { x: number; z: number }[] = [
  { x: 246, z: -164 },
  { x: 246, z: -130 },
  { x: 246, z: -96 },
  { x: 205, z: -82 },
  { x: 164, z: -82 },
];
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class SlowestCarWins implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private cones: InstBatch | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private pot = 0;
  private elapsed = 0;
  private timeLeft = RUN_S;
  private coneIdx = 0;
  private conesHit = 0;
  private acc = 0;
  private stopT = 0;
  private stopPenalised = false;
  private crawlCar: Vehicle | null = null;
  private localCar: THREE.Group | null = null;
  private displayCars: Vehicle[] = [];
  private lightsMat: THREE.MeshBasicMaterial | null = null;
  private lightAcc = 0;
  private lastLightHex = -1;
  private prevFoot = new THREE.Vector3();
  private footSpeed = 0;
  private wins = 0;
  private bestPot = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#37e0c8', size: 9 };

  constructor(private game: Game) {
    (game as any).slowestCarWins = this;
    this.group.name = 'slowest-car-wins';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.buildDisplayCars();
    this.cones = inst.batch(prop('coneUnit'), CONES.length, { owner: this.group, color: 0xff5a1f });
    this.refreshCones();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0x37e0c8, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8af5e6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endCrawl(false, 'WIPED OUT', 'The crawl ends in the wreck'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'slowestcar', name: 'SLOWEST CAR', glyph: 'S', bg: '#0f7d6e',
      rows: () => [
        { t: 'Slowest Car Wins', s: this.active ? `Crawl live - ${this.conesHit}/5 cones, pot ${Math.round(this.pot)} dollars, ${Math.ceil(this.timeLeft)}s left` : this.open() ? `11:00-19:00 - crawl 5 cones under 8 km/h, bank at the start` : 'Closed - opens 11:00', c: '#8af5e6' },
        { t: this.active ? 'Bank the pot' : 'Start a crawl', s: this.active ? `${this.bankPayout()} dollars if you bank now` : `${PAY.gig} dollars gig for a clean crawl`, act: () => { if (this.active) this.bank(); else this.start(); } },
      ],
    });
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-slowest-car') ?? '{}'); this.wins = Number(s.wins) || 0; this.bestPot = Number(s.bestPot) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-slowest-car', JSON.stringify({ wins: this.wins, bestPot: this.bestPot })); } catch { /* private mode */ }
  }

  private tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const c = new THREE.Color(color);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }
  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: number, rx = 0) => {
      const g = this.tint(new THREE.BoxGeometry(w, h, d), color);
      if (rx) g.rotateX(rx);
      g.translate(x, y, z);
      parts.push(g);
    };
    // Checkered start line + painted grid boxes behind it (two lanes, creeping start).
    for (let i = 0; i < 20; i++) box(0.9, 0.05, 0.9, CX, 0.04, CZ - 8.55 + i * 0.9, i % 2 ? 0x111111 : 0xf2f2f2);
    for (const gx of [CX - 4.2, CX - 9.6]) for (const gz of [CZ - 3.2, CZ + 3.2]) {
      box(3.2, 0.05, 0.16, gx, 0.035, gz - 2.1, 0xf2f2f2);
      box(3.2, 0.05, 0.16, gx, 0.035, gz + 2.1, 0xf2f2f2);
      box(0.16, 0.05, 4.2, gx - 1.6, 0.035, gz, 0xf2f2f2);
      box(0.16, 0.05, 4.2, gx + 1.6, 0.035, gz, 0xf2f2f2);
      box(0.7, 0.05, 0.7, gx - 1.1, 0.04, gz - 1.4, 0x37e0c8);
      box(0.7, 0.05, 0.7, gx + 1.1, 0.04, gz + 1.4, 0x37e0c8);
    }
    for (let i = 0; i < 4; i++) box(2.4, 0.05, 0.14, CX - 7 + i * 3.4, 0.035, CZ, 0xf2f2f2);
    // Race-day dressing (PropKit): gantrywide spans the road on posts at +-10.6 m
    // (outside the 18 m road); rotY -90 turns its lettering to face the west grid.
    props.add(this.group, 'gantrywide', { x: CX, z: CZ, rotY: -Math.PI / 2, text: 'SLOWEST CAR WINS\nCREEP UNDER 8 KM/H', color: 0x37e0c8 });
    for (const x of [CX - 15, CX - 7, CX + 7, CX + 15]) for (const s of [-1, 1]) {
      props.add(this.group, 'tyres', { x, z: CZ + s * 11.6, rotY: (x + CZ) % 3 === 0 ? -0.14 : 0.18, color: 0x37e0c8 });
    }
    for (const x of [CX - 19, CX + 19]) for (const s of [-1, 1]) {
      props.add(this.group, 'barrier', { x, z: CZ + s * 11.2, rotY: s > 0 ? -0.05 : 0.05, color: 0x37e0c8 });
    }
    // Pit side (+z): cone lines, race-control desk on the far kerb.
    props.add(this.group, 'cones', { x: CX - 9, z: CZ + 12.8, color: 0x37e0c8 });
    props.add(this.group, 'cones', { x: CX, z: CZ + 12.8, rotY: 0.04, color: 0x37e0c8 });
    props.add(this.group, 'desk', { x: CX + 11, z: CZ - 12.3, text: 'RACE\nCONTROL', color: 0x37e0c8 });
    // Floodlight masts off the road, heads aimed back at the start.
    props.add(this.group, 'floodlight', { x: CX - 17, z: CZ - 12, rotY: Math.PI, color: 0x37e0c8 });
    props.add(this.group, 'floodlight', { x: CX - 17, z: CZ + 12, color: 0x37e0c8 });
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    this.buildStartLights();
  }
  private buildStartLights(): void {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const s = new THREE.SphereGeometry(0.34, 14, 10);
      s.translate(CX + 0.5, 5.35, CZ - 8 + i * 4);
      parts.push(s);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.lightsMat = mats.uniqueBasic({ color: 0xff2a22 });
    const mesh = new THREE.Mesh(geo, this.lightsMat);
    mesh.castShadow = false;
    mesh.userData.noBatch = true;
    this.group.add(mesh);
  }
  private buildDisplayCars(): void {
    const spots: Array<[string, number, number, number, number]> = [
      ['sedan', CX - 12, CZ - 11.8, Math.PI / 2, 0x37e0c8],
      ['hatchback-sports', CX, CZ - 11.8, Math.PI / 2, 0xffb02f],
    ];
    for (const [kind, x, z, yaw, color] of spots) {
      if (!(kind in VEHICLE_SPECS)) continue;
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, color);
        v.input.handbrake = true;
        this.displayCars.push(v);
      } catch { /* display cars are decoration */ }
    }
  }

  private refreshCones() {
    if (!this.cones) return;
    for (let i = 0; i < CONES.length; i++) {
      _m.compose(_p.set(CONES[i].x, 0, CONES[i].z), _q.identity(), _s.set(0.4, 0.8, 0.4));
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(i < this.coneIdx ? 0x3cdc5a : i === this.coneIdx && this.active ? 0xffd23f : 0xff5a1f));
    }
    if (this.cones.visible !== true) this.cones.visible = true;
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('SLOWEST CAR CLOSED', 'Crawls run 11:00-19:00'); return; }
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 400 && !this.game.player.vehicle) {
      this.game.hud.toast('GET TO THE START', 'The teal ring at 205, -164');
      return;
    }
    if (!this.game.player.vehicle) {
      const spawn = (this.game as any).spawnVehicle;
      if (typeof spawn === 'function') {
        try {
          this.crawlCar = spawn.call(this.game, 'sedan', new THREE.Vector3(CX, 0.9, CZ), Math.PI / 2, 0x37e0c8);
          if (this.crawlCar && Array.isArray(this.game.vehicles) && !this.game.vehicles.includes(this.crawlCar)) this.crawlCar = null;
        } catch { this.crawlCar = null; }
      }
      if (!this.crawlCar) this.buildLocalCar();
    }
    this.active = true;
    this.pot = 0; this.elapsed = 0; this.timeLeft = RUN_S;
    this.coneIdx = 0; this.conesHit = 0; this.acc = 0; this.stopT = 0; this.stopPenalised = false;
    this.prevFoot.copy(p);
    this.refreshCones();
    this.game.bus.emit('mission', { kind: 'start', id: 'slowest-car-wins', text: 'Crawl 5 cones under 8 km/h, then bank at the start' });
    this.game.hud.toast('SLOWEST CAR WINS', this.crawlCar ? 'Get in the teal car - creep under 8 km/h' : 'Creep under 8 km/h - do not burst over 20');
  }

  private buildLocalCar() {
    if (this.localCar) return;
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.8, 0.6, 4.2).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cabinGeo = new THREE.BoxGeometry(1.6, 0.55, 2.0).toNonIndexed(); cabinGeo.translate(0, 1.1, -0.3); parts.push(cabinGeo);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const car = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x37e0c8, roughness: 0.4, metalness: 0.4 }));
    mesh.castShadow = false;
    car.add(mesh);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.45, 1.9), mats.std({ color: 0x14181d, roughness: 0.2, metalness: 0.6 }));
    cabin.position.set(0, 1.15, -0.3); cabin.castShadow = false;
    car.add(cabin);
    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.3, 12).rotateZ(Math.PI / 2);
    for (const [wx, wz] of [[-0.85, 1.45], [0.85, 1.45], [-0.85, -1.45], [0.85, -1.45]] as const) {
      const w = new THREE.Mesh(wheelGeo, mats.std({ color: 0x101010, roughness: 0.9 }));
      w.position.set(wx, 0.36, wz); w.castShadow = false;
      car.add(w);
    }
    car.position.set(CX, 0, CZ);
    car.userData.noBatch = true;
    this.group.add(car);
    this.localCar = car;
  }

  stop() { if (this.active) this.endCrawl(false, 'CRAWL CANCELLED', 'Pot lost - creep again soon'); }
  busy() { return this.active; }

  private driveCar(): Vehicle | null { return this.game.player.vehicle ?? this.crawlCar; }

  private speedKmh(): number {
    const v = this.driveCar();
    if (v && !v.destroyed) return v.speedKmh;
    if (this.localCar) {
      const p = this.game.player.position;
      this.footSpeed = this.footSpeed * 0.7 + (p.distanceTo(this.prevFoot) / Math.max(0.001, 1)) * 3.6 * 0.3;
      this.prevFoot.copy(p);
      return Math.min(this.footSpeed, 6);
    }
    return 0;
  }

  private bankPayout(): number {
    if (!this.active) return 0;
    const frac = Math.min(1, this.elapsed / RUN_S);
    const gig = this.conesHit >= CONES.length ? PAY.gig * (0.35 + 0.65 * frac) : PAY.gig * 0.35 * frac;
    return Math.round(this.pot + gig);
  }

  private bank() {
    if (!this.active) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 100 && !this.driveCar()) { this.game.hud.toast('BANK AT THE START', 'Return to the teal ring'); return; }
    const payout = this.bankPayout();
    if (payout < 1) { this.game.hud.toast('NOTHING TO BANK', 'Creep a little first'); return; }
    this.active = false;
    this.wins++;
    if (this.pot > this.bestPot) this.bestPot = Math.round(this.pot);
    this.save();
    this.game.bus.emit('cash', { amount: payout, reason: 'slowest car bank' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'slowest-car-wins', text: `${this.conesHit}/5 cones banked - +${payout} dollars` });
    this.game.hud.toast('POT BANKED', `+${payout} dollars - ${this.conesHit}/5 cones in ${Math.round(this.elapsed)}s`);
    this.refreshCones();
  }

  private endCrawl(ok: boolean, big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'slowest-car-wins', text: small });
      this.game.hud.toast(big, small);
    }
    if (this.pot > this.bestPot) { this.bestPot = Math.round(this.pot); this.save(); }
    this.pot = 0;
    this.refreshCones();
  }

  private stepSecond() {
    this.elapsed += 1;
    this.timeLeft -= 1;
    if (this.timeLeft <= 0) { this.endCrawl(false, 'TIME UP', 'The 3 minutes ran out - pot lost'); return; }
    const kmh = this.speedKmh();
    if (kmh > BURST_KMH) {
      this.game.wanted.addHeat(25);
      this.endCrawl(false, 'BURST!', `Over ${BURST_KMH} km/h - pot lost`);
      return;
    }
    if (kmh < SLOW_KMH) {
      this.pot += 8 + Math.floor(this.elapsed / 30) * 4;
      if (kmh < 0.5) {
        this.stopT += 1;
        if (this.stopT > STOP_LIMIT_S && !this.stopPenalised) {
          this.stopPenalised = true;
          this.timeLeft -= 10;
          this.game.hud.toast('STOPPED TOO LONG', '-10 seconds off the clock');
          if (this.timeLeft <= 0) { this.endCrawl(false, 'TIME UP', 'The stop penalty ran out the clock'); return; }
        }
      } else { this.stopT = 0; this.stopPenalised = false; }
    } else { this.stopT = 0; this.stopPenalised = false; }
  }

  private checkCone() {
    if (!this.active || this.coneIdx >= CONES.length) return;
    const v = this.driveCar();
    if (v && v.destroyed) return;
    if (v && v.speedKmh >= SLOW_KMH) return;
    const p = v ? v.position : this.game.player.position;
    const target = CONES[this.coneIdx];
    if ((p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 16) {
      this.conesHit++;
      this.coneIdx++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'slowest car cone' });
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'slowest-car-wins', text: `Cone ${this.conesHit}/5` });
      this.game.hud.toast(`CONE ${this.conesHit}/5`, `+${PAY.petty} dollars - keep it under 8 km/h`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: p });
      this.refreshCones();
      if (this.coneIdx >= CONES.length) this.game.hud.toast('ALL CONES!', 'Bank at the start before the clock or a burst ends it');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (near && this.lightsMat) {
      this.lightAcc += dt;
      if (this.lightAcc > 0.4) {
        this.lightAcc = 0;
        const hex = this.active ? (Math.floor(this.game.time * 2) % 2 ? 0x37e0c8 : 0x1d6b5a)
          : this.open() ? (Math.floor(this.game.time * 2) % 2 ? 0x37e0c8 : 0x1d6b5a) : 0xff2a22;
        if (hex !== this.lastLightHex) { this.lastLightHex = hex; this.lightsMat.color.setHex(hex); }
      }
    }
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const atStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    if (this.active) {
      this.acc += dt;
      if (this.acc >= 1) { this.acc = 0; this.stepSecond(); }
      this.checkCone();
      const kmh = this.driveCar()?.speedKmh ?? 0;
      this.setHud(`SLOWEST CAR - pot ${Math.round(this.pot)} dollars - cones ${this.conesHit}/5${this.conesHit > 0 ? ', bank at the start ring' : ''} - ${Math.ceil(this.timeLeft)}s left - ${Math.round(kmh)} km/h (under 8 earns, over 20 busts)`);
      if (atStart && this.open() && this.conesHit > 0) {
        (this.game as any).interact?.offer({
          id: 'slowest-car-bank', x: CX, y: 1, z: CZ, r: 6, priority: 5, vehicleOk: true,
          label: `Bank the pot - ${this.bankPayout()} dollars`,
          act: () => this.bank(),
        });
      }
      if (this.coneIdx < CONES.length) { this.blip.x = CONES[this.coneIdx].x; this.blip.z = CONES[this.coneIdx].z; this.game.frameBlips.push(this.blip); }
      else { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); } // all cones done: the bank is at the start ring
    } else {
      this.setHud(atStart && this.open() ? `SLOWEST CAR WINS - 5 cones under 8 km/h, bank for up to ${PAY.gig} dollars - wins ${this.wins}` : '');
      if (atStart && this.open() && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'slowest-car-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, vehicleOk: true,
          label: `Start a crawl - 5 cones, ${PAY.gig} dollars gig`,
          act: () => this.start(),
        });
      }
      if (atStart) { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, open: this.open(), pot: Math.round(this.pot), cones: this.conesHit, timeLeft: Math.ceil(this.timeLeft), wins: this.wins, bestPot: this.bestPot };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const v of this.displayCars) if (!v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* already gone */ }
    }
    this.displayCars.length = 0;
    this.lightsMat?.dispose();
    this.lightsMat = null;
    if (this.crawlCar && !this.crawlCar.destroyed && this.game.player.vehicle !== this.crawlCar) {
      try { this.game.removeVehicle(this.crawlCar); } catch { /* already gone */ }
    }
    this.crawlCar = null;
    this.cones?.dispose();
    this.cones = null;
    this.ring?.remove();
    this.ring = null;
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).slowestCarWins;
  }
}
