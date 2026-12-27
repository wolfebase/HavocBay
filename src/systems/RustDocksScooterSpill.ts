import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -480, CZ = -300;
const INTERVAL = 300;
const N = 8;
const KERB_X = -482.3;
const STOP_X = -478.8;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();
const _c = new THREE.Color();
const _brown = new THREE.Color(0xb07a45);
const _amber = new THREE.Color(0xffc53d);
const _green = new THREE.Color(0x3dc96a);

interface Parcel { x: number; z: number; vx: number; vz: number; speed: number; moved: number; yaw: number; state: 'queued' | 'rolling' | 'stopped' | 'lost'; }

export class RustDocksScooterSpill implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: ReturnType<typeof inst.add>;
  private parcels: InstBatch;
  private list: Parcel[] = [];
  private rider: CharacterModel;
  private scooter: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private liveT = 0;
  private duration = 75;
  private nextStart = 0;
  private simAcc = 0;
  private stopped = 0;
  private lost = 0;
  private jobPaid = false;
  private blip = { x: CX, z: CZ, color: '#ffc53d', size: 9 };

  constructor(private game: Game) {
    (game as any).rustDocksScooterSpill = this;
    this.group.name = 'rust-docks-scooter-spill';
    this.liveGroup.name = 'rust-docks-scooter-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.nextStart = game.time + 10;

    // At rest: only the SPILL sign and one ring (radius <= 3 m) at (-480, -300).
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 5.8, rotY: Math.PI, text: 'SPILL', color: 0x2fd8ff });
    // Live-only dressing on the pavement east of street x = -492.
    props.add(this.liveGroup, 'lamp', { x: -478.6, z: -305.5 });
    props.add(this.liveGroup, 'cones', { x: -478.6, z: -295, rotY: Math.PI / 2, color: 0xd8322a });

    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.8, color: 0xffc53d, owner: this.group });
    this.parcels = inst.batch('rust-parcel', N, { owner: this.liveGroup, color: 0xb07a45 });
    this.parcels.visible = false;
    for (let i = 0; i < N; i++) {
      this.list.push({ x: -480.2 + (i % 2) * 0.6, z: -295.2 - i * 1.35, vx: 0, vz: 0, speed: 0, moved: 0, yaw: Math.random() * 0.7 - 0.35, state: 'queued' });
    }
    this.refresh();

    this.rider = new CharacterModel(MODELS.man);
    this.rider.applyLook(randomLook('worker', false, () => 0.45));
    this.rider.object.position.set(-479.2, 0, -293.6);
    this.rider.object.rotation.y = Math.PI;
    this.rider.whenReady.then(() => { if (!this.disposed) this.rider.play('idle', 0); }).catch(() => {});
    this.liveGroup.add(this.rider.object);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy() { return this.live; }
  start() { if (!this.live && !this.disposed) this.startSpill(); }
  stop() { if (this.live) this.endSpill(false); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private snd(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1.2, CZ) }); } catch { /* audio optional */ }
  }

  private startSpill() {
    this.live = true; this.liveT = 0; this.simAcc = 0;
    this.duration = 60 + Math.random() * 30;
    this.stopped = 0; this.lost = 0; this.jobPaid = false;
    for (let i = 0; i < N; i++) {
      const p = this.list[i];
      p.x = -480.2 + (i % 2) * 0.6; p.z = -295.2 - i * 1.35;
      p.vx = 0; p.vz = 0; p.speed = 0; p.moved = 0; p.yaw = Math.random() * 0.7 - 0.35; p.state = 'queued';
    }
    this.liveGroup.visible = true;
    this.parcels.visible = true;
    this.release(this.list[0]);
    this.refresh();
    if (!this.scooter || this.scooter.destroyed) {
      const v = this.game.spawnVehicle('hatchback-sports', new THREE.Vector3(-480.4, 0.9, -293.2), 0.85, 0xff7a1a);
      v.input.handbrake = true;
      v.input.steer = 0.6;
      this.scooter = v;
    }
    this.game.hud.toast('SCOOTER JACK-KNIFED', 'Parcels are chaining down the kerb - stop them before they roll off');
    this.snd('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', 0.6);
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-scooter-spill', text: 'Stop the parcel chain at the kerb' });
  }

  private endSpill(ok: boolean) {
    const was = this.live;
    this.live = false;
    this.nextStart = this.game.time + INTERVAL;
    this.liveGroup.visible = false;
    this.parcels.visible = false;
    this.setHud('');
    this.removeScooter();
    if (!was) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'rust-docks-scooter-spill' });
    this.game.hud.toast(ok ? 'CHAIN STOPPED' : 'TOO MANY OVER THE KERB', `${this.stopped} stopped, ${this.lost} lost`);
  }

  private removeScooter() {
    if (this.scooter && !this.scooter.destroyed && this.game.player.vehicle !== this.scooter) {
      try { this.game.removeVehicle(this.scooter); } catch { /* gone */ }
    }
    this.scooter = null;
  }

  private release(p: Parcel) {
    if (p.state !== 'queued') return;
    p.state = 'rolling';
    p.speed = 1.4;
    p.vx = -0.32 * p.speed; p.vz = -0.95 * p.speed;
    this.snd('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', 0.35);
  }

  private nextRolling(): Parcel | null {
    let best: Parcel | null = null; let bd = Infinity;
    const px = this.game.player.position.x, pz = this.game.player.position.z;
    for (const p of this.list) {
      if (p.state !== 'rolling') continue;
      const d = (p.x - px) ** 2 + (p.z - pz) ** 2;
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  private stopOne(p: Parcel) {
    if (!this.live || p.state !== 'rolling') return;
    p.state = 'stopped';
    p.x = STOP_X; p.z = -296 - this.stopped * 1.15;
    this.stopped++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'parcel stopped at the kerb' });
    this.game.hud.toast('PARCEL STOPPED', `+${PAY.petty} dollars - ${this.stopped} of ${N}`);
    this.snd('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.55);
    this.refresh();
    if (this.stopped >= 6 && !this.jobPaid) {
      this.jobPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six parcels stopped' });
      this.game.hud.toast('CHAIN BROKEN', `Bonus +${PAY.job} dollars`);
    }
    if (this.list.every((x) => x.state === 'stopped' || x.state === 'lost')) this.endSpill(this.stopped >= 6);
  }

  private step(h: number) {
    for (let i = 0; i < N; i++) {
      const p = this.list[i];
      if (p.state !== 'rolling') continue;
      p.speed = Math.min(5.2, p.speed + 0.7 * h);
      const len = Math.hypot(p.vx, p.vz) || 1;
      p.vx = (p.vx / len) * p.speed; p.vz = (p.vz / len) * p.speed;
      p.x += p.vx * h; p.z += p.vz * h;
      p.moved += p.speed * h;
      p.yaw += 0.5 * h;
      if (p.x < KERB_X || p.z < -309.5) {
        p.state = 'lost'; this.lost++; this.liveT += 10;
        this.game.hud.toast('PARCEL OVER THE KERB', 'Costs 10 seconds');
        this.snd('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
        continue;
      }
      if (p.moved > 1.2 && this.list[i + 1] && this.list[i + 1].state === 'queued') this.release(this.list[i + 1]);
      for (const o of this.list) {
        if (o.state === 'queued' && (o.x - p.x) ** 2 + (o.z - p.z) ** 2 < 0.81) this.release(o);
      }
    }
    this.refresh();
    if (this.list.every((x) => x.state === 'stopped' || x.state === 'lost')) this.endSpill(this.stopped >= 6);
  }

  private refresh() {
    for (let i = 0; i < N; i++) {
      const p = this.list[i];
      if (p.state === 'lost') { _p.set(p.x, -5, p.z); _q.identity(); _s.set(1, 1, 1); }
      else {
        const y = p.state === 'rolling' ? 0.32 + Math.min(0.12, p.speed * 0.02) : 0.24;
        _p.set(p.x, y, p.z); _q.setFromEuler(_e.set(p.state === 'rolling' ? 0.06 : 0, p.yaw, p.state === 'rolling' ? -0.06 : 0)); _s.set(1, 1, 1);
      }
      _m.compose(_p, _q, _s);
      this.parcels.setMatrixAt(i, _m);
      _c.copy(p.state === 'rolling' ? _amber : p.state === 'stopped' ? _green : _brown);
      this.parcels.setColorAt(i, _c);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 300 * 300;
    this.group.visible = !far;
    if (far) return;
    if (this.live && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.rider.update(dt);
    if (!this.live && this.game.time >= this.nextStart) this.startSpill();

    if (this.live) {
      const d = Math.min(dt, 0.05);
      this.liveT += d;
      this.simAcc += d;
      while (this.simAcc >= 1 / 30) { this.simAcc -= 1 / 30; this.step(1 / 30); if (!this.live) break; }
      if (!this.live) { this.setHud(''); return; }
      if (this.liveT >= this.duration) { this.endSpill(this.stopped >= 6); return; }
      this.game.frameBlips.push(this.blip);
      this.setHud(`Stop the parcels ${this.stopped}/6 - ${this.lost} over kerb - ${Math.max(0, Math.ceil(this.duration - this.liveT))}s left`);
    } else {
      this.setHud('');
    }

    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!interact || this.game.player.vehicle || this.game.dead) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 64) return;
    const target = this.live ? this.nextRolling() : null;
    if (target && (p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 25) {
      interact.offer({ id: 'rust-docks-scooter-parcel', x: target.x, y: 1, z: target.z, r: 5, priority: 5, hold: 1,
        label: `Stop the parcel - hold, +${PAY.petty} dollars`, act: () => this.stopOne(target) });
    } else if (!this.live) {
      interact.offer({ id: 'rust-docks-scooter-start', x: CX, y: 1, z: CZ, r: 7, priority: 3,
        label: 'Start a scooter spill', act: () => this.startSpill() });
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, stopped: this.stopped, lost: this.lost, liveT: Math.round(this.liveT), duration: Math.round(this.duration), nextStartIn: Math.max(0, Math.round(this.nextStart - this.game.time)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeScooter();
    this.parcels.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).rustDocksScooterSpill;
  }
}

if (!inst.hasKind('rust-parcel')) {
  const geo = new THREE.BoxGeometry(0.62, 0.46, 0.52).toNonIndexed();
  inst.defineKind('rust-parcel', geo, mats.unique({ color: 0xb07a45, roughness: 0.85 }));
}
