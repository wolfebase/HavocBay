/**
 * S1341 Storm Cell Getaway - hide in the lightning, pay the strike risk.
 * Two systems colliding: police heat and a moving storm. At night (18:00-24:00),
 * in a car with at least 1 star of wanted, an offer arms a 4-minute getaway.
 * One lightning cell (ring) drifts across the district around (-12, -340).
 * Idle first impression: only one small sign on the pavement at (-12, -340).
 * Poles, box props and the ring are run-only (visible only while active).
 * Inside the cell heat falls 10 per 2 s, but a strike landing within 15 m of
 * the player costs 10 s and +25 heat. Clear ground is safe but heat stays.
 * Shed every star inside the cell to pay PAY.big. Up to 2 pursuer cars circle
 * the cell edge. Real weather feeds strike rate when (game as any).weather
 * reports storm; otherwise a local night flag keeps the cell live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = -12, CZ = -340; // start sign on the pavement, 12 m off street x=0
const NEAR = 320;
const CELL_R = 28;
const CELL_HALF = 125; // cell centre stays within CX+-CELL_HALF, CZ+-CELL_HALF
const TOTAL_S = 240;
const STRIKE_RANGE = 8; // the red ring shows the spot 1.8 s before
const WARN_S = 1.8;
const STRIKE_COST_S = 10;
const STRIKE_HEAT = 25;
const SHED_PER = 10;
const SHED_EVERY_S = 2;

interface WantedLike { level: number; heat: number; addHeat(h: number): void }

export class StormCellGetaway implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring!: InstHandle;
  private warn!: InstHandle;
  private aimX = 0; private aimZ = 0; private aimed = false;
  private bolt!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7fd4ff', size: 12 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private disposed = false;
  private cellX = CX;
  private cellZ = CZ;
  private driftX = 6;
  private driftZ = -4;
  private timeLeft = 0;
  private shedAcc = 0;
  private sheds = 0;
  private strikeT = 6;
  private boltT = 0;
  private boltX = 0;
  private boltZ = 0;
  private acc = 0;
  private pursuers: Vehicle[] = [];
  private tmpF = new THREE.Vector3();
  private tmpV = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).stormCellGetaway = this;
    this.group.name = 'storm-cell-getaway';
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'storm-cell-run-only';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'STORM CELL', color: 0x8a7a5a });
    this.buildDressing();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: CELL_R, color: 0x7fd4ff, owner: this.group });
    this.warn = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: STRIKE_RANGE, color: 0xff3b30, owner: this.runGroup, visible: false });
    this.bolt = inst.add('arrow', { x: CX, y: 9, z: CZ, scale: 3, color: 0xffe98a, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#9fe0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private buildDressing(): void {
    // Run-only dressing on the pavements (x = +/-12.5, 12.5 m off street x=0),
    // never in a driving lane. Hidden until a getaway is active.
    const poles: THREE.BufferGeometry[] = [];
    const heads: THREE.BufferGeometry[] = [];
    const boxes: THREE.BufferGeometry[] = [];
    const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 5.2, 6);
    for (const sx of [-12.5, 12.5]) {
      for (const z of [-356, -348, -340, -332, -324]) {
        poles.push(poleGeo.clone().translate(sx, 2.6, z));
        heads.push(new THREE.SphereGeometry(0.34, 10, 8).translate(sx, 5.35, z));
      }
    }
    for (const [x, z] of [[-12.5, -357], [-12.5, -349], [-12.5, -341], [-12.5, -333], [12.5, -357], [12.5, -349]] as const) {
      boxes.push(new THREE.BoxGeometry(2.4, 1.2, 1.2).toNonIndexed().translate(x, 0.6, z));
    }
    boxes.push(new THREE.BoxGeometry(0.5, 0.5, 36).toNonIndexed().translate(-12.5, 0.5, -340));
    boxes.push(new THREE.BoxGeometry(0.5, 0.5, 36).toNonIndexed().translate(12.5, 0.5, -340));
    const merge = (parts: THREE.BufferGeometry[]) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      return geo;
    };
    const pg = merge(poles);
    if (pg) { const m = new THREE.Mesh(pg, mats.std({ color: 0x3a3f46, roughness: 0.6, metalness: 0.7 })); m.castShadow = false; this.runGroup.add(m); }
    const hg = merge(heads);
    if (hg) { const m = new THREE.Mesh(hg, mats.std({ color: 0x2a3550, roughness: 0.5, emissive: 0x66aaff, emissiveIntensity: 1.4 })); m.castShadow = false; m.userData.noBatch = true; this.runGroup.add(m); }
    const kg = merge(boxes);
    if (kg) { const m = new THREE.Mesh(kg, mats.std({ color: 0x2c3540, roughness: 0.85 })); m.castShadow = false; m.receiveShadow = true; this.runGroup.add(m); }
  }

  private wanted(): WantedLike | undefined {
    return (this.game as any).wanted as WantedLike | undefined;
  }

  private addHeat(h: number): void {
    try { this.wanted()?.addHeat(h); } catch { /* wanted not ready */ }
  }

  private openHours(): boolean { return this.game.gfx.timeOfDay >= 18; }

  /** Real storm weather when present, else the local night flag. */
  private stormy(): boolean {
    try {
      const w = (this.game as any).weather as { cur?: { storm?: number; rain?: number }; name?: string } | undefined;
      if (w && w.cur && typeof w.cur.storm === 'number') return w.cur.storm > 0.5 || (w.cur.rain ?? 0) > 0.8;
      if (w && w.name === 'storm') return true;
    } catch { /* fall through to the local flag */ }
    return this.openHours();
  }

  private sound(vol: number): void {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol }); } catch { /* no audio */ }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  /** Arm a getaway. No arguments: safe for the on-air test to call directly. */
  start(): void {
    if (this.active || this.disposed || this.game.dead) return;
    const car = this.game.player.vehicle;
    const p = this.game.player.position;
    this.cellX = car ? p.x : CX;
    this.cellZ = car ? p.z : CZ;
    this.timeLeft = TOTAL_S;
    this.shedAcc = 0;
    this.sheds = 0;
    this.strikeT = this.stormy() ? 5 : 7;
    this.active = true;
    this.spawnPursuers();
    this.game.bus.emit('mission', { kind: 'start', id: 'storm-cell-getaway', text: `Storm cell getaway - shed all heat in ${TOTAL_S}s` });
    this.game.hud.toast('STORM CELL GETAWAY', `Inside the ring heat falls - strikes cost ${STRIKE_COST_S}s and +${STRIKE_HEAT} heat`);
    this.sound(0.5);
  }

  stop(): void { this.end(false, 'Getaway over'); }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.ring.setVisible(false);
    this.clearPursuers();
    this.bolt.setVisible(false);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'storm cell getaway' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'storm-cell-getaway' });
      this.game.hud.toast('HEAT SHED IN THE STORM', `Clean - banked +${PAY.big} dollars`);
      this.sound(0.7);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'storm-cell-getaway' });
      this.game.hud.toast('STORM CELL GETAWAY FAILED', why);
    }
  }

  private finish(): void {
    this.end(true, '');
  }

  private insideCell(x: number, z: number): boolean {
    const dx = x - this.cellX, dz = z - this.cellZ;
    return dx * dx + dz * dz <= CELL_R * CELL_R;
  }

  private spawnPursuers(): void {
    this.clearPursuers();
    for (let i = 0; i < 2; i++) {
      try {
        const a = (i / 2) * Math.PI * 2 + 0.7;
        const v = this.game.spawnVehicle('police', this.tmpV.set(this.cellX + Math.cos(a) * (CELL_R + 14), 0.9, this.cellZ + Math.sin(a) * (CELL_R + 14)).clone(), a, 0x1a2a4a);
        v.driver = 'ai';
        v.siren = true;
        v.input.handbrake = false;
        this.pursuers.push(v);
      } catch { /* pursuer is a bonus, not a gate */ }
    }
  }

  private clearPursuers(): void {
    for (const c of this.pursuers) {
      if (c && !c.destroyed && this.game.player.vehicle !== c) {
        try { this.game.removeVehicle(c); } catch { /* already gone */ }
      }
    }
    this.pursuers.length = 0;
  }

  /** Steer a pursuer along the circle of radius CELL_R+12 around the cell. */
  private steerPursuer(v: Vehicle, phase: number, dt: number): void {
    if (!v || v.destroyed) return;
    const want = phase + dt * 0.22;
    const tx = this.cellX + Math.cos(want) * (CELL_R + 12);
    const tz = this.cellZ + Math.sin(want) * (CELL_R + 12);
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const dist = Math.hypot(dx, dz);
    const fwd = v.forward(this.tmpF);
    const ang = Math.atan2(fwd.x * dz - fwd.z * dx, fwd.x * dx + fwd.z * dz);
    let throttle = Math.abs(ang) > 2.2 && dist < 30 ? -0.6 : 1;
    if (throttle < 0) v.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    else v.input.steer = THREE.MathUtils.clamp(ang * 2.2, -1, 1);
    if (v.speed > 19 && throttle > 0) throttle = -0.3;
    if (dist < 5) throttle = v.speed > 3 ? -0.5 : 0;
    v.input.throttle = throttle;
    v.input.handbrake = false;
  }

  /** picks the spot, mostly where the player is right now, and marks it */
  private aim(): void {
    const p = this.game.player.position, near = Math.random() < 0.65, a = Math.random() * Math.PI * 2, r = Math.random() * (near ? 4 : CELL_R * 0.8);
    this.aimX = (near ? p.x : this.cellX) + Math.cos(a) * r; this.aimZ = (near ? p.z : this.cellZ) + Math.sin(a) * r;
    this.aimed = true; this.warn.set(this.aimX, 0.08, this.aimZ, STRIKE_RANGE); this.warn.setVisible(true);
  }

  private strike(): void {
    const p = this.game.player.position, sx = this.aimX, sz = this.aimZ;
    this.warn.setVisible(false); this.aimed = false;
    this.boltX = sx; this.boltZ = sz; this.boltT = 0.28;
    this.bolt.set(sx, 9, sz, 3);
    this.bolt.setVisible(true);
    this.sound(0.45);
    const d = Math.hypot(p.x - sx, p.z - sz);
    if (d < STRIKE_RANGE) {
      this.timeLeft -= STRIKE_COST_S;
      this.addHeat(STRIKE_HEAT);
      this.game.shake = Math.min(1, (this.game.shake || 0) + 0.45);
      this.game.hud.toast('LIGHTNING STRIKE!', `-${STRIKE_COST_S}s and +${STRIKE_HEAT} heat - dodge the next one`);
    } else if (this.active) {
      this.game.hud.toast('STRIKE NEAR MISS', 'Lightning hit the cell - heat still falling inside');
    }
    this.strikeT = this.stormy() ? 4 + Math.random() * 3.5 : 6 + Math.random() * 4;
  }

  /** 1 Hz: heat shed, win check, pursuer respawn. */
  private tick1Hz(): void {
    if (!this.active) return;
    const w = this.wanted();
    const car = this.game.player.vehicle;
    if (car && !car.destroyed && w && w.level >= 1 && this.insideCell(car.position.x, car.position.z)) {
      this.shedAcc += 1;
      if (this.shedAcc >= SHED_EVERY_S) {
        this.shedAcc = 0;
        this.sheds++;
        this.addHeat(-SHED_PER);
        this.sound(0.3);
        if (w.level <= 0) { this.finish(); return; }
        this.game.hud.toast('HEAT SHED', `-${SHED_PER} heat in the storm - ${w.level} star${w.level === 1 ? '' : 's'} left`);
      }
    } else {
      this.shedAcc = 0;
    }
    // Win also when heat already hit zero via a shed just applied above, or if
    // the player somehow cleared it while inside: require an inside shed first.
    if (this.sheds > 0 && w && w.level <= 0) { this.finish(); return; }
    if (this.pursuers.length < 2 && this.game.player.vehicle) this.spawnPursuers();
  }

  update(dt: number): void {
    if (dt <= 0 || this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (far && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;

    this.runGroup.visible = this.active;
    if (this.active) {
      // Cell drifts hands-free, bouncing inside the district box.
      this.cellX += this.driftX * d;
      this.cellZ += this.driftZ * d;
      if (this.cellX < CX - CELL_HALF) { this.cellX = CX - CELL_HALF; this.driftX = Math.abs(this.driftX); }
      if (this.cellX > CX + CELL_HALF) { this.cellX = CX + CELL_HALF; this.driftX = -Math.abs(this.driftX); }
      if (this.cellZ < CZ - CELL_HALF) { this.cellZ = CZ - CELL_HALF; this.driftZ = Math.abs(this.driftZ); }
      if (this.cellZ > CZ + CELL_HALF) { this.cellZ = CZ + CELL_HALF; this.driftZ = -Math.abs(this.driftZ); }
      const pulse = 1 + Math.sin(this.game.time * 3) * 0.03;
      this.ring.set(this.cellX, 0.06, this.cellZ, CELL_R * pulse);
      this.ring.setColor(0xffe98a);
      this.ring.setVisible(true);
    } else {
      this.ring.setVisible(false); this.warn.setVisible(false); this.aimed = false;
    }
    if (this.boltT > 0) {
      this.boltT -= d;
      if (this.boltT <= 0) this.bolt.setVisible(false);
    }

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'The 4 minutes ran out - the cell moved on'); return; }
      if (this.game.dead) { this.end(false, 'You went down'); return; }
      const car = this.game.player.vehicle;
      const inside = !!car && !car.destroyed && this.insideCell(car.position.x, car.position.z);
      this.blip.x = this.cellX; this.blip.z = this.cellZ;
      this.game.frameBlips.push(this.blip);
      this.strikeT -= d;
      if (this.strikeT <= WARN_S && !this.aimed) this.aim();
      if (this.strikeT <= 0) this.strike();
      // Pursuers circle the cell edge (at most 2).
      for (let i = 0; i < this.pursuers.length; i++) {
        const v = this.pursuers[i];
        if (!v || v.destroyed) { this.pursuers.splice(i, 1); i--; continue; }
        this.steerPursuer(v, this.game.time * 0.22 + (i / 2) * Math.PI * 2, d);
      }
      this.acc += d;
      if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); if (!this.active) return; }
      const w = this.wanted();
      this.setHud(`STORM CELL ${inside ? 'INSIDE - heat falling' : 'OUTSIDE - heat holds'} - ${Math.max(0, Math.ceil(this.timeLeft))}s - wanted ${w?.level ?? 0} - ${this.stormy() ? 'STORM' : 'NIGHT CELL'}`);
      return;
    }

    // Idle: offer only while driving, in hours, at the pavement sign, with heat.
    const w = this.wanted();
    const p = this.game.player.position;
    const nearStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 <= 12 * 12;
    if (this.openHours() && this.game.player.vehicle && !this.game.dead && w && w.level >= 1 && nearStart) {
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function') {
        interact.offer({
          id: 'storm-cell-getaway-start', x: CX, y: 1, z: CZ, r: 12, priority: 5, vehicleOk: true,
          label: `Storm cell getaway - hide in the lightning, finish +${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('STORM CELL - drive into the ring to shed heat, dodge the strikes');
    } else if (this.openHours() && nearStart && !this.game.dead) {
      this.setHud(!this.game.player.vehicle ? 'STORM CELL - come in a car' : 'STORM CELL - only for wanted drivers, come back with a star');
    } else {
      this.setHud('');
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const w = this.wanted();
    return {
      active: this.active, visible: this.group.visible,
      cellX: Math.round(this.cellX), cellZ: Math.round(this.cellZ),
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      inside: !!this.game.player.vehicle && this.insideCell(this.game.player.position.x, this.game.player.position.z),
      wanted: w?.level ?? 0, heat: w?.heat ?? 0, sheds: this.sheds,
      storm: this.stormy(), pursuers: this.pursuers.length,
    };
  }

  dispose(): void {
    this.disposed = true;
    if (this.active) this.active = false;
    this.clearPursuers();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove();
    this.bolt?.remove();
    this.setHud('');
    this.hud?.remove();
    delete (this.game as any).stormCellGetaway;
  }
}
