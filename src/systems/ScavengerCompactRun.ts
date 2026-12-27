/**
 * S1299 - Scavenger Compact Run. 06:00-14:00 at (-472, -68).
 * Drive the Scavenger garbage truck to 4 blipped dumpsters in order and hold
 * to compact each one (PAY.petty, double under 40 s per leg). A loose bale
 * rolls across the lot every 25 s (hit: -10 s) and a tow ped patrols it
 * (caught within 3 m: -10 s and +25 heat). Finish all 4 in 4 minutes for
 * PAY.big. One truck, one bale, one ped, one blip.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const CX = -472, CZ = -68;
const NEAR = 320;
const OPEN_H = 6, CLOSE_H = 14;
const RUN_SECS = 240, GOAL = 4, HOLD_SECS = 1.5;
const FAST_LEG = 40, COMPACT_RANGE = 7, SLOW_SPEED = 4;
const BALE_EVERY = 25, BALE_COST = 10, TOW_RANGE = 3, TOW_COST = 10, TOW_HEAT = 25;
// Dumpsters stand in the docks yard around the start, every one at least 14 m
// from a road centre line (multiples of 82), so a truck can stop at each one.
const TARGETS: ReadonlyArray<{ x: number; z: number; rx: number; rz: number }> = [
  { x: -462, z: -22, rx: -462, rz: -22 },
  { x: -478, z: -46, rx: -478, rz: -46 },
  { x: -456, z: -60, rx: -456, rz: -60 },
  { x: -440, z: -32, rx: -440, rz: -32 },
];
const TOW_WAYPOINTS: ReadonlyArray<{ x: number; z: number }> = [
  { x: -464, z: -48 }, { x: -448, z: -48 }, { x: -448, z: -32 }, { x: -464, z: -32 },
];
const PAINTS = [0x3a7a3a, 0x2e6b4a, 0x4a7a2e, 0x35705a];

export class ScavengerCompactRun implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private entered = false;
  private timeLeft = 0;
  private idx = 0;
  private legTime = 0;
  private done = 0;
  private best = 0;
  private truck: Vehicle | null = null;
  private dumpsters: THREE.Mesh[] = [];
  private dumpMats: THREE.MeshStandardMaterial[] = [];
  private startRing!: InstHandle;
  private targetRing!: InstHandle;
  private bale: THREE.Mesh;
  private baleActive = false;
  private baleX = 0; private baleZ = 0; private baleVx = 0; private baleVz = 0; private baleAge = 0;
  private baleT = BALE_EVERY;
  private ped: CharacterModel | null = null;
  private pedWp = 0; private pedX = TOW_WAYPOINTS[0].x; private pedZ = TOW_WAYPOINTS[0].z;
  private towCd = 0;
  private hzAcc = 0;
  private blip: Blip = { x: TARGETS[0].rx, z: TARGETS[0].rz, color: '#7dff5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).scavengerCompactRun = this;
    this.group.name = 'scavenger-compact-run';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-scavenger-compact') ?? '{}').best) || 0; } catch { /* first run */ }
    this.buildDumpsters();
    this.startRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: TARGETS[0].rx, y: 0.08, z: TARGETS[0].rz, scale: 3.2, color: 0x7dff5a, owner: this.group, visible: false });
    // One loose bale: a squashed, netted bale of refuse, rolled on its side.
    const baleGeo = new THREE.BoxGeometry(1.4, 1.1, 1.1);
    this.bale = new THREE.Mesh(baleGeo, mats.unique({ color: 0x6b8a3a, roughness: 0.9 }));
    this.bale.castShadow = false; this.bale.visible = false;
    this.group.add(this.bale);
    const ped = new CharacterModel(MODELS.man);
    ped.applyLook(randomLook('worker', false, () => 0.37));
    ped.object.position.set(this.pedX, 0, this.pedZ);
    ped.object.visible = false;
    ped.whenReady.then(() => { if (!this.disposed) ped.play('walk', 0); }).catch(() => {});
    this.ped = ped;
    this.group.add(ped.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#b6ff8a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'the truck rolled without you'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'scavenger', name: 'SCAVENGER', glyph: 'S', bg: '#3a7a3a', rows: () => [
          { t: 'Scavenger Compact Run', s: this.active ? `Dumpster ${this.idx + 1}/${GOAL} - ${Math.ceil(this.timeLeft)}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - ${PAY.petty} dollars a compact, ${PAY.big} dollars for ${GOAL}`, c: '#b6ff8a' },
          { t: 'Start a compact run', s: `${RUN_SECS}s - dodge the bale and the tow ped`, act: () => this.start() },
        ]});
      } catch { /* phone not ready */ }
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildDumpsters(): void {
    for (let i = 0; i < TARGETS.length; i++) {
      const t = TARGETS[i];
      const mat = mats.unique({ color: PAINTS[i], roughness: 0.7, metalness: 0.35 });
      const body = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.5, 1.4), mat);
      body.position.set(t.x, 0.75, t.z);
      body.castShadow = false; body.receiveShadow = true;
      const lid = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.18, 1.5), mats.std({ color: 0x222222, roughness: 0.6, metalness: 0.4 }));
      lid.position.set(t.x, 1.6, t.z);
      lid.castShadow = false;
      this.dumpMats.push(mat);
      this.dumpsters.push(body);
      this.group.add(body); this.group.add(lid);
    }
  }

  private start(): void {
    if (this.active || this.disposed || !this.open() || this.game.dead) return;
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A TRUCK', 'Get into a vehicle first - the Scavenger is at the lot'); return; }
    const kind = 'garbage-truck' in VEHICLE_SPECS ? 'garbage-truck' : 'truck';
    this.clearTruck();
    this.truck = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 5, 0.9, CZ - 3), 0, 0x3a7a3a);
    this.active = true; this.entered = false; this.idx = 0; this.done = 0;
    this.timeLeft = RUN_SECS; this.legTime = 0; this.baleT = BALE_EVERY; this.towCd = 0;
    this.baleActive = false; this.bale.visible = false; this.hzAcc = 0;
    for (let i = 0; i < this.dumpsters.length; i++) {
      this.dumpsters[i].scale.set(1, 1, 1); this.dumpsters[i].position.y = 0.75;
      this.dumpMats[i].color.setHex(PAINTS[i]); this.dumpMats[i].emissive.setHex(0x000000);
    }
    this.targetRing.set(TARGETS[0].rx, 0.08, TARGETS[0].rz, 3.2);
    this.targetRing.setVisible(true); this.startRing.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'scavenger-compact-run', text: `Compact ${GOAL} dumpsters in ${RUN_SECS}s` });
    this.game.hud.toast('COMPACT RUN', 'Get in the Scavenger - follow the green blip');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private clearTruck(): void {
    if (!this.truck || this.truck.destroyed) { this.truck = null; return; }
    if (this.game.player.vehicle !== this.truck) {
      try { this.truck.input.throttle = 0; this.truck.input.steer = 0; this.truck.input.handbrake = true; this.game.removeVehicle(this.truck); } catch { /* gone */ }
    }
    this.truck = null;
  }

  private compact(): void {
    if (!this.active || this.idx >= TARGETS.length) return;
    const fast = this.legTime < FAST_LEG;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.done++;
    const t = TARGETS[this.idx];
    const mesh = this.dumpsters[this.idx];
    mesh.scale.set(1, 0.55, 1); mesh.position.y = 0.42;
    this.dumpMats[this.idx].emissive.setHex(0x2a6a1a);
    this.game.bus.emit('cash', { amount: pay, reason: 'dumpster compacted' });
    this.game.hud.toast('COMPACTED', `+${pay} dollars${fast ? ' - under 40s, double pay' : ''} - ${this.done}/${GOAL}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(t.x, 1.5, t.z) });
    this.idx++; this.legTime = 0;
    if (this.idx >= TARGETS.length) { this.end(true, `all ${GOAL} dumpsters packed`); return; }
    this.targetRing.set(TARGETS[this.idx].rx, 0.08, TARGETS[this.idx].rz, 3.2);
    this.blip.x = TARGETS[this.idx].rx; this.blip.z = TARGETS[this.idx].rz;
  }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    this.baleActive = false; this.bale.visible = false;
    this.targetRing.setVisible(false);
    if (this.ped) this.ped.object.visible = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'scavenger compact run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'scavenger-compact-run', text: why });
      this.game.hud.toast('PACKED AND ROLLING', `+${PAY.big} dollars - ${GOAL}/${GOAL} dumpsters`);
      if (this.done > this.best) { this.best = this.done; try { localStorage.setItem('havocbay-scavenger-compact', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'scavenger-compact-run', text: why });
      this.game.hud.toast('COMPACT RUN OVER', why);
    }
    this.setHud('');
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private spawnBale(): void {
    const fromWest = Math.random() < 0.5;
    this.baleX = fromWest ? CX - 45 : CX + 45;
    this.baleZ = CZ + (Math.random() * 60 - 30);
    this.baleVx = fromWest ? 6 : -6; this.baleVz = (Math.random() - 0.5) * 1.5;
    this.baleAge = 0; this.baleActive = true;
    this.bale.visible = true;
    this.game.hud.toast('SPILLAGE!', 'A loose bale is rolling across the street');
  }

  private updateRun(dt: number): void {
    const truck = this.truck;
    if (!truck || truck.destroyed) { this.end(false, 'the Scavenger is gone'); return; }
    if (!this.entered) {
      if (this.game.player.vehicle === truck) { this.entered = true; this.game.hud.toast('ROLLING', `Compact ${GOAL} dumpsters - hold at each one`); }
      else { this.setHud(`SCAVENGER - get in the truck at ${CX}, ${CZ} - ${this.done}/${GOAL}`); return; }
    }
    if (this.game.player.vehicle !== truck) { this.end(false, 'left the Scavenger'); return; }
    this.timeLeft -= dt; this.legTime += dt;
    if (this.timeLeft <= 0) { this.end(false, 'out of time - the lot went quiet'); return; }
    this.towCd = Math.max(0, this.towCd - dt);
    this.baleT -= dt;
    if (this.baleT <= 0) { this.baleT = BALE_EVERY; if (!this.baleActive) this.spawnBale(); }
    if (this.baleActive) {
      this.baleAge += dt;
      this.baleX += this.baleVx * dt; this.baleZ += this.baleVz * dt;
      this.bale.position.set(this.baleX, 0.6, this.baleZ);
      this.bale.rotation.y += dt * (this.baleVx > 0 ? 2.4 : -2.4);
      this.bale.rotation.z = Math.sin(this.baleAge * 3) * 0.08;
      if (this.baleAge > 14 || Math.abs(this.baleX - CX) > 52) { this.baleActive = false; this.bale.visible = false; }
    }
    this.updateTowPed(dt);
    const t = TARGETS[this.idx];
    if (t) {
      this.blip.x = t.rx; this.blip.z = t.rz;
      this.game.frameBlips.push(this.blip);
      const pv = this.game.player.position;
      const slow = Math.abs(truck.speed) < SLOW_SPEED;
      if ((pv.x - t.x) ** 2 + (pv.z - t.z) ** 2 < COMPACT_RANGE * COMPACT_RANGE && slow && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'scavenger-compact', x: t.x, y: 1, z: t.z, r: COMPACT_RANGE, priority: 5, vehicleOk: true, hold: HOLD_SECS,
          label: `Compact dumpster ${this.idx + 1}/${GOAL} - ${PAY.petty} dollars${this.legTime < FAST_LEG ? ' (double if under 40s)' : ''}`,
          act: () => this.compact(),
        });
      }
    }
    // 1 Hz hazard checks: bale hit and tow catch, cheap and throttled.
    this.hzAcc += dt;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      const pv = this.game.player.position;
      if (this.baleActive && (pv.x - this.baleX) ** 2 + (pv.z - this.baleZ) ** 2 < 2.2 * 2.2) {
        this.baleActive = false; this.bale.visible = false;
        this.timeLeft = Math.max(0, this.timeLeft - BALE_COST);
        this.game.hud.toast('BALE HIT', `-${BALE_COST}s - spilled across the street`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.baleX, 1.5, this.baleZ) });
      }
      if (this.ped && this.towCd <= 0 && (pv.x - this.pedX) ** 2 + (pv.z - this.pedZ) ** 2 < TOW_RANGE * TOW_RANGE) {
        this.towCd = 5;
        this.timeLeft = Math.max(0, this.timeLeft - TOW_COST);
        try { this.game.wanted.addHeat(TOW_HEAT); } catch { /* wanted optional */ }
        this.game.hud.toast('TOW PED!', `-${TOW_COST}s and +${TOW_HEAT} heat - keep rolling`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6, position: new THREE.Vector3(this.pedX, 1.5, this.pedZ) });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`SCAVENGER ${this.done}/${GOAL} - ${mins}:${String(secs).padStart(2, '0')} left - leg ${Math.floor(this.legTime)}s${this.legTime < FAST_LEG ? ' (fast = double)' : ''}${this.baleActive ? ' - BALE!' : ''}${this.towCd > 0 ? ' - TOW!' : ''}`);
  }

  private updateTowPed(dt: number): void {
    if (!this.ped) return;
    this.ped.object.visible = true;
    const wp = TOW_WAYPOINTS[this.pedWp];
    const dx = wp.x - this.pedX, dz = wp.z - this.pedZ;
    const d2 = dx * dx + dz * dz;
    if (d2 < 1) { this.pedWp = (this.pedWp + 1) % TOW_WAYPOINTS.length; return; }
    const d = Math.sqrt(d2);
    this.pedX += (dx / d) * 2.3 * dt; this.pedZ += (dz / d) * 2.3 * dt;
    this.ped.object.position.set(this.pedX, 0, this.pedZ);
    this.ped.object.rotation.y = Math.atan2(dx, dz);
    this.ped.update(dt);
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (!this.active) {
      if (this.ped) this.ped.object.visible = false;
      this.startRing.setVisible(this.open() && !this.game.dead);
      this.targetRing.setVisible(false);
      const p = this.game.player.position;
      if (this.open() && this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'scavenger-compact-start', x: CX, y: 1, z: CZ, r: 9, priority: 5, vehicleOk: true,
          label: `Scavenger Compact Run - ${GOAL} dumpsters in ${RUN_SECS}s, ${PAY.petty} dollars each, ${PAY.big} dollars to finish`,
          act: () => this.start(),
        });
        this.setHud(`SCAVENGER - compact ${GOAL} dumpsters, ${PAY.big} dollars${this.best ? ` (best ${this.best})` : ''}`);
      } else this.setHud(this.open() ? '' : 'SCAVENGER - open 06:00-14:00');
      return;
    }
    this.updateRun(dt);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, done: this.done, idx: this.idx,
      timeLeft: Math.ceil(this.timeLeft), entered: this.entered, bale: this.baleActive,
      towCd: Math.ceil(this.towCd), open: this.open(), best: this.best,
      truck: !!this.truck && !this.truck.destroyed,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.clearTruck();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const m of this.dumpMats) m.dispose();
    this.startRing.remove(); this.targetRing.remove();
    this.hud?.remove();
    delete (this.game as any).scavengerCompactRun;
  }
}
