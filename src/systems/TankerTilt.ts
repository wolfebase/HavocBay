import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const NEAR = 300, RUN_TIME = 240;
const PARK_X = -152, PARK_Z = -58; // 12 m east of the x=-164 street: pavement, not a lane
const DROPS: { x: number; z: number }[] = [ // each 12 m from the nearest street centre line
  { x: -148, z: -70 }, { x: -152, z: 24 }, { x: -70, z: -70 }, { x: -258, z: -70 },
];
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

export class TankerTilt implements System {
  static anchor = { x: PARK_X, z: PARK_Z, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private tanker: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private slosh: THREE.Mesh;
  private sloshMat = mats.unique({ color: 0x2f8fff, emissive: 0x1a5fd0, emissiveIntensity: 0.7, roughness: 0.2, transparent: true, opacity: 0.9 });
  private myGeos: THREE.BufferGeometry[] = [];
  private depotRing: InstHandle;
  private dropRings: InstHandle[] = [];
  private hydrants: InstHandle[] = [];
  private blip: Blip = { x: PARK_X, z: PARK_Z, color: '#3ec6ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private drop = 0;
  private timeLeft = RUN_TIME;
  private spill = 0;
  private lean = 0;
  private leanV = 0;
  private pitch = 0;
  private prevSpeed = 0;
  private penalized = false;
  private clean = 0;
  private spillAcc = 0;
  private lastShownDrop = -1;

  constructor(private game: Game) {
    (game as any).tankerTilt = this;
    this.group.name = 'tanker-tilt';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.depotRing = inst.add('ring', { x: PARK_X, y: 0.06, z: PARK_Z, scale: 4, color: 0x3ec6ff, owner: this.group });
    for (const d of DROPS) {
      this.dropRings.push(inst.add('ring', { x: d.x, y: 0.06, z: d.z, scale: 3, color: 0x3ec6ff, owner: this.group, visible: false }));
      this.hydrants.push(inst.add('pole', { x: d.x + 3.2, y: 0, z: d.z, sx: 0.35, sy: 1.1, sz: 0.35, color: 0xd8322a, owner: this.group }));
    }
    const sloshGeo = new THREE.BoxGeometry(1.5, 0.35, 2.4);
    this.myGeos.push(sloshGeo);
    this.slosh = new THREE.Mesh(sloshGeo, this.sloshMat);
    this.slosh.castShadow = false;
    this.group.add(this.slosh);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7fd4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.ensureTanker();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    props.add(this.group, 'sign', { x: PARK_X + 4, z: PARK_Z, rotY: Math.PI, text: 'WATER', color: 0x2f8fff });
    props.add(this.group, 'lamp', { x: PARK_X + 4, z: PARK_Z + 8 });
    props.add(this.group, 'barrier', { x: PARK_X + 4, z: PARK_Z - 6, rotY: 0.4, color: 0xffd23f });
    props.add(this.group, 'tank', { x: PARK_X + 4, z: PARK_Z + 4, rotY: 0.3, text: 'WATER', color: 0x2f8fff });
    props.add(this.group, 'crates', { x: PARK_X + 4, z: PARK_Z + 11, rotY: -0.2 });
    props.add(this.group, 'barrels', { x: PARK_X + 4.5, z: PARK_Z + 13 });
  }

  private ensureTanker() {
    if (this.tanker && !this.tanker.destroyed) return;
    this.tanker = null;
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y?: number, c?: number) => Vehicle) | undefined;
    if (typeof spawn === 'function') {
      try {
        this.tanker = spawn.call(this.game, 'truck', new THREE.Vector3(PARK_X, 0.9, PARK_Z), 0, 0x2f8fff);
        this.tanker.input.handbrake = true;
        return;
      } catch { this.tanker = null; }
    }
    if (!this.fallback) {
      const g = new THREE.Group();
      const cabGeo = new THREE.BoxGeometry(1.9, 1.7, 2.2); this.myGeos.push(cabGeo);
      const cab = new THREE.Mesh(cabGeo, mats.std({ color: 0xd8322a, roughness: 0.5 }));
      cab.position.set(0, 1.15, 1.9); g.add(cab);
      const tankGeo = new THREE.CylinderGeometry(1.15, 1.15, 4.6, 14); this.myGeos.push(tankGeo);
      const tank = new THREE.Mesh(tankGeo, mats.std({ color: 0x2f8fff, roughness: 0.3, metalness: 0.4 }));
      tank.rotation.x = Math.PI / 2; tank.position.set(0, 1.45, -1.1); g.add(tank);
      g.position.set(PARK_X, 0, PARK_Z); g.rotation.y = 0;
      this.group.add(g);
      this.fallback = g;
    }
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  start() { if (!this.active) this.startRun(true); }

  private startRun(force: boolean) {
    if (this.active || this.disposed || this.game.dead) return;
    if (!force && !this.openHours()) {
      this.game.hud.toast('TANKER DEPOT CLOSED', 'Water runs 10:00 to 18:00');
      return;
    }
    this.ensureTanker();
    this.active = true; this.drop = 0; this.timeLeft = RUN_TIME;
    this.spill = 0; this.lean = 0; this.leanV = 0; this.penalized = false; this.clean = 0; this.lastShownDrop = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'tanker-tilt', text: 'Deliver water to 4 hydrants - keep the load in' });
    this.game.hud.toast('TANKER RUN', '4 hydrants. Drive smooth, stop to refill');
  }

  stop() {
    if (this.active) this.game.bus.emit('mission', { kind: 'abandon', id: 'tanker-tilt' });
    this.active = false;
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private deliver() {
    const v = this.game.player.vehicle;
    if (v && Math.abs(v.speed) > 2.5) {
      this.game.hud.toast('STOP AT THE HYDRANT', 'Refilling needs a stopped tanker');
      return;
    }
    const cleanDrop = this.spill < 20;
    if (cleanDrop) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tanker drop' });
      this.game.hud.toast('HYDRANT REFILLED', `+${PAY.job} dollars - spill ${Math.round(this.spill)}%`);
    } else {
      this.game.hud.toast('SPILL TOO HIGH', `${Math.round(this.spill)}% spilled - no pay for this drop`);
    }
    this.spill = 0; this.lean = 0; this.leanV = 0; this.penalized = false;
    this.drop++;
    if (this.drop >= DROPS.length) {
      this.active = false;
      if (this.clean === DROPS.length) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tanker gig' });
        this.game.hud.toast('ALL FOUR CLEAN', `Gig bonus +${PAY.gig} dollars`);
      } else {
        this.game.hud.toast('RUN COMPLETE', `${this.clean} of 4 drops clean`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'tanker-tilt' });
      this.setHud('');
      return;
    }
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'tanker-tilt', text: `Hydrant ${this.drop + 1} of 4` });
    this.game.hud.toast('REFILLED', `Next hydrant: ${DROPS[this.drop].x}, ${DROPS[this.drop].z}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private addHeat(n: number) {
    try { this.game.wanted?.addHeat?.(n); } catch { /* wanted optional */ }
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    this.spillAcc += dt;
    if (this.spillAcc < 1) return;
    this.spillAcc = 0;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    const prev = this.spill;
    if (Math.abs(this.lean) > 0.5) this.spill += (Math.abs(this.lean) - 0.5) * 18;
    if (v.slip > 0.35) this.spill += v.slip * 10;
    if (v.speedKmh > 45 && Math.abs(v.input.steer) > 0.5) this.spill += 3;
    if (v.speedKmh > 55) this.spill += 2;
    this.spill = Math.min(100, this.spill);
    if (prev < 60 && this.spill >= 60 && !this.penalized) {
      this.penalized = true;
      this.timeLeft = Math.max(10, this.timeLeft - 10);
      this.addHeat(10);
      this.game.hud.toast('SPILL OVER 60%', '-10 seconds and +10 heat');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - PARK_X, dz = cam.z - PARK_Z;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      if (this.lastHud) this.setHud('');
      return;
    }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const v = this.game.player.vehicle;

    if (v && !v.destroyed) {
      this.leanV += (v.input.steer * v.speed * 0.22 - this.lean * 8 - this.leanV * 1.2) * d;
      this.lean = Math.max(-1.2, Math.min(1.2, this.lean + this.leanV * d));
      this.pitch += ((this.prevSpeed - v.speed) * 0.12 - this.pitch * 2) * d;
      this.prevSpeed = v.speed;
    } else {
      this.leanV += (-this.lean * 3 - this.leanV * 1.5) * d;
      this.lean = Math.max(-1.2, Math.min(1.2, this.lean + this.leanV * d));
    }

    if (this.tanker && !this.tanker.destroyed) {
      this.slosh.position.copy(this.tanker.mesh.position);
      this.slosh.position.y += 2.3 - this.spill * 0.008;
      this.slosh.quaternion.copy(this.tanker.mesh.quaternion);
      _e.set(this.pitch, 0, -this.lean * 0.55);
      _q.setFromEuler(_e);
      this.slosh.quaternion.multiply(_q);
    } else if (this.fallback) {
      this.slosh.position.set(PARK_X, 2.9 - this.spill * 0.008, PARK_Z);
      _e.set(this.pitch, 0, -this.lean * 0.55);
      this.slosh.quaternion.setFromEuler(_e);
    }
    const fillScale = 1.15 - this.spill / 200;
    this.slosh.scale.set(fillScale, 1, fillScale);

    if (!this.active) {
      if (!this.game.dead && this.openHours() && (p.x - PARK_X) ** 2 + (p.z - PARK_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'tanker-tilt-start', x: PARK_X, y: 1, z: PARK_Z, r: 5, priority: 3, vehicleOk: true,
          label: `Water tanker run - ${PAY.job} dollars per clean drop`,
          act: () => this.startRun(false),
        });
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.active = false;
      this.game.hud.toast('OUT OF TIME', 'The water went warm');
      this.game.bus.emit('mission', { kind: 'fail', id: 'tanker-tilt' });
      this.setHud('');
      return;
    }
    const target = DROPS[this.drop];
    this.blip.x = target.x; this.blip.z = target.z;
    this.game.frameBlips.push(this.blip);
    if (this.drop !== this.lastShownDrop) {
      this.lastShownDrop = this.drop;
      this.dropRings.forEach((h, i) => h.setVisible(i === this.drop));
      this.hydrants.forEach((h, i) => h.setColor(i === this.drop ? 0xff5533 : 0xd8322a));
    }
    const pulse = 3 + Math.sin(this.game.time * 3) * 0.4;
    this.dropRings[this.drop].set(target.x, 0.06, target.z, pulse);
    if (!this.game.dead && (p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 25) {
      (this.game as any).interact?.offer({
        id: 'tanker-tilt-drop', x: target.x, y: 1, z: target.z, r: 5, priority: 4, vehicleOk: true,
        label: `Refill at hydrant ${this.drop + 1} - stop to spill less`,
        act: () => this.deliver(),
      });
    }
    this.setHud(`TANKER ${this.drop + 1}/4 - ${Math.ceil(this.timeLeft)}s - SPILL ${Math.round(this.spill)}%${this.spill >= 20 ? ' (dirty drop)' : ' (clean)'}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, drop: this.drop, spill: Math.round(this.spill), timeLeft: Math.ceil(this.timeLeft), tanker: !!this.tanker && !this.tanker.destroyed };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.tanker && !this.tanker.destroyed) {
      try { this.game.removeVehicle(this.tanker); } catch { /* already gone */ }
    }
    this.tanker = null;
    this.depotRing.remove();
    for (const h of this.dropRings) h.remove();
    for (const h of this.hydrants) h.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.sloshMat.dispose();
    delete (this.game as any).tankerTilt;
  }
}
