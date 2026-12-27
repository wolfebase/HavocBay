/**
 * S843 - Bookmobile Librarian Pro: the library comes to you.
 * At the bookmobile stop (193, 100) hours 09:00-17:00, a vehicleOk offer
 * starts a 4-minute route in your own car (or a rented van if on foot):
 * 5 blipped stops in order, hold to work 1 s to open the bookmobile at each
 * for PAY.petty. A noisy crowd (35% per stop, at least one) talks over the
 * quiet hour - hold to work 1 s to shush them or lose the stop. A keen
 * reader (20%) pays double. Finishing all 5 pays PAY.job.
 * Consults game.feature('Bookmobiles') and game.feature('LibraryQuietShift')
 * with ?. - their stop / desk data is not exported, so only their live
 * state is read. One vehicle, one blip, at most 3 peds.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 193, CZ = 100;
const NEAR = 340;
const STOPS_N = 5;
const SHIFT_SECONDS = 240;
const SHUSH_SECONDS = 12;
const ARRIVE_R = 9;
const VAN_KINDS = ['van', 'delivery', 'sedan'];

interface StopDef { name: string; x: number; z: number; noisy: boolean; keen: boolean; }
interface StopState extends StopDef { stage: 'drive' | 'shush' | 'open'; left: number; paid: boolean; }

const ROUTE: Omit<StopDef, 'noisy' | 'keen'>[] = [
  { name: 'NEON STRIP', x: 205, z: 82 },
  { name: 'EAST MARKET', x: 287, z: 12 }, // the kerb, not the hall in the middle of the block
  { name: 'CROWN HEIGHTS', x: 205, z: -12 },
  { name: 'PALM FLATS', x: 123, z: 12 },
  { name: 'SUNSET GATE', x: 205, z: 152 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class BookmobileLibrarianPro implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private crowdRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2f8f85', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private van: Vehicle | null = null;
  private ownedVan = false;
  private stops: StopState[] = [];
  private index = 0;
  private timeLeft = 0;
  private earned = 0;
  private opened = 0;
  private shushed = 0;
  private shifts = 0;
  private fleetLive = false;
  private quietOpen = false;
  private peds: CharacterModel[] = [];
  private parkedVan: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).bookmobileLibrarianPro = this;
    this.group.name = 'bookmobile-librarian-pro';
    game.gfx.scene.add(this.group);
    this.buildStop();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0x2f8f85, owner: this.group, visible: false });
    this.crowdRing = inst.add('ringThin', { x: CX, y: 0.06, z: CZ, scale: 1.3, color: 0xff5a3a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9df4e8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRoute(false, 'You went down mid-route'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bookmobile-pro', name: 'BOOKMOBILE PRO', glyph: 'B', bg: '#0e6b72',
        rows: () => [
          { t: 'Bookmobile Librarian Pro', s: this.active ? `Stop ${this.index + 1}/${STOPS_N} - ${Math.ceil(this.timeLeft)}s left` : '09:00-17:00, 5 stops, shush the loud ones', c: '#2f8f85' },
          { t: 'Start the route', s: this.active ? 'Route live' : `Open 5 stops, finish pays ${PAY.job} dollars`, act: () => this.startRoute() },
        ],
      });
    } catch { /* phone optional */ }
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook(i % 2 ? 'casual' : 'beach', i % 2 === 1, () => 0.17 + i * 0.21)); } catch { /* default look */ }
      m.object.visible = false;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }

  private buildStop() {
    // Reading room without walls: an arch of books 2.8 m high (two curved
    // walnut shelves meeting at the top, 120 book backs), oxblood armchair,
    // round rug, standing lamp, cat asleep on returned books. Sign half size.
    const parts: THREE.BufferGeometry[] = [];
    const WALNUT = 0x6b4a33, OXBLOOD = 0x7d2e2a, CREAM = 0xefe4cc, BRASS = 0xb8924e;
    const cols = [0x9a4038, 0xb06a2e, 0xd9a92e, 0x3a7a52, 0x3a6a9a, 0x8a5a7a, 0xefe4cc, 0x5a7a4a];
    // curved shelves: arc segments, radius 2.2, centre y 0.6 -> top 2.8 m
    const SEG = 14;
    for (let i = 0; i < SEG; i++) {
      const a0 = (i / SEG) * Math.PI, a1 = ((i + 1) / SEG) * Math.PI, am = (a0 + a1) / 2;
      const sx = CX + Math.cos(am) * 2.2, sy = 0.6 + Math.sin(am) * 2.2;
      part(parts, new THREE.BoxGeometry(0.55, 0.07, 0.4), WALNUT, sx, sy, CZ, -am + Math.PI / 2);
      // 120 book backs along both faces of the arc
      for (let side = -1; side <= 1; side += 2) for (let k = 0; k < 4; k++) {
        const idx = i * 8 + (side > 0 ? 4 : 0) + k; // 14*8=112 + 8 more below
        const aa = a0 + ((k + 0.5) / 4) * (a1 - a0);
        const r = 2.2 + side * 0.24;
        part(parts, new THREE.BoxGeometry(0.09, 0.34 + ((idx * 7) % 5) * 0.03, 0.3), cols[idx % cols.length], CX + Math.cos(aa) * r, 0.6 + Math.sin(aa) * r + 0.2, CZ, -aa + Math.PI / 2);
      }
    }
    for (let i = 0; i < 8; i++) part(parts, new THREE.BoxGeometry(0.09, 0.36, 0.3), cols[(112 + i) % cols.length], CX - 2.2 + i * 0.06, 0.8, CZ, 0); // base row -> 120 backs
    // worn oxblood armchair + round rug + standing lamp
    part(parts, new THREE.CylinderGeometry(1.1, 1.1, 0.04, 20), 0xd8cfb8, CX, 0.02, CZ + 0.4);
    part(parts, new THREE.BoxGeometry(0.85, 0.45, 0.8), OXBLOOD, CX, 0.28, CZ + 0.3);
    part(parts, new THREE.BoxGeometry(0.85, 0.85, 0.18), OXBLOOD, CX, 0.7, CZ + 0.62);
    for (const dx of [-0.38, 0.38]) part(parts, new THREE.BoxGeometry(0.14, 0.55, 0.8), 0x5a241f, CX + dx, 0.35, CZ + 0.3);
    part(parts, new THREE.BoxGeometry(0.7, 0.1, 0.6), 0x8d4f3f, CX, 0.55, CZ + 0.25);
    part(parts, new THREE.CylinderGeometry(0.04, 0.05, 1.7, 8), BRASS, CX + 1.4, 0.85, CZ - 0.4);
    part(parts, new THREE.CylinderGeometry(0.3, 0.38, 0.35, 12), CREAM, CX + 1.4, 1.78, CZ - 0.4);
    // pile of returned books + cat asleep on top
    for (let i = 0; i < 5; i++) part(parts, new THREE.BoxGeometry(0.4, 0.07, 0.3), cols[i % cols.length], CX - 1.5, 0.04 + i * 0.075, CZ + 1.1, i * 0.2);
    part(parts, new THREE.SphereGeometry(0.2, 10, 8), 0x4a3a2e, CX - 1.5, 0.52, CZ + 1.1);
    part(parts, new THREE.SphereGeometry(0.11, 8, 6), 0x4a3a2e, CX - 1.62, 0.62, CZ + 1.05);
    part(parts, new THREE.ConeGeometry(0.035, 0.09, 6), 0x4a3a2e, CX - 1.68, 0.7, CZ + 1.0);
    part(parts, new THREE.ConeGeometry(0.035, 0.09, 6), 0x4a3a2e, CX - 1.56, 0.7, CZ + 1.1);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.name = 'bookmobile-pro-stop'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // warm lamp glow (one basic mesh, cream shade already in the merged mesh)
    const glow = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), mats.basic({ color: 0xffd9a0 }));
    glow.position.set(CX + 1.4, 1.72, CZ - 0.4); glow.castShadow = false; glow.name = 'bookmobile-lamp-glow';
    this.group.add(glow);
    props.add(this.group, 'sign', { x: CX, z: CZ - 5.2, scale: 0.8, text: 'BOOK\nMOBILE', color: 0x2f5a3e });
    try {
      this.parkedVan = this.game.spawnVehicle('van', new THREE.Vector3(CX + 5, 0.9, CZ + 3), Math.PI / 2, 0x2f5a3e);
      this.parkedVan.input.handbrake = true;
    } catch { this.parkedVan = null; }
  }

  private buildStops(): StopState[] {
    try { this.fleetLive = this.game.feature<{ debug?: () => { active?: boolean } }>('Bookmobiles')?.debug?.().active === true; } catch { this.fleetLive = false; }
    try { this.quietOpen = this.game.feature<{ debug?: () => { open?: boolean } }>('LibraryQuietShift')?.debug?.().open === true; } catch { this.quietOpen = false; }
    const out = ROUTE.map((r) => ({ ...r, noisy: Math.random() < 0.35, keen: Math.random() < 0.2, stage: 'drive' as const, left: 0, paid: false }));
    if (!out.some((s) => s.noisy)) out[2].noisy = true;
    return out;
  }

  private startRoute() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('BOOKMOBILE PRO', 'The route runs 09:00-17:00'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 9) { this.game.hud.toast('BOOKMOBILE STOP', 'Go to the (193, 100) bookmobile stop first'); return; }
    let v = this.game.player.vehicle;
    this.ownedVan = false;
    if (!v) {
      const kind = VAN_KINDS.find((k) => k in VEHICLE_SPECS) ?? 'sedan';
      try { v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 6, 0.9, CZ + 4), Math.PI / 2, 0x1f7a8c); } catch { v = null; }
      if (!v) return;
      v.input.handbrake = true;
      this.ownedVan = true;
      try { this.game.player.enter(v); } catch { /* already seated */ }
    }
    this.van = v; this.timeLeft = SHIFT_SECONDS; this.earned = 0; this.index = 0;
    this.stops = this.buildStops();
    this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'bookmobile-librarian-pro', text: 'Open 5 bookmobile stops - shush the noisy crowds' });
    this.game.hud.toast('BOOKMOBILE PRO', `5 stops in 4 minutes - ${this.fleetLive ? 'fleet is out' : 'solo van'}${this.quietOpen ? ' - quiet hour in force' : ''} - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private current(): StopState | null { return this.stops[this.index] ?? null; }

  private placePed(i: number, x: number, z: number, yaw: number) {
    const m = this.peds[i]; if (!m) return;
    m.object.position.set(x, 0, z); m.object.rotation.y = yaw; m.object.visible = true;
  }
  private hidePeds() { for (const m of this.peds) m.object.visible = false; }

  private showCurrent() {
    const s = this.current();
    if (!s) { this.ring.setVisible(false); this.crowdRing.setVisible(false); this.hidePeds(); return; }
    this.blip.x = s.x; this.blip.z = s.z;
    this.blip.color = s.stage === 'shush' ? '#ff5a3a' : s.keen ? '#c26a9e' : '#2f8f85';
    this.blip.size = 10;
    this.ring.set(s.x, 0.06, s.z, 2.6);
    this.ring.setColor(s.stage === 'drive' ? 0x2f8f85 : s.keen ? 0xc26a9e : 0x3a9ab8);
    this.ring.setVisible(true);
    this.crowdRing.set(s.x, 0.06, s.z, 1.3);
    this.crowdRing.setColor(0xff4a3a);
    this.crowdRing.setVisible(s.stage === 'shush');
    if (s.stage === 'drive') this.hidePeds();
    else if (s.stage === 'shush') {
      this.placePed(0, s.x + 1.6, s.z + 1.2, Math.PI * 0.75);
      this.placePed(1, s.x - 1.8, s.z + 1.4, Math.PI * 0.25);
      this.placePed(2, s.x + 0.2, s.z - 1.9, 0);
    } else {
      this.placePed(0, s.x + 1.6, s.z + 1.2, Math.PI * 0.75);
      this.placePed(1, s.x - 1.8, s.z + 1.4, Math.PI * 0.25);
      this.peds[2].object.visible = false;
    }
  }

  private arrive(s: StopState) {
    s.stage = s.noisy ? 'shush' : 'open';
    if (s.stage === 'shush') s.left = SHUSH_SECONDS;
    this.game.hud.toast(`STOP ${this.index + 1}/${STOPS_N} - ${s.name}`,
      s.stage === 'shush' ? `Noisy crowd! Hold to work to shush them - ${SHUSH_SECONDS}s or the stop is lost`
      : s.keen ? 'A keen reader is waiting - hold to open for double pay' : 'Hold to work to open the bookmobile');
    try { (this.game as any).audio?.play(s.stage === 'shush' ? '/assets/audio/kenney-interface-sounds/error_001.ogg' : '/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private shush() {
    const s = this.current(); if (!s || s.stage !== 'shush') return;
    this.shushed++;
    s.stage = 'open';
    this.game.hud.toast('SHH...', 'Crowd quieted. Now open the bookmobile.');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.45 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private openStop() {
    const s = this.current(); if (!s || s.stage !== 'open' || s.paid) return;
    s.paid = true;
    const pay = s.keen ? PAY.petty * 2 : PAY.petty;
    this.earned += pay; this.opened++;
    this.game.bus.emit('cash', { amount: pay, reason: `bookmobile pro stop ${this.index + 1}` });
    this.game.hud.toast(`STOP ${this.index + 1}/${STOPS_N} OPEN`, `${s.keen ? 'Keen reader - double pay! ' : ''}+${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.advance();
  }

  private shushExpired() {
    const s = this.current(); if (!s) return;
    this.game.hud.toast('TOO LOUD!', `${s.name} walks away - the stop pays nothing`);
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index >= this.stops.length) { this.finishRoute(); return; }
    this.showCurrent();
  }

  private finishRoute() {
    this.shifts++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'bookmobile librarian pro route complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'bookmobile-librarian-pro', text: `5 stops opened - +${PAY.job} dollars` });
    this.game.hud.toast('ROUTE COMPLETE!', `All 5 stops opened - +${PAY.job} dollars on top of stop pay`);
    this.endRoute(true);
  }

  private dropVan() {
    if (!this.van || !this.ownedVan) { this.van = null; return; }
    if (this.game.player.vehicle === this.van) { try { this.game.player.exit(); } catch { /* already out */ } }
    if (!this.van.destroyed) { try { this.game.removeVehicle(this.van); } catch { /* already gone */ } }
    this.van = null; this.ownedVan = false;
  }

  private endRoute(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false); this.crowdRing.setVisible(false);
    this.hidePeds();
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bookmobile-librarian-pro', text: why });
      this.game.hud.toast('ROUTE OVER', why);
    }
    this.dropVan();
    this.stops = []; this.index = 0;
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }

    if (!this.active) {
      if (camNear) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#2f8f85' : '#5a6a72'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(this.open() ? 0x2f8f85 : 0x5a6a72);
        this.ring.setVisible(true);
      } else this.ring.setVisible(false);
      const p = this.game.player.position;
      if (camNear && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 9) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'bookmobile-pro-start', x: CX, y: 1, z: CZ, r: 9, priority: 4, vehicleOk: true,
            label: `Start the bookmobile route - 5 stops, finish pays ${PAY.job} dollars`,
            act: () => this.startRoute(),
          });
        }
        this.setHud(this.open() ? `BOOKMOBILE PRO - 5 stops, each ${PAY.petty} dollars, keen readers double, finish ${PAY.job} dollars - opened ${this.opened}` : 'BOOKMOBILE PRO - 09:00-17:00 - the library comes to you at opening time');
      } else this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRoute(false, 'Out of time - the route was not finished'); return; }
    if (!this.van || this.van.destroyed || this.game.player.vehicle !== this.van) {
      this.endRoute(false, this.van?.destroyed ? 'The bookmobile broke down' : 'You left the vehicle - route abandoned');
      return;
    }
    const s = this.current();
    if (!s) return;
    const pos = this.van.position;
    const dist = Math.hypot(pos.x - s.x, pos.z - s.z);
    this.game.frameBlips.push(this.blip);
    if (s.stage === 'drive') {
      this.ring.set(s.x, 0.06, s.z, 2.6 + Math.sin(this.game.time * 5) * 0.25);
      this.ring.setColor(0x2f8f85); this.ring.setVisible(true);
      this.crowdRing.setVisible(false);
      if (dist < ARRIVE_R && Math.abs(this.van.speed) < 5) this.arrive(s);
    } else {
      this.ring.set(s.x, 0.06, s.z, 2.6); this.ring.setColor(s.keen ? 0xc26a9e : 0x3a9ab8); this.ring.setVisible(true);
      this.crowdRing.set(s.x, 0.06, s.z, 1.3 + Math.sin(this.game.time * 6) * 0.15); this.crowdRing.setVisible(s.stage === 'shush');
      for (const m of this.peds) if (m.object.visible && Math.hypot(cam.x - m.object.position.x, cam.z - m.object.position.z) < 120) { try { m.update(dt); } catch { /* not ready */ } }
      if (s.stage === 'shush') {
        s.left -= dt;
        if (s.left <= 0) { this.shushExpired(); return; }
        if (!this.game.dead) (this.game as any).interact?.offer({
          id: 'bookmobile-pro-shush', x: pos.x, y: 1.2, z: pos.z, r: 10, priority: 8, hold: 1, vehicleOk: true,
          label: `Shush the noisy crowd - stop ${this.index + 1}/${STOPS_N} - hold to work - ${Math.ceil(s.left)}s or the stop is lost`,
          act: () => this.shush(),
        });
      } else if (!this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'bookmobile-pro-open', x: pos.x, y: 1.2, z: pos.z, r: 10, priority: 6, hold: 1, vehicleOk: true,
          label: `Open the bookmobile - ${s.name} ${this.index + 1}/${STOPS_N} - hold to work - +${s.keen ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => this.openStop(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(s.stage === 'drive'
      ? `STOP ${this.index + 1}/${STOPS_N} - ${s.name} - ${Math.round(dist)}m - ${mins}:${String(secs).padStart(2, '0')} left - earned ${this.earned} dollars`
      : s.stage === 'shush' ? `STOP ${this.index + 1}/${STOPS_N} - SHUSH THE CROWD - ${Math.ceil(Math.max(0, s.left))}s left - ${mins}:${String(secs).padStart(2, '0')}`
      : `STOP ${this.index + 1}/${STOPS_N} - OPEN THE BOOKMOBILE${s.keen ? ' - KEEN READER, DOUBLE PAY' : ''} - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, stop: this.index + 1, stops: this.stops.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), earned: this.earned,
      opened: this.opened, shushed: this.shushed, shifts: this.shifts,
      hasVan: !!this.van, fleetLive: this.fleetLive, quietOpen: this.quietOpen, open: this.open(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.crowdRing.remove(); } catch { /* already gone */ }
    if (this.parkedVan && !this.parkedVan.destroyed) {
      if (this.game.player.vehicle === this.parkedVan) { try { this.game.player.exit(); } catch { /* already out */ } }
      try { this.game.removeVehicle(this.parkedVan); } catch { /* already gone */ }
    }
    this.parkedVan = null;
    this.dropVan();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).bookmobileLibrarianPro;
  }
}
