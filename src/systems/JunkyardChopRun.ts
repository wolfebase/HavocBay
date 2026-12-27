/**
 * S899 - Junkyard Chop Run: one wreck in, five hot parts out.
 * 08:00-20:00 at the scrap yard lift (-429, -41, east strip of the
 * (-451, -41) dock yard; ScrapYard queried with ?.). The old 30 x 26 m
 * slab and yellow stripe over the container stacks are deleted; the lift
 * is rusty steel with no glowing bar. Donor wrecks are run only - they
 * appear when the player comes to the lift and are cleared when he leaves.
 * Three donor wrecks are parked by the
 * lift: mark one, drive it onto the blipped lift, then hold to strip
 * engine / wheels / doors / glass / trim (1.5 s each, PAY.petty a part,
 * PAY.gig for all five). The yard watchdog calls the cops after part 3
 * (+50 heat). Stripping under wanted 2 pays double.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const CX = -429, CZ = -41;
const LIFT = { x: CX, z: CZ };
const NEAR = 340;
const OPEN_HOUR = 8, CLOSE_HOUR = 20;
const PARTS = ['engine', 'wheels', 'doors', 'glass', 'trim'] as const;
const HOLD_S = 1.5;
const DONOR_KINDS = ['sedan', 'hatchback-sports', 'muscle', 'suv', 'van'].filter((k) => k in VEHICLE_SPECS);
const SPOTS: { x: number; z: number; yaw: number; color: number }[] = [
  { x: CX - 3, z: CZ - 10, yaw: 0, color: 0x8a3a2a },
  { x: CX + 3, z: CZ - 10, yaw: 0, color: 0x3a5a7a },
  { x: CX, z: CZ + 10, yaw: Math.PI / 2, color: 0x6a6a3a },
];
const WATCH_POSTS = [{ x: CX + 4, z: CZ + 6 }, { x: CX - 4, z: CZ + 6 }, { x: CX, z: CZ + 8 }];

export class JunkyardChopRun implements System {
  static anchor = { x: CX, z: CZ, r: 70 };

  private group = new THREE.Group();
  private phase: 'idle' | 'positioning' | 'chopping' = 'idle';
  private donors: Vehicle[] = [];
  private donor: Vehicle | null = null;
  private partIdx = 0;
  private watchdogCalled = false;
  private chopped = 0;
  private runs = 0;
  private visible = false;
  private disposed = false;
  private watchdog: CharacterModel | null = null;
  private watchHome = 0;
  private liftRing: InstHandle;
  private donorRing: InstHandle;
  private restRing: InstHandle;
  private blip: Blip = { x: LIFT.x, z: LIFT.z, color: '#ff8a1e', size: 11 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private beaconMat = mats.unique({ color: 0x6a6a6a, roughness: 0.6, metalness: 0.4, emissive: 0x000000, emissiveIntensity: 0 });

  constructor(private game: Game) {
    (game as any).junkyardChopRun = this;
    this.group.name = 'junkyard-chop-run';
    this.buildYard();
    this.buildWatchdog();
    this.liftRing = inst.add('ring', { x: LIFT.x, y: 0.06, z: LIFT.z, scale: 4.5, color: 0xff8a1e, owner: this.group, visible: false });
    this.donorRing = inst.add('ring', { x: LIFT.x, y: 0.06, z: LIFT.z, scale: 3.5, color: 0xffd23f, owner: this.group, visible: false });
    this.restRing = inst.add('ring', { x: LIFT.x, y: 0.06, z: LIFT.z, scale: 2.5, color: 0xff8a1e, owner: this.group });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => { if (!this.disposed) this.resetRun('YOU WENT DOWN', 'The chop is abandoned - the yard keeps the parts'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({
          key: 'chop-run', name: 'CHOP RUN', glyph: 'C', bg: '#7a3a1a',
          rows: () => [
            { t: 'Scrap yard', s: this.open() ? (this.phase === 'idle' ? `Open 08:00-20:00 - ${PAY.gig} dollars for 5 parts` : `${this.phase} - ${this.partIdx}/5 parts`) : 'Closed 08:00-20:00', c: '#ffd23f' },
            { t: 'Chops done', s: `${this.chopped} parts stripped - ${this.runs} full wrecks`, c: '#3cdc5a' },
          ],
        });
      }
    } catch { /* phone not ready */ }
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.visible, phase: this.phase,
      part: this.partIdx, of: PARTS.length, donors: this.donors.length,
      watchdogCalled: this.watchdogCalled, chopped: this.chopped, runs: this.runs,
      open: this.open(), scrapYard: !!this.game.feature('ScrapYard'),
      wanted: this.game.wanted.level,
    };
  }

  busy(): boolean { return this.phase !== 'idle'; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  private buildYard() {
    const k = new DressKit(256);
    // Rusty-steel lift only: no slab, no yellow stripe, no glowing bar.
    k.box(LIFT.x, 0.22, LIFT.z, 7, 0.14, 5, 0x6a6a6a);
    k.box(LIFT.x, 0.24, LIFT.z, 7.4, 0.1, 0.3, 0x7a4a2e, 0, 1.2);
    k.box(LIFT.x, 0.24, LIFT.z, 0.3, 0.1, 5.4, 0x7a4a2e, 0, 1.2);
    for (const sx of [-3.4, 3.4]) for (const sz of [-2.4, 2.4]) k.prism(LIFT.x + sx, 0.2, LIFT.z + sz, 0.16, 4.4, 0x7a4a2e, 6);
    k.box(LIFT.x, 4.6, LIFT.z, 8, 0.3, 0.3, 0x6a4430);
    k.box(LIFT.x, 4.6, LIFT.z, 0.3, 0.3, 5.6, 0x6a4430);
    k.box(LIFT.x, 3.4, LIFT.z, 0.12, 2.2, 0.12, 0x8a6a4a);
    k.flush(this.group, 'junkyard-chop-yard', sharedDressMaterial(), 450, false);
    // At rest the lift is the only structure: one CHOP sign, 2 m clear of the platform.
    props.add(this.group, 'sign', { x: CX, z: CZ + 5.2, text: 'CHOP', color: 0xff8a1e });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), this.beaconMat);
    beacon.position.set(LIFT.x, 5.1, LIFT.z);
    beacon.castShadow = false;
    this.group.add(beacon);
  }

  private buildWatchdog() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.35));
      m.object.position.set(WATCH_POSTS[0].x, 0, WATCH_POSTS[0].z);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.group.add(m.object);
      this.watchdog = m;
    } catch { this.watchdog = null; }
  }

  private alive(v: Vehicle | null): v is Vehicle {
    return !!v && !v.destroyed && this.game.vehicles.includes(v);
  }

  private ensureDonors() {
    if (!this.open() || this.donors.length >= 3) return;
    for (const spot of SPOTS) {
      if (this.donors.length >= 3) break;
      if (this.donors.some((d) => Math.hypot(d.position.x - spot.x, d.position.z - spot.z) < 4)) continue;
      if (this.game.vehicles.some((v) => Math.hypot(v.position.x - spot.x, v.position.z - spot.z) < 4)) continue;
      const kind = DONOR_KINDS.length ? DONOR_KINDS[Math.floor(Math.random() * DONOR_KINDS.length)] : 'sedan';
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(spot.x, 0.9, spot.z), spot.yaw, spot.color);
        if (v) { v.input.handbrake = true; this.donors.push(v); }
      } catch { /* yard keeps its wrecks */ }
    }
  }

  private cleanupDonors() {
    for (const v of this.donors) {
      if (!v.destroyed && this.game.player.vehicle !== v) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.donors.length = 0;
    this.donor = null;
  }

  private resetRun(big: string, small: string) {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.donor = null;
    this.partIdx = 0;
    this.watchdogCalled = false;
    this.liftRing.setVisible(false);
    this.donorRing.setVisible(false);
    this.restRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'fail', id: 'junkyard-chop-run' });
    this.game.bus.emit('toast', { big, small });
  }

  private markDonor(v: Vehicle) {
    if (this.phase !== 'idle' || !this.alive(v)) return;
    this.donor = v;
    this.partIdx = 0;
    this.watchdogCalled = false;
    this.phase = 'positioning';
    this.game.bus.emit('mission', { kind: 'start', id: 'junkyard-chop-run', text: 'Drive the donor onto the lift' });
    this.game.bus.emit('toast', { big: 'DONOR MARKED', small: 'Drive it onto the blipped lift' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  private stripPart() {
    if (this.phase !== 'chopping' || !this.alive(this.donor)) return;
    const idx = this.partIdx;
    const hot = this.game.wanted.level >= 2;
    const pay = PAY.petty * (hot ? 2 : 1);
    this.game.bus.emit('cash', { amount: pay, reason: `chop run - ${PARTS[idx]} stripped` });
    this.chopped++;
    this.partIdx++;
    this.game.bus.emit('toast', { big: `${PARTS[idx].toUpperCase()} STRIPPED`, small: `+${pay} dollars${hot ? ' (wanted bonus)' : ''} - ${this.partIdx}/5` });
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_003.ogg', { volume: 0.5 }); } catch { /* no audio */ }
    if (this.partIdx === 3 && !this.watchdogCalled) {
      this.watchdogCalled = true;
      this.game.wanted.addHeat(50);
      this.game.bus.emit('toast', { big: 'WATCHDOG CALLED IT IN!', small: 'Heat up - finish the car or run' });
      this.game.bus.emit('crime', { kind: 'junkyard-chop', heat: 0, position: new THREE.Vector3(LIFT.x, 1, LIFT.z) });
    }
    if (this.partIdx >= PARTS.length) this.finish();
  }

  private finish() {
    const hot = this.game.wanted.level >= 2;
    const gig = PAY.gig * (hot ? 2 : 1);
    const donor = this.donor;
    this.game.bus.emit('cash', { amount: gig, reason: 'chop run - full wreck stripped' });
    this.runs++;
    this.phase = 'idle';
    this.donor = null;
    this.partIdx = 0;
    this.watchdogCalled = false;
    this.liftRing.setVisible(false);
    this.donorRing.setVisible(false);
    this.restRing.setVisible(true);
    if (donor && !donor.destroyed && this.game.player.vehicle !== donor) {
      try { this.game.removeVehicle(donor); } catch { /* already gone */ }
      this.donors = this.donors.filter((d) => d !== donor);
    } else if (donor) {
      this.donors = this.donors.filter((d) => d !== donor);
    }
    this.game.bus.emit('mission', { kind: 'pass', id: 'junkyard-chop-run' });
    this.game.bus.emit('toast', { big: 'WRECK CHOPPED!', small: `5 parts out - +${gig} dollars gig${hot ? ' (wanted bonus)' : ''}` });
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
    const p = this.game.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) < NEAR;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near || camNear || this.phase !== 'idle';
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }

    if (!this.open()) {
      if (this.phase !== 'idle') this.resetRun('YARD CLOSED', 'The 08:00-20:00 window has ended');
      this.setHud(Math.hypot(p.x - CX, p.z - CZ) < 16 ? 'CHOP RUN CLOSED · OPENS 08:00' : '');
      this.liftRing.setVisible(false);
      this.donorRing.setVisible(false);
      this.restRing.setVisible(true);
      return;
    }

    this.donors = this.donors.filter((d) => !d.destroyed && this.game.vehicles.includes(d));
    if (this.phase === 'idle') {
      if (Math.hypot(p.x - CX, p.z - CZ) < 16) this.ensureDonors();
      else if (Math.hypot(p.x - CX, p.z - CZ) > 40) this.cleanupDonors();
    }
    // Drop a donor that was removed / driven far away while merely marked.
    if (this.phase === 'positioning' && !this.alive(this.donor)) {
      this.donor = null; this.phase = 'idle'; this.liftRing.setVisible(false); this.donorRing.setVisible(false); this.restRing.setVisible(true);
    }

    let text = '';
    if (this.phase === 'idle') {
      this.liftRing.setVisible(false);
      this.donorRing.setVisible(false);
      this.restRing.setVisible(true);
      for (const v of this.donors) {
        if (Math.hypot(p.x - v.position.x, p.z - v.position.z) < 6) {
          this.offer({
            id: `chop-mark-${this.donors.indexOf(v)}`, x: v.position.x, y: 1.2, z: v.position.z, r: 6, priority: 4, vehicleOk: true,
            label: `Mark this wreck as donor - drive it to the lift, 5 parts = ${PAY.gig} dollars`,
            act: () => this.markDonor(v),
          });
          this.donorRing.set(v.position.x, 0.06, v.position.z, 3.5);
          this.donorRing.setColor(0xffd23f);
          this.donorRing.setVisible(true);
        }
      }
      if (Math.hypot(p.x - CX, p.z - CZ) < 16) text = `CHOP RUN OPEN · MARK A WRECK · 5 PARTS = ${PAY.gig} DOLLARS`;
    } else if (this.phase === 'positioning' && this.donor) {
      this.restRing.setVisible(false);
      this.game.frameBlips.push(this.blip);
      this.liftRing.set(LIFT.x, 0.06, LIFT.z, 4.5 + Math.sin(this.game.time * 3) * 0.4);
      this.liftRing.setColor(0xff8a1e);
      this.liftRing.setVisible(true);
      this.donorRing.set(this.donor.position.x, 0.06, this.donor.position.z, 3.5);
      this.donorRing.setColor(0xffd23f);
      this.donorRing.setVisible(true);
      const dLift = Math.hypot(this.donor.position.x - LIFT.x, this.donor.position.z - LIFT.z);
      const onLift = dLift < 4.5 && Math.abs(this.donor.speed ?? 0) < 3;
      text = onLift ? 'DONOR ON THE LIFT - HOLD TO STRIP' : `DRIVE THE DONOR TO THE LIFT · ${Math.round(dLift)}m`;
      if (this.game.player.vehicle === this.donor && onLift) {
        this.phase = 'chopping';
        this.donor.input.handbrake = true;
        this.game.bus.emit('toast', { big: 'ON THE LIFT', small: 'Hold to strip 5 parts - 1.5 s each' });
      }
    } else if (this.phase === 'chopping' && this.donor) {
      this.restRing.setVisible(false);
      this.game.frameBlips.push(this.blip);
      this.liftRing.setVisible(true);
      this.donorRing.setVisible(false);
      const dLift = Math.hypot(this.donor.position.x - LIFT.x, this.donor.position.z - LIFT.z);
      if (dLift > 6) { this.phase = 'positioning'; }
      else {
        const want = PARTS[Math.min(this.partIdx, PARTS.length - 1)];
        if (Math.hypot(p.x - LIFT.x, p.z - LIFT.z) < 6) {
          this.offer({
            id: 'chop-strip', x: LIFT.x, y: 1.2, z: LIFT.z, r: 6, priority: 5, hold: HOLD_S, vehicleOk: true,
            label: `Strip ${want} - hold ${HOLD_S} s - +${PAY.petty}${this.game.wanted.level >= 2 ? ' x2 wanted' : ''} dollars (${this.partIdx + 1}/5)`,
            act: () => this.stripPart(),
          });
        }
        text = `CHOPPING · ${want.toUpperCase()} ${this.partIdx + 1}/5${this.watchdogCalled ? ' · WATCHDOG CALLED IT IN' : ''}`;
      }
    }

    // Watchdog paces the lift; after the call-in he watches the player.
    if (this.watchdog && Math.hypot(cam.x - CX, cam.z - CZ) < 120) {
      const target = this.watchdogCalled ? { x: p.x, z: p.z } : WATCH_POSTS[this.watchHome];
      const o = this.watchdog.object;
      const dx = target.x - o.position.x, dz = target.z - o.position.z;
      const d = Math.hypot(dx, dz);
      if (d > 0.6 && d < 30) {
        o.position.x += (dx / d) * 1.2 * dt;
        o.position.z += (dz / d) * 1.2 * dt;
        o.rotation.y = Math.atan2(dx, dz);
        if (d < 1.4 && !this.watchdogCalled) this.watchHome = (this.watchHome + 1) % WATCH_POSTS.length;
      } else if (!this.watchdogCalled) {
        o.rotation.y += Math.sin(this.game.time * 0.5) * dt * 0.6;
      }
      try { this.watchdog.update(dt); } catch { /* not ready yet */ }
    }
    this.setHud(text);
  }

  dispose() {
    this.disposed = true;
    this.cleanupDonors();
    this.liftRing.remove();
    this.donorRing.remove();
    this.restRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.beaconMat.dispose();
    delete (this.game as any).junkyardChopRun;
  }
}
