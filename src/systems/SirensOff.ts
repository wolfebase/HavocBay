import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -140, CZ = -96;
const FAR = 420;
const RUN_TIME = 240;
const COUNT = 4;
const RAM_DIST = 3.2;
const BASE_SPEED = 12;

interface Cop {
  v: Vehicle;
  owned: boolean;
  gx: number; gz: number; heading: number;
  speed: number; slowedSpeed: number;
  cracked: boolean;
  penaltyCd: number;
}

export class SirensOff implements System {
  static anchor = { x: CX, z: CZ, r: 100 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3344', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private cops: Cop[] = [];
  private idx = 0;
  private timeLeft = 0;
  private crackedCount = 0;
  private disposed = false;
  private phoneRegistered = false;

  constructor(private game: Game) {
    (game as any).sirensOff = this;
    this.group.name = 'sirens-off';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 6, color: 0xff3344, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 26, sz: 1.6, color: 0xff3344, owner: this.group });
    this.ring.setVisible(false); this.beam.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9a9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('Wiped out'); });
    this.registerPhone();
  }

  busy(): boolean { return this.active; }

  debug() {
    const cur = this.cops[this.idx];
    return {
      active: this.active, visible: this.group.visible || this.active,
      idx: this.idx, cracked: this.crackedCount, timeLeft: Math.ceil(this.timeLeft),
      open: this.openNow(), targets: this.cops.length,
      currentSpeed: cur ? Math.round(cur.speed * 10) / 10 : 0,
      wanted: this.game.wanted?.level ?? 0,
    };
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 1; }

  private buildDressing() {
    for (let i = 0; i < 4; i++) {
      props.add(this.group, 'barrier', { x: CX - 7.5 + i * 5, z: CZ + 4, rotY: i % 2 ? 0.15 : -0.12, color: 0xff3344 });
    }
    props.add(this.group, 'sign', { x: CX, z: CZ - 4.6, rotY: Math.PI, text: 'SIRENS\nOFF', color: 0xff3344 });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ - 4 });
    props.add(this.group, 'crates', { x: CX + 8, z: CZ - 4.5, rotY: 0.3, color: 0xff3344 });
    props.add(this.group, 'stall', { x: CX + 6, z: CZ - 6, rotY: -0.4, text: 'PATROL', color: 0xff3344 });
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function' || this.phoneRegistered) return;
    this.phoneRegistered = true;
    phone.registerApp({
      key: 'sirens', name: 'SIRENS OFF', glyph: 'S', bg: '#8a1020',
      rows: () => [
        { t: 'Sirens Off', s: this.active ? `Siren ${Math.min(this.idx + 1, COUNT)}/4 - ${Math.ceil(this.timeLeft)}s` : this.openNow() ? `19:00-01:00 - ${PAY.job} dollars` : 'Closed - 19:00-01:00', c: '#ff6677' },
        { t: 'Start siren chase', s: 'Ram 4 siren cars in your car', act: () => this.start() },
      ],
    });
  }

  private realSirens(): Vehicle[] {
    const all: Vehicle[] | undefined = (this.game as any).vehicles;
    if (!Array.isArray(all)) return [];
    const pv = this.game.player.vehicle;
    return all.filter((v) => v && v.siren && !v.destroyed && v !== pv)
      .filter((v) => { const dx = v.position.x - CX, dz = v.position.z - CZ; return dx * dx + dz * dz < 220 * 220; })
      .sort((a, b) => a.position.distanceToSquared(this.game.player.position) - b.position.distanceToSquared(this.game.player.position));
  }

  private start() {
    if (this.active || !this.openNow() || !this.game.player.vehicle || this.game.dead) return;
    this.clearCops();
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    const real = this.realSirens();
    const p = this.game.player.position;
    const used = new Set<Vehicle>();
    for (let i = 0; i < COUNT; i++) {
      let v: Vehicle | null = null; let owned = false;
      if (i < real.length && !used.has(real[i])) { v = real[i]; used.add(v); }
      else {
        const ang = (i / COUNT) * Math.PI * 2 + 0.4;
        const x = CX + Math.cos(ang) * (30 + i * 4), z = CZ + Math.sin(ang) * (30 + i * 4);
        try { v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), Math.atan2(CX - x, CZ - z), 0x2244aa); owned = true; }
        catch { continue; }
      }
      if (!v || v.destroyed) continue;
      v.siren = true; v.driver = 'ai';
      v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
      const speed = BASE_SPEED + i * 1.5;
      this.cops.push({
        v, owned, gx: v.position.x, gz: v.position.z,
        heading: Math.atan2(p.x - v.position.x, p.z - v.position.z),
        speed, slowedSpeed: speed - 1, cracked: false, penaltyCd: 0,
      });
    }
    if (this.cops.length < COUNT) { this.clearCops(); this.game.hud.toast('NO PATROL AVAILABLE', 'Try again in a moment'); return; }
    this.active = true; this.idx = 0; this.timeLeft = RUN_TIME; this.crackedCount = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'sirens-off', text: 'Kill 4 sirens: ram each cop car in your own car' });
    this.game.hud.toast('SIRENS OFF', `Ram 4 siren cars in ${RUN_TIME / 60} minutes - ${PAY.job} dollars if all go silent`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55 });
    this.registerPhone();
  }

  private moveCop(c: Cop, dt: number) {
    const pv = this.game.player.vehicle; if (!pv) return;
    const dx = pv.position.x - c.gx, dz = pv.position.z - c.gz;
    const dist = Math.hypot(dx, dz);
    if (dist > 4.5) {
      const want = Math.atan2(dx, dz);
      let dh = want - c.heading;
      while (dh > Math.PI) dh -= Math.PI * 2;
      while (dh < -Math.PI) dh += Math.PI * 2;
      c.heading += dh * Math.min(1, dt * 2.2);
      const step = Math.min(c.speed * dt, dist - 4.5);
      c.gx += Math.sin(c.heading) * step; c.gz += Math.cos(c.heading) * step;
    }
    const half = c.heading / 2;
    c.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    c.v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    c.v.body.setRotation({ x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }, true);
    c.v.body.setTranslation({ x: c.gx, y: 0.9, z: c.gz }, true);
    c.v.body.wakeUp();
    c.v.speed = dist > 4.5 ? c.speed : 0;
  }

  private crack(c: Cop) {
    c.cracked = true; c.speed = c.slowedSpeed;
    c.v.siren = false; c.v.speed = 0;
    c.v.input.throttle = 0; c.v.input.steer = 0; c.v.input.handbrake = true;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.crackedCount++;
    this.game.bus.emit('cash', { amount: pay, reason: 'siren cracked' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'sirens-off', text: `Siren ${this.crackedCount}/4 killed - speed -1 m/s` });
    this.game.hud.toast('SIREN CRACKED', `+${pay} dollars - cop slowed by 1 m/s${wanted ? ' (wanted +25%)' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/coin_001.ogg', { volume: 0.5 });
    this.idx++;
    if (this.idx >= COUNT) this.finish();
  }

  private penalty(c: Cop) {
    this.timeLeft = Math.max(1, this.timeLeft - 10);
    this.game.hud.toast('SIREN STILL LIVE', '-10 seconds - ram it while moving, do not let it reach you stopped');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
    const pv = this.game.player.vehicle;
    if (pv) {
      const dx = c.gx - pv.position.x, dz = c.gz - pv.position.z;
      const d = Math.hypot(dx, dz) || 1;
      c.gx += (dx / d) * 14; c.gz += (dz / d) * 14;
    }
    c.penaltyCd = 6;
  }

  private finish() {
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'all sirens off' });
    try { this.game.wanted?.addHeat?.(-100); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'sirens-off', text: 'All 4 sirens silent - one star cleared' });
    this.game.hud.toast('ALL SIRENS OFF', `+${PAY.job} dollars and one star cleared`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.65 });
    this.endRun();
  }

  private fail(reason: string) {
    if (!this.active) return;
    this.game.hud.toast('SIRENS OFF FAILED', reason);
    this.game.bus.emit('mission', { kind: 'fail', id: 'sirens-off' });
    this.endRun();
  }

  private endRun() {
    this.active = false; this.idx = 0; this.timeLeft = 0;
    this.clearCops();
    this.ring.setVisible(false); this.beam.setVisible(false);
    this.setHud('');
  }

  private clearCops() {
    for (const c of this.cops) {
      if (c.owned) {
        if (!c.v.destroyed && this.game.player.vehicle !== c.v) {
          try { this.game.removeVehicle(c.v); } catch { /* already gone */ }
        }
      } else {
        try { c.v.input.handbrake = false; c.v.input.throttle = 0; c.v.input.steer = 0; c.v.body?.wakeUp?.(); } catch { /* borrowed unit */ }
      }
    }
    this.cops = [];
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > FAR * FAR;
    this.group.visible = !far || this.active;
    if (!this.active) {
      if (far) { this.ring.setVisible(false); this.beam.setVisible(false); return; }
      const p = this.game.player.position;
      const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25 * 25;
      const open = this.openNow();
      this.ring.setVisible(near); this.ring.setColor(open ? 0xff3344 : 0x888888);
      if (near && open && this.game.player.vehicle && !this.game.dead) {
        this.ring.set(CX, 0.05, CZ, 6 + Math.sin(this.game.time * 3) * 0.6);
        (this.game as any).interact?.offer({
          id: 'sirens-off-start', x: CX, y: 1, z: CZ, r: 25, priority: 3, vehicleOk: true,
          label: `Start Sirens Off - ram 4 siren cars, ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud('SIRENS OFF: ram each cop car in your car to kill its siren');
      } else if (near && !open) {
        this.setHud(`Sirens Off runs 19:00-01:00 (now ${Math.floor(this.game.gfx.timeOfDay)}:00) - bring your own car`);
      } else this.setHud('');
      this.beam.setVisible(false);
      return;
    }

    const pv = this.game.player.vehicle;
    if (!pv || this.game.dead) { this.fail('You left your car'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.fail('Out of time - sirens kept chasing'); return; }

    const cur = this.cops[this.idx];
    if (!cur || cur.cracked || cur.v.destroyed) { if (!cur || cur?.v.destroyed) this.endRun(); return; }
    if (cur.penaltyCd > 0) cur.penaltyCd -= dt;
    this.moveCop(cur, dt);
    const d = Math.hypot(pv.position.x - cur.gx, pv.position.z - cur.gz);
    if (d < RAM_DIST) {
      if (Math.abs(pv.speed) >= 1.5) this.crack(cur);
      else if (cur.penaltyCd <= 0) this.penalty(cur);
    }
    if (!this.active) return; // crack() may have finished the run
    this.blip.x = cur.gx; this.blip.z = cur.gz;
    this.game.frameBlips.push(this.blip);
    this.ring.set(cur.gx, 0.06, cur.gz, 3.4); this.ring.setColor(0xff3344); this.ring.setVisible(true);
    this.beam.setTRS(cur.gx, 0, cur.gz, 1.6, 26, 1.6); this.beam.setColor(0xff3344); this.beam.setVisible(true);
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    this.setHud(`SIRENS OFF ${this.crackedCount}/4 - siren ${Math.min(this.idx + 1, COUNT)} - ${Math.ceil(this.timeLeft)}s - ${Math.round(d)} m${wanted ? ' - wanted +25%' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.endRun();
    this.hud?.remove();
    this.ring?.remove(); this.beam?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).sirensOff;
  }
}
