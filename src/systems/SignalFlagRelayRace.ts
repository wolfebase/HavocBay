import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

// Signal Flag Relay Race: flags are a chain. Only the next flag in order fires, and
// lowering one flag drops every flag above it - so you rebuild in order, never all at once.
const CX = 1351;
const CZ = -1079;
const GY = 21.8;
const NEAR = 300;
const RUN_S = 240;
const POLE_H = 6;
const POLE_X = [-12, -4, 4, 12];
const COLORS = [0xe23b3b, 0xf2c230, 0x2fbfa8, 0x9b5de5];
const FLAG_Y = [1.1, 4.7];

export class SignalFlagRelayRace implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private poles!: InstBatch;
  private rings: InstHandle[] = [];
  private beam: InstHandle | null = null;
  private flags: THREE.Mesh[] = [];
  private flagMats: THREE.MeshBasicMaterial[] = [];
  private flagGeo: THREE.PlaneGeometry | null = null;
  private rival: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX - 12, z: CZ, color: '#f2c230', size: 9 };
  private running = false;
  private raised = [false, false, false, false];
  private breaks = 0;
  private timeLeft = 0;
  private feeCd = 0;
  private beamT = 0;
  private sway = 0;
  private rx = CX + 6;
  private rz = CZ + 7;
  private ryaw = Math.PI;
  private mode: 'patrol' | 'hunt' | 'lower' = 'patrol';
  private target = -1;
  private lowerT = 0;
  private patrolT = 0;
  private patrolX = CX + 6;
  private patrolZ = CZ + 7;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).signalFlagRelayRace = this;
    this.group.name = 'signal-flag-relay-race';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rival = new CharacterModel(MODELS.man);
    this.rival.applyLook(randomLook('gang', false, () => 0.31));
    this.rival.object.position.set(this.rx, GY, this.rz);
    this.rival.object.rotation.y = this.ryaw;
    this.rival.whenReady.then(() => this.rival.play('idle', 0)).catch(() => {});
    this.group.add(this.rival.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.endRun('You are down - chain cut'); });
  }

  private build() {
    this.poles = inst.batch('pole', 4, { owner: this.group });
    for (let i = 0; i < 4; i++) {
      this._q.identity();
      this._p.set(CX + POLE_X[i], GY, CZ);
      this._s.set(0.18, POLE_H, 0.18);
      this._m.compose(this._p, this._q, this._s);
      this.poles.setMatrixAt(i, this._m);
      this.poles.setColorAt(i, new THREE.Color(0xc8cdd4));
    }
    this.flagGeo = new THREE.PlaneGeometry(1.7, 1.05, 6, 2);
    this.flagGeo.translate(0.85, 0, 0);
    for (let i = 0; i < 4; i++) {
      const mat = mats.uniqueBasic({ color: COLORS[i], side: THREE.DoubleSide });
      this.flagMats.push(mat);
      const flag = new THREE.Mesh(this.flagGeo, mat);
      flag.position.set(CX + POLE_X[i] + 0.18, GY + FLAG_Y[0], CZ);
      flag.castShadow = false;
      this.flags.push(flag);
      this.group.add(flag);
      this.rings.push(inst.add('ring', { x: CX + POLE_X[i], y: GY + 0.06, z: CZ, scale: 2.2, color: 0x8a8f96, owner: this.group }));
    }
    this.beam = inst.add('beam', { x: CX - 12, y: GY, z: CZ, sx: 0.7, sy: 7, sz: 0.7, color: 0xf2c230, owner: this.group, visible: false });
    props.add(this.group, 'stall', { x: CX - 9, y: GY, z: CZ + 10, rotY: 0.3, text: 'FLAG RELAY', color: 0xe23b3b });
    props.add(this.group, 'gantry', { x: CX, y: GY, z: CZ - 9, text: 'SIGNAL FLAG RELAY', color: 0xf2c230 });
    props.add(this.group, 'lamp', { x: CX - 16, y: GY, z: CZ + 6, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: CX + 16, y: GY, z: CZ - 4, rotY: -0.6, color: 0x2fbfa8 });
    props.add(this.group, 'crates', { x: CX + 15, y: GY, z: CZ + 10, rotY: 0.4, color: 0x8a5a3a });
    props.add(this.group, 'barrels', { x: CX - 15, y: GY, z: CZ - 4, color: 0x2f8f5b });
    props.add(this.group, 'cones', { x: CX - 18, y: GY, z: CZ + 1, rotY: Math.PI / 2, color: 0xff7a1a });
    this.refreshRings();
  }

  private get next(): number {
    for (let i = 0; i < 4; i++) if (!this.raised[i]) return i;
    return -1;
  }

  private raisedCount(): number {
    let n = 0;
    for (let i = 0; i < 4; i++) if (this.raised[i]) n++;
    return n;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  private refreshRings() {
    const n = this.next;
    for (let i = 0; i < 4; i++) {
      const c = this.raised[i] ? 0x3cdc5a : i === n ? 0xf2c230 : 0x8a8f96;
      this.rings[i]?.setColor(c);
    }
  }

  private begin() {
    if (this.running || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'signal flag relay entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true;
    this.raised = [false, false, false, false];
    this.breaks = 0;
    this.timeLeft = RUN_S;
    this.feeCd = 0;
    this.mode = 'patrol';
    this.target = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'signal-flag-relay', text: 'Raise the 4 flags in order' });
    this.game.hud.toast('FLAG RELAY STARTED', 'Raise flag 1, then 2, 3, 4 - in order');
    this.refreshRings();
  }

  private endRun(reason?: string) {
    if (!this.running && !reason) return;
    this.running = false;
    this.raised = [false, false, false, false];
    this.mode = 'patrol';
    this.target = -1;
    if (reason) this.game.hud.toast('FLAG RELAY OVER', reason);
    this.setHud('');
    this.refreshRings();
  }

  busy() { return this.running; }

  private breakChain(from: number, why: string) {
    if (!this.running) return;
    let any = false;
    for (let i = from; i < 4; i++) if (this.raised[i]) { this.raised[i] = false; any = true; }
    if (!any) return;
    this.breaks++;
    if (this.feeCd <= 0) {
      this.feeCd = 12;
      takeUpTo(this.game, PAY.petty, 'broken flag chain');
    }
    this.game.hud.toast('CHAIN BROKEN', `${why} - ${PAY.petty} dollars, rebuild in order`);
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'signal-flag-relay', text: why });
    this.refreshRings();
  }

  private raiseFlag(i: number) {
    if (!this.running) return;
    const n = this.next;
    if (i !== n) {
      this.breakChain(0, `Wrong flag ${i + 1} - flag ${n + 1} first`);
      return;
    }
    this.raised[i] = true;
    this.beamT = 0.7;
    this.beam?.setTRS(CX + POLE_X[i], GY, CZ, 0.7, 7, 0.7);
    this.beam?.setVisible(true);
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'signal-flag-relay', text: `Flag ${i + 1} up` });
    if (this.next === -1) {
      this.finish();
      return;
    }
    this.game.hud.toast(`FLAG ${i + 1} UP`, `Relay fires - raise flag ${this.next + 1} next`);
    this.refreshRings();
  }

  private finish() {
    const clean = this.breaks === 0;
    const amount = clean ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount, reason: clean ? 'clean flag relay' : 'flag relay' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'signal-flag-relay' });
    this.game.hud.toast(clean ? 'PERFECT CHAIN' : 'CHAIN COMPLETE', `+${amount} dollars${clean ? ' - no breaks' : ''}`);
    this.running = false;
    this.raised = [false, false, false, false];
    this.mode = 'patrol';
    this.setHud('');
    this.refreshRings();
  }

  private updateRival(dt: number) {
    const m = this.rival.object;
    if (!this.running) {
      this.patrolT -= dt;
      if (this.patrolT <= 0) {
        this.patrolT = 5 + Math.random() * 4;
        this.patrolX = CX - 14 + Math.random() * 28;
        this.patrolZ = CZ - 4 + Math.random() * 14;
      }
      this.moveRival(this.patrolX, this.patrolZ, 1.6, dt);
      return;
    }
    if (this.mode === 'hunt' && this.target >= 0) {
      if (!this.raised[this.target]) { this.mode = 'patrol'; this.target = -1; return; }
      const tx = CX + POLE_X[this.target], tz = CZ;
      if (Math.hypot(tx - this.rx, tz - this.rz) < 1.4) {
        this.mode = 'lower';
        this.lowerT = 0.9;
      } else this.moveRival(tx, tz, 3.4, dt);
      return;
    }
    if (this.mode === 'lower' && this.target >= 0) {
      this.ryaw = Math.atan2(CX + POLE_X[this.target] - this.rx, CZ - this.rz);
      this.lowerT -= dt;
      if (this.lowerT <= 0) {
        const t = this.target;
        this.mode = 'patrol';
        this.target = -1;
        this.breakChain(t, `Rival dropped flag ${t + 1}`);
      }
      if (this.rival.ready) this.rival.play('walk', 0.2);
      return;
    }
    if (this.raisedCount() >= 2) {
      let best = -1;
      for (let i = 3; i >= 0; i--) if (this.raised[i]) { best = i; break; }
      if (best >= 0) {
        this.mode = 'hunt';
        this.target = best;
        return;
      }
    }
    this.patrolT -= dt;
    if (this.patrolT <= 0) {
      this.patrolT = 4 + Math.random() * 3;
      this.patrolX = CX - 12 + Math.random() * 24;
      this.patrolZ = CZ - 3 + Math.random() * 12;
    }
    this.moveRival(this.patrolX, this.patrolZ, 2.2, dt);
  }

  private moveRival(tx: number, tz: number, speed: number, dt: number) {
    const dx = tx - this.rx, dz = tz - this.rz;
    const d = Math.hypot(dx, dz);
    if (d > 0.2) {
      this.rx += (dx / d) * speed * dt;
      this.rz += (dz / d) * speed * dt;
      this.ryaw = Math.atan2(dx, dz);
    }
    const m = this.rival.object;
    m.position.set(this.rx, GY, this.rz);
    m.rotation.y = this.ryaw;
    if (this.rival.ready) this.rival.locomote(d > 0.2 ? speed : 0);
    this.rival.update(dt);
  }

  private offer() {
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if (!this.running) {
      if (!this.open()) return;
      const dx = p.x - (CX - 9), dz = p.z - (CZ + 10);
      if (dx * dx + dz * dz < 25) {
        interact.offer({ id: 'signal-flag-stall', x: CX - 9, y: GY + 1, z: CZ + 10, r: 5, priority: 4, label: `Flag relay - ${PAY.petty} dollars entry, 4 minutes`, act: () => this.start() });
      }
      return;
    }
    for (let i = 0; i < 4; i++) {
      const dx = p.x - (CX + POLE_X[i]), dz = p.z - CZ;
      if (dx * dx + dz * dz >= 10.2 || this.raised[i]) continue;
      const isNext = i === this.next;
      interact.offer({
        id: `signal-flag-${i}`, x: CX + POLE_X[i], y: GY + 1, z: CZ, r: 3.2, priority: 7, hold: 1.2,
        label: isNext ? `Raise flag ${i + 1} - hold` : `Flag ${i + 1} - flag ${this.next + 1} first`,
        act: () => this.raiseFlag(i),
      });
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
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    this.sway += d * 2.2;
    for (let i = 0; i < 4; i++) {
      const f = this.flags[i];
      if (!f) continue;
      const target = GY + (this.raised[i] ? FLAG_Y[1] : FLAG_Y[0]);
      if (Math.abs(f.position.y - target) > 0.02) f.position.y += (target - f.position.y) * Math.min(1, d * 4);
      f.rotation.y = Math.sin(this.sway + i * 1.3) * 0.25;
      f.rotation.z = Math.sin(this.sway * 1.7 + i) * 0.08;
    }
    if (this.beamT > 0) {
      this.beamT -= dt;
      if (this.beamT <= 0) this.beam?.setVisible(false);
    }
    if (this.running) {
      this.feeCd = Math.max(0, this.feeCd - dt);
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.timeLeft = 0;
        this.game.bus.emit('mission', { kind: 'fail', id: 'signal-flag-relay' });
        this.endRun('Time up - chain incomplete');
        return;
      }
      this.blip.x = CX + POLE_X[this.next];
      this.game.frameBlips.push(this.blip);
      this.setHud(`FLAG CHAIN ${this.raisedCount()}/4 - next ${this.next + 1} - ${Math.ceil(this.timeLeft)}s - breaks ${this.breaks}`);
    } else if (this.open()) {
      const p = this.game.player.position;
      const nearStall = (p.x - (CX - 9)) ** 2 + (p.z - (CZ + 10)) ** 2 < 36;
      this.setHud(nearStall ? `Flag relay - ${PAY.petty} entry - raise 1, 2, 3, 4 in order` : '');
    } else this.setHud('');
    this.offer();
    this.updateRival(d);
  }

  start() { this.begin(); }
  stop() { this.endRun(); }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      chain: this.raisedCount(),
      next: this.next,
      breaks: this.breaks,
      timeLeft: Math.ceil(this.timeLeft),
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    if (this.flagGeo) this.flagGeo.dispose();
    for (const m of this.flagMats) m.dispose();
    this.poles.dispose();
    for (const h of this.rings) h.remove();
    this.beam?.remove();
    this.hud?.remove();
    delete (this.game as any).signalFlagRelayRace;
  }
}
