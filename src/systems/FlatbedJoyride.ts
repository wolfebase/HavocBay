import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const LOT_X = -440, LOT_Z = -102;
const CHOP_X = -221, CHOP_Z = -135;
const OPEN_H = 20, CLOSE_H = 4;
const DELIVER_S = 300, FRESH_S = 120;
const KINDS = ['delivery-flat', 'truck-flat', 'muscle', 'sedan-sports', 'suv-luxury'];
const COLORS = [0x2a6fd8, 0xd86a2a, 0x3fbf5a, 0xc9ced6, 0x8a4fd8];
const SPOTS: Array<[number, number, number]> = [
  [-10, 0, -1.57], [-3.4, 0, -1.57], [3.2, 0, -1.57], [9.8, 0, -1.57],
];

interface Load { car: Vehicle; markedAt: number; heatRaised: boolean; }

/**
 * S875 Flatbed Joyride: 20:00-04:00 at the dock car lot, an offer marks one
 * of 3 parked loads. Drive it to the blipped chop lot within 5 minutes for
 * PAY.petty (double if flipped within 2 minutes); 3 deliveries bank PAY.gig.
 * A cop car within 18 m of the load while driving raises 0.5 star of heat.
 */
export class FlatbedJoyride implements System {
  static anchor = { x: LOT_X, z: LOT_Z, r: 90 };
  private group = new THREE.Group();
  private lotRing: InstHandle;
  private chopRing: InstHandle;
  private loadRing: InstHandle;
  private disposed = false;
  private parked: Vehicle[] = [];
  private flatbed: Vehicle | null = null;
  private load: Load | null = null;
  private delivered = 0;
  private respawnT = 0;
  private acc = 0;
  private best = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CHOP_X, z: CHOP_Z, color: '#ff8a3d', size: 10 };
  private scratch = new THREE.Vector3();
  private lampMat = mats.unique({ color: 0x123f38, emissive: 0x17e6c8, emissiveIntensity: 1.4, roughness: 0.4 });
  private archMat = mats.unique({ color: 0x33221a, emissive: 0xff9a3d, emissiveIntensity: 1, roughness: 0.5 });
  private lampHead: THREE.Mesh | null = null;
  private archLamp: THREE.Mesh | null = null;
  private lampPole: InstHandle | null = null;
  private lampColor = new THREE.Color(0x17e6c8);
  private lastLampFrac = -1;

  constructor(private game: Game) {
    (game as any).flatbedJoyride = this;
    this.group.name = 'flatbed-joyride';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.lotRing = inst.add('ring', { x: LOT_X, y: 0.06, z: LOT_Z, scale: 3, color: 0xff8a3d, owner: this.group });
    this.chopRing = inst.add('ring', { x: CHOP_X, y: 0.06, z: CHOP_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.loadRing = inst.add('ringThin', { x: LOT_X, y: 0.07, z: LOT_Z, scale: 1.4, color: 0xff3344, owner: this.group });
    this.loadRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.loadBest();
    game.bus.on('playerDied', () => { if (!this.disposed && this.load) this.failLoad('BUSTED', 'the load was left behind'); });
  }

  busy(): boolean { return !!this.load; }

  private build() {
    // Six PropKit props only: rusted gate arch, LOAD sign, yard lamp, crates,
    // cones and a floodlight. The load lamp and arch lamp are the two moving
    // lights, each on its own unique emissive material.
    props.add(this.group, 'gantry', { x: LOT_X, z: LOT_Z - 9, text: 'FLATBED', color: 0xb5532a });
    props.add(this.group, 'sign', { x: LOT_X + 13.5, z: LOT_Z + 2, rotY: Math.PI / 2, text: 'LOAD', color: 0xb5532a });
    props.add(this.group, 'lamp', { x: LOT_X - 13, z: LOT_Z + 5, color: 0xffd98a });
    props.add(this.group, 'crates', { x: LOT_X - 12, z: LOT_Z - 4, rotY: 0.4, color: 0x8a5a3a });
    props.add(this.group, 'cones', { x: LOT_X + 11, z: LOT_Z + 7, rotY: -0.3, color: 0xd86a2a });
    props.add(this.group, 'floodlight', { x: LOT_X + 12, z: LOT_Z - 6, rotY: -0.5, color: 0xffe6a8 });
    this.lampPole = inst.add('pole', { x: LOT_X - 6, y: 0, z: LOT_Z + 4, sx: 0.12, sy: 2.6, sz: 0.12, color: 0x3a3d42, owner: this.group });
    this.lampHead = new THREE.Mesh(new THREE.SphereGeometry(0.35, 16, 12), this.lampMat);
    this.lampHead.position.set(LOT_X - 6, 2.85, LOT_Z + 4);
    this.lampHead.castShadow = false;
    this.group.add(this.lampHead);
    this.archLamp = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.35, 0.35), this.archMat);
    this.archLamp.position.set(LOT_X, 7.0, LOT_Z - 9);
    this.archLamp.castShadow = false;
    this.group.add(this.archLamp);
  }

  private updateLamps() {
    const elapsed = this.load ? this.game.time - this.load.markedAt : 0;
    const frac = Math.min(1, Math.max(0, elapsed / FRESH_S));
    if (Math.abs(frac - this.lastLampFrac) > 0.01) {
      this.lastLampFrac = frac;
      this.lampColor.setHex(0x17e6c8).lerp(this._rust ?? (this._rust = new THREE.Color(0xb5532a)), frac);
      this.lampMat.emissive.copy(this.lampColor);
    }
    this.lampMat.emissiveIntensity = (this.load && frac >= 1 ? 0.6 : 1.3) + Math.sin(this.game.time * 3) * 0.25;
    this.archMat.emissiveIntensity = 0.9 + Math.sin(this.game.time * 2.2) * 0.45;
  }
  private _rust: THREE.Color | null = null;

  private ensureFlatbed() {
    if (this.flatbed && !this.flatbed.destroyed && this.game.vehicles.includes(this.flatbed)) return;
    if (this.flatbed && !this.flatbed.destroyed && this.game.player.vehicle !== this.flatbed) { try { this.game.removeVehicle(this.flatbed); } catch { /* gone */ } }
    this.flatbed = this.game.spawnVehicle('truck-flat', this.scratch.set(LOT_X, 0.9, LOT_Z + 6.5), -1.57, 0xd86a2a);
    this.flatbed.input.handbrake = true;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private loadBest() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-flatbed-joyride') ?? '{}').best) || 0; } catch { /* first run */ } }
  private saveBest() { try { localStorage.setItem('havocbay-flatbed-joyride', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }

  private spawnParked() {
    const live = this.parked.filter((v) => !v.destroyed && this.game.vehicles.includes(v));
    if (live.length) this.parked = live;
    if (this.parked.length >= 3) return;
    const used = new Set(this.parked.map((v) => v.kind));
    for (const spot of SPOTS) {
      if (this.parked.length >= 3) return;
      const kind = KINDS.find((k) => k in VEHICLE_SPECS && !used.has(k)) ?? 'sedan';
      if (this.load?.car && this.load.car.kind === kind) continue;
      const v = this.game.spawnVehicle(kind, this.scratch.set(LOT_X + spot[0], 0.9, LOT_Z + spot[1]), spot[2], COLORS[this.parked.length % COLORS.length]);
      v.input.handbrake = true;
      this.parked.push(v);
      used.add(kind);
    }
  }

  private markLoad(car: Vehicle) {
    if (this.load || !this.open()) return;
    this.load = { car, markedAt: this.game.time, heatRaised: false };
    this.parked = this.parked.filter((v) => v !== car);
    this.loadRing.set(car.position.x, 0.07, car.position.z, 2.2);
    this.loadRing.setColor(0xff3344);
    this.loadRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'flatbed-joyride', text: 'Haul the load to the chop lot' });
    this.game.hud.toast('LOAD MARKED', 'Load lamp fresh - deliver in 2 minutes for double');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(car.position.x, 1, car.position.z) });
  }

  private failLoad(big: string, small: string) {
    if (!this.load) return;
    const v = this.load.car;
    this.load = null;
    this.loadRing.setVisible(false);
    if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    this.respawnT = 6;
    this.game.bus.emit('mission', { kind: 'fail', id: 'flatbed-joyride' });
    this.game.hud.toast(big, small);
  }

  private deliver() {
    const load = this.load!;
    this.load = null;
    this.loadRing.setVisible(false);
    const elapsed = this.game.time - load.markedAt;
    const fresh = elapsed <= FRESH_S;
    const pay = fresh ? PAY.petty * 2 : PAY.petty;
    this.delivered++;
    this.game.bus.emit('cash', { amount: pay, reason: 'flatbed delivery' });
    if (this.delivered >= 3) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'flatbed gig complete' });
      this.game.hud.toast('GIG BANKED', `3 loads done - +${PAY.gig} dollars bonus`);
      if (this.delivered > this.best) { this.best = this.delivered; this.saveBest(); }
      this.delivered = 0;
      this.game.bus.emit('mission', { kind: 'pass', id: 'flatbed-joyride' });
    } else {
      this.game.hud.toast(fresh ? 'FRESH FLIP' : 'COLD LOAD', fresh ? `+${pay} dollars double - ${this.delivered} of 3 loads` : `+${pay} dollars petty only - ${this.delivered} of 3 loads`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'flatbed-joyride' });
    }
    const v = load.car;
    if (!v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v);
    this.respawnT = 6;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - LOT_X, cam.z - LOT_Z) < 300;
    this.group.visible = near;
    if (near) { this.ensureFlatbed(); this.updateLamps(); }
    const pNear = Math.hypot(this.game.player.position.x - LOT_X, this.game.player.position.z - LOT_Z) < 18;
    this.lotRing.setVisible(true);
    this.chopRing.setVisible(!!this.load);
    if (!this.open()) {
      if (this.load) this.failLoad('DAWN BROKE', 'the chop lot shutters before sunrise');
      this.setHud(pNear ? 'Flatbed Joyride runs 20:00 - 04:00' : '');
      return;
    }
    if (!near && !this.load) { this.setHud(''); return; }
    if (this.respawnT > 0) { this.respawnT -= dt; if (this.respawnT <= 0) this.spawnParked(); }
    else if (!this.load) this.spawnParked();

    const p = this.game.player.position;
    if (!this.load && !this.game.player.vehicle && !this.game.dead) {
      for (const v of this.parked) {
        if (v.destroyed) continue;
        const dx = p.x - v.position.x, dz = p.z - v.position.z;
        if (dx * dx + dz * dz < 30) {
          (this.game as any).interact?.offer({
            id: 'flatbed-mark', x: v.position.x, y: 1, z: v.position.z, r: 4.5, priority: 4,
            label: `Mark the ${VEHICLE_SPECS[v.kind]?.name ?? v.kind} as the load`,
            act: () => this.markLoad(v),
          });
          break;
        }
      }
    }

    if (!this.load) {
      this.setHud(pNear ? `Flatbed Joyride - ${this.delivered} of 3 loads banked` : '');
      return;
    }
    const car = this.load.car;
    const left = DELIVER_S - (this.game.time - this.load.markedAt);
    if (left <= 0) { this.failLoad('TOO LATE', 'the chop crew already left'); return; }
    if (car.destroyed || !this.game.vehicles.includes(car)) { this.failLoad('LOAD LOST', 'the car was wrecked'); return; }
    const driving = this.game.player.vehicle === car;
    this.loadRing.set(car.position.x, 0.07, car.position.z, 2.2);
    this.blip.x = CHOP_X; this.blip.z = CHOP_Z;
    this.game.frameBlips.push(this.blip);
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (driving && !this.load.heatRaised) {
        for (const v of this.game.vehicles) {
          if (v.kind === 'police' && !v.destroyed && Math.hypot(v.position.x - car.position.x, v.position.z - car.position.z) < 18) {
            this.load.heatRaised = true;
            this.game.wanted.addHeat(50);
            this.game.hud.toast('COP SPOTTED', 'Heat up - 0.5 star for the chase');
            break;
          }
        }
      }
    }
    const dChop = Math.hypot(car.position.x - CHOP_X, car.position.z - CHOP_Z);
    if (driving && dChop < 6) { this.deliver(); return; }
    const elapsed = this.game.time - this.load.markedAt;
    const fresh = elapsed <= FRESH_S;
    this.setHud(driving
      ? `Haul to the chop lot - ${Math.ceil(left)}s left${fresh ? ' - FRESH: double pay!' : ''} (${this.delivered} of 3 banked)`
      : `Get in the marked load - ${Math.ceil(left)}s left`);
  }

  debug() {
    return {
      active: !!this.load || this.delivered > 0,
      visible: this.group.visible,
      open: this.open(),
      load: !!this.load,
      delivered: this.delivered,
      parked: this.parked.filter((v) => !v.destroyed).length,
      best: this.best,
      lot: `${LOT_X},${LOT_Z}`,
      chop: `${CHOP_X},${CHOP_Z}`,
    };
  }

  dispose() {
    this.disposed = true;
    this.load = null;
    for (const v of this.parked) if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    this.parked.length = 0;
    if (this.flatbed && !this.flatbed.destroyed && this.game.player.vehicle !== this.flatbed) { try { this.game.removeVehicle(this.flatbed); } catch { /* already gone */ } }
    this.flatbed = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.lampPole?.remove(); this.lampPole = null;
    this.lampMat.dispose(); this.archMat.dispose();
    this.lotRing.remove();
    this.chopRing.remove();
    this.loadRing.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).flatbedJoyride;
  }
}
