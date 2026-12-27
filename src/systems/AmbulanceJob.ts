/**
 * S235/S1861 — Ambulance rescue: three AI ambulances loop hospital (205,-287),
 * firehall (-287,205) and pier (262,640). Take a call, hold E 3 s to load the
 * stretcher, race to the hospital bay. Patient condition drains faster the
 * faster you drive and on every crash; >18 m/s escalates the clock and a hard
 * crash drops the patient. Coffee at the bay restores health.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const PITCH = 82;
const HOSPITAL = { x: 205, z: -287 };
const FIREHALL = { x: -287, z: 205 };
const PIER = { x: 262, z: 640 };
const HUBS = [HOSPITAL, FIREHALL, PIER];
const RUN_SECS = 300;
const LEG_SECS = 180;
const SHIFT_STOPS = 4;
const SPEED_CAP = 18;
const CALM_SPEED = 12;
const SIREN_DRAIN = 2.2, SIREN_REGEN = 10;
const OPEN_HOUR = 7, CLOSE_HOUR = 23;

interface AmbSlot { v: Vehicle | null; d: any; hub: number; respawnT: number; }
interface Call { x: number; z: number; born: number; crewT: number; cx: number; cz: number; }

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
/** Upright low-poly person, +Z forward, origin on the ground. */
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const legs = new THREE.BoxGeometry(0.36, 0.75, 0.22); legs.translate(0, 0.38, 0); parts.push(tint(flat(legs), 0x2c3440));
  const torso = new THREE.BoxGeometry(0.44, 0.6, 0.28); torso.translate(0, 1.05, 0); parts.push(tint(flat(torso), 0xe8e8e8));
  const head = new THREE.SphereGeometry(0.14, 10, 8); head.translate(0, 1.52, 0); parts.push(tint(flat(head), 0xe8b98a));
  for (const s of [-1, 1]) {
    const arm = new THREE.BoxGeometry(0.1, 0.52, 0.12); arm.translate(s * 0.29, 1.05, 0.02); parts.push(tint(flat(arm), 0xe8e8e8));
  }
  return mergeGeometries(parts, false)!;
}
/** Stretcher: slatted bed, poles and a pulsing-red beacon block. */
function stretcherGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const bed = new THREE.BoxGeometry(0.7, 0.08, 1.9); bed.translate(0, 0.55, 0); parts.push(tint(flat(bed), 0xd8dde2));
  for (let i = 0; i < 6; i++) { const slat = new THREE.BoxGeometry(0.66, 0.03, 0.22); slat.translate(0, 0.61, -0.8 + i * 0.32); parts.push(tint(flat(slat), 0x2f7fd0)); }
  for (const s of [-1, 1]) for (const z of [-0.8, 0.8]) {
    const leg = new THREE.BoxGeometry(0.06, 0.55, 0.06); leg.translate(s * 0.3, 0.28, z); parts.push(tint(flat(leg), 0x14161a));
  }
  const beacon = new THREE.BoxGeometry(0.22, 0.18, 0.22); beacon.translate(0, 0.78, -0.9); parts.push(tint(flat(beacon), 0xff2222));
  return mergeGeometries(parts, false)!;
}

export class AmbulanceJob implements System {
  private group = new THREE.Group();
  private slots: AmbSlot[] = [];
  private call: Call | null = null;
  private run: { call: Call; phase: 'toPatient' | 'load' | 'toHospital'; left: number; loadT: number; condition: number; loadedT: number; loadedDist: number; lastX: number; lastZ: number; warned: number } | null = null;
  private callTimer = 25;
  private shift: { stops: Call[]; idx: number; siren: number; sirenOn: boolean; waitT: number; barkAt: number; earned: number; allCalm: boolean } | null = null;
  private patient: CharacterModel | null = null;
  private blockers: { v: Vehicle; stop: number; clearT: number }[] = [];
  private blockersSpawnedFor = -1;
  private lastHint = '';
  private coffeeCd = 0;
  private escCd = 0;
  private callsDone = 0;
  private persons!: THREE.InstancedMesh;
  private stretchers!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private visible = false;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).ambulance = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb8b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;white-space:pre-line;display:none';
    game.hud.region('bc').appendChild(this.hint);
    for (let i = 0; i < 3; i++) this.slots.push({ v: null, d: null, hub: i, respawnT: i * 18 });
    this.buildKit();
    this.buildMarkers();
    this.game.bus.on('impact', (e) => {
      const run = this.run;
      if (!run || run.phase !== 'toHospital' || this.game.player.vehicle !== e.vehicle) return;
      if (e.force > 3000) {
        const dmg = Math.min(45, 4 + ((e.force - 3000) / 12000) * 38);
        run.condition = Math.max(0, run.condition - dmg);
        if (dmg >= 8) this.game.bus.emit('toast', { big: 'CRASH!', small: `Patient condition -${Math.round(dmg)}% — now ${Math.round(run.condition)}%` });
      }
      if (run.condition <= 0) { this.failRun('Patient condition hit zero on the road'); return; }
      if (e.force > 12000) {
        run.phase = 'load'; run.loadT = 0; // condition keeps the crash damage: reload does not heal
        this.game.bus.emit('toast', { big: 'PATIENT DROPPED!', small: `Hard crash over 10 m/s — reload the stretcher (condition ${Math.round(run.condition)}%)` });
      }
    });
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const p = this.game.player.position;
    const near = this.slots.some((s) => s.v && Math.hypot(p.x - s.v.position.x, p.z - s.v.position.z) < 600)
      || (this.call !== null && Math.hypot(p.x - this.call.x, p.z - this.call.z) < 600);
    return {
      active: !!this.run || !!this.call, visible: near, ambulances: this.slots.filter((s) => s.v && this.game.vehicles.includes(s.v) && !s.v.destroyed).length,
      calls: this.callsDone, call: this.call ? { x: Math.round(this.call.x), z: Math.round(this.call.z) } : null,
      run: this.run ? { phase: this.run.phase, left: Math.max(0, Math.ceil(this.run.left)), condition: Math.round(this.run.condition), loadedT: Math.round(this.run.loadedT) } : null,
      shift: this.shift ? { stop: this.shift.idx + 1, of: SHIFT_STOPS, siren: Math.round(this.shift.siren), sirenOn: this.shift.sirenOn, calm: Math.round(this.calm()) } : null,
    };
  }

  busy() { return !!this.shift; }

  private calm() { return this.shift ? Math.max(0, 100 - Math.max(0, this.shift.waitT - 30) * 1.2) : 100; }

  /** Condition: waiting drains slowly; loaded, drain grows past 12 m/s (flat-out pays a bonus but risks the patient). */
  private stepCondition(dt: number) {
    const run = this.run; if (!run) return;
    if (run.phase !== 'toHospital') {
      run.condition = Math.max(0, run.condition - 0.5 * dt);
      if (run.condition <= 0) this.failRun('Patient condition hit zero while waiting');
      return;
    }
    const p = this.game.player.position, pv = this.game.player.vehicle;
    const dx = p.x - run.lastX, dz = p.z - run.lastZ;
    run.lastX = p.x; run.lastZ = p.z;
    run.loadedT += dt; run.loadedDist += Math.hypot(dx, dz);
    const sp = pv ? Math.abs(pv.speed) : 0;
    const over = Math.max(0, sp - CALM_SPEED);
    run.condition = Math.max(0, run.condition - (0.5 + over * 0.35 + over * over * 0.07) * dt);
    const band = run.condition <= 20 ? 1 : run.condition <= 40 ? 2 : 0;
    if (band && band !== run.warned) {
      run.warned = band;
      this.game.bus.emit('toast', { big: band === 1 ? 'PATIENT CRITICAL!' : 'PATIENT DETERIORATING', small: `Condition ${Math.round(run.condition)}% — ease off below ${CALM_SPEED} m/s` });
    } else if (!band) run.warned = 0;
    if (run.condition <= 0) this.failRun('Patient condition hit zero on the road');
  }

  private condBar() {
    const c = this.run ? Math.round(this.run.condition) : 100;
    const n = Math.round(c / 10);
    return `${'█'.repeat(Math.max(0, n))}${'░'.repeat(Math.max(0, 10 - n))} ${c}%`;
  }

  private buildKit() {
    const k = new DressKit(512);
    // Hospital bay: canopy, red-cross board, bays and a parked stretcher kit.
    k.box(HOSPITAL.x, 0.18, HOSPITAL.z, 14, 0.15, 8, 0xd8dde2, 0, 0.2);
    k.box(HOSPITAL.x, 0.18, HOSPITAL.z - 3.2, 14, 3.4, 0.3, 0xf2f4f6, 0, 0.9);
    for (const ox of [-6, 6]) k.prism(HOSPITAL.x + ox, 0.18, HOSPITAL.z - 3.4, 0.14, 3.6, 0x2c333a, 6);
    k.box(HOSPITAL.x, 0.18, HOSPITAL.z - 3.2, 3.2, 1.6, 0.12, 0xff3b30, 0, 1.1);
    k.box(HOSPITAL.x - 0.7, 0.18, HOSPITAL.z - 3.2, 0.7, 0.7, 0.12, 0xffffff, 0, 1.1);
    k.box(HOSPITAL.x + 0.7, 0.18, HOSPITAL.z - 3.2, 0.7, 0.7, 0.12, 0xffffff, 0, 1.1);
    k.box(HOSPITAL.x, 0.18, HOSPITAL.z - 3.2, 0.7, 2.2, 0.12, 0xffffff, 0, 1.1);
    k.box(HOSPITAL.x - 3.5, 0.18, HOSPITAL.z, 0.7, 0.08, 4.4, 0x2f7fd0, 0, 0.4);
    k.box(HOSPITAL.x + 3.5, 0.18, HOSPITAL.z, 0.7, 0.08, 4.4, 0x2f7fd0, 0, 0.4);
    k.box(HOSPITAL.x, 0.18, HOSPITAL.z + 4.6, 3.0, 1.1, 0.8, 0x2f6f4f, 0, 0.15); // coffee kiosk
    k.box(HOSPITAL.x, 0.18, HOSPITAL.z + 4.6, 3.4, 0.15, 1.2, 0xffc93a, 0, 0.9);
    // Firehall and pier station markers.
    for (const [hub, col] of [[FIREHALL, 0xd83a32], [PIER, 0x2f7fd0]] as const) {
      k.box(hub.x, 0.18, hub.z, 10, 0.15, 6, 0xd8dde2, 0, 0.2);
      k.prism(hub.x, 0.18, hub.z - 2.4, 0.1, 3.0, 0x2c333a, 6);
      k.box(hub.x, 2.6, hub.z - 2.4, 2.4, 0.6, 0.1, col, 0, 1.1);
      k.box(hub.x, 0.18, hub.z + 1.5, 0.7, 0.08, 3.4, col, 0, 0.4);
    }
    k.flush(this.group, 'ambulance-bays', sharedDressMaterial(), 600, false);
  }

  private buildMarkers() {
    // 3 persons: patient (lying), 2 paramedics. 1 stretcher at the call site.
    this.persons = new THREE.InstancedMesh(personGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 3);
    this.stretchers = new THREE.InstancedMesh(stretcherGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.3 }), 1);
    for (const m of [this.persons, this.stretchers]) { m.name = m === this.persons ? 'ambulance-persons' : 'ambulance-stretcher'; m.frustumCulled = false; m.visible = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.group.add(m); }
    this._c.setHex(0xff6b6b); this.persons.setColorAt(0, this._c);
    this._c.setHex(0xffffff); this.persons.setColorAt(1, this._c); this.persons.setColorAt(2, this._c);
    if (this.persons.instanceColor) this.persons.instanceColor.needsUpdate = true;
    this.zeroInstances();
  }

  private zeroInstances() {
    this._m.makeScale(0.001, 0.001, 0.001).setPosition(0, -50, 0);
    for (let i = 0; i < 3; i++) this.persons.setMatrixAt(i, this._m);
    this.stretchers.setMatrixAt(0, this._m);
    this.persons.instanceMatrix.needsUpdate = true;
    this.stretchers.instanceMatrix.needsUpdate = true;
  }

  private respawnAmb(slot: AmbSlot) {
    let r: { v: Vehicle; d: any } | null = null;
    try { r = this.game.traffic.spawnOnRoad('ambulance', 120, 300, 0.3); } catch { r = null; }
    if (!r) return;
    slot.v = r.v; slot.d = r.d;
    r.v.siren = true;
    r.d.civilian = false; r.d.obeySignals = false; r.d.cruise = 16; r.d.hold = false;
    slot.hub = (slot.hub + 1) % HUBS.length;
    r.d.goal = new THREE.Vector3(HUBS[slot.hub].x, 0, HUBS[slot.hub].z);
    slot.respawnT = 0;
  }

  private updateAmbs(dt: number) {
    for (const slot of this.slots) {
      if (slot.respawnT > 0) { slot.respawnT -= dt; if (slot.respawnT <= 0) this.respawnAmb(slot); continue; }
      const v = slot.v;
      if (!v || !this.game.vehicles.includes(v) || v.destroyed || v.driver === 'player') {
        if (v && this.game.vehicles.includes(v) && v.driver !== 'player') { try { this.game.removeVehicle(v); } catch { /* gone */ } }
        slot.v = null; slot.d = null; slot.respawnT = 8;
        continue;
      }
      if (!slot.d || v.driver !== 'ai') {
        try { slot.d = this.game.traffic.adopt(v, 0.3); slot.d.civilian = false; slot.d.obeySignals = false; slot.d.cruise = 16; } catch { slot.d = null; }
        continue;
      }
      v.siren = true;
      const hub = HUBS[slot.hub];
      if (Math.hypot(v.position.x - hub.x, v.position.z - hub.z) < 26) {
        slot.hub = (slot.hub + 1) % HUBS.length;
        slot.d.goal = new THREE.Vector3(HUBS[slot.hub].x, 0, HUBS[slot.hub].z);
      }
    }
  }

  private maybeCall(dt: number) {
    const h = this.game.gfx.timeOfDay;
    if (this.call || this.run || h < OPEN_HOUR || h >= CLOSE_HOUR) return;
    this.callTimer -= dt;
    if (this.callTimer > 0) return;
    this.callTimer = 35 + Math.random() * 30;
    const c = this.makeCall(this.game.player.position.x, this.game.player.position.z, 90, 380);
    if (c) { this.call = c; this.game.bus.emit('toast', { big: 'CALL INCOMING', small: `Patient down ${Math.round(Math.hypot(this.game.player.position.x - c.x, this.game.player.position.z - c.z))}m away — press E at the red blip` }); }
  }

  private makeCall(fx: number, fz: number, minD: number, maxD: number): Call | null {
    for (let tries = 0; tries < 14; tries++) {
      const x = (Math.floor(Math.random() * 13) - 6) * PITCH, z = (Math.floor(Math.random() * 13) - 6) * PITCH;
      const cx = x + (Math.random() < 0.5 ? 11.5 : -11.5), cz = z + (Math.random() < 0.5 ? 11.5 : -11.5);
      const d = Math.hypot(fx - cx, fz - cz);
      if (d < minD || d > maxD || (this.game.city as any).isWater?.(cx, cz)) continue;
      return { x: cx, z: cz, born: this.game.time, crewT: 0, cx: cx - 14, cz: cz - 14 };
    }
    return null;
  }

  private updateMarkers(dt: number, t: number) {
    const show = !!this.call || !!this.run;
    this.persons.visible = show; this.stretchers.visible = show;
    this.visible = show || this.slots.some((s) => s.v && this.game.player.position.distanceTo(s.v.position) < 600);
    if (!show) { this.zeroInstances(); return; }
    const c = this.run ? this.run.call : this.call!;
    const loaded = this.run?.phase === 'toHospital';
    // Patient lies on the stretcher; stretchers stay put once loaded.
    this._e.set(-Math.PI / 2, 0, 0, 'YXZ'); this._q.setFromEuler(this._e);
    this._m.compose(this._p.set(c.x, 0.62, c.z), this._q, this._s);
    this.persons.setMatrixAt(0, this._m);
    this._e.set(0, 0, 0); this._q.setFromEuler(this._e);
    this._m.compose(this._p.set(c.x, 0, c.z), this._q, this._s);
    this.stretchers.setMatrixAt(0, this._m);
    if (this.run) { // patient marker tint follows condition: green -> amber -> red
      const cond = this.run.condition;
      this._c.setHex(cond >= 60 ? 0x39d353 : cond >= 35 ? 0xffc93a : 0xff3b30);
      this.persons.setColorAt(0, this._c);
      if (this.persons.instanceColor) this.persons.instanceColor.needsUpdate = true;
    }
    // Paramedics walk from their start toward the patient, then pace beside it.
    if (!loaded) c.crewT = Math.min(1, c.crewT + dt * 0.06);
    const ease = c.crewT * c.crewT * (3 - 2 * c.crewT);
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? 1 : -1;
      const gx = c.cx + (c.x - c.cx) * ease + side * 1.4, gz = c.cz + (c.z - c.cz) * ease + side * 0.6;
      const bob = ease >= 1 ? Math.abs(Math.sin(t * 3 + i * 2)) * 0.04 : Math.abs(Math.sin(t * 7 + i)) * 0.06;
      this._e.set(0, Math.atan2(c.x - gx, c.z - gz), 0); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(gx, bob, gz), this._q, this._s);
      this.persons.setMatrixAt(1 + i, this._m);
    }
    this.persons.instanceMatrix.needsUpdate = true;
    this.stretchers.instanceMatrix.needsUpdate = true;
  }

  private takeCall() {
    if (!this.call || this.shift) return;
    const stops: Call[] = [this.call];
    for (let i = 1; i < SHIFT_STOPS; i++) {
      const prev = stops[stops.length - 1];
      const next = this.makeCall(prev.x, prev.z, 110, 420);
      if (!next) break;
      stops.push(next);
    }
    this.shift = { stops, idx: 0, siren: 100, sirenOn: false, waitT: 0, barkAt: 30, earned: 0, allCalm: true };
    this.blockersSpawnedFor = -1;
    this.startLeg();
    this.call = null;
    this.game.bus.emit('mission', { kind: 'start', id: 'ambulance-shift', text: `4-patient shift: ${stops.length} stops` });
    this.game.bus.emit('toast', { big: 'SHIFT STARTED', small: `${stops.length} patients in order — siren drains, quiet traffic blocks you` });
  }

  private startLeg() {
    const stop = this.shift?.stops[this.shift.idx];
    if (!this.shift || !stop) return;
    this.run = { call: stop, phase: 'toPatient', left: LEG_SECS, loadT: 0, condition: 100, loadedT: 0, loadedDist: 0, lastX: stop.x, lastZ: stop.z, warned: 0 };
    this.shift.waitT = 0; this.shift.barkAt = 30;
    this.clearBlockersFor(this.shift.idx);
    this.placePatient(stop);
  }

  private placePatient(stop: Call) {
    if (!this.patient) {
      const female = Math.random() < 0.5;
      this.patient = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      this.patient.applyLook(randomLook('casual', female, () => Math.random() * 0.9 + 0.05));
      this.group.add(this.patient.object);
      this.patient.whenReady.then(() => this.patient?.play('sit', 0)).catch(() => {});
    }
    this.patient.object.visible = true;
    this.patient.object.position.set(stop.x + 1.2, 0, stop.z + 1.2);
    this.patient.object.rotation.y = Math.atan2(stop.x - this.game.player.position.x, stop.z - this.game.player.position.z);
    this.patient.play('sit', 0);
  }

  private finishRun() {
    if (!this.run || !this.shift) return;
    const left = Math.max(0, this.run.left);
    const cond = this.run.condition;
    const avg = this.run.loadedT > 1 ? this.run.loadedDist / this.run.loadedT : 0;
    const speedBonus = avg > CALM_SPEED ? Math.min(110, Math.round((avg - CALM_SPEED) * 18)) : 0;
    const mult = cond >= 70 ? 1 : cond >= 40 ? 0.8 : cond >= 15 ? 0.55 : 0.35;
    const bonus = cond >= 70 ? speedBonus : cond >= 40 ? Math.floor(speedBonus / 2) : 0;
    const pay = Math.round((150 + Math.round((left / LEG_SECS) * 200)) * mult) + bonus;
    if (cond < 60) this.shift.allCalm = false;
    this.shift.earned += pay;
    this.callsDone++;
    this.clearBlockersFor(this.shift.idx);
    if (this.patient) this.patient.object.visible = false;
    this.game.bus.emit('cash', { amount: pay, reason: 'ambulance run' });
    this.game.bus.emit('toast', { big: 'PATIENT DELIVERED', small: `+${pay} dollars · condition ${Math.round(cond)}% · avg ${avg.toFixed(0)} m/s${speedBonus ? ` · speed bonus +${bonus}` : ''} · ${Math.ceil(left)}s to spare` });
    if (this.shift.idx + 1 < this.shift.stops.length) {
      this.shift.idx++;
      this.startLeg();
      this.game.bus.emit('toast', { big: `NEXT PATIENT ${this.shift.idx + 1}/${this.shift.stops.length}`, small: 'Follow the red blip — same siren meter, fresh patience' });
      return;
    }
    const allCalm = this.shift.allCalm;
    if (this.game.player.vehicle) this.game.player.vehicle.siren = false;
    const gig = PAY.gig + (allCalm ? 100 : 0);
    this.shift = null; this.run = null;
    this.game.bus.emit('cash', { amount: gig, reason: 'ambulance shift' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'ambulance-shift' });
    try { (this.game as any).missions?.progress?.addRespect(1); } catch { /* respect is a nicety */ }
    this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `All ${SHIFT_STOPS} delivered · +${gig} dollars gig bonus${allCalm ? ' · all patients calm' : ''} · ${this.callsDone} total` });
  }

  private failRun(why: string) {
    if (!this.run && !this.shift) return;
    this.run = null; this.shift = null;
    if (this.game.player.vehicle) this.game.player.vehicle.siren = false;
    this.clearAllBlockers();
    if (this.patient) this.patient.object.visible = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'ambulance-shift' });
    this.game.bus.emit('toast', { big: 'RUN FAILED', small: why });
  }

  private toggleSiren() {
    if (!this.shift || !this.game.player.vehicle) return;
    if (!this.shift.sirenOn && this.shift.siren < 5) { this.game.bus.emit('toast', { big: 'SIREN DEAD', small: 'Meter empty — drive quiet and let it recharge' }); return; }
    this.shift.sirenOn = !this.shift.sirenOn;
    this.game.player.vehicle.siren = this.shift.sirenOn;
    this.game.bus.emit('toast', { big: this.shift.sirenOn ? 'SIREN ON' : 'SIREN OFF', small: this.shift.sirenOn ? 'Traffic yields — meter draining' : 'Quiet — traffic will block the lane' });
  }

  private spawnBlockers(stop: Call, idx: number) {
    const rx = Math.round(stop.x / PITCH) * PITCH, rz = Math.round(stop.z / PITCH) * PITCH;
    const alongX = Math.abs(stop.x - rx) <= Math.abs(stop.z - rz);
    const bx = alongX ? rx + 3.2 : stop.x + 3.2, bz = alongX ? stop.z + 6 : rz + 3.2;
    for (let i = 0; i < 2; i++) {
      const ox = alongX ? (i - 0.5) * 9 : 0, oz = alongX ? 0 : (i - 0.5) * 9;
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(bx + ox, 0.9, bz + oz), alongX ? Math.PI / 2 : 0, 0x8a3324);
      v.input.handbrake = true;
      this.blockers.push({ v, stop: idx, clearT: 0 });
    }
  }

  private clearBlockersFor(idx: number) {
    for (let i = this.blockers.length - 1; i >= 0; i--) if (this.blockers[i].stop === idx) { const v = this.blockers[i].v; if (!v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v); this.blockers.splice(i, 1); }
  }

  private clearAllBlockers() {
    for (const b of this.blockers) if (!b.v.destroyed && this.game.player.vehicle !== b.v) this.game.removeVehicle(b.v);
    this.blockers.length = 0;
  }

  private updateBlockers(dt: number) {
    if (!this.shift || !this.run) return;
    if (this.blockersSpawnedFor !== this.shift.idx && Math.hypot(this.game.player.position.x - this.run.call.x, this.game.player.position.z - this.run.call.z) < 140) {
      this.blockersSpawnedFor = this.shift.idx;
      this.spawnBlockers(this.run.call, this.shift.idx);
    }
    const pv = this.game.player.vehicle;
    for (let i = this.blockers.length - 1; i >= 0; i--) {
      const b = this.blockers[i];
      if (b.stop !== this.shift.idx) continue;
      if (b.clearT > 0) { b.clearT -= dt; if (b.clearT <= 0 && !b.v.destroyed && pv !== b.v) this.game.removeVehicle(b.v); this.blockers.splice(i, 1); continue; }
      if (this.shift.sirenOn && pv && Math.hypot(pv.position.x - b.v.position.x, pv.position.z - b.v.position.z) < 40) { b.clearT = 1.5; this.game.bus.emit('toast', { big: 'TRAFFIC YIELDS', small: 'Siren cleared the lane' }); }
    }
  }

  private updatePatient(dt: number) {
    if (!this.patient || !this.shift) return;
    const loaded = this.run?.phase === 'toHospital';
    this.patient.object.visible = !!this.run && !loaded;
    if (this.run && !loaded) {
      this.shift.waitT += dt;
      if (this.shift.waitT >= this.shift.barkAt) {
        this.shift.barkAt += 20;
        const line = this.calm() < 50 ? 'I am scared, please hurry!' : 'Hurry — I feel worse waiting!';
        (this.game as any).missions?.bark?.('vex', line);
        this.game.bus.emit('toast', { big: 'PATIENT CALLING OUT', small: line });
        this.patient.play('idle', 0.1);
      }
      if (this.patient.object.visible) this.patient.update(dt);
    }
  }

  private healCoffee() {
    if (this.coffeeCd > 0) return;
    this.coffeeCd = 30;
    this.game.bus.emit('cash', { amount: -10, reason: 'hospital coffee' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.game.bus.emit('toast', { big: 'COFFEE', small: '-10 dollars · +10 HP' });
  }

  update(dt: number) {
    this.coffeeCd -= dt; this.escCd -= dt;
    const p = this.game.player.position, t = this.game.time;
    const pv = this.game.player.vehicle;
    if (this.shift) {
      if (this.shift.sirenOn) {
        this.shift.siren -= SIREN_DRAIN * dt;
        if (pv) pv.siren = true;
        if (this.shift.siren <= 0) { this.shift.siren = 0; this.shift.sirenOn = false; if (pv) pv.siren = false; this.game.bus.emit('toast', { big: 'SIREN METER EMPTY', small: 'Recharging — quiet driving for a while' }); }
      } else {
        this.shift.siren = Math.min(100, this.shift.siren + SIREN_REGEN * dt);
        if (pv && pv.siren && this.run) pv.siren = false;
      }
      if (pv) (this.game as any).interact?.offer({ id: 'amb-siren', x: pv.position.x, y: 1, z: pv.position.z, r: 14, priority: 9, vehicleOk: true, label: this.shift.sirenOn ? `Siren OFF · meter ${Math.round(this.shift.siren)}%` : `Siren ON · meter ${Math.round(this.shift.siren)}%`, act: () => this.toggleSiren() });
      this.updateBlockers(dt);
      this.updatePatient(dt);
    }
    this.updateAmbs(dt);
    this.maybeCall(dt);
    if (this.call && t - this.call.born > 120) { this.call = null; this.game.bus.emit('toast', { big: 'CALL EXPIRED', small: 'The patient was reached by another crew' }); }
    if (this.run) {
      this.game.frameBlips.push(this.run.phase === 'toHospital'
        ? { x: HOSPITAL.x, z: HOSPITAL.z, color: '#ff3b30', size: 12 }
        : { x: this.run.call.x, z: this.run.call.z, color: '#ff3b30', size: 12 });
      this.run.left -= dt;
      this.stepCondition(dt);
      if (!this.run) return; // condition hit zero: failRun cleared the run
      if (pv && Math.abs(pv.speed) > SPEED_CAP && this.run.phase !== 'load') {
        this.run.left -= dt * 1.5;
        if (this.escCd <= 0) { this.escCd = 5; this.game.bus.emit('toast', { big: 'TOO FAST!', small: `Over ${SPEED_CAP} m/s — the call is escalating` }); }
      }
      if (this.run.left <= 0) this.failRun('Out of time — the patient was lost');
      else if (this.run.phase === 'toPatient' && Math.hypot(p.x - this.run.call.x, p.z - this.run.call.z) < 6.5) {
        this.run.phase = 'load'; this.run.loadT = 0;
        this.game.bus.emit('toast', { big: 'PATIENT REACHED', small: 'Get out and hold E by the stretcher to load' });
      } else if (this.run.phase === 'toHospital' && Math.hypot(p.x - HOSPITAL.x, p.z - HOSPITAL.z) < 14) this.finishRun();
    } else if (this.call) {
      this.game.frameBlips.push({ x: this.call.x, z: this.call.z, color: '#ff3b30', size: 12 });
    }
    this.updateMarkers(dt, t);
    // ---- prompts + E handling ----
    let text = '';
    const nearCall = this.call && Math.hypot(p.x - this.call.x, p.z - this.call.z) < 6.5;
    const nearBay = Math.hypot(p.x - HOSPITAL.x, p.z - HOSPITAL.z) < 4;
    if (this.run) {
      const dest = this.run.phase === 'toHospital' ? HOSPITAL : this.run.call;
      const left = Math.max(0, Math.ceil(this.run.left));
      text = `${this.run.phase.toUpperCase().replace('TOPATIENT', 'TO PATIENT').replace('TOHOSPITAL', 'TO HOSPITAL')} · ${left}s LEFT · ${Math.round(Math.hypot(p.x - dest.x, p.z - dest.z))}m`;
      if (this.shift) text += `\nSTOP ${this.shift.idx + 1}/${this.shift.stops.length} · SIREN ${this.shift.sirenOn ? 'ON' : 'OFF'} ${Math.round(this.shift.siren)}% · CONDITION ${this.condBar()}`;
      if (this.run.phase === 'load') {
        if (!pv && Math.hypot(p.x - this.run.call.x, p.z - this.run.call.z) < 3.5) {
          text += `\nHOLD E — LOADING ${Math.min(3, Math.ceil(this.run.loadT * 2) / 2).toFixed(1)} / 3.0s`;
          if (this.game.input.down('KeyE')) {
            this.run.loadT += dt;
            if (this.run.loadT >= 3) { this.run.phase = 'toHospital'; this.run.loadT = 0; this.run.loadedT = 0; this.run.loadedDist = 0; this.run.lastX = p.x; this.run.lastZ = p.z; this.game.bus.emit('toast', { big: 'PATIENT LOADED', small: `Condition ${Math.round(this.run.condition)}% — ${CALM_SPEED} m/s is safe, ${SPEED_CAP} m/s+ pays a bonus but drains condition` }); }
          } else this.run.loadT = 0;
        } else text += '\nGet out and stand by the stretcher';
      } else if (this.run.phase === 'toHospital') {
        const sp = pv ? Math.abs(pv.speed) : 0;
        text += `\nSPEED ${sp.toFixed(0)} m/s · ${CALM_SPEED} m/s keeps them stable, ${SPEED_CAP} m/s+ earns a bonus but drains condition`;
      } else if (pv) text += `\nSPEED ${Math.abs(pv.speed).toFixed(0)} / ${SPEED_CAP} m/s`;
    } else if (nearCall) text = 'E — Take the red run';
    else if (!pv && nearBay) text = this.coffeeCd > 0 ? `Coffee ready in ${Math.ceil(this.coffeeCd)}s` : 'E — Coffee · 10 dollars · +10 HP';
    if (text !== this.lastHint) { this.lastHint = text; this.hint.textContent = text; this.hint.style.display = text ? '' : 'none'; }
    if (!this.game.input.pressed('KeyE')) return;
    if (this.run) return; // load uses held E, handled above
    if (nearCall) this.takeCall();
    else if (!pv && nearBay) this.healCoffee();
  }

  dispose() {
    this.clearAllBlockers();
    this.run = null; this.shift = null; this.call = null;
    if (this.patient) { this.group.remove(this.patient.object); this.patient = null; }
    this.hint.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).ambulance;
  }
}
