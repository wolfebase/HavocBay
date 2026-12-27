import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { PAY } from './Bank';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';

const CX = 176; // east pavement of street x = 164 (12 m off the centre line, ground y 0)
const START_Z = 205; // WAVE sign + rest ring
const TRUCK_X = 177;
const TRUCK_Z = 210;
const CAR_Z = 192;
const NEAR = 300;
const RUN_S = 240;
const OPEN_H = 13;
const CLOSE_H = 19;
const GATE_R = 9;
const WAVE_LEN = 48;
const BEAT_HZ = 1 / 1.2;
const CREST_AT = 0.5;
const TROUGH_AT = -0.5;

interface Crest { x: number; z: number; hoop: InstHandle }

const CREST_DEFS = [
  { x: CX, z: 200 },
  { x: CX, z: 184 },
  { x: CX, z: 168 },
  { x: CX, z: 152 },
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class SoundwaveSurf implements System {
  static anchor = { x: CX, z: START_Z, r: 70 };
  private group = new THREE.Group();
  private live = new THREE.Group(); // run-only dressing: hidden at rest
  private rings: InstBatch;
  private crests: Crest[] = [];
  private speakers: InstHandle[] = [];
  private startRing: InstHandle; // rest ring: 2.5 m, static
  private truck: Vehicle | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: START_Z, color: '#2fd8ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private crestIdx = 0;
  private timeLeft = 0;
  private beat = 0;
  private nearStart = false;
  private stallT = 0;
  private stalled = false;
  private insideGate = false;
  private waveState = 0;
  private coneMat = mats.uniqueBasic({ color: 0x2fd8ff });
  private coneGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).soundwaveSurf = this;
    this.group.name = 'soundwave-surf';
    this.live.name = 'soundwave-surf-live';
    this.live.visible = false;
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    this.buildRest();
    this.buildLive();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: START_Z, scale: 2.5, color: 0x2fd8ff, owner: this.group });
    this.rings = inst.batch('ring', 6, { owner: this.live, color: 0x2fd8ff });
    for (const d of CREST_DEFS) {
      const hoop = inst.add('hoopThick', { x: d.x, y: 2.4, z: d.z, scale: 4.2, rotY: 0, color: 0x666666, owner: this.live });
      this.crests.push({ x: d.x, z: d.z, hoop });
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'WIPED OUT'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'soundwave', name: 'SOUNDWAVE', glyph: 'W', bg: '#0e6f8a',
        rows: () => [
          { t: 'Soundwave Surf', s: this.running ? `Crest ${Math.min(this.crestIdx + 1, 4)} / 4 - ${Math.ceil(this.timeLeft)}s` : `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#8ef3ff' },
          { t: 'Start a surf run', s: `${RUN_S / 60} minutes - 4 crests`, act: () => this.startRun() },
        ],
      });
    }
  }

  // At rest: only the WAVE sign (facing the street) and its 2.5 m ring.
  private buildRest() {
    props.add(this.group, 'sign', { x: CX, z: START_Z, rotY: -Math.PI / 2, text: 'SURF', color: 0x2fd8ff });
  }

  // Everything else appears only while a run is live, and hides when it ends.
  private buildLive() {
    const g = this.live;
    props.add(g, 'gantrywide', { x: 164, z: TRUCK_Z, rotY: 0, text: 'SOUNDWAVE\nSURF', color: 0x2fd8ff });
    props.add(g, 'lamp', { x: 175, z: TRUCK_Z + 4 });
    props.add(g, 'lamp', { x: 179, z: START_Z - 2 });
    props.add(g, 'cones', { x: 179, z: 221, rotY: Math.PI / 2, color: 0x2fd8ff });
    props.add(g, 'barrels', { x: 179, z: TRUCK_Z - 10, color: 0x2fd8ff });
    props.add(g, 'crates', { x: 179, z: TRUCK_Z - 14, color: 0x2fd8ff });
    for (const d of CREST_DEFS) {
      // The z=168 crest sits in the z=164 cross street: a 6 m cone line there
      // would stand in the lanes, so that crest gets a hoop only.
      if (Math.abs(d.z - Math.round(d.z / 82) * 82) < 12) continue;
      props.add(g, 'cones', { x: 179, z: d.z, rotY: Math.PI / 2, color: 0x2fd8ff }); // road: only during a run
    }
    for (let side = 0; side < 2; side++) {
      // 174.8 / 180.0: a 2.2 m stack spans 173.7..181.1, all east of the x = 173 kerb.
      const x = TRUCK_X - 2.2 + side * 5.2;
      for (let i = 0; i < 3; i++) {
        this.speakers.push(inst.add('box', { x, y: 0.7 + i * 1.45, z: TRUCK_Z, sx: 2.2, sy: 1.3, sz: 1.6, color: side ? 0xff2fb3 : 0x2fd8ff, owner: this.live }));
      }
      const coneGeo = new THREE.SphereGeometry(0.55, 10, 8);
      this.coneGeos.push(coneGeo);
      const cone = new THREE.Mesh(coneGeo, this.coneMat);
      cone.position.set(x, 4.9, TRUCK_Z + 0.9);
      cone.castShadow = false;
      this.live.add(cone);
      this.speakers.push(inst.add('orb', { x, y: 4.9, z: TRUCK_Z, scale: 0.5, color: 0xffffff, owner: this.live }));
    }
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private waveAt(z: number): number {
    const dist = TRUCK_Z - z;
    return Math.sin(dist * (Math.PI * 2 / WAVE_LEN) - this.beat * Math.PI * 2 * BEAT_HZ);
  }

  private syncHoops() {
    for (let i = 0; i < this.crests.length; i++) {
      if (!this.running) this.crests[i].hoop.setColor(0x2fd8ff);
      else if (i < this.crestIdx) this.crests[i].hoop.setColor(0x3cdc5a);
      else if (i === this.crestIdx) this.crests[i].hoop.setColor(this.waveState > 0 ? 0xffd23f : 0x2fd8ff);
      else this.crests[i].hoop.setColor(0x666666);
    }
  }

  private pick(kind: string, fallback: string): string {
    if (kind in VEHICLE_SPECS) return kind;
    if (fallback in VEHICLE_SPECS) return fallback;
    return 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
  }

  private findNear(x: number, z: number, r: number): Vehicle | null {
    if (!this.game.vehicles) return null;
    for (const v of this.game.vehicles) {
      if (v.destroyed) continue;
      const dx = v.position.x - x, dz = v.position.z - z;
      if (dx * dx + dz * dz < r * r) return v;
    }
    return null;
  }

  private ensureVehicles() {
    if (this.truck && !this.truck.destroyed && this.game.vehicles?.includes(this.truck)) {
      if (!this.car || this.car.destroyed || !this.game.vehicles?.includes(this.car)) this.spawnCar();
      return;
    }
    if (this.car && !this.car.destroyed && this.game.vehicles?.includes(this.car)) {
      this.truck = this.findNear(TRUCK_X, TRUCK_Z, 15) ?? null;
      if (!this.truck) this.spawnTruck();
      return;
    }
    this.truck = this.findNear(TRUCK_X, TRUCK_Z, 15) ?? null;
    if (!this.truck) this.spawnTruck();
    this.car = this.findNear(CX, CAR_Z, 15) ?? null;
    if (!this.car) this.spawnCar();
  }

  private spawnTruck() {
    if (typeof this.game.spawnVehicle !== 'function') return;
    try {
      this.truck = this.game.spawnVehicle(this.pick('truck', 'van'), new THREE.Vector3(TRUCK_X, 0.9, TRUCK_Z), Math.PI, 0x2a6fd8);
      this.truck.input.handbrake = true;
      this.truck.input.throttle = 0;
    } catch { this.truck = null; }
  }

  private spawnCar() {
    if (typeof this.game.spawnVehicle !== 'function') return;
    try {
      this.car = this.game.spawnVehicle(this.pick('sports', 'sedan'), new THREE.Vector3(CX, 0.9, CAR_Z), Math.PI, 0x2fd8ff);
      this.car.input.handbrake = true;
      this.car.input.throttle = 0;
    } catch { this.car = null; }
  }

  private clearVehicles() {
    for (const v of [this.truck, this.car]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.handbrake = true; v.input.throttle = 0; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.truck = null;
    this.car = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.crestIdx = 0;
    this.timeLeft = RUN_S;
    this.stallT = 0;
    this.stalled = false;
    this.insideGate = false;
    this.live.visible = true;
    this.ensureVehicles();
    this.syncHoops();
    this.game.bus.emit('mission', { kind: 'start', id: 'soundwave-surf', text: 'Surf four soundwave crests north along the road' });
    this.game.hud.toast('SOUNDWAVE SURF', 'Ride a crest through each checkpoint - the beat pushes you');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(TRUCK_X, 1, TRUCK_Z) }); } catch { /* sound optional */ }
  }

  private completeCrest(viaTap: boolean) {
    const gate = this.crests[this.crestIdx];
    if (!gate) return;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'soundwave crest' });
    this.game.hud.toast(`CREST ${this.crestIdx + 1} SURFED`, `+${PAY.job} dollars - ${viaTap ? 'tapped on the beat' : 'caught the wave'}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(gate.x, 1, gate.z) }); } catch { /* sound optional */ }
    this.crestIdx++;
    this.stallT = 0;
    this.stalled = false;
    this.insideGate = false;
    this.syncHoops();
    if (this.crestIdx >= this.crests.length) this.endRun(true, 'GIG BANKED');
  }

  private endRun(win: boolean, title: string) {
    if (!this.running) return;
    this.running = false;
    this.live.visible = false;
    this.clearVehicles();
    this.syncHoops();
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'soundwave-surf' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'soundwave surf gig' });
      try { this.game.wanted?.addHeat(-50); } catch { /* heat optional */ }
      this.game.hud.toast(title, `All four crests - +${PAY.gig} dollars`);
    } else {
      this.game.hud.toast(title, `Crests surfed ${this.crestIdx} of 4`);
    }
  }

  busy(): boolean { return this.running; }

  fixedUpdate(dt: number) {
    if (!this.running) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    const dx = v.position.x - CX;
    if (dx * dx > 196) return;
    const dz = v.position.z - TRUCK_Z;
    if (dz < -110 || dz > 30) return;
    const w = this.waveAt(v.position.z);
    if (Math.abs(w) < 0.15) return;
    const f = -w * v.spec.mass * 13;
    try { v.body.addForce({ x: 0, y: 0, z: f }, true); } catch { /* body gone */ }
    void dt;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - TRUCK_Z;
    const near = cdx * cdx + cdz * cdz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.running) {
      this.beat += dt;
      const pulse = 0.5 + 0.5 * Math.sin(this.beat * Math.PI * 2 * BEAT_HZ);
      for (let i = 0; i < 6; i++) {
        const r = 3 + ((this.beat * 30 + i * 15) % 90);
        _m.makeScale(r, r, r);
        _m.setPosition(TRUCK_X, 0.06, TRUCK_Z);
        this.rings.setMatrixAt(i, _m);
        this.rings.setColorAt(i, _c.setHex(i % 2 ? 0xff2fb3 : 0x2fd8ff));
      }
      const coneScale = 0.4 + pulse * 0.5;
      for (let i = 0; i < this.speakers.length; i++) {
        if (i < 6) continue;
        this.speakers[i].set(TRUCK_X - 2.2 + ((i - 6) % 2) * 5.2, 4.9, TRUCK_Z, coneScale);
      }
    }

    const p = this.game.player.position;
    const nearDx = p.x - CX, nearDz = p.z - START_Z;
    this.nearStart = nearDx * nearDx + nearDz * nearDz < 49;

    if (!this.running) {
      if (this.hoursOpen() && this.nearStart && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'soundwave-surf-start', x: CX, y: 1, z: START_Z, r: 6, priority: 3,
          label: `Start Soundwave Surf - 4 crests, ${RUN_S / 60} minutes`,
          vehicleOk: true,
          act: () => this.startRun(),
        });
        this.setHud('SOUNDWAVE SURF - tap / E to ride the beat');
      } else if (this.nearStart && !this.hoursOpen()) {
        this.setHud(`SOUNDWAVE SURF opens ${OPEN_H}:00 - the SURF sign glows all day`);
      } else {
        this.setHud('');
      }
      if (this.hoursOpen()) { this.blip.x = CX; this.blip.z = START_Z; this.game.frameBlips.push(this.blip); }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'TIME UP'); return; }

    const v = this.game.player.vehicle;
    const gate = this.crests[this.crestIdx];
    let stateText = 'FLAT';
    if (gate) {
      const w = this.waveAt(gate.z);
      const ws = w > CREST_AT ? 1 : w < TROUGH_AT ? -1 : 0;
      if (ws !== this.waveState) { this.waveState = ws; this.syncHoops(); }
      stateText = ws > 0 ? 'CREST!' : ws < 0 ? 'TROUGH' : 'FLAT';
      this.blip.x = gate.x; this.blip.z = gate.z;
      this.game.frameBlips.push(this.blip);
      if (v && !v.destroyed) {
        const dx = v.position.x - gate.x, dz = v.position.z - gate.z;
        const inside = dx * dx + dz * dz < GATE_R * GATE_R;
        if (inside) {
          if (this.waveState > 0 && Math.abs(v.speed) > 3.2) { this.completeCrest(false); return; }
          if (this.waveState < 0 && !this.stalled) {
            this.stallT += dt;
            if (this.stallT > 1.5) {
              this.stalled = true;
              this.stallT = 0;
              this.timeLeft = Math.max(1, this.timeLeft - 10);
              this.game.hud.toast('TROUGH STALL', '-10 seconds - wait for the next crest');
              try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
            }
          } else this.stallT = 0;
          this.insideGate = true;
          (this.game as any).interact?.offer({
            id: 'soundwave-surf-crest', x: gate.x, y: 1, z: gate.z, r: 9, priority: 4,
            label: this.waveState > 0 ? `Surf crest ${this.crestIdx + 1} - tap the beat` : `Crest ${this.crestIdx + 1} - wait for the wave`,
            vehicleOk: true,
            act: () => {
              if (this.waveState > 0) this.completeCrest(true);
              else this.game.hud.toast('NOT A CREST', 'The wave is in a trough - hold on');
            },
          });
        } else {
          this.insideGate = false;
          this.stallT = 0;
        }
      } else this.insideGate = false;
    }
    this.setHud(`SOUNDWAVE SURF crest ${Math.min(this.crestIdx + 1, 4)} / 4 - ${Math.ceil(this.timeLeft)}s - ${stateText}`);
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      crest: this.crestIdx,
      timeLeft: Math.round(this.timeLeft),
      wave: Math.round(this.waveAt(this.crests[this.crestIdx]?.z ?? TRUCK_Z) * 100) / 100,
      open: this.hoursOpen(),
      truck: !!this.truck && !this.truck.destroyed,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.live.visible = false;
    this.clearVehicles();
    this.startRing.remove();
    this.rings.dispose();
    for (const c of this.crests) c.hoop.remove();
    this.crests.length = 0;
    for (const s of this.speakers) s.remove();
    this.speakers.length = 0;
    for (const geo of this.coneGeos) geo.dispose();
    this.coneGeos.length = 0;
    this.coneMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).soundwaveSurf;
  }
}
