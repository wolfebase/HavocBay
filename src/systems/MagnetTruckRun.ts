/**
 * S970 - Magnet Truck Scrap Run: everything sticks, traffic fights back.
 * Magnet flatbed on the pavement at (-151, 287), hours 09:00-18:00. A vehicleOk offer fits
 * the magnet for a 4-minute run: 4 wreck cars blipped in order, hold 1.5 s
 * at each to hook it, then haul it (pinned behind the truck) to the blipped
 * yard at (-140, 263) for PAY.petty each; finishing pays PAY.big. Hauling
 * over 20 m/s drops the car and costs 10 s. A traffic ped waves you off once
 * per haul - within 4 m costs 10 s. Hauling while wanted pays +25%.
 * At most 4 wrecks, one ped, one blip; skip outside hours / camera > 400 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const TZ = 287;                        // magnet truck row (used for the yard run)
const PARK_X = -151, PARK_Z = TZ;      // waiting flatbed on the pavement east of the x=-164 street, parallel to it
const YX = -140, YZ = 263;             // scrap yard, 24 m off the x=-164 street and 17 m south of the z=246 street
const ROUND_T = 240, HOOK_HOLD = 1.5, MAX_SPEED = 20, DROP_PENALTY = 10;
const OPEN_H = 9, CLOSE_H = 18, NEAR = 400;
const WRECK_SPOTS: [number, number][] = [[-150, 275], [-178, 265], [-148, 300], [-180, 302]];
const WRECK_KINDS = ['sedan', 'hatchback-sports', 'suv', 'muscle'];
const WRECK_COLS = [0x7a7f85, 0x5a6b7a, 0x8a5a3a, 0x6b7a5a];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class MagnetTruckRun implements System {
  static anchor = { x: PARK_X, z: PARK_Z, r: 90 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private arrow!: InstHandle;
  private magnetBar: THREE.Mesh | null = null;
  private magnetMat = mats.unique({ color: 0x2a6fd8, emissive: 0x3fa0ff, emissiveIntensity: 1, roughness: 0.4, metalness: 0.6 });
  private blip: Blip = { x: PARK_X, z: TZ, color: '#3fa0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private phase: 'hook' | 'haul' = 'hook';
  private idx = 0;
  private delivered = 0;
  private drops = 0;
  private left = 0;
  private truck: Vehicle | null = null;
  private wrecks: Vehicle[] = [];
  private ped: CharacterModel | null = null;
  private pedX = 0; private pedZ = 0; private pedTargetX = 0; private pedTargetZ = 0;
  private pedArmed = false; private pedCaught = false; private pedHome = false;
  private pedT = 0;
  private rounds = 0;
  private _fwd = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).magnetTruckRun = this;
    this.group.name = 'magnet-truck-run';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.buildKit();
    this.ring = inst.add('ring', { x: PARK_X, y: 0.08, z: PARK_Z, scale: 3, color: 0x3fa0ff, owner: this.group });
    this.beam = inst.add('beam', { x: PARK_X, y: 0, z: TZ, scale: 1.4, color: 0x3fa0ff, owner: this.group });
    this.beam.setVisible(false);
    this.arrow = inst.add('arrow', { x: PARK_X, y: 3, z: TZ, scale: 1.2, color: 0x3fa0ff, owner: this.group });
    this.arrow.setVisible(false);
    try { this.load(); } catch { /* first run */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fd0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-run'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'magnet-truck', name: 'MAGNET', glyph: 'M', bg: '#2456a8',
        rows: () => [
          { t: 'Magnet Truck Scrap Run', s: this.active ? `Wreck ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left` : this.open() ? `4 wrecks, each ${PAY.petty} dollars, finish ${PAY.big} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#9fd0ff' },
          { t: 'Fit the magnet', s: this.active ? 'Run live' : `In the flatbed at ${PARK_X}, ${PARK_Z} - finish pays ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      parts.push(paint(new THREE.BoxGeometry(sx, sy, sz).translate(x, y, z), hex));
    };
    const cone = (x: number, y: number, z: number, r: number, h: number, hex: number) => {
      parts.push(paint(new THREE.ConeGeometry(r, h, 8).translate(x, y + h / 2, z), hex));
    };
    // Yard: fence, sign board, scrap piles, crush bins.
    for (let i = 0; i < 7; i++) box(YX - 12 + i * 4, 1.1, YZ - 7, 0.3, 2.2, 0.3, 0x8a5a3a);
    box(YX, 2.4, YZ - 7, 24.5, 0.25, 0.25, 0x5a6b7a);
    box(YX - 4, 3.4, YZ - 7, 9, 1.6, 0.3, 0xffd23f);
    box(YX - 4, 2.4, YZ - 7, 9.4, 0.25, 0.35, 0x2456a8);
    box(YX - 9, 0.7, YZ + 2, 3, 1.4, 2, 0x4a5a68); box(YX - 9, 1.6, YZ + 2, 2.4, 0.3, 1.6, 0xd84a3a);
    box(YX + 8, 0.7, YZ + 2, 3, 1.4, 2, 0x4a5a68); box(YX + 8, 1.6, YZ + 2, 2.4, 0.3, 1.6, 0x3fa0ff);
    cone(YX - 11, 0, YZ + 6, 2.2, 1.6, 0x7a7f85); cone(YX - 8, 0, YZ + 6.5, 1.5, 1.1, 0x5a6b7a);
    cone(YX + 10, 0, YZ + 6, 2.2, 1.6, 0x8a5a3a); cone(YX + 7.5, 0, YZ + 6.5, 1.5, 1.1, 0x6b7a5a);
    // Truck spot on the pavement: magnet coil posts along z + cones.
    box(PARK_X, 1.1, TZ - 3, 0.3, 2.2, 0.3, 0x2456a8);
    box(PARK_X, 1.1, TZ + 3, 0.3, 2.2, 0.3, 0x2456a8);
    box(PARK_X, 2.4, TZ, 0.3, 0.3, 6.6, 0x3fa0ff);
    cone(PARK_X - 4, 0, TZ + 5, 0.3, 0.9, 0xff7a1a); cone(PARK_X + 4, 0, TZ + 5, 0.3, 0.9, 0xff7a1a);
    cone(PARK_X - 4, 0, TZ - 8, 0.3, 0.9, 0xff7a1a); cone(PARK_X + 4, 0, TZ - 8, 0.3, 0.9, 0xff7a1a);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.1 }));
    mesh.name = 'magnet-truck-kit'; mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
    // Magnet bar: one unique-material mesh, moved over the truck each frame.
    const bar = new THREE.Mesh(new THREE.BoxGeometry(4.6, 0.35, 0.7), this.magnetMat);
    bar.name = 'magnet-bar'; bar.castShadow = false; bar.visible = false;
    this.group.add(bar);
    this.magnetBar = bar;
  }

  private ensureTruck() {
    if (this.truck && !this.truck.destroyed) return;
    this.truck = null;
    const td: any = (this.game as any).towDriver;
    const candidate = td?.vehicle ?? td?.truck ?? td;
    if (candidate && typeof candidate === 'object' && 'destroyed' in candidate && !candidate.destroyed && 'position' in candidate) {
      this.truck = candidate as Vehicle; return;
    }
    const kind = ['truck-flat', 'truck', 'delivery-flat', 'van', 'sedan'].find((k) => k in VEHICLE_SPECS) ?? 'sedan';
    try {
      this.truck = this.game.spawnVehicle(kind, new THREE.Vector3(PARK_X, 0.9, PARK_Z), Math.PI, 0x2456a8);
      this.truck.input.handbrake = true;
    } catch { this.truck = null; }
  }

  private spawnWrecks() {
    this.clearWrecks();
    for (let i = 0; i < 4; i++) {
      const kind = WRECK_KINDS[i] ?? 'sedan';
      if (!(kind in VEHICLE_SPECS)) continue;
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(WRECK_SPOTS[i]![0], 0.9, WRECK_SPOTS[i]![1]), i * 0.7, WRECK_COLS[i]);
        v.input.handbrake = true;
        this.wrecks.push(v);
      } catch { /* skip this wreck */ }
    }
  }

  private clearWrecks() {
    for (const c of this.wrecks) if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.wrecks.length = 0;
  }

  private spawnPed() {
    this.clearPed();
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('casual', true, () => 0.31));
      m.object.position.set(YX - 6, 0, YZ + 12);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => { if (!this.disposed && this.ped === m) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.ped = m; this.pedX = YX - 6; this.pedZ = YZ + 12;
      this.pedHome = true; this.pedArmed = false; this.pedCaught = false;
    } catch { this.ped = null; }
  }

  private clearPed() {
    if (this.ped) { try { this.group.remove(this.ped.object); } catch { /* gone */ } this.ped = null; }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('MAGNET TRUCK', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.ensureTruck();
    if (!this.truck) { this.game.hud.toast('MAGNET TRUCK', 'No flatbed handy - try again in a moment'); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('MAGNET TRUCK', 'Get in the flatbed first'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - PARK_X, p.z - PARK_Z) > 16) { this.game.hud.toast('MAGNET TRUCK', `Drive to the flatbed at ${PARK_X}, ${PARK_Z} first`); return; }
    this.active = true; this.phase = 'hook'; this.idx = 0; this.delivered = 0; this.drops = 0; this.left = ROUND_T;
    this.spawnWrecks(); this.spawnPed();
    this.game.bus.emit('mission', { kind: 'start', id: 'magnet-truck-run', text: 'Magnet-haul 4 wreck cars to the yard' });
    this.game.hud.toast('MAGNET FITTED', `4 wrecks in 4 minutes - ${PAY.petty} dollars each, finish ${PAY.big} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private hook() {
    if (!this.active || this.phase !== 'hook') return;
    const wreck = this.wrecks[this.idx];
    if (!wreck || wreck.destroyed) { this.advance(); return; }
    this.phase = 'haul';
    this.pedArmed = this.ped !== null; this.pedCaught = false; this.pedHome = false;
    this.pedTargetX = this.pedX; this.pedTargetZ = this.pedZ;
    this.pedT = 2; // ped steps out after a beat, once per haul
    this.game.hud.toast(`WRECK ${this.idx + 1}/4 HOOKED`, 'Haul it to the yard - under 20 m/s or it drops');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.55);
  }

  private dropWreck(why: string) {
    if (this.phase !== 'haul') return;
    this.phase = 'hook'; this.drops++;
    this.left = Math.max(0, this.left - DROP_PENALTY);
    this.pedArmed = false;
    this.game.hud.toast('WRECK DROPPED!', `${why} - minus ${DROP_PENALTY}s, re-hook it`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
  }

  private deliver() {
    const wreck = this.wrecks[this.idx];
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.delivered++;
    this.game.bus.emit('cash', { amount: pay, reason: wanted ? 'magnet haul while wanted' : 'magnet haul delivery' });
    this.game.hud.toast(`WRECK ${this.delivered}/4 DELIVERED`, `+${pay} dollars${wanted ? ' (wanted bonus +25%)' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    if (wreck && !wreck.destroyed && this.game.player.vehicle !== wreck) { try { this.game.removeVehicle(wreck); } catch { /* gone */ } }
    this.advance();
  }

  private advance() {
    this.idx++;
    this.phase = 'hook';
    if (this.idx >= this.wrecks.length || this.idx >= 4) this.finish();
  }

  private finish() {
    if (!this.active) return;
    this.active = false; this.clearWrecks(); this.clearPed(); this.rounds++;
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'magnet truck run complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'magnet-truck-run', text: `All 4 wrecks hauled - +${PAY.big} dollars` });
    this.game.hud.toast('SCRAP RUN BANKED!', `All 4 wrecks hauled - +${PAY.big} dollars${this.drops ? ` (${this.drops} drop${this.drops > 1 ? 's' : ''})` : ' - clean run'}`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    this.save();
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.clearWrecks(); this.clearPed();
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'magnet-truck-run', text: why });
      this.game.hud.toast('SCRAP RUN OVER', why);
    }
    this.setHud('');
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-magnet-truck') ?? '{}'); this.rounds = Number(s.rounds) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-magnet-truck', JSON.stringify({ rounds: this.rounds })); } catch { /* private mode */ } }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private haulStep(dt: number) {
    const wreck = this.wrecks[this.idx];
    const truck = this.game.player.vehicle;
    if (!wreck || wreck.destroyed || !truck) { if (!truck && wreck) this.phase = 'hook'; return; }
    if (Math.abs(truck.speed) > MAX_SPEED) { this.dropWreck(`Over ${MAX_SPEED} m/s`); return; }
    // Pin the wreck behind the truck, facing the same way, at ground height.
    try {
      this._fwd.copy(truck.forward());
      const tx = truck.position.x - this._fwd.x * 8.5;
      const tz = truck.position.z - this._fwd.z * 8.5;
      const q = truck.quaternion;
      wreck.body.setTranslation({ x: tx, y: 0.9, z: tz }, true);
      wreck.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      wreck.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      wreck.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      wreck.input.handbrake = true;
    } catch { return; }
    if (Math.hypot(wreck.position.x - YX, wreck.position.z - YZ) < 6) this.deliver();
  }

  private pedStep(dt: number) {
    if (!this.ped) return;
    if (this.phase === 'haul' && this.pedArmed && !this.pedCaught) {
      this.pedT -= dt;
      if (this.pedT <= 0) {
        const truck = this.game.player.vehicle;
        if (truck) {
          this._fwd.copy(truck.forward());
          this.pedTargetX = truck.position.x + this._fwd.x * 12;
          this.pedTargetZ = truck.position.z + this._fwd.z * 12;
        }
      }
      const dx = this.pedTargetX - this.pedX, dz = this.pedTargetZ - this.pedZ;
      const d = Math.hypot(dx, dz);
      if (d > 0.3) {
        const step = Math.min(d, 2.6 * dt);
        this.pedX += (dx / d) * step; this.pedZ += (dz / d) * step;
        this.ped.object.position.set(this.pedX, 0, this.pedZ);
        this.ped.object.rotation.y = Math.atan2(dx, dz);
        try { this.ped.play('walk', 0.1); } catch { /* clip missing */ }
        this.ped.update(dt);
      }
      const truck = this.game.player.vehicle;
      if (truck && Math.hypot(truck.position.x - this.pedX, truck.position.z - this.pedZ) < 4) {
        this.pedCaught = true; this.pedArmed = false;
        this.left = Math.max(0, this.left - DROP_PENALTY);
        this.game.hud.toast('TRAFFIC WAVES YOU OFF!', `Ped caught you - minus ${DROP_PENALTY}s`);
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.45);
      }
    } else {
      // Wave off / idle: stand at home by the yard.
      if (!this.pedHome) {
        const dx = (YX - 6) - this.pedX, dz = (YZ + 12) - this.pedZ;
        const d = Math.hypot(dx, dz);
        if (d > 0.3) {
          const step = Math.min(d, 2.2 * dt);
          this.pedX += (dx / d) * step; this.pedZ += (dz / d) * step;
          this.ped.object.position.set(this.pedX, 0, this.pedZ);
          this.ped.object.rotation.y = Math.atan2(dx, dz);
          try { this.ped.play('walk', 0.1); } catch { /* clip missing */ }
        } else this.pedHome = true;
        this.ped.update(dt);
      } else {
        this.ped.object.position.set(this.pedX, 0, this.pedZ);
        this.ped.update(dt);
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    this.visible = Math.hypot(cam.x - PARK_X, cam.z - TZ) <= NEAR;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    this.ensureTruck();
    const p = this.game.player.position;
    const inVehicle = !!this.game.player.vehicle;
    // Magnet bar + beam follow the truck.
    const pulse = 0.85 + Math.sin(this.game.time * 5) * 0.35;
    this.magnetMat.emissiveIntensity = this.active ? pulse + 0.5 : 0.6;
    if (this.truck && !this.truck.destroyed) {
      this.magnetBar!.visible = true;
      this.magnetBar!.position.set(this.truck.position.x, this.truck.position.y + 2.6, this.truck.position.z);
      this.magnetBar!.rotation.y = this.truck.yaw;
      this.beam.set(this.truck.position.x, 0, this.truck.position.z, 1.2);
      this.beam.setColor(this.active ? 0x3fa0ff : 0x2a6fd8);
      this.beam.setVisible(true);
      this.arrow.set(this.truck.position.x, 3.4 + Math.sin(this.game.time * 4) * 0.4, this.truck.position.z, 1.1);
      this.arrow.setColor(this.active ? 0x3fa0ff : 0x2a6fd8);
      this.arrow.setVisible(true);
    } else {
      this.magnetBar!.visible = false;
      this.beam.setVisible(false); this.arrow.setVisible(false);
    }

    if (!this.active) {
      this.ring.set(PARK_X, 0.08, PARK_Z, 3.2 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.open() ? 0x3fa0ff : 0x5a6a72);
      this.ring.setVisible(true);
      this.blip.x = PARK_X; this.blip.z = PARK_Z; this.blip.size = 8;
      if (Math.hypot(p.x - PARK_X, p.z - PARK_Z) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && inVehicle && (p.x - PARK_X) ** 2 + (p.z - PARK_Z) ** 2 < 256) {
        (this.game as any).interact?.offer({
          id: 'magnet-truck-start', x: PARK_X, y: 1, z: PARK_Z, r: 12, priority: 4, vehicleOk: true,
          label: this.open() ? `Fit the magnet - 4 wrecks, finish pays ${PAY.big} dollars` : `Magnet Truck (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `MAGNET TRUCK - flatbed at ${PARK_X}, ${PARK_Z} - 4 wrecks in 4 minutes, each ${PAY.petty} dollars, finish ${PAY.big} dollars${this.rounds ? ` - runs banked ${this.rounds}` : ''}`
        : `MAGNET TRUCK - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${Math.floor(this.game.gfx.timeOfDay)}:00`);
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on wreck ${this.idx + 1} of 4`); return; }
    const wreck = this.wrecks[this.idx];
    if (!wreck || wreck.destroyed) { this.end(false, 'Wreck went missing'); return; }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    const timeStr = `${mins}:${String(secs).padStart(2, '0')}`;
    if (this.phase === 'hook') {
      this.ring.set(wreck.position.x, 0.08, wreck.position.z, 3 + Math.sin(this.game.time * 4) * 0.35);
      this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      this.blip.x = wreck.position.x; this.blip.z = wreck.position.z; this.blip.color = '#ffd23f'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && inVehicle && Math.hypot(p.x - wreck.position.x, p.z - wreck.position.z) < 8) {
        (this.game as any).interact?.offer({
          id: `magnet-hook-${this.idx}`, x: wreck.position.x, y: 1.2, z: wreck.position.z, r: 7, priority: 6, hold: HOOK_HOLD, vehicleOk: true,
          label: `Magnet-hook wreck ${this.idx + 1}/4 - hold to work, then haul to the yard`,
          act: () => this.hook(),
        });
      }
      this.setHud(`WRECK ${this.idx + 1}/4 - HOOK IT - ${timeStr} left - ${Math.round(Math.hypot(p.x - wreck.position.x, p.z - wreck.position.z))}m${inVehicle ? '' : ' - GET BACK IN THE FLATBED'}`);
    } else {
      this.ring.set(YX, 0.08, YZ, 4 + Math.sin(this.game.time * 4) * 0.4);
      this.ring.setColor(0x3fa0ff); this.ring.setVisible(true);
      this.blip.x = YX; this.blip.z = YZ; this.blip.color = '#3fa0ff'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      this.haulStep(dt);
      if (!this.active) return;
      this.setHud(`HAULING WRECK ${this.idx + 1}/4 - to the yard - ${timeStr} left - keep under ${MAX_SPEED} m/s (now ${Math.abs(this.game.player.vehicle?.speed ?? 0).toFixed(0)})${this.pedArmed && !this.pedCaught ? ' - TRAFFIC AHEAD!' : ''}`);
    }
    this.pedStep(dt);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, phase: this.active ? this.phase : 'idle',
      idx: this.idx, delivered: this.delivered, drops: this.drops,
      timeLeft: Math.max(0, Math.round(this.left * 10) / 10),
      wrecks: this.wrecks.length, truck: !!this.truck && !this.truck.destroyed,
      ped: !!this.ped, pedArmed: this.pedArmed, open: this.open(), rounds: this.rounds, x: PARK_X, z: TZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearWrecks();
    this.clearPed();
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) { try { this.game.removeVehicle(this.truck); } catch { /* gone */ } }
    this.truck = null;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.ring.remove(); this.beam.remove(); this.arrow.remove(); } catch { /* already gone */ }
    this.magnetMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).magnetTruckRun;
  }
}
