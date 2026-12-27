import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 164, START_Z = 214, NEAR = 300, RUN_TIME = 240; // start 24 m north along the road
const GATE_Z = [259, 299, 339, 379]; // shifted with START_Z
const GATE_HALF = 4.5;
const ONCOMING_X = 157.5;
const _v = new THREE.Vector3();

export class EchoDrive implements System {
  static anchor = { x: 164, z: START_Z + 15, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = RUN_TIME;
  private gate = 0;
  private cleared = 0;
  private prevZ = START_Z;
  private lastPingAge = 99;
  private pingAcc = 0;
  private pingPulse = 0;
  private hitCd = 0;
  private rings: InstHandle[] = [];
  private pingRing: InstHandle;
  private startRing: InstHandle;
  private blip: Blip = { x: CX, z: GATE_Z[0], color: '#35e0ff', size: 10 };
  private car: Vehicle | null = null;
  private traffic: Vehicle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastEcho = '';

  constructor(private game: Game) {
    (game as any).echoDrive = this;
    this.group.name = 'echo-drive';
    game.gfx.scene.add(this.group);
    props.add(this.group, 'gantry', { x: CX, z: START_Z + 6, text: 'ECHO DRIVE', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX + 11, y: 4.2, z: START_Z - 2, text: 'ECHO', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 11, z: START_Z + 2 });
    props.add(this.group, 'crates', { x: CX + 11, z: START_Z - 3, rotY: 0.3 });
    for (const gz of GATE_Z) {
      props.add(this.group, 'gantry', { x: CX, z: gz, text: 'ECHO', color: 0x35e0ff });
      props.add(this.group, 'cones', { x: CX - 11, z: gz, rotY: Math.PI / 2 });
      props.add(this.group, 'cones', { x: CX + 11, z: gz, rotY: -Math.PI / 2 });
      this.rings.push(inst.add('ring', { x: CX, y: 0.06, z: gz, scale: 4.5, color: 0x35e0ff, owner: this.group }));
    }
    this.pingRing = inst.add('ring', { x: CX, y: 0.08, z: START_Z, scale: 2, color: 0x35e0ff, owner: this.group });
    this.pingRing.setVisible(false);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: START_Z, scale: 3.5, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 14 && h < 20; }

  private spawnCar(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y?: number, c?: number) => Vehicle) | undefined;
    if (typeof spawn !== 'function') return null;
    try { return spawn.call(this.game, kind, new THREE.Vector3(x, 0.9, z), yaw, color); } catch { return null; }
  }

  start() { this.startRun(true); }

  private startRun(force: boolean) {
    if (this.active || this.disposed || this.game.dead) return;
    if (!force && !this.openHours()) { this.game.hud.toast('ECHO DRIVE CLOSED', 'The fog run goes 14:00 to 20:00'); return; }
    if (!this.game.player.vehicle) {
      this.car = this.spawnCar('sedan', CX, START_Z, 0, 0x35e0ff);
      if (this.car) this.game.hud.toast('ECHO DRIVE', 'Get in the cyan car, then honk to ping');
    }
    this.active = true; this.timeLeft = RUN_TIME; this.gate = 0; this.cleared = 0;
    this.pingAcc = 0; this.lastPingAge = 99; this.hitCd = 0; this.pingPulse = 0;
    const p = this.game.player.position; this.prevZ = p.z;
    this.spawnTraffic();
    try { (this.game as any).weather?.setWeather?.('fog'); } catch { /* weather optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'echo-drive', text: 'Thread 4 echo gates in the fog - drive by ear' });
    this.game.hud.toast('ECHO DRIVE', 'Honk to ping: high pitch = right, low = left, soft = clear ahead');
  }

  private spawnTraffic() {
    this.clearTraffic();
    const kinds = ['sedan', 'sports', 'suv', 'van'];
    for (let i = 0; i < 4; i++) {
      const v = this.spawnCar(kinds[i % kinds.length], ONCOMING_X, START_Z + 60 + i * 32, Math.PI, 0xd8322a);
      if (v) { v.driver = 'ai'; v.input.throttle = 0.55; v.input.steer = 0; this.traffic.push(v); }
    }
  }

  private clearTraffic() {
    for (const c of this.traffic) {
      if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    }
    this.traffic.length = 0;
  }

  stop() {
    if (this.active) this.game.bus.emit('mission', { kind: 'abandon', id: 'echo-drive' });
    this.active = false; this.clearTraffic(); this.setHud(''); this.setEcho('');
  }

  busy(): boolean { return this.active; }

  private finish(ok: boolean) {
    this.active = false; this.clearTraffic(); this.setHud(''); this.setEcho('');
    if (ok) {
      if (this.cleared >= 4) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'echo drive gig' });
        this.game.hud.toast('ECHO GIG BANKED', `All 4 gates +${PAY.gig} dollars`);
      } else this.game.hud.toast('ECHO DRIVE DONE', `${this.cleared} of 4 gates`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'echo-drive' });
    } else {
      this.game.hud.toast('OUT OF TIME', `${this.cleared} of 4 echo gates`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'echo-drive' });
    }
  }

  private pingNow(manual: boolean) {
    if (!this.active) return;
    const p = this.game.player.position;
    this.lastPingAge = 0; this.pingAcc = 0;
    let best: { dist: number; lat: number; kind: string } | null = null;
    const gz = GATE_Z[this.gate];
    if (gz !== undefined && gz > p.z - 5) {
      const dist = Math.hypot(CX - p.x, gz - p.z);
      if (dist < 110) best = { dist, lat: CX - p.x, kind: 'gate' };
    }
    for (const c of this.traffic) {
      if (c.destroyed || c.position.z < p.z - 4) continue;
      const d = Math.hypot(c.position.x - p.x, c.position.z - p.z);
      if (d < 90 && (!best || d < best.dist)) best = { dist: d, lat: c.position.x - p.x, kind: 'car' };
    }
    this.pingPulse = 1;
    this.pingRing.set(p.x, 0.08, p.z, 2);
    this.pingRing.setVisible(true);
    try {
      const a = (this.game as any).audio;
      if (best) {
        const rate = THREE.MathUtils.clamp(1 + best.lat * 0.045, 0.55, 1.8);
        const vol = THREE.MathUtils.clamp(0.85 - best.dist / 130, 0.15, 0.85);
        a?.play('/assets/audio/kenney-digital-audio/laser2.ogg', { volume: vol, rate, delay: Math.min(0.6, best.dist / 340), position: _v.set(p.x, 1, p.z) });
        a?.play('/assets/audio/kenney-digital-audio/pepSound2.ogg', { volume: vol * 0.6, rate: 2 - rate, delay: Math.min(0.7, best.dist / 300), position: _v.set(p.x, 1, p.z) });
      } else {
        a?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, rate: 1.2, position: _v.set(p.x, 1, p.z) });
      }
    } catch { /* audio optional */ }
    if (best) {
      const dir = best.lat > 3 ? 'RIGHT' : best.lat < -3 ? 'LEFT' : 'STRAIGHT';
      const what = best.kind === 'car' ? 'CAR' : 'GATE';
      this.setEcho(manual ? `HONK -> ${what} ${dir} ${Math.round(best.dist)}m` : `ECHO ${what} ${dir} ${Math.round(best.dist)}m`);
    } else this.setEcho(manual ? 'HONK -> CLEAR AHEAD' : 'ECHO CLEAR AHEAD');
  }

  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private setEcho(s: string) { if (s === this.lastEcho || !this.hud) return; this.lastEcho = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - (START_Z + 15)) ** 2 > NEAR * NEAR) { this.group.visible = false; if (this.lastHud) this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player.position;

    if (!this.active) {
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - START_Z) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'echo-drive-start', x: CX, y: 1, z: START_Z, r: 8, priority: 3, vehicleOk: true,
          label: `Echo Drive - ${PAY.job} dollars a gate, ${PAY.gig} for all 4`,
          act: () => this.startRun(false),
        });
        if (!this.openHours()) (this.game as any).interact?.offer({
          id: 'echo-drive-closed', x: CX, y: 1, z: START_Z, r: 8, priority: 2, vehicleOk: true,
          label: 'Echo Drive - fog run 14:00 to 20:00',
          act: () => this.game.hud.toast('ECHO DRIVE CLOSED', 'The fog run goes 14:00 to 20:00'),
        });
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.hitCd = Math.max(0, this.hitCd - dt);
    this.lastPingAge += dt;

    // honk as a tap offer (phones have no horn key)
    (this.game as any).interact?.offer({
      id: 'echo-drive-honk', x: p.x, y: 1, z: p.z, r: 40, priority: 4, vehicleOk: true,
      label: 'Honk - ping the fog', act: () => this.pingNow(true),
    });

    // one ping timer, checked at 1 Hz
    this.pingAcc += dt;
    if (this.pingAcc >= 1.2) { this.pingAcc = 0; this.pingNow(false); }

    if (this.pingPulse > 0) {
      this.pingPulse = Math.max(0, this.pingPulse - dt * 1.4);
      const s = 2 + (1 - this.pingPulse) * 14;
      this.pingRing.set(p.x, 0.08, p.z, s);
      if (this.pingPulse <= 0) this.pingRing.setVisible(false);
    }

    // blip the current gate
    const gz = GATE_Z[this.gate];
    if (gz !== undefined) { this.blip.x = CX; this.blip.z = gz; this.game.frameBlips.push(this.blip); }
    for (let i = 0; i < this.rings.length; i++) {
      const col = i < this.cleared ? 0x3cdc5a : i === this.gate ? 0x35e0ff : 0x445566;
      this.rings[i].setColor(col);
      if (i === this.gate) this.rings[i].set(CX, 0.06, GATE_Z[i], 4.5 + Math.sin(this.game.time * 3) * 0.4);
    }

    // gate crossing
    if (gz !== undefined && this.prevZ < gz && p.z >= gz) {
      if (Math.abs(p.x - CX) <= GATE_HALF) {
        if (this.lastPingAge < 3) {
          this.cleared++; this.game.bus.emit('cash', { amount: PAY.job, reason: 'echo gate cleared on a ping' });
          this.game.hud.toast(`GATE ${this.gate + 1} ON THE PING`, `+${PAY.job} dollars`);
        } else {
          this.cleared++; this.timeLeft = Math.max(0, this.timeLeft - 10);
          this.game.hud.toast(`GATE ${this.gate + 1} BLIND`, 'No ping in 3 seconds - minus 10 seconds');
        }
        this.gate++;
        this.game.bus.emit('mission', { kind: 'checkpoint', id: 'echo-drive', text: `Echo gate ${this.gate} of 4` });
        if (this.gate >= GATE_Z.length) { this.finish(true); return; }
      } else if (this.hitCd <= 0) {
        this.hitCd = 3; this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('GANTRY EDGE', 'Off the echo lane - minus 10 seconds');
      }
    }
    this.prevZ = p.z;

    // oncoming cars: drive them, recycle, punish blind hits
    for (let i = 0; i < this.traffic.length; i++) {
      const c = this.traffic[i];
      if (c.destroyed) {
        try { this.game.removeVehicle(c); } catch { /* gone */ }
        this.traffic.splice(i, 1); i--; continue;
      }
      if (c.position.z < p.z - 45 || c.position.z < START_Z - 40) {
        try { this.game.removeVehicle(c); } catch { /* gone */ }
        this.traffic.splice(i, 1); i--;
        const v = this.spawnCar(['sedan', 'sports', 'suv', 'van'][i % 4], ONCOMING_X, p.z + 110 + i * 10, Math.PI, 0xd8322a);
        if (v) { v.driver = 'ai'; v.input.throttle = 0.55; this.traffic.push(v); }
        continue;
      }
      const d2 = (c.position.x - p.x) ** 2 + (c.position.z - p.z) ** 2;
      if (d2 < 10.2 && this.hitCd <= 0 && this.game.player.vehicle) {
        this.hitCd = 3; this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('ONCOMING CAR', 'You drove blind into traffic - minus 10 seconds');
      }
    }

    const echo = this.lastEcho;
    this.setHud(`ECHO ${Math.min(this.gate + 1, 4)}/4 - ${Math.ceil(this.timeLeft)}s${echo ? ' - ' + echo : ''}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, gate: this.gate, cleared: this.cleared, timeLeft: Math.ceil(this.timeLeft), traffic: this.traffic.length };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.clearTraffic();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    for (const r of this.rings) r.remove();
    this.pingRing.remove(); this.startRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).echoDrive;
  }
}
