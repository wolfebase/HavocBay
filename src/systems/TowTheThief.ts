/**
 * S1587 Tow the Thief - hook him before he hooks you.
 * 11:00-19:00: start pad on the west pavement (234, -35) and the pen in
 * the east yard (258..264, -62..-48), both clear of the x=246 lanes. A
 * 4-minute run over 3 rival
 * cars: hook one with a tow rope from your own car and drag it backwards
 * into the east-sidewalk pen. The rival fights the wheel: pull straight
 * and it brakes, steers across the rope and jerks it sideways; let the
 * rope go slack and angle around it, and it drives away from you - get
 * between him and the pen and it pulls itself in. The rope
 * snags on the cone line (1 Hz check in fixedUpdate). Each pen pays
 * PAY.job, all 3 pays PAY.gig on top. Snapping the rope costs 10 s and
 * 10 heat. At most one rival car is live (cap 2), one rope mesh, one
 * cone batch, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props, type PropOpts } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 246;
const CZ = -41;
const NEAR = 300;
const RUN_S = 240;
const ROPE = 7;
const SNAP_LEN = 18;
const PEN = { x0: 258, x1: 264, z0: -62, z1: -48 }; // 12-18 m east of street x=246
const PAD = { x: 234, z: -35 }; // 12 m west of street x=246
const KINDS = ['sedan', 'hatchback-sports', 'muscle'];
const COLORS = [0xd8322a, 0x2a6fd8, 0xe8c21a];
const CONES: { x: number; z: number }[] = [];
for (let i = 0; i < 10; i++) CONES.push({ x: 251.4, z: -66 + i * 6 });

const _pull = { x: 0, y: 0, z: 0 };
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();

export class TowTheThief implements System {
  static anchor = { x: (PEN.x0 + PEN.x1) / 2, z: (PEN.z0 + PEN.z1) / 2, r: 140 };

  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private hooked = false;
  private timeLeft = 0;
  private penned = 0;
  private rival: Vehicle | null = null;
  private penDwell = 0;
  private snagAcc = 0;
  private slack = false;
  private fight = 0;
  private fightSide = 1;
  private sideT = 0;
  private jerkT = 0;
  private blip: Blip = { x: (PEN.x0 + PEN.x1) / 2, z: (PEN.z0 + PEN.z1) / 2, color: '#ff7a1a', size: 9 };
  private coneBatch: InstBatch;
  private penRing: ReturnType<typeof inst.add>;
  private ropeGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 6);
  private rope: THREE.Mesh;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).towTheThief = this;
    this.group.name = 'tow-the-thief';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.coneBatch = inst.batch(prop('coneUnit'), CONES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff7a1a });
    this.coneBatch.visible = false; // cone course stands in the lane: only during a run
    for (let i = 0; i < CONES.length; i++) {
      _m.makeTranslation(CONES[i].x, 0, CONES[i].z);
      this.coneBatch.setMatrixAt(i, _m);
    }
    this.penRing = inst.add('ring', { x: (PEN.x0 + PEN.x1) / 2, y: 0.06, z: (PEN.z0 + PEN.z1) / 2, scale: 5, color: 0xff7a1a, owner: this.group });
    this.rope = new THREE.Mesh(this.ropeGeo, mats.basic({ color: 0x2a2a2a }));
    this.rope.visible = false;
    this.rope.castShadow = false;
    this.rope.frustumCulled = false;
    this.group.add(this.rope);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build(): void {
    const defs: (PropOpts & { kind: import('../render/PropKit').PropKind })[] = [
      { x: PEN.x0, z: PEN.z0 + 3, rotY: Math.PI / 2, color: 0xd8322a, kind: 'barrier' },
      { x: PEN.x0, z: PEN.z0 + 7, rotY: Math.PI / 2, color: 0xd8322a, kind: 'barrier' },
      { x: PEN.x0, z: PEN.z0 + 11, rotY: Math.PI / 2, color: 0xd8322a, kind: 'barrier' },
      { x: PEN.x1 - 1, z: PEN.z0 + 2, rotY: 0, color: 0xd8322a, kind: 'barrier' },
      { x: PEN.x1 - 1, z: PEN.z1 - 2, rotY: 0, color: 0xd8322a, kind: 'barrier' },
      { x: (PEN.x0 + PEN.x1) / 2, y: 4.2, z: PEN.z0 - 0.5, rotY: -Math.PI / 2, text: 'TOW', color: 0xff7a1a, kind: 'neon' },
      { x: (PEN.x0 + PEN.x1) / 2, z: PEN.z1 + 4, rotY: -Math.PI / 2, text: 'TOW\nPARK', color: 0xff7a1a, kind: 'stall' },
      { x: 260, z: PEN.z0 - 3, rotY: 0.4, color: 0xff7a1a, kind: 'crates' },
      { x: 260, z: PEN.z1 + 5, rotY: -0.3, color: 0x2f8f5b, kind: 'barrels' },
      { x: PEN.x0, z: (PEN.z0 + PEN.z1) / 2, color: 0xffe9a8, kind: 'lamp' },
      { x: PAD.x, z: PAD.z, rotY: 0, color: 0xd8322a, kind: 'tyres' },
    ];
    const tmp = new THREE.Group();
    for (const d of defs) props.add(tmp, d.kind, d);
    tmp.updateMatrixWorld(true);
    const body: THREE.BufferGeometry[] = [];
    let cast = false;
    const panels: { g: THREE.BufferGeometry; mat: THREE.Material }[] = [];
    tmp.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const g = mesh.geometry.clone();
      g.applyMatrix4(mesh.matrixWorld);
      if (mesh.geometry.type === 'PlaneGeometry') panels.push({ g, mat: mesh.material as THREE.Material });
      else { body.push(g); cast = cast || mesh.castShadow; }
    });
    const merged = mergeGeometries(body, false);
    body.forEach((g) => g.dispose());
    if (merged) {
      const m = new THREE.Mesh(merged, props.material);
      m.castShadow = cast; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    for (const p of panels) {
      const m = new THREE.Mesh(p.g, p.mat);
      m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(vol: number): void {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol }); } catch { /* no audio */ }
  }

  private addHeat(h: number): void {
    try { (this.game as any).wanted?.addHeat(h); } catch { /* heat is a bonus */ }
  }

  private offer(o: { id: string; x: number; y: number; z: number; r: number; priority: number; label: string; act: () => void; vehicleOk?: boolean }): void {
    try {
      const inter = (this.game as any).interact;
      if (inter && typeof inter.offer === 'function') inter.offer(o);
    } catch { /* interact optional */ }
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 11 && h < 19;
  }

  private spawnRival(idx: number): void {
    this.clearRival();
    const kind = KINDS[idx % KINDS.length] in VEHICLE_SPECS ? KINDS[idx % KINDS.length] : 'sedan';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, -95 - idx * 5), 0, COLORS[idx % COLORS.length]);
      v.driver = 'ai';
      v.input.handbrake = false;
      v.input.throttle = 0.35;
      this.rival = v;
    } catch { this.rival = null; }
  }

  private clearRival(): void {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.game.removeVehicle(this.rival); } catch { /* already gone */ }
    }
    this.rival = null;
    this.hooked = false;
    this.penDwell = 0;
    this.fight = 0;
    this.sideT = 0;
    this.jerkT = 0;
  }

  start(): void {
    if (this.active || this.disposed || this.game.dead) return;
    if (typeof this.game.spawnVehicle !== 'function') { this.game.hud.toast('TOW', 'No tow cars available right now'); return; }
    this.active = true;
    this.timeLeft = RUN_S;
    this.penned = 0;
    this.snagAcc = 0;
    this.coneBatch.visible = true;
    this.spawnRival(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'tow-the-thief', text: `Tow the thief - hook 3 rival cars and pen them in ${RUN_S}s` });
    this.game.hud.toast('TOW THE THIEF', `Hook the blipped rival, drag it to the TOW pen. +${PAY.job} dollars per car, +${PAY.gig} for all 3.`);
    this.sound(0.5);
  }

  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.clearRival();
    this.coneBatch.visible = false;
    this.rope.visible = false;
    this.game.bus.emit('mission', { kind: 'abandon', id: 'tow-the-thief' });
    this.setHud('');
  }

  private hook(): void {
    if (!this.active || this.hooked || !this.rival || this.rival.destroyed) return;
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) return;
    this.hooked = true;
    this.penDwell = 0;
    this.fight = 0;
    this.sideT = 0.8;
    this.jerkT = 0.6;
    this.game.hud.toast('HOOKED', 'He fights the wheel - pull straight and he jerks free. Go slack and angle him into the pen.');
    this.sound(0.6);
  }

  private release(): void {
    if (!this.hooked) return;
    this.hooked = false;
    this.fight = 0;
    this.slack = false;
    this.rope.visible = false;
    this.game.hud.toast('RELEASED', 'Hook him again when you are lined up.');
    this.sound(0.35);
  }

  private snapRope(): void {
    this.hooked = false;
    this.rope.visible = false;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.addHeat(10);
    this.game.hud.toast('ROPE SNAPPED', '-10s and +10 heat. Hook him again.');
    this.sound(0.4);
  }

  private penRival(): void {
    const idx = this.penned;
    this.penned++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'tow the thief' });
    this.game.hud.toast(`PENNED ${this.penned}/3`, `+${PAY.job} dollars`);
    this.sound(0.6);
    if (this.penned >= 3) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tow the thief gig' });
      this.endRun(true, `All 3 penned - gig bonus +${PAY.gig} dollars`);
      return;
    }
    this.spawnRival(this.penned);
    this.game.hud.toast('NEXT THIEF', `Rival ${this.penned + 1} of 3 is out on the road.`);
  }

  private endRun(ok: boolean, msg: string): void {
    if (!this.active) return;
    this.active = false;
    this.clearRival();
    this.coneBatch.visible = false;
    this.rope.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'tow-the-thief' });
    this.game.hud.toast(ok ? 'BANKED' : 'TIME UP', msg);
    this.setHud('');
    this.sound(ok ? 0.6 : 0.35);
  }

  private updateRopeMesh(): void {
    const pv = this.game.player.vehicle;
    if (!this.hooked || !pv || !this.rival || pv.destroyed || this.rival.destroyed) { this.rope.visible = false; return; }
    _a.copy(pv.position); _a.y = 1.1;
    _b.copy(this.rival.position); _b.y = 1.1;
    _dir.subVectors(_b, _a);
    const len = _dir.length();
    if (len < 0.01) { this.rope.visible = false; return; }
    _dir.divideScalar(len);
    this.rope.visible = true;
    this.rope.position.copy(_a).addScaledVector(_dir, len / 2);
    this.rope.scale.set(1, len, 1);
    _q.setFromUnitVectors(_up, _dir);
    this.rope.quaternion.copy(_q);
  }

  update(dt: number): void {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - (PEN.x0 + PEN.x1) / 2) ** 2 + (cam.z - (PEN.z0 + PEN.z1) / 2) ** 2 > NEAR * NEAR) {
      this.group.visible = false;
      this.setHud('');
      return;
    }
    this.group.visible = true;
    const p = this.game.player.position;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endRun(this.penned > 0, this.penned > 0 ? `Time up - banked ${this.penned * PAY.job} dollars` : 'Time up - no cars penned'); return; }
      if (this.rival && !this.rival.destroyed) {
        this.blip.x = this.rival.position.x; this.blip.z = this.rival.position.z;
        this.game.frameBlips.push(this.blip);
        if (!this.hooked) {
          const pv = this.game.player.vehicle;
          if (pv && !pv.destroyed && p.distanceToSquared(this.rival.position) < 100) {
            this.offer({ id: 'tow-the-thief-hook', x: this.rival.position.x, y: 1, z: this.rival.position.z, r: 10, priority: 6, vehicleOk: true, label: 'Hook the thief - tow rope', act: () => this.hook() });
          }
        } else {
          const rp = this.rival.position;
          this.offer({ id: 'tow-the-thief-release', x: p.x, y: 1, z: p.z, r: 6, priority: 5, vehicleOk: true, label: 'Release the rope', act: () => this.release() });
          if (rp.x > PEN.x0 && rp.x < PEN.x1 && rp.z > PEN.z0 && rp.z < PEN.z1 && Math.abs(this.rival.speed) < 4) {
            this.penDwell += dt;
            if (this.penDwell >= 1) { this.penRival(); return; }
          } else this.penDwell = 0;
        }
        this.updateRopeMesh();
        const pv = this.game.player.vehicle;
        this.setHud(`TOW THE THIEF ${this.penned}/3 - ${Math.ceil(this.timeLeft)}s${this.hooked ? (this.slack ? ' - SLACK: angle him into the pen' : this.fight > 0.5 ? ' - FIGHTING THE WHEEL!' : ' - HAUL HIM TO THE PEN') : ' - hook the blipped rival'}`);
        void pv;
        return;
      }
      this.endRun(false, 'Rival car lost - run over');
      return;
    }
    if (this.openHours() && !this.game.dead && (p.x - PAD.x) ** 2 + (p.z - PAD.z) ** 2 < 121) {
      this.offer({ id: 'tow-the-thief-start', x: PAD.x, y: 1, z: PAD.z, r: 11, priority: 5, vehicleOk: true, label: `Tow the thief - 3 cars, ${RUN_S}s, +${PAY.job} dollars each`, act: () => this.start() });
      this.setHud(`TOW THE THIEF - drive up and start. +${PAY.job} dollars per pen, +${PAY.gig} for all 3.`);
    } else {
      this.setHud(this.openHours() ? 'TOW THE THIEF - meet the TOW pen in the east yard' : 'TOW THE THIEF - runs 11:00-19:00');
    }
  }

  fixedUpdate(dt: number): void {
    if (!this.active || !this.rival || this.rival.destroyed) return;
    const r = this.rival;
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) { if (this.hooked) this.release(); return; }
    if (!this.hooked) {
      // Unhooked rival flees from the player car, so hooking is a chase, not a wait.
      const rp = r.position, pp = pv.position;
      const away = Math.atan2(rp.x - pp.x, rp.z - pp.z);
      const off = Math.atan2(Math.sin(away - r.yaw), Math.cos(away - r.yaw));
      r.input.throttle = 0.45;
      r.input.steer = Math.max(-1, Math.min(1, -off * 1.6));
      r.input.handbrake = false;
      return;
    }
    const c = r.body.translation();
    const t = pv.body.translation();
    const dx = t.x - c.x, dy = t.y - c.y, dz = t.z - c.z;
    const len = Math.hypot(dx, dy, dz);
    if (len > SNAP_LEN) { this.snapRope(); return; }
    const taut = len > ROPE;
    this.slack = !taut;
    // Tow direction (rival -> player) and how straight the player is pulling.
    const ux = dx / len, uz = dz / len;
    pv.forward(_dir);
    const straight = _dir.x * ux + _dir.z * uz;
    const rx = c.x, rz = c.z;
    const pcx = (PEN.x0 + PEN.x1) / 2, pcz = (PEN.z0 + PEN.z1) / 2;
    const penDx = pcx - rx, penDz = pcz - rz;
    const penDist = Math.hypot(penDx, penDz);
    const inPen = rx > PEN.x0 - 1 && rx < PEN.x1 + 1 && rz > PEN.z0 - 1 && rz < PEN.z1 + 1;
    // Fight builds only on a straight, taut pull (and near the pen); slack bleeds it off.
    if (taut && straight > 0.55) this.fight = Math.min(1, this.fight + dt * 1.15);
    else if (this.slack) this.fight = Math.max(0, this.fight - dt * 1.7);
    else this.fight = Math.max(0, this.fight - dt * 0.5);
    if (penDist < 20) this.fight = Math.min(1, this.fight + dt * 0.45);
    this.sideT -= dt;
    if (this.sideT <= 0) {
      this.sideT = 1.1 + Math.random() * 1.1;
      // Kick to whichever side of the rope carries the rival away from the pen.
      const lx = -uz * 0.8 - (penDx / (penDist || 1)) * 0.35, lz = ux * 0.8 - (penDz / (penDist || 1)) * 0.35;
      const rxp = uz * 0.8 - (penDx / (penDist || 1)) * 0.35, rzp = -ux * 0.8 - (penDz / (penDist || 1)) * 0.35;
      this.fightSide = (lx * -penDx + lz * -penDz) > (rxp * -penDx + rzp * -penDz) ? 1 : -1;
    }
    // Perpendicular to the rope, signed by the chosen side.
    const px = -uz * this.fightSide, pz = ux * this.fightSide;
    let wantX: number, wantZ: number, throttle: number;
    if (inPen) {
      // Self-pen: ease into the centre and stop for the dwell check.
      wantX = penDx; wantZ = penDz; throttle = 0;
      r.input.handbrake = true;
    } else if (this.slack) {
      // Slack: rope pulls nothing, so the rival drives away from you. Get
      // between him and the pen and his own escape line runs into it.
      wantX = -ux; wantZ = -uz; throttle = 0.65;
      r.input.handbrake = false;
    } else if (this.fight > 0.5) {
      // Fighting the wheel: brake / reverse against the pull and steer hard
      // across the rope, so a straight haul jerks sideways instead of landing.
      wantX = px * 1.3 + (-penDx / (penDist || 1)) * 0.7;
      wantZ = pz * 1.3 + (-penDz / (penDist || 1)) * 0.7;
      throttle = r.speed > 2 ? -0.85 : -0.55;
      r.input.handbrake = false;
    } else {
      // Taut but angled: escape away from the pen, moderated by the rope.
      wantX = (-penDx / (penDist || 1)) * 1.1 + px * this.fight;
      wantZ = (-penDz / (penDist || 1)) * 1.1 + pz * this.fight;
      throttle = 0.3;
      r.input.handbrake = false;
    }
    const wantYaw = Math.atan2(wantX, wantZ);
    const off = Math.atan2(Math.sin(wantYaw - r.yaw), Math.cos(wantYaw - r.yaw));
    r.input.steer = Math.max(-1, Math.min(1, -off * 1.9)) * (r.speed < -1 ? -1 : 1);
    r.input.throttle = throttle;
    if (!taut) return;
    // Continuous lateral wriggle while fighting, scaled by fight and mass.
    const lat = this.fight * r.spec.mass * 2.4 * dt;
    _pull.x = px * lat; _pull.y = 0; _pull.z = pz * lat;
    r.body.applyImpulse(_pull, true);
    // Discrete jerks: the rope visibly kicks the rival (and tugs you back).
    this.jerkT -= dt;
    if (this.fight > 0.45 && this.jerkT <= 0) {
      this.jerkT = 0.7 + Math.random() * 0.5;
      const k = r.spec.mass * 1.15 * this.fight;
      _pull.x = px * k; _pull.y = 0; _pull.z = pz * k;
      r.body.applyImpulse(_pull, true);
      _pull.x = -px * k * 0.35; _pull.z = -pz * k * 0.35;
      pv.body.applyImpulse(_pull, true);
      this.sound(0.3);
    }
    const cv = r.body.linvel();
    const vv = pv.body.linvel();
    const apart = ((vv.x - cv.x) * dx + (vv.y - cv.y) * dy + (vv.z - cv.z) * dz) / len;
    const j = Math.max(0, (len - ROPE) * 3800 + apart * 1200) * dt / len;
    _pull.x = dx * j; _pull.y = dy * j * 0.3; _pull.z = dz * j;
    r.body.applyImpulse(_pull, true);
    _pull.x = -dx * j; _pull.y = 0; _pull.z = -dz * j;
    pv.body.applyImpulse(_pull, true);
    // 1 Hz snag check: rope midpoint over a cone jerks sideways.
    this.snagAcc += dt;
    if (this.snagAcc >= 1) {
      this.snagAcc = 0;
      const mx = (t.x + c.x) / 2, mz = (t.z + c.z) / 2;
      for (let i = 0; i < CONES.length; i++) {
        if ((mx - CONES[i].x) ** 2 + (mz - CONES[i].z) ** 2 < 5.3) {
          _pull.x = (mz > CONES[i].z ? 1 : -1) * 1400 * dt * 10; _pull.y = 0; _pull.z = (mx > CONES[i].x ? 1 : -1) * 1400 * dt * 10;
          r.body.applyImpulse(_pull, true);
          this.timeLeft = Math.max(0, this.timeLeft - 3);
          this.game.hud.toast('ROPE SNAGGED', 'The cone line jerks the rope - -3s. Angle around the cones.');
          this.sound(0.4);
          break;
        }
      }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, hooked: this.hooked,
      penned: this.penned, hasRival: !!this.rival && !this.rival.destroyed,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openHours(), slack: this.slack,
      fight: Math.round(this.fight * 100) / 100, fightSide: this.fightSide,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.clearRival();
    this.coneBatch.dispose();
    this.penRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).towTheThief;
  }
}
