import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Bike, BIKE_SPECS } from '../entities/Bike';
import { PAY } from './Bank';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';

const CX = 205, CZ = -164; // start marker on the z=-164 road (road is 18 m wide)
const NEAR = 300;
const RUN_TIME = 180; // 3-minute run
const FOOT_LEAN = 20 * Math.PI / 180; // past 20 degrees = foot down
const GATE_HALF = 1.7; // lateral tolerance for a clean slither through a cone
const TOUCH_DIST = 0.55;
const OPEN_HOUR = 12, CLOSE_HOUR = 19;
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const CONE_ORANGE = 0xff6a1a, CONE_CLEAN = 0x2fe06a, CONE_DIRTY = 0xff3333;

/** Needle Thread: slither one wheel through six cones on a 2 m slalom without putting a foot down. */
export class NeedleThread implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private bike: Bike | null = null;
  private cones: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private finishRing: InstHandle | null = null;
  private blip = { x: CX, z: CZ, color: '#ff6a1a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private riding = false;
  private timeLeft = 0;
  private prevX = CX;
  private leanAcc = 0;
  private footWindow = false;
  private footWarned = false;
  private conesHit = 0;
  private clean = 0;
  private feet = 0;
  private touches = 0;
  private best = 0;
  private coneX: number[] = [];
  private coneZ: number[] = [];
  private coneState: number[] = []; // 0 pending, 1 clean, 2 dirty
  private coneTouched: boolean[] = [];

  constructor(private game: Game) {
    (game as any).needleThread = this;
    this.group.name = 'needle-thread';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-needle-thread') ?? '{}').best) || 0; } catch { /* first run */ }
    this.buildCourse();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb37a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      this.bike = new Bike(this.game, BIKE_SPECS.sport, new THREE.Vector3(CX + 6, 0.18, CZ), -Math.PI / 2, 0xd8121f);
    } catch { this.bike = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.failRun('WIPED OUT'); });
  }

  private buildCourse() {
    for (let i = 0; i < 6; i++) {
      this.coneX.push(199 - i * 6);
      this.coneZ.push(CZ + (i % 2 ? 2 : -2));
      this.coneState.push(0);
      this.coneTouched.push(false);
    }
    this.cones = inst.batch(prop('coneUnit'), 6, { owner: this.group });
    for (let i = 0; i < 6; i++) {
      _m.compose(_p.set(this.coneX[i], 0, this.coneZ[i]), _q.identity(), _s.set(0.35, 0.75, 0.35));
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(CONE_ORANGE));
    }
    this.startRing = inst.add('ring', { x: CX + 6, y: 0.05, z: CZ, scale: 2.2, color: 0xff6a1a, owner: this.group });
    this.finishRing = inst.add('ring', { x: 163, y: 0.05, z: CZ, scale: 2.2, color: 0x2fe06a, owner: this.group });
    // Cone course sits on the road, so it only appears while a run is on.
    this.cones.visible = false;
    this.startRing.setVisible(false);
    this.finishRing.setVisible(false);
  }

  private setCourseVisible(v: boolean) {
    if (this.cones) this.cones.visible = v;
    this.startRing?.setVisible(v);
    this.finishRing?.setVisible(v);
  }

  busy() { return this.running; }

  private hourOk() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  private startRun() {
    if (this.running || this.disposed || !this.bike) return;
    if (this.game.player.vehicle || (this.game as any).flying || this.game.dead) return;
    if (!this.hourOk()) { this.game.hud.toast('NEEDLE THREAD CLOSED', `Open ${OPEN_HOUR}:00-${CLOSE_HOUR}:00`); return; }
    this.coneState.fill(0); this.coneTouched.fill(false);
    this.setCourseVisible(true);
    for (let i = 0; i < 6; i++) this.cones?.setColorAt(i, _c.setHex(CONE_ORANGE));
    this.running = true; this.timeLeft = RUN_TIME;
    this.conesHit = 0; this.clean = 0; this.feet = 0; this.touches = 0;
    this.footWindow = false; this.footWarned = false; this.leanAcc = 0;
    this.bike.stand();
    this.bike.body.setTranslation({ x: CX + 6, y: 1.1, z: CZ }, true);
    this.bike.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.bike.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.mount();
    this.prevX = CX + 6;
    this.game.bus.emit('mission', { kind: 'start', id: 'needle-thread', text: 'Slither through six cones, no foot down' });
    this.game.hud.toast('NEEDLE THREAD', 'Six cones west, feather the lean - past 20 degrees and a foot goes down');
  }

  private mount() {
    const b = this.bike; if (!b) return;
    b.driver = 'player';
    this.riding = true;
    (this.game as any).flying = b;
    (this.game as any).bikeRide = b;
    this.game.player.body.setEnabled(false);
    this.game.player.mesh.visible = false;
    this.game.player.velocity.set(0, 0, 0);
  }

  private dismount() {
    const b = this.bike;
    if (b) { b.driver = null; b.input.throttle = 0; b.input.steer = 0; b.input.brake = true; }
    this.riding = false;
    (this.game as any).flying = null;
    (this.game as any).bikeRide = null;
    this.game.player.body.setEnabled(true);
    this.game.player.mesh.visible = true;
    const t = b ? b.body.translation() : null;
    if (t) this.game.player.body.setTranslation({ x: t.x, y: Math.max(t.y + 1.2, 1.2), z: t.z }, false);
    this.game.player.position.set(this.game.player.body.translation().x, this.game.player.body.translation().y, this.game.player.body.translation().z);
  }

  private failRun(why: string) {
    if (!this.running) return;
    this.running = false;
    this.setCourseVisible(false);
    this.game.bus.emit('mission', { kind: 'fail', id: 'needle-thread' });
    this.game.hud.toast('LINE BROKEN', `${why} - ${this.clean}/6 clean`);
    if (this.riding) this.dismount();
    this.setHud('');
  }

  private finishRun() {
    this.running = false;
    this.setCourseVisible(false);
    const allClean = this.clean === 6;
    if (allClean) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'needle thread - perfect line' });
      this.game.hud.toast('PERFECT LINE', `All six clean - +${PAY.job} dollars per cone and +${PAY.gig} dollars gig`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'needle-thread' });
      if (this.clean > this.best) { this.best = this.clean; try { localStorage.setItem('havocbay-needle-thread', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    } else {
      const ok = this.clean >= 3; // half of the line is the least
      this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'needle-thread' });
      this.game.hud.toast(ok ? 'LINE DONE' : 'LINE MISSED', `${this.clean}/6 clean, 3 pass - feet ${this.feet}, touches ${this.touches}`);
    }
    if (this.riding) this.dismount();
    this.setHud('');
  }

  private passCone(i: number) {
    if (this.coneState[i] !== 0) return;
    this.coneState[i] = 2;
    this.conesHit++;
    const b = this.bike!;
    const lateral = Math.abs(b.position.z - this.coneZ[i]);
    const dirty = this.footWindow || this.coneTouched[i] || lateral > GATE_HALF;
    if (dirty) {
      if (this.footWindow) { this.feet++; this.timeLeft -= 10; this.game.hud.toast('FOOT DOWN', '10 seconds off the clock'); }
      if (this.coneTouched[i]) this.touches++;
      this.cones?.setColorAt(i, _c.setHex(CONE_DIRTY));
    } else {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'needle thread clean cone' });
      this.game.hud.toast(`CLEAN CONE ${this.clean}/6`, `+${PAY.job} dollars`);
      this.cones?.setColorAt(i, _c.setHex(CONE_CLEAN));
    }
    this.footWindow = false; this.footWarned = false;
    if (this.conesHit >= 6) this.finishRun();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number) {
    const b = this.bike;
    if (!b || !this.riding) return;
    const inp = this.game.input;
    b.input.throttle = inp.axis('KeyS', 'KeyW');
    b.input.steer = inp.axis('KeyA', 'KeyD');
    b.input.brake = inp.down('Space');
    b.fixedUpdate(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) return;
    const p = this.game.player;
    const nearStart = (p.position.x - (CX + 6)) ** 2 + (p.position.z - CZ) ** 2 < 49;
    if (!this.running && !this.game.dead && !p.vehicle && !(this.game as any).flying && nearStart && this.bike) {
      (this.game as any).interact?.offer({
        id: 'needle-thread-start', x: CX + 6, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
        label: this.hourOk() ? `Needle Thread - six cones, ${PAY.gig} dollars for a perfect line` : `Needle Thread opens ${OPEN_HOUR}:00`,
        act: () => this.startRun(),
      });
    }
    if (!this.bike) { this.setHud(''); return; }
    this.bike.sync();
    if (!this.running) { this.setHud(nearStart && this.hourOk() ? 'Needle Thread - six cones, feather the lean' : ''); return; }
    if (!this.riding || !this.bike.driver) { this.failRun('OFF THE BIKE'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.failRun('OUT OF TIME'); return; }
    const b = this.bike;
    p.position.copy(b.position); p.position.y = b.position.y + 1;
    p.velocity.set(0, 0, 0); p.mesh.visible = false;
    const next = this.coneState.indexOf(0);
    if (next >= 0) { this.blip.x = this.coneX[next]; this.blip.z = this.coneZ[next]; this.game.frameBlips.push(this.blip); }
    for (let i = 0; i < 6; i++) {
      if (this.coneState[i] !== 0) continue;
      if (!this.coneTouched[i] && Math.abs(b.position.x - this.coneX[i]) < TOUCH_DIST && Math.abs(b.position.z - this.coneZ[i]) < TOUCH_DIST) this.coneTouched[i] = true;
      if (this.prevX > this.coneX[i] && b.position.x <= this.coneX[i]) { this.passCone(i); break; }
    }
    if (!this.running) return;
    this.leanAcc += dt;
    if (this.leanAcc >= 1) {
      this.leanAcc = 0;
      if (Math.abs(b.lean) > FOOT_LEAN && Math.abs(b.speed) > 2) {
        this.footWindow = true;
        if (!this.footWarned) { this.footWarned = true; this.game.hud.toast('LEANING TOO FAR', 'Past 20 degrees - a foot goes down at the cone'); }
      }
    }
    const leanDeg = Math.round(Math.abs(b.lean) * 57.3);
    this.setHud(`NEEDLE THREAD ${this.clean}/6 clean - ${Math.ceil(this.timeLeft)}s - lean ${leanDeg} deg${leanDeg > 20 ? ' FOOT!' : ''}`);
    this.prevX = b.position.x;
  }

  debug() {
    return { active: this.running, visible: this.group.visible && this.bike !== null, clean: this.clean, conesHit: this.conesHit, feet: this.feet, touches: this.touches, timeLeft: Math.round(this.timeLeft), riding: this.riding, best: this.best };
  }

  dispose() {
    this.disposed = true;
    if (this.riding) this.dismount();
    this.bike?.dispose();
    this.bike = null;
    this.cones?.dispose(); this.cones = null;
    this.startRing?.remove(); this.startRing = null;
    this.finishRing?.remove(); this.finishRing = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).needleThread;
  }
}
