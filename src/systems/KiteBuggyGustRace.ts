import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 120, CZ = -735;
const NEAR = 300;
const LAPS = 4, LIMIT = 360;
const KIND = 'hatchback-sports' in VEHICLE_SPECS ? 'hatchback-sports' : 'sedan';
const WP: { x: number; z: number }[] = [
  { x: 120, z: -705 }, { x: 160, z: -705 }, { x: 160, z: -735 }, { x: 160, z: -765 },
  { x: 120, z: -765 }, { x: 80, z: -765 }, { x: 80, z: -735 }, { x: 80, z: -705 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _imp = { x: 0, y: 0, z: 0 };

interface Rival { v: Vehicle; wp: number; lap: number; skill: number; done: boolean; }

export class KiteBuggyGustRace implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private player: Vehicle | null = null;
  private rivals: Rival[] = [];
  private pWp = 0; private pLap = 0;
  private left = LIMIT;
  private gustAcc = 0; private nextGustIn = 9;
  private gustT = 0; private gustWx = 1; private gustWz = 0;
  private gustRidden = 0; private gustAgainst = 0; private gustScored = false;
  private spinCd = 0; private slipT = 0;
  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f2e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private kite: THREE.Group; private kiteGeo: THREE.BufferGeometry;
  private kiteMat: THREE.MeshBasicMaterial;
  private stringMat: THREE.LineBasicMaterial;
  private stringGeo: THREE.BufferGeometry;
  private base = 3.7;

  constructor(private game: Game) {
    (game as any).kiteBuggyGustRace = this;
    this.group.name = 'kite-buggy-gust-race';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.kite = new THREE.Group(); this.kite.name = 'kite-buggy-kite';
    this.kiteMat = mats.uniqueBasic({ color: 0xff8a1e, side: THREE.DoubleSide });
    this.kiteGeo = new THREE.OctahedronGeometry(1.6, 0);
    const sail = new THREE.Mesh(this.kiteGeo, this.kiteMat);
    sail.scale.set(1, 0.35, 1.35); sail.castShadow = false;
    const spar = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3.4, 6), mats.std({ color: 0x6b4a26, roughness: 0.8 }));
    spar.rotation.z = Math.PI / 2;
    this.kite.add(sail, spar);
    this.stringMat = new THREE.LineBasicMaterial({ color: 0xfff2cc });
    this.stringGeo = new THREE.BufferGeometry();
    this.stringGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3));
    this.kite.add(new THREE.Line(this.stringGeo, this.stringMat));
    this.kite.visible = false;
    this.group.add(this.kite);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.base;
  }

  private build() {
    const gy = this.ground(CX, CZ);
    props.add(this.group, 'gantry', { x: CX, y: gy, z: -705, rotY: Math.PI / 2, text: 'KITE GUST', color: 0xff8a1e });
    props.add(this.group, 'neon', { x: CX, y: gy + 4.2, z: -699, text: 'GUST', color: 0xff9f2e });
    props.add(this.group, 'cones', { x: CX - 14, y: gy, z: -703, rotY: 0, color: 0xff7a1e });
    props.add(this.group, 'cones', { x: CX + 14, y: gy, z: -703, rotY: Math.PI, color: 0xff7a1e });
    props.add(this.group, 'stall', { x: CX - 22, y: gy, z: -697, rotY: 0.15, text: 'KITE BUGGY', color: 0xff8a1e });
    props.add(this.group, 'floodlight', { x: CX + 20, y: gy, z: -720, rotY: -0.4, color: 0xffe0a0 });
    props.add(this.group, 'crates', { x: CX + 18, y: gy, z: -700, rotY: 0.3, color: 0xc9a06a });
    props.add(this.group, 'barrier', { x: CX - 18, y: gy, z: -711, rotY: 0.1, color: 0xff8a1e });
    // one ring batch for the whole course: waypoint markers + start/finish pulse
    this.rings = inst.batch('ring', WP.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2), color: 0xff9f2e });
    for (let i = 0; i < WP.length; i++) {
      _m.makeTranslation(WP[i].x, this.ground(WP[i].x, WP[i].z) + 0.06, WP[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(i === 0 ? 0xffd23f : 0xff9f2e));
    }
    this.rings.visible = true;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 17; }

  private spawn(x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(KIND, new THREE.Vector3(x, this.ground(x, z) + 0.9, z), yaw, color);
      v.driver = null; v.input.handbrake = true;
      return v;
    } catch { return null; }
  }

  private start() {
    if (this.active || !this.open()) return;
    this.clearCars();
    this.player = this.spawn(112, -705, Math.PI / 2, 0xff8a1e);
    if (!this.player) { this.game.hud.toast('NO BUGGY', 'Try again in a moment'); return; }
    const cols = [0x2f7dff, 0x3cdc5a, 0xb030ff];
    const offs = [[122, -705], [132, -705], [142, -705]];
    for (let i = 0; i < 3; i++) {
      const v = this.spawn(offs[i][0], offs[i][1], Math.PI / 2, cols[i]);
      if (v) this.rivals.push({ v, wp: 1, lap: 0, skill: 0.82 + i * 0.06, done: false });
    }
    try { this.game.player.enter(this.player); this.game.bus.emit('playerEnterVehicle', { vehicle: this.player }); } catch { /* on foot is fine */ }
    this.pWp = 1; this.pLap = 0; this.left = LIMIT;
    this.nextGustIn = 8; this.gustT = 0; this.spinCd = 0; this.slipT = 0;
    this.active = true; this.kite.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'kite-buggy-gust', text: 'Kite Buggy Gust Race' });
    this.game.hud.toast('GUST RACE', `Beat 3 rivals - ${LAPS} laps - lean into the pull`);
  }

  private stop(won: boolean) {
    if (!this.active) return;
    this.active = false; this.kite.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'kite-buggy-gust' });
    this.clearCars();
  }

  private clearCars() {
    for (const r of this.rivals) if (!r.v.destroyed && this.game.player.vehicle !== r.v) { try { this.game.removeVehicle(r.v); } catch { /* gone */ } }
    this.rivals.length = 0;
    if (this.player && !this.player.destroyed && this.game.player.vehicle !== this.player) {
      try { this.game.removeVehicle(this.player); } catch { /* gone */ }
    }
    this.player = null;
  }

  busy() { return this.active; }

  private progressOf(r: Rival): number { return r.lap * WP.length + r.wp; }

  private advance(r: Rival, dt: number) {
    const v = r.v; if (v.destroyed) return;
    const t = WP[r.wp];
    const dx = t.x - v.position.x, dz = t.z - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 9) {
      r.wp = (r.wp + 1) % WP.length;
      if (r.wp === 0) r.lap++;
      if (r.lap >= LAPS && !r.done) { r.done = true; }
      return;
    }
    const want = Math.atan2(dx, dz);
    let off = want - v.yaw;
    while (off > Math.PI) off -= Math.PI * 2;
    while (off < -Math.PI) off += Math.PI * 2;
    v.input.steer = Math.max(-1, Math.min(1, -off * 1.6));
    v.input.throttle = Math.abs(off) > 1.1 ? 0.25 : r.skill;
    v.input.handbrake = false;
  }

  private playerProgress(): number { return this.pLap * WP.length + this.pWp; }

  private tickGust(dt: number) {
    // 1 Hz gust check only while racing (R14); between gusts the kite idles.
    if (this.gustT > 0) {
      this.gustT -= dt;
      if (this.gustT <= 0 && !this.gustScored) {
        this.gustScored = true;
        if (this.gustRidden < 0.7) { this.left -= 10; this.game.hud.toast('GUST MISSED', '10 seconds lost - steer into the pull'); }
        else this.game.hud.toast('GUST RIDDEN', 'The kite did the work');
      }
      return;
    }
    this.gustAcc += dt;
    if (this.gustAcc < 1) return;
    this.gustAcc = 0;
    this.nextGustIn -= 1;
    if (this.nextGustIn > 0) return;
    const w = (this.game as any).weather?.wind as { x: number; z: number } | undefined;
    if (w && Number.isFinite(w.x) && Number.isFinite(w.z) && Math.hypot(w.x, w.z) > 0.5) {
      const l = Math.hypot(w.x, w.z); this.gustWx = w.x / l; this.gustWz = w.z / l;
    } else {
      const a = Math.random() * Math.PI * 2; this.gustWx = Math.cos(a); this.gustWz = Math.sin(a);
    }
    this.gustT = 6; this.gustRidden = 0; this.gustAgainst = 0; this.gustScored = false;
    this.nextGustIn = 10 + Math.floor(Math.random() * 6);
    this.game.hud.toast('GUST!', 'Lean into the pull - do not steer against it');
  }

  private stepGust(dt: number) {
    const v = this.player;
    if (!v || v.destroyed || this.game.player.vehicle !== v || this.gustT <= 0) return;
    v.forward(_fwd);
    _right.set(-_fwd.z, 0, _fwd.x); // local +X in world
    const lat = _right.x * this.gustWx + _right.z * this.gustWz; // +1 = pull to the right of travel
    if (Math.abs(lat) < 0.25) return; // head-on gust: no sideways pull this second
    const sign = lat > 0 ? 1 : -1;
    // kite drag: sideways pull, stronger the faster you go
    const pull = v.spec.mass * (2.4 + Math.min(2.2, Math.abs(v.speed) * 0.12)) * dt;
    try {
      v.body.wakeUp();
      _imp.x = _right.x * sign * pull; _imp.y = 0; _imp.z = _right.z * sign * pull;
      v.body.applyImpulse(_imp, true);
    } catch { /* physics gone */ }
    const steer = v.input.steer;
    if (Math.sign(steer) === sign && Math.abs(steer) > 0.25) {
      this.gustRidden += dt;
      this.gustAgainst = 0;
    } else if (Math.sign(steer) === -sign && Math.abs(steer) > 0.25) {
      this.gustAgainst += dt;
      if (this.gustAgainst > 1.1 && this.spinCd <= 0) {
        this.spinCd = 8; this.left -= 10;
        this.game.hud.toast('SPUN!', 'You fought the gust - 10 seconds lost');
        try { v.body.applyImpulse({ x: _right.x * -sign * v.spec.mass * 4, y: 0, z: _right.z * -sign * v.spec.mass * 4 }, true); } catch { /* gone */ }
      }
    }
  }

  private stepPlayerLap() {
    const v = this.player; if (!v || v.destroyed || this.game.player.vehicle !== v) return;
    const t = WP[this.pWp];
    if (Math.hypot(t.x - v.position.x, t.z - v.position.z) < 9) {
      this.pWp = (this.pWp + 1) % WP.length;
      if (this.pWp === 0) {
        this.pLap++;
        if (this.pLap >= LAPS) this.finish();
      }
    }
  }

  private finish() {
    const ahead = this.rivals.some((r) => r.done);
    if (!ahead) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'kite buggy gust race' });
      this.game.hud.toast('GUST CHAMPION', `+${PAY.big} dollars - 4 laps, 3 rivals beaten`);
    } else {
      this.game.hud.toast('BEATEN', 'A rival crossed first');
    }
    this.stop(!ahead);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    if (!this.active && this.open() && !this.game.player.vehicle && !this.game.dead
      && (p.x - CX) ** 2 + (p.z + 705) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'kite-buggy-gust', x: CX, y: 1, z: -705, r: 7, priority: 3, vehicleOk: true,
        label: `Start Gust Race - ${LAPS} laps, win ${PAY.big} dollars`,
        act: () => this.start(),
      });
    } else if (!this.active && this.open()) {
      // hands-free entry: tap the start while already in any car near the gantry
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z + 705) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'kite-buggy-gust', x: CX, y: 1, z: -705, r: 10, priority: 3, vehicleOk: true,
          label: `Start Gust Race - ${LAPS} laps, win ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
    }
    if (!this.active) { if (this.lastHud) this.setHud(''); return; }
    this.left -= d; this.spinCd -= d;
    if (this.left <= 0) { this.game.hud.toast('TIME UP', 'The rivals took the field'); this.stop(false); return; }
    if (this.rivals.some((r) => r.done)) { this.game.hud.toast('BEATEN', 'A rival crossed first'); this.stop(false); return; }
    for (const r of this.rivals) this.advance(r, d);
    this.stepPlayerLap();
    this.tickGust(d);
    this.stepGust(d);
    // slip spin: fighting the wind shows up as a sideways slide
    const v = this.player;
    if (v && !v.destroyed && this.game.player.vehicle === v) {
      if (v.slip > 0.72 && Math.abs(v.speed) > 14) this.slipT += d; else this.slipT = 0;
      if (this.slipT > 1 && this.spinCd <= 0) { this.spinCd = 8; this.left -= 10; this.game.hud.toast('SPUN!', '10 seconds lost'); this.slipT = 0; }
    }
    if (v && !v.destroyed && this.game.player.vehicle === v) {
      const gy = this.ground(v.position.x, v.position.z);
      const t = this.game.time;
      v.forward(_fwd);
      this.kite.position.set(v.position.x + Math.sin(t * 0.7) * 0.6, gy + 9 + Math.sin(t * 1.4) * (this.gustT > 0 ? 0.9 : 0.35), v.position.z + Math.cos(t * 0.9) * 0.6);
      this.kite.rotation.y = Math.atan2(this.gustWx, this.gustWz) + Math.sin(t * 0.8) * 0.2;
      this.kite.rotation.z = this.gustT > 0 ? Math.sin(t * 3.2) * 0.3 : 0;
      const pos = this.stringGeo.attributes.position as THREE.BufferAttribute;
      pos.setXYZ(0, v.position.x - this.kite.position.x, gy + 1.4 - this.kite.position.y, v.position.z - this.kite.position.z);
      pos.setXYZ(1, 0, 0, 0);
      pos.needsUpdate = true;
      const pulse = 1 + Math.sin(t * 3) * 0.08;
      _m.makeScale(pulse, pulse, pulse); _m.setPosition(WP[0].x, this.ground(WP[0].x, WP[0].z) + 0.06, WP[0].z);
      this.rings.setMatrixAt(0, _m);
      let best = 0; for (const r of this.rivals) best = Math.max(best, this.progressOf(r));
      this.setHud(this.gustT > 0
        ? `GUST ${Math.ceil(this.gustT)}s - lean into the pull - lap ${Math.min(LAPS, this.pLap + 1)}/${LAPS} - ${Math.ceil(this.left)}s`
        : `GUST RACE - lap ${Math.min(LAPS, this.pLap + 1)}/${LAPS} - ${Math.ceil(this.left)}s - rivals ${best >= this.playerProgress() ? 'ahead' : 'behind'}`);
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, lap: this.pLap, rivals: this.rivals.length, gust: this.gustT > 0, timeLeft: Math.max(0, Math.ceil(this.left)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.active = false;
    this.clearCars();
    this.rings?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.kiteGeo.dispose(); this.stringGeo.dispose(); this.kiteMat.dispose(); this.stringMat.dispose();
    this.hud?.remove();
    delete (this.game as any).kiteBuggyGustRace;
  }
}
