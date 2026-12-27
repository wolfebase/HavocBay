import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 82, CZ = 270, EXIT_Z = 188, NEAR = 300;
const RUN_S = 180, PING_EVERY = 6, PINGS_NEEDED = 5, COVER_R = 7, PATROL_HIT_R = 5;
const COVER_SPOTS: { x: number; z: number; kind: string }[] = [
  { x: 88.6, z: 256, kind: 'van' },
  { x: 88.6, z: 240, kind: 'truck' },
  { x: 88.6, z: 224, kind: 'sedan' },
  { x: 88.6, z: 208, kind: 'suv' },
];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

export class PursuitPing implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private arches: THREE.Object3D[] = [];
  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: EXIT_Z, color: '#ff4fd8', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private pingLeft = PING_EVERY;
  private pings = 0;
  private sweepT = -1;
  private patrolZ = 286;
  private patrolDir = -1;
  private pingAcc = 0;
  private loanCar: Vehicle | null = null;
  private patrol: Vehicle | null = null;
  private covers: Vehicle[] = [];
  private best = 0;
  private load() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-pursuit-ping') ?? '{}').best) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-pursuit-ping', JSON.stringify({ best: this.best })); } catch { /* private */ } }

  constructor(private game: Game) {
    (game as any).pursuitPing = this;
    this.load();
    this.group.name = 'pursuit-ping';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    this.setExitRing();
    for (let i = 1; i < 6; i++) { _m.makeScale(0.001, 0.001, 0.001); this.rings.setMatrixAt(i, _m); }
    this.rings.instanceMatrix.needsUpdate = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.finish(false, 'You went down under the ping'); });
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 16 && h < 22; }

  private syncArches() { for (const a of this.arches) a.visible = this.active; }

  private build() {
    const startArch = props.add(this.group, 'gantrywide', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'PING ZONE', color: 0xff4fd8 });
    startArch.userData.noBatch = true; startArch.visible = false; this.arches.push(startArch);
    const exitArch = props.add(this.group, 'gantrywide', { x: CX, z: EXIT_Z, rotY: Math.PI / 2, text: 'PING EXIT', color: 0x35e07a });
    exitArch.userData.noBatch = true; exitArch.visible = false; this.arches.push(exitArch);
    props.add(this.group, 'neon', { x: 93, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'PING ZONE', color: 0xff4fd8 });
    props.add(this.group, 'neon', { x: 93, y: 4.2, z: EXIT_Z, rotY: -Math.PI / 2, text: 'PING EXIT', color: 0x35e07a });
    props.add(this.group, 'cones', { x: 93, z: CZ - 4, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: 93, z: CZ + 4, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: 93, z: EXIT_Z + 4, rotY: Math.PI / 2 });
    props.add(this.group, 'barrels', { x: 93.5, z: CZ - 8 });
    props.add(this.group, 'crates', { x: 93.5, z: EXIT_Z + 8, rotY: 0.3 });
    props.add(this.group, 'lamp', { x: 93, z: CZ - 12 });
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      g.translate(x, y, z); parts.push(g);
    };
    for (const z of [CZ - 6, CZ + 6, EXIT_Z - 6, EXIT_Z + 6]) {
      box(0.25, 1.1, 0.25, 90.5, 0.55, z, 0xff4fd8);
      box(0.25, 1.1, 0.25, 95.5, 0.55, z, 0xff4fd8);
      box(5.2, 0.18, 0.18, 93, 1.1, z, 0x8899aa);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private setExitRing() {
    _m.makeTranslation(CX, 0.06, EXIT_Z).scale(new THREE.Vector3(3, 1, 3));
    this.rings.setMatrixAt(0, _m);
    this.rings.setColorAt(0, new THREE.Color(0x35e07a));
  }

  private spawnCover() {
    for (const s of COVER_SPOTS) {
      const kind = s.kind in VEHICLE_SPECS ? s.kind : 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(s.x, 0.9, s.z), 0, 0x3a4a5a);
        v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
        this.covers.push(v);
      } catch { /* cover is bonus, never block the run */ }
    }
  }

  private start() {
    if (this.active || !this.hoursOpen() || this.game.dead) return;
    if (!this.game.player.vehicle) {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports' in VEHICLE_SPECS ? 'sports' : 'van';
      try {
        this.loanCar = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ + 8), Math.PI, 0xffd23f);
        this.loanCar.input.handbrake = true;
        this.game.hud.toast('LOAN SEDAN', 'Get in the yellow sedan at the PING ZONE sign');
      } catch { /* fall through to the no-car guard */ }
    }
    if (!this.game.player.vehicle && !this.loanCar) { this.game.hud.toast('NO CAR', 'Get in a car to run the ping'); return; }
    this.active = true; this.syncArches(); this.timeLeft = RUN_S; this.pingLeft = PING_EVERY; this.pings = 0;
    this.sweepT = -1; this.pingAcc = 0; this.patrolZ = 286; this.patrolDir = -1;
    this.spawnCover();
    const pk = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    try {
      this.patrol = this.game.spawnVehicle(pk, new THREE.Vector3(75.6, 0.9, this.patrolZ), Math.PI, 0x2244cc);
      this.patrol.input.handbrake = false; this.patrol.input.throttle = 0.45; this.patrol.input.steer = 0;
    } catch { this.patrol = null; }
    this.game.bus.emit('mission', { kind: 'start', id: 'pursuit-ping', text: 'Survive 5 radar pings in cover, then reach the exit' });
    this.game.hud.toast('PURSUIT PING', `5 pings in cover, then exit - ${RUN_S / 60} minutes - bank ${PAY.gig} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private inCover(): boolean {
    const p = this.game.player.position;
    for (const c of this.covers) {
      if (!c || c.destroyed) continue;
      const cp = c.position;
      const dx = p.x - cp.x, dz = p.z - cp.z;
      if (dx * dx + dz * dz < COVER_R * COVER_R) return true;
    }
    return false;
  }

  private firePing() {
    this.sweepT = 0;
    const v = this.game.player.vehicle;
    if (!v) return;
    if (this.inCover()) {
      this.pings++;
      this.game.hud.toast(`PING ${this.pings}/5 HIDDEN`, this.pings >= PINGS_NEEDED ? 'All pings survived - burst to the exit!' : 'Hidden behind cover - burst between pings');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4 });
    } else {
      this.timeLeft -= 10;
      try { this.game.wanted?.addHeat(10); } catch { /* wanted may be streamed out */ }
      this.game.hud.toast('PING CAUGHT YOU IN THE OPEN', '-10 seconds, +10 heat - duck behind a parked car');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
    }
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.syncArches(); this.sweepT = -1; this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'pursuit-ping' });
    this.game.hud.toast(ok ? 'PING RUN CLEARED' : 'PING RUN FAILED', why);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'pursuit ping' });
      if (this.pings > this.best) { this.best = this.pings; this.save(); }
    }
    this.clearCars();
  }

  private clearCars() {
    if (this.loanCar && this.game.player.vehicle !== this.loanCar && !this.loanCar.destroyed) {
      try { this.game.removeVehicle(this.loanCar); } catch { /* gone */ }
    }
    this.loanCar = null;
    if (this.patrol && this.game.player.vehicle !== this.patrol && !this.patrol.destroyed) {
      try { this.patrol.input.throttle = 0; this.patrol.input.handbrake = true; this.game.removeVehicle(this.patrol); } catch { /* gone */ }
    }
    this.patrol = null;
    for (const c of this.covers) if (c && this.game.player.vehicle !== c && !c.destroyed) {
      try { this.game.removeVehicle(c); } catch { /* gone */ }
    }
    this.covers.length = 0;
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const inCar = !!this.game.player.vehicle;

    if (!this.active) {
      if (this.hoursOpen() && inCar && Math.hypot(p.x - CX, p.z - CZ) < 14) {
        (this.game as any).interact?.offer({
          id: 'pursuit-ping-start', x: CX, y: 1, z: CZ, r: 14, priority: 5, vehicleOk: true,
          label: `Start Pursuit Ping - survive 5 pings in cover - bank ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`PURSUIT PING - hide from the ping, not the cop - 16:00-22:00 - best ${this.best} pings`);
      } else if (this.hoursOpen() && !inCar && Math.hypot(p.x - CX, p.z - CZ) < 14) {
        (this.game as any).interact?.offer({
          id: 'pursuit-ping-start-foot', x: CX, y: 1, z: CZ, r: 14, priority: 5, vehicleOk: true,
          label: 'Start Pursuit Ping - we will loan you a sedan',
          act: () => this.start(),
        });
        this.setHud('PURSUIT PING - on foot: start for a loan sedan');
      } else this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the ping logged your plate'); return; }
    this.blip.x = CX; this.blip.z = EXIT_Z;
    this.game.frameBlips.push(this.blip);

    if (this.patrol && !this.patrol.destroyed) {
      const wantZ = this.patrolZ + this.patrolDir * 11 * dt;
      if (wantZ < EXIT_Z - 6 || wantZ > CZ + 16) {
        this.patrolDir *= -1;
        this.patrolZ = wantZ < EXIT_Z - 6 ? EXIT_Z - 6 : CZ + 16;
        const yaw = this.patrolDir < 0 ? Math.PI : 0;
        _q.setFromAxisAngle(_up, yaw);
        try { this.patrol.body.setRotation(_q, true); } catch { /* body gone */ }
      } else this.patrolZ = wantZ;
      const t = this.patrol.position;
      if (Math.abs(t.z - this.patrolZ) > 4) {
        try { this.patrol.body.setTranslation({ x: 75.6, y: t.y, z: this.patrolZ }, true); } catch { /* body gone */ }
      }
      this.patrol.input.throttle = 0.45;
      this.patrol.input.steer = 0;
    }

    this.pingLeft -= dt;
    if (this.pingLeft <= 0) { this.pingLeft = PING_EVERY; this.firePing(); }

    if (this.sweepT >= 0) {
      this.sweepT += dt;
      const k = Math.min(1, this.sweepT / 1.4);
      for (let i = 1; i < 6; i++) {
        const r = 2 + (k * 46 + i * 7) % 50;
        _m.makeTranslation(CX, 0.06, CZ - i * 4).scale(new THREE.Vector3(r, 1, r));
        this.rings.setMatrixAt(i, _m);
      }
      this.rings.instanceMatrix.needsUpdate = true;
      if (k >= 1) {
        this.sweepT = -1;
        for (let i = 1; i < 6; i++) { _m.makeScale(0.001, 0.001, 0.001); this.rings.setMatrixAt(i, _m); }
        this.rings.instanceMatrix.needsUpdate = true;
      }
    }

    this.pingAcc += dt;
    if (this.pingAcc >= 1 && inCar && this.patrol && !this.patrol.destroyed) {
      this.pingAcc = 0;
      const pp = this.patrol.position;
      const dx = p.x - pp.x, dz = p.z - pp.z;
      const speed = Math.abs(this.game.player.vehicle!.speed ?? 0);
      if (dx * dx + dz * dz < PATROL_HIT_R * PATROL_HIT_R && speed > 8) {
        this.timeLeft -= 10;
        this.game.hud.toast('PATROL CONTACT', '-10 seconds - burst away, or duck into cover');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
      }
    }

    if (inCar && p.z <= EXIT_Z + 3 && Math.abs(p.x - CX) < 10) {
      if (this.pings >= PINGS_NEEDED) { this.finish(true, `5 pings survived - banked ${PAY.gig} dollars`); return; }
      this.setHud(`EXIT - need ${PINGS_NEEDED - this.pings} more ping${PINGS_NEEDED - this.pings === 1 ? '' : 's'} survived in cover first`);
    } else {
      const hidden = inCar && this.inCover();
      this.setHud(`PING ${this.pings}/${PINGS_NEEDED} - ping in ${Math.ceil(this.pingLeft)}s - ${Math.ceil(this.timeLeft)}s left - ${inCar ? (hidden ? 'HIDDEN - burst next!' : 'IN THE OPEN - duck behind a parked car') : 'GET IN THE CAR'}`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, pings: this.pings, timeLeft: Math.round(this.timeLeft), pingLeft: Math.round(this.pingLeft * 10) / 10, covers: this.covers.length, best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    try { this.rings.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).pursuitPing;
  }
}
