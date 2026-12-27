/**
 * S842 - Tow Driver Night Recovery. Hook it, haul it, hide it.
 * Night-only (19:00-23:00) recovery shift at the tow yard (-205, -94),
 * start from the yard, then hook 5 blipped wrecks in order inside 4 minutes.
 * Hold 1 s to hook each wreck (from a vehicle, phone-friendly); each banked
 * haul pays PAY.petty. A hot wreck (35%) still has its key in: hold 1 s to
 * kill the engine first, or a 15 s alarm timer raises heat by 50. A clean
 * haul (20%) pays double. Finishing all 5 pays PAY.job. Builds on the
 * TowFleet / TowDriver systems when they are present (queried with ?.),
 * otherwise falls back to its own truck-flat via game.spawnVehicle.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const YARD = { x: -205, z: -94 }; // pavement, 12 m south of the street z = -82
const TRUCK = { x: -214, z: -89.75 }; // kerb bay only, never on the street line
const OPEN_HOUR = 19;
const CLOSE_HOUR = 23;
const DURATION = 240;
const WRECK_COUNT = 5;
const HOOK_HOLD = 1;
const KILL_HOLD = 1;
const HOT_CHANCE = 0.35;
const CLEAN_CHANCE = 0.2;
const HOT_ALARM = 15;
const REACH = 9;
const NEAR = 320;
const TOW_KIND = 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'truck';
const ROAD_LINES = [-410, -328, -246, -164, -82, 0, 82, 164, 246, 328, 410];

interface Wreck {
  x: number; z: number; yaw: number;
  hot: boolean; killed: boolean; alarm: number; alarmed: boolean;
  clean: boolean; hooked: boolean;
}

export class TowDriverNightRecovery implements System {
  static anchor = { x: YARD.x, z: YARD.z, r: 140 };

  private group = new THREE.Group();
  private phase: 'idle' | 'toWreck' | 'hauling' = 'idle';
  private wrecks: Wreck[] = [];
  private idx = 0;
  private deadline = 0;
  private hauled = 0;
  private truck: any = null;
  private ring: InstHandle;
  private wreckBody: InstHandle;
  private wreckCabin: InstHandle;
  private yardRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private visible = false;
  private disposed = false;
  private acc = 0;
  private completions = 0;

  constructor(private game: Game) {
    (game as any).towDriverNightRecovery = this;
    this.group.name = 'tow-driver-night-recovery';
    this.buildYard();
    this.ring = inst.add('ring', { x: YARD.x, y: 0.06, z: YARD.z, scale: 4, color: 0xffd23f, owner: this.group, visible: false });
    this.wreckBody = inst.add('box', { x: 0, y: 0.55, z: 0, sx: 1.9, sy: 0.65, sz: 4.4, color: 0x8a4a2a, owner: this.group, visible: false });
    this.wreckCabin = inst.add('box', { x: 0, y: 1.1, z: 0, sx: 1.7, sy: 0.55, sz: 2.1, color: 0x3a3f47, owner: this.group, visible: false });
    this.yardRing = inst.add('ring', { x: YARD.x, y: 0.06, z: YARD.z, scale: 5, color: 0x3cdc5a, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.gfx.scene.add(this.group);
    this.spawnTruck();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'RECOVERY LOST', 'You went down mid-shift'); });
  }

  debug() {
    let fleet: unknown = null;
    let driver: unknown = null;
    try { fleet = this.game.feature<any>('TowFleet')?.debug?.() ?? null; } catch { /* streamed out */ }
    try { driver = this.game.feature<any>('TowDriver')?.debug?.() ?? null; } catch { /* streamed out */ }
    return {
      active: this.phase !== 'idle',
      visible: this.visible,
      phase: this.phase,
      wreck: this.wrecks.length ? this.idx + 1 : 0,
      of: WRECK_COUNT,
      hauled: this.hauled,
      hot: this.phase !== 'idle' && this.wrecks[this.idx]?.hot === true,
      completions: this.completions,
      fleet: fleet ? (fleet as any).active === true : null,
      driver: driver ? (driver as any).active === true : null,
    };
  }

  busy(): boolean { return this.phase !== 'idle'; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  private buildYard() {
    // No slab, stripe or roof: one sign and a lamp on the pavement; wrecks are run-only.
    props.add(this.group, 'sign', { x: YARD.x, z: YARD.z, rotY: 0, text: 'NIGHT\nTOW', color: 0xffc93a });
    props.add(this.group, 'lamp', { x: YARD.x + 2.5, z: YARD.z });
  }

  private spawnTruck() {
    if (this.truck && !this.truck.destroyed && this.game.vehicles.includes(this.truck)) return;
    try {
      const v: any = this.game.spawnVehicle(TOW_KIND, new THREE.Vector3(TRUCK.x, 0.9, TRUCK.z), Math.PI / 2, 0xff8a1e);
      if (!v) return;
      v.input.handbrake = true;
      const boom = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 3.6), mats.std({ color: 0xffc93a, roughness: 0.5, metalness: 0.4 }));
      boom.position.set(-0.9, 1.55, -1.7);
      boom.rotation.x = -0.45;
      boom.castShadow = false;
      v.mesh.add(boom);
      this.truck = v;
    } catch { this.truck = null; }
  }

  private pickWrecks(): Wreck[] {
    const out: Wreck[] = [];
    for (let n = 0; n < WRECK_COUNT; n++) {
      let picked: Wreck | null = null;
      for (let tries = 0; tries < 40 && !picked; tries++) {
        const horiz = Math.random() < 0.5;
        const line = ROAD_LINES[Math.floor(Math.random() * ROAD_LINES.length)];
        const along = -492 + Math.random() * 984;
        const lane = (Math.random() < 0.5 ? 1 : -1) * 2.2;
        const x = horiz ? along : line + lane;
        const z = horiz ? line + lane : along;
        const dYard = Math.hypot(x - YARD.x, z - YARD.z);
        if (dYard < 55 || dYard > 175) continue;
        if (out.some((w) => Math.hypot(w.x - x, w.z - z) < 40)) continue;
        picked = {
          x, z, yaw: horiz ? Math.PI / 2 : 0,
          hot: Math.random() < HOT_CHANCE, killed: false, alarm: HOT_ALARM, alarmed: false,
          clean: Math.random() < CLEAN_CHANCE, hooked: false,
        };
      }
      if (!picked) {
        const a = (n / WRECK_COUNT) * Math.PI * 2;
        picked = {
          x: YARD.x + Math.cos(a) * 90, z: YARD.z + Math.sin(a) * 90, yaw: a,
          hot: Math.random() < HOT_CHANCE, killed: false, alarm: HOT_ALARM, alarmed: false,
          clean: Math.random() < CLEAN_CHANCE, hooked: false,
        };
      }
      out.push(picked);
    }
    return out;
  }

  private startRecovery() {
    if (this.phase !== 'idle' || !this.open()) return;
    this.wrecks = this.pickWrecks();
    this.idx = 0;
    this.hauled = 0;
    this.deadline = this.game.time + DURATION;
    this.phase = 'toWreck';
    this.showWreck();
    this.game.bus.emit('mission', { kind: 'start', id: 'tow-night-recovery', text: 'Night recovery: hook 5 wrecks' });
    this.game.bus.emit('toast', { big: 'NIGHT RECOVERY', small: `${WRECK_COUNT} wrecks · ${DURATION}s · follow the blip, hold to hook` });
  }

  private current(): Wreck | undefined { return this.wrecks[this.idx]; }

  private showWreck() {
    const w = this.current();
    if (!w) { this.ring.setVisible(false); this.wreckBody.setVisible(false); this.wreckCabin.setVisible(false); return; }
    const hot = w.hot && !w.killed;
    this.ring.set(w.x, 0.06, w.z, 4 + Math.sin(this.game.time * 3) * 0.4);
    this.ring.setColor(this.phase === 'hauling' ? 0x3cdc5a : hot ? 0xff3344 : 0xff8a1e);
    this.ring.setVisible(true);
    this.wreckBody.setTRS(w.x, 0.55, w.z, 1.9, 0.65, 4.4, w.yaw);
    this.wreckBody.setVisible(true);
    this.wreckCabin.setTRS(w.x, 1.1, w.z, 1.7, 0.55, 2.1, w.yaw);
    this.wreckCabin.setVisible(true);
    this.yardRing.setVisible(this.phase === 'hauling');
  }

  private killEngine() {
    const w = this.current();
    if (!w || !w.hot || w.killed) return;
    w.killed = true;
    this.game.bus.emit('toast', { big: 'ENGINE KILLED', small: 'Key pulled - the wreck is cold, hook it now' });
    this.showWreck();
  }

  private hook() {
    const w = this.current();
    if (!w || this.phase !== 'toWreck') return;
    if (w.hot && !w.killed) return; // kill offer takes priority until the engine is cold
    w.hooked = true;
    this.phase = 'hauling';
    this.showWreck();
    this.game.bus.emit('toast', { big: 'HOOKED', small: 'Haul it back to the yard at (-205, -94)' });
  }

  private deliver() {
    const w = this.current();
    if (!w) return;
    const clean = w.clean && !w.alarmed;
    const pay = clean ? PAY.petty * 2 : PAY.petty;
    this.hauled++;
    this.game.bus.emit('cash', { amount: pay, reason: 'night recovery haul' });
    this.game.bus.emit('toast', {
      big: clean ? 'CLEAN HAUL BANKED' : 'WRECK BANKED',
      small: `+${pay} dollars${clean ? ' (clean double)' : ''} · ${this.hauled}/${WRECK_COUNT}`,
    });
    this.idx++;
    if (this.idx >= this.wrecks.length) {
      this.end(true, 'RECOVERY COMPLETE', `All ${WRECK_COUNT} hauled · +${PAY.job} dollars job payout`);
      return;
    }
    this.phase = 'toWreck';
    this.showWreck();
  }

  private end(win: boolean, big: string, small: string) {
    const wasLive = this.phase !== 'idle';
    this.phase = 'idle';
    this.wrecks = [];
    this.idx = 0;
    this.hauled = 0;
    this.ring.setVisible(false);
    this.wreckBody.setVisible(false);
    this.wreckCabin.setVisible(false);
    this.yardRing.setVisible(false);
    if (!wasLive) return;
    if (win) {
      this.completions++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'night recovery job' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tow-night-recovery' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tow-night-recovery' });
    }
    this.game.bus.emit('toast', { big, small });
  }

  private offer(o: Record<string, unknown>) {
    const it = (this.game as any).interact;
    if (it && typeof it.offer === 'function') it.offer(o);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - YARD.x) ** 2 + (cam.z - YARD.z) ** 2 > NEAR * NEAR;
    const p = this.game.player.position;
    const near = Math.hypot(p.x - YARD.x, p.z - YARD.z) < NEAR;
    this.visible = near || this.phase !== 'idle';
    if (!this.visible) this.group.visible = false;
    else this.group.visible = !camFar || this.phase !== 'idle';
    if (camFar && this.phase === 'idle') { this.setHud(''); return; }
    if (!near && this.phase === 'idle' && !this.open()) { this.setHud(''); return; }

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; if (this.phase === 'idle' && this.open()) this.spawnTruck(); }

    if (!this.open() && this.phase !== 'idle') {
      this.end(false, 'YARD CLOSED', 'The 19:00-23:00 recovery window has ended');
    }

    const left = Math.max(0, Math.ceil(this.deadline - this.game.time));
    if (this.phase !== 'idle' && this.game.time > this.deadline) {
      this.end(false, 'RECOVERY FAILED', `Only ${this.hauled} of ${WRECK_COUNT} hauled in ${DURATION}s`);
    }

    let text = '';
    if (this.phase === 'idle') {
      const d = Math.hypot(p.x - YARD.x, p.z - YARD.z);
      if (d < 12) {
        if (this.open()) {
          this.offer({
            id: 'tow-night-start', x: YARD.x, y: 1.2, z: YARD.z, r: 12, priority: 4, vehicleOk: true,
            label: `Start night recovery - ${WRECK_COUNT} wrecks, ${DURATION}s, +${PAY.job} dollars`,
            act: () => this.startRecovery(),
          });
          text = `NIGHT RECOVERY OPEN · ${WRECK_COUNT} WRECKS · +${PAY.job} DOLLARS`;
        } else {
          text = 'NIGHT RECOVERY CLOSED · OPENS 19:00';
        }
      }
    } else {
      const w = this.current();
      if (!w) { this.end(false, 'RECOVERY LOST', 'Wreck list ran out'); return; }
      const v: any = this.game.player.vehicle;
      const inVehicle = !!v && !v.destroyed;
      const distW = Math.hypot((v ?? p).x - w.x, (v ?? p).z - w.z);
      const distYard = Math.hypot((v ?? p).x - YARD.x, (v ?? p).z - YARD.z);

      if (this.phase === 'toWreck') {
        this.game.frameBlips.push({ x: w.x, z: w.z, color: w.hot && !w.killed ? '#ff3344' : '#ff8a1e', size: 11 });
        if (w.hot && !w.killed && distW < 12) {
          w.alarm -= dt;
          if (w.alarm <= 0 && !w.alarmed) {
            w.alarmed = true;
            this.game.wanted.addHeat(50);
            this.game.bus.emit('toast', { big: 'HOT WRECK SPOTTED', small: 'The running engine drew heat - +50 heat' });
          }
          text = `WRECK ${this.idx + 1}/${WRECK_COUNT} · HOT ENGINE · KILL IT IN ${Math.max(0, Math.ceil(w.alarm))}s · ${left}s`;
        } else {
          text = `WRECK ${this.idx + 1}/${WRECK_COUNT} · ${Math.round(distW)}m · ${left}s${distW < REACH && inVehicle ? ' · HOLD TO HOOK' : ''}`;
        }
        if (distW < REACH && inVehicle) {
          if (w.hot && !w.killed) {
            this.offer({
              id: 'tow-night-kill', x: w.x, y: 1.2, z: w.z, r: REACH, priority: 6, hold: KILL_HOLD, vehicleOk: true,
              label: 'Kill the hot engine - hold 1 s', act: () => this.killEngine(),
            });
          } else {
            this.offer({
              id: 'tow-night-hook', x: w.x, y: 1.2, z: w.z, r: REACH, priority: 5, hold: HOOK_HOLD, vehicleOk: true,
              label: 'Hook the wreck - hold 1 s', act: () => this.hook(),
            });
          }
        }
      } else {
        this.game.frameBlips.push({ x: YARD.x, z: YARD.z, color: '#3cdc5a', size: 11 });
        text = `HAULING ${this.idx + 1}/${WRECK_COUNT} · YARD ${Math.round(distYard)}m · ${left}s`;
        if (inVehicle && distYard < 6.5 && Math.abs(v.speed ?? 0) < 8) this.deliver();
      }
      this.showWreck();
    }
    this.setHud(text);
  }

  dispose() {
    this.disposed = true;
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
    this.ring.remove();
    this.wreckBody.remove();
    this.wreckCabin.remove();
    this.yardRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).towDriverNightRecovery;
  }
}
