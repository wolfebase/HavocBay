import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 349, CZ = 177; // east of the 328 road (21 m), 13 m off the 164 road: sidewalk plot
const NEAR = 300;
const RUN_SECS = 240;
const SHIELD_SECS = 12;
const HIT_EVERY = 7; // seconds in a crate splash zone
const HIT_RANGE = 30;
const CRATES: ReadonlyArray<readonly [number, number]> = [
  [346, 181], [349, 181], [352, 181],
  [346, 187], [349, 187], [352, 187],
];

interface Crate { x: number; z: number; h: InstHandle; done: boolean }

export class SoapDomeRampage implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private crates: Crate[] = [];
  private ring: InstHandle;
  private disc: InstHandle;
  private dome: THREE.Mesh;
  private domeMat = mats.uniqueBasic({ color: 0x7fe8ff, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide });
  private domeGeo = new THREE.SphereGeometry(2.3, 20, 14);
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private car: Vehicle | null = null;
  private disposed = false;
  private active = false;
  private idx = 0;
  private smashed = 0;
  private left = RUN_SECS;
  private tickAcc = 0;
  private hitCd = HIT_EVERY;
  private shield = false;
  private shieldT = 0;
  private charged = false;
  private earned = 0;

  constructor(private game: Game) {
    (game as any).soapDomeRampage = this;
    this.group.name = 'soap-dome-rampage';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x7fe8ff, owner: this.group, visible: false });
    this.disc = inst.add('disc', { x: CX, y: 0.05, z: CZ, scale: 2.4, color: 0x7fe8ff, owner: this.group, visible: false });
    this.dome = new THREE.Mesh(this.domeGeo, this.domeMat);
    this.dome.position.set(CX, 2.3, CZ);
    this.dome.renderOrder = 5;
    this.dome.userData.noBatch = true;
    this.group.add(this.dome);
    for (const [x, z] of CRATES) {
      const h = inst.add('box', { x, y: 0.75, z, sx: 1.5, sy: 1.5, sz: 1.5, color: 0xff8fd6, owner: this.group });
      this.crates.push({ x, z, h, done: false });
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdf3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.spawnCar();
    this.game.bus.on('impact', (e) => this.onImpact(e));
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, z: CZ, text: 'BUBBLE CO', color: 0x2fb7ff });
    props.add(this.group, 'crates', { x: CX - 4, z: CZ + 2.4, rotY: 0.25, color: 0xff8fd6 });
    props.add(this.group, 'neon', { x: CX + 1, y: 4.2, z: CZ - 1.6, text: 'BUBBLE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 5, z: CZ - 1 });
    props.add(this.group, 'bench', { x: CX - 5.5, z: CZ - 1.2, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: CX + 5, z: CZ + 3.4, rotY: -0.3, color: 0x2fb7ff });
    props.add(this.group, 'cones', { x: CX + 2, z: CZ + 5.6, rotY: Math.PI / 2 });
    // Soap-ring foot pads (shared markers, owner-hidden with the group).
    for (let i = 0; i < 4; i++) {
      inst.add('ring', { x: CX - 6 + i * 4, y: 0.05, z: CZ + 6.4, scale: 1.2, color: 0xff8fd6, owner: this.group });
    }
  }

  private spawnCar() {
    try {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sedan';
      if (typeof this.game.spawnVehicle === 'function') {
        this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 6.5, 0.9, CZ - 2.5), Math.PI / 2, 0x2fb7ff);
        if (this.car) this.car.input.handbrake = true;
      }
    } catch { this.car = null; }
    if (!this.car) {
      // Fallback: a low soap-blue rampage shell from shared mats (spawnVehicle unavailable).
      const body = new THREE.Mesh(new THREE.BoxGeometry(4.2, 0.7, 1.8), mats.std({ color: 0x2fb7ff, roughness: 0.35, metalness: 0.4 }));
      body.position.set(CX + 6.5, 0.6, CZ - 2.5); body.rotation.y = Math.PI / 2;
      const top = new THREE.Mesh(new THREE.SphereGeometry(0.8, 12, 8), this.domeMat);
      top.scale.set(1.6, 0.7, 1); top.position.set(CX + 6.5, 1.15, CZ - 2.5); top.rotation.y = Math.PI / 2;
      this.group.add(body, top);
    }
  }

  busy() { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.idx = 0; this.smashed = 0; this.left = RUN_SECS;
    this.hitCd = HIT_EVERY; this.shield = false; this.shieldT = 0; this.charged = false; this.earned = 0;
    for (const c of this.crates) { c.done = false; c.h.setVisible(true); }
    this.ring.setVisible(true); this.disc.setVisible(true);
    this.showTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'soap-dome-rampage', text: 'Smash all 6 crates under domes' });
    this.game.hud.toast('SOAP DOME RAMPAGE', 'Pop a dome, take a hit, then smash a crate');
  }

  stop() { if (this.active) this.end(false); }

  private end(ok: boolean) {
    this.active = false; this.shield = false; this.charged = false;
    this.ring.setVisible(false); this.disc.setVisible(false);
    this.dome.position.set(CX, 2.3, CZ);
    this.domeMat.opacity = 0.3;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'soap dome rampage all six' });
      this.game.hud.toast('ALL SIX SMASHED', `+${PAY.gig} dollars bonus`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'soap-dome-rampage' });
    } else if (this.smashed > 0) {
      this.game.hud.toast('RAMPAGE OVER', `${this.smashed} of 6 crates`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'soap-dome-rampage' });
    }
    this.setHud('');
  }

  private showTarget() {
    const c = this.crates[this.idx];
    if (!c) return;
    this.ring.set(c.x, 0.06, c.z, 3 + Math.sin(this.game.time * 3) * 0.2);
    this.disc.set(c.x, 0.05, c.z, 2.4);
    this.blip.x = c.x; this.blip.z = c.z;
  }

  private popDome() {
    if (!this.active || this.shield || this.charged) return;
    this.shield = true; this.shieldT = SHIELD_SECS;
    this.domeMat.opacity = 0.45;
    this.game.hud.toast('DOME UP', 'Take a splash hit to charge it');
  }

  private smash() {
    if (!this.active) return;
    const c = this.crates[this.idx];
    if (!c || c.done) return;
    if (!this.charged) {
      this.game.hud.toast('NO CHARGE', 'Pop a dome, take a hit, then smash');
      return;
    }
    c.done = true; c.h.setVisible(false);
    this.smashed++; this.earned += PAY.job;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'crate smashed under a dome' });
    this.game.hud.toast(`CRATE ${this.smashed}/6`, `+${PAY.job} dollars`);
    this.charged = false; this.shield = false;
    this.domeMat.opacity = 0.3;
    if (this.smashed >= CRATES.length) { this.end(true); return; }
    this.idx++;
    this.hitCd = HIT_EVERY;
    this.showTarget();
  }

  private takeHit() {
    if (this.shield && !this.charged) {
      this.shield = false; this.charged = true;
      this.domeMat.opacity = 0.7;
      this.game.hud.toast('HIT ABSORBED', 'Dome charged - smash the crate!');
    } else if (!this.charged) {
      this.left = Math.max(0, this.left - 10);
      try { this.game.wanted?.addHeat(10); } catch { /* heat is a bonus */ }
      this.game.hud.toast('SPLASH HIT', '-10 seconds, +10 heat');
    }
  }

  private onImpact(e: { vehicle: Vehicle; force: number }) {
    if (this.disposed || !this.active || !this.shield || this.charged) return;
    if (e.vehicle !== this.game.player.vehicle) return;
    const mass = e.vehicle.spec?.mass ?? 1200;
    if (e.force > mass * 45) this.takeHit();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    // Static dressing stays visible from the Show spot; only gameplay is distance-gated.
    if (dx * dx + dz * dz >= NEAR * NEAR) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const h = this.game.gfx.timeOfDay;
    const open = h >= 12 && h < 21;

    if (!this.active) {
      if (open && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'soap-dome-start', x: CX, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
          label: 'Start soap dome rampage - 6 crates',
          act: () => this.start(),
        });
      }
      this.dome.position.set(CX, 2.3 + Math.sin(this.game.time * 1.4) * 0.15, CZ);
      this.setHud(open ? '' : 'SOAP DOME opens 12:00-21:00');
      return;
    }

    // One blip, current crate only.
    this.game.frameBlips.push(this.blip);
    // Dome follows the player (vehicle if driving).
    const v = this.game.player.vehicle;
    const fx = v?.position.x ?? p.x, fz = v?.position.z ?? p.z;
    this.dome.visible = this.shield || this.charged;
    if (this.dome.visible) {
      this.dome.position.set(fx, 1.9, fz);
      const s = 1 + Math.sin(this.game.time * 5) * (this.charged ? 0.08 : 0.04);
      this.dome.scale.setScalar(s);
    }

    // Tap offers: bubble up anywhere, smash at the crate.
    (this.game as any).interact?.offer({
      id: 'soap-dome-pop', x: p.x, y: 1, z: p.z, r: 4, priority: 4, vehicleOk: true,
      label: this.charged ? 'Dome charged - smash the crate' : this.shield ? 'Dome up - take a hit' : 'Pop a soap dome',
      act: () => this.popDome(),
    });
    const c = this.crates[this.idx];
    if (c && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'soap-dome-smash', x: c.x, y: 1, z: c.z, r: 4, priority: 5, vehicleOk: true,
        label: this.charged ? 'Smash crate under dome' : 'Smash crate (pop a dome first)',
        act: () => this.smash(),
      });
    }

    // 1 Hz: clock, splash hits in the splash zone, shield lifetime.
    this.tickAcc += d;
    if (this.tickAcc < 1) return;
    this.tickAcc = 0;
    this.left--;
    if (this.left <= 0) { this.end(false); return; }
    if (this.shield && !this.charged) {
      this.shieldT--;
      if (this.shieldT <= 0) {
        this.shield = false; this.domeMat.opacity = 0.3;
        this.game.hud.toast('DOME WASTED', 'No hit absorbed');
      }
    }
    if (c && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < HIT_RANGE * HIT_RANGE) {
      this.hitCd--;
      if (this.hitCd <= 0) { this.hitCd = HIT_EVERY; this.takeHit(); }
    }
    this.setHud(`DOME RAMPAGE ${this.smashed}/6 - ${this.left}s${this.charged ? ' - CHARGED: smash!' : this.shield ? ` - shield ${this.shieldT}s` : ' - pop a dome'}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, smashed: this.smashed, left: this.left, shielded: this.shield, charged: this.charged, earned: this.earned };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    for (const c of this.crates) c.h.remove();
    this.crates.length = 0;
    this.ring.remove(); this.disc.remove();
    this.game.gfx.scene.remove(this.group);
    this.domeGeo.dispose(); this.domeMat.dispose();
    this.hud?.remove();
    delete (this.game as any).soapDomeRampage;
  }
}
