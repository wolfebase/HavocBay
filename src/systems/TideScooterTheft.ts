/**
 * S2472 - Tide Scooter Theft: steal the scooter the tide leaves behind.
 * Shore at (-1340, -1460), water to the west, dry-side stall 15 m east of
 * the water line, wet sand between. Open 08:00-17:00. A PAY.petty entry
 * starts a 5-minute run: 4 stranded scooters wash up on the sand; hold E
 * (2 s) beside one to steal it, then ride it to the dry-side gate for
 * PAY.petty each, PAY.heist for all 4, PAY.score if all 4 beat the tide.
 * The tide returns after 180 s: it washes one stranded scooter back, takes
 * PAY.petty and adds 20 heat. Greed is the cost - deliver fast.
 * Perf: 4 reused scooters, merged wet-sand / foam tide line, 4 rings,
 * skip when the camera is > 300 m. Phone: driving is the stick, stealing
 * is a hold tap via game.interact.offer.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -1340, CZ = -1460;
const NEAR = 300;
const STALL_X = CX - 3, STALL_Z = CZ - 6; // 15 m east of the water line (x = CX - 18)
const GATE_X = CX + 12, GATE_Z = CZ + 4;
const RUN_S = 300, TIDE_S = 180, STEAL_HOLD = 2, COUNT = 4;
const SPOTS: { x: number; z: number; yaw: number; color: number }[] = [
  { x: CX - 12, z: CZ - 14, yaw: 0.4, color: 0xd8322a },
  { x: CX - 9, z: CZ - 5, yaw: -0.3, color: 0x2a6fd8 },
  { x: CX - 11, z: CZ + 4, yaw: 0.9, color: 0x2fbf71 },
  { x: CX - 8, z: CZ + 13, yaw: -0.8, color: 0xffb020 },
];
const KIND = 'hatchback-sports' in VEHICLE_SPECS ? 'hatchback-sports' : 'sedan';

interface Scooter { v: Vehicle; idx: number; stolen: boolean; delivered: boolean; taken: boolean; ring: InstHandle }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class TideScooterTheft implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private tideGroup = new THREE.Group();
  private scooters: Scooter[] = [];
  private stallRing: InstHandle;
  private gateRing: InstHandle;
  private blip: Blip = { x: GATE_X, z: GATE_Z, color: '#2fbf71', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private open = false;
  private timeLeft = 0;
  private tideT = 0;
  private tideBack = false;
  private deliveredCount = 0;
  private heistPaid = false;
  private lastTideX = -1;
  private tideGeo: THREE.BufferGeometry | null = null;
  private wetGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).tideScooterTheft = this;
    this.group.name = 'tide-scooter-theft';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.stallRing = inst.add('ring', { x: STALL_X, y: this.ground(STALL_X, STALL_Z) + 0.06, z: STALL_Z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.gateRing = inst.add('ring', { x: GATE_X, y: this.ground(GATE_X, GATE_Z) + 0.06, z: GATE_Z, scale: 2.6, color: 0x2fbf71, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.endRun(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tidescooter', name: 'TIDE SCOOTER', glyph: 'T', bg: '#123a4a',
        rows: () => [{ t: 'Tide Scooter Theft', s: this.running ? `${this.deliveredCount}/4 delivered - ${Math.ceil(this.timeLeft)}s left` : '08:00-17:00, 4 stranded scooters', c: '#ffd23f' }],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number { return this.game.city.heightAt(x, z); }

  private build() {
    props.add(this.group, 'stall', { x: STALL_X, y: this.ground(STALL_X, STALL_Z), z: STALL_Z, rotY: Math.PI / 2, text: 'TIDE SCOOTERS', color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: STALL_X + 3, y: this.ground(STALL_X + 3, STALL_Z + 2), z: STALL_Z + 2, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: GATE_X, y: this.ground(GATE_X, GATE_Z - 4), z: GATE_Z - 4, rotY: -0.5, color: 0x2fbf71 });
    props.add(this.group, 'barrier', { x: GATE_X - 2.5, y: this.ground(GATE_X - 2.5, GATE_Z), z: GATE_Z, rotY: 0.3, color: 0xffb020 });
    props.add(this.group, 'barrier', { x: GATE_X + 2.5, y: this.ground(GATE_X + 2.5, GATE_Z), z: GATE_Z, rotY: -0.2, color: 0xffb020 });
    props.add(this.group, 'crates', { x: STALL_X + 3.5, y: this.ground(STALL_X + 3.5, STALL_Z - 2), z: STALL_Z - 2, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'cones', { x: GATE_X - 4, y: this.ground(GATE_X - 4, GATE_Z + 3), z: GATE_Z + 3, rotY: 1.2, color: 0xff6a2a });
    // Wet-sand strip on the sand between water and stall, following the steep ground.
    const wet: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const z = CZ - 20 + i * 10;
      wet.push(tint(new THREE.BoxGeometry(8, 0.08, 10).toNonIndexed(), 0x6b5a42).translate(CX - 10, this.ground(CX - 10, z) + 0.04, z));
    }
    this.wetGeo = mergeGeometries(wet, false);
    wet.forEach((g) => g.dispose());
    if (this.wetGeo) {
      const mesh = new THREE.Mesh(this.wetGeo, mats.std({ vertexColors: true, roughness: 1 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // Foam tide line: drifts east as the tide returns.
    const foam: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const z = CZ - 20 + i * 10;
      foam.push(tint(new THREE.BoxGeometry(0.9, 0.1, 10).toNonIndexed(), 0xe8f4ff).translate(CX - 18, this.ground(CX - 18, z) + 0.1, z));
    }
    this.tideGeo = mergeGeometries(foam, false);
    foam.forEach((g) => g.dispose());
    if (this.tideGeo) {
      const mesh = new THREE.Mesh(this.tideGeo, mats.basic({ vertexColors: true, transparent: true, opacity: 0.85 }));
      mesh.castShadow = false;
      this.tideGroup.add(mesh);
      this.group.add(this.tideGroup);
    }
  }

  private clearScooters() {
    for (const s of this.scooters) {
      s.ring.remove();
      if (!s.v.destroyed && this.game.player.vehicle !== s.v) this.game.removeVehicle(s.v);
    }
    this.scooters.length = 0;
  }

  private spawnScooters() {
    this.clearScooters();
    SPOTS.forEach((spot, i) => {
      const v = this.game.spawnVehicle(KIND, new THREE.Vector3(spot.x, this.ground(spot.x, spot.z) + 0.9, spot.z), spot.yaw, spot.color);
      v.input.handbrake = true;
      const ring = inst.add('ring', { x: spot.x, y: this.ground(spot.x, spot.z) + 0.06, z: spot.z, scale: 1.8, color: 0xffd23f, owner: this.group });
      this.scooters.push({ v, idx: i, stolen: false, delivered: false, taken: false, ring });
    });
  }

  start() {
    if (this.running || this.disposed || !this.open) return;
    if (!charge(this.game, PAY.petty, 'tide scooter entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.spawnScooters();
    this.running = true;
    this.timeLeft = RUN_S;
    this.tideT = TIDE_S;
    this.tideBack = false;
    this.deliveredCount = 0;
    this.heistPaid = false;
    this.lastTideX = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-scooter-theft', text: 'Steal the stranded scooters before the tide returns' });
    this.game.hud.toast('TIDE RUN', `Steal and deliver 4 scooters - ${RUN_S}s, tide in ${TIDE_S}s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(STALL_X, 1, STALL_Z) });
  }

  private endRun(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    this.clearScooters();
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'tide-scooter-theft' });
    if (why) this.game.hud.toast(ok ? 'TIDE RUN DONE' : 'TIDE RUN OVER', why);
  }

  private steal(s: Scooter) {
    if (!this.running || s.stolen || s.delivered || s.taken) return;
    s.stolen = true;
    s.ring.setColor(0x2fbf71);
    this.game.hud.toast('STOLEN', 'Ride it to the dry-side gate');
    this.game.wanted.addHeat(10);
  }

  private deliver(s: Scooter) {
    s.delivered = true;
    s.ring.setVisible(false);
    this.deliveredCount++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'scooter delivered' });
    this.game.hud.toast('DELIVERED', `+${PAY.petty} dollars - ${this.deliveredCount}/4`);
    if (this.deliveredCount >= COUNT) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'all 4 scooters delivered' });
      if (!this.tideBack) { this.game.bus.emit('cash', { amount: PAY.score, reason: 'beat the tide' }); this.game.hud.toast('BEAT THE TIDE', `+${PAY.score} dollars bonus`); }
      else this.game.hud.toast('ALL 4 DELIVERED', `+${PAY.heist} dollars`);
      this.endRun(true, 'All 4 scooters banked');
    }
  }

  private tideReturns() {
    this.tideBack = true;
    const s = this.scooters.find((x) => !x.stolen && !x.delivered && !x.taken);
    if (s) {
      s.taken = true;
      s.ring.setVisible(false);
      if (!s.v.destroyed && this.game.player.vehicle !== s.v) this.game.removeVehicle(s.v);
      const lost = takeUpTo(this.game, PAY.petty, 'tide took a scooter');
      this.game.wanted.addHeat(20);
      this.game.hud.toast('THE TIDE TAKES ONE', lost > 0 ? `-${lost} dollars and +20 heat` : '+20 heat - the sea takes one');
    } else {
      this.game.hud.toast('THE TIDE RETURNS', 'All scooters already grabbed');
    }
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const h = this.game.gfx.timeOfDay;
    this.open = h >= 8 && h < 17;
    if (!this.open) {
      if (this.running) this.endRun(false, 'The stall closed for the day');
      else if (this.scooters.length) this.clearScooters();
    } else if (!this.running && !this.scooters.length && !this.disposed) {
      this.spawnScooters();
    }
    if (!this.open) { this.setHud(''); return; }
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!this.running && !this.game.player.vehicle && !this.game.dead
      && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36) {
      interact?.offer({
        id: 'tide-scooter-start', x: STALL_X, y: 1, z: STALL_Z, r: 5, priority: 3, vehicleOk: true,
        label: `Start tide run - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
    }
    if (!this.running) { this.setHud(''); return; }
    this.timeLeft -= d;
    this.tideT -= d;
    if (!this.tideBack && this.tideT <= 0) this.tideReturns();
    const progress = this.tideBack ? 1 : 1 - Math.max(0, this.tideT) / TIDE_S;
    const tx = progress * 10;
    if (Math.abs(tx - this.lastTideX) > 0.05) { this.lastTideX = tx; this.tideGroup.position.x = tx; }
    // Steal offers (on foot, hold 2 s) and delivery check (driving the stolen scooter).
    let target: Scooter | null = null;
    for (const s of this.scooters) {
      if (s.taken || s.delivered) continue;
      if (!s.stolen && !this.game.player.vehicle && !this.game.dead) {
        const vp = s.v.position;
        if ((p.x - vp.x) ** 2 + (p.z - vp.z) ** 2 < 16) {
          interact?.offer({ id: `tide-scooter-${s.idx}`, x: vp.x, y: 1, z: vp.z, r: 4, priority: 5, hold: STEAL_HOLD, label: 'Steal the stranded scooter', act: () => this.steal(s) });
        }
      }
      if (s.stolen && this.game.player.vehicle === s.v && (p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 20.25) target = s;
    }
    if (target) this.deliver(target);
    if (this.timeLeft <= 0) { this.endRun(false, `Time up - ${this.deliveredCount}/4 delivered`); return; }
    // Blip: gate when carrying a stolen scooter, else the nearest stranded one.
    const pv = this.game.player.vehicle;
    const carrying = this.scooters.some((s) => s.stolen && !s.delivered && pv === s.v);
    if (carrying) { this.blip.x = GATE_X; this.blip.z = GATE_Z; this.blip.color = '#2fbf71'; }
    else {
      let bd = Infinity;
      for (const s of this.scooters) {
        if (s.taken || s.delivered || s.stolen) continue;
        const dd = (p.x - s.v.position.x) ** 2 + (p.z - s.v.position.z) ** 2;
        if (dd < bd) { bd = dd; this.blip.x = s.v.position.x; this.blip.z = s.v.position.z; }
      }
      this.blip.color = '#ffd23f';
    }
    this.game.frameBlips.push(this.blip);
    this.setHud(this.tideT < 30 && !this.tideBack
      ? `TIDE ${this.deliveredCount}/4 - sea in ${Math.ceil(Math.max(0, this.tideT))}s!`
      : `TIDE ${this.deliveredCount}/4 - ${Math.ceil(this.timeLeft)}s left`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open, delivered: this.deliveredCount, timeLeft: Math.ceil(Math.max(0, this.timeLeft)), tideBack: this.tideBack, scooters: this.scooters.length };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearScooters();
    this.stallRing.remove();
    this.gateRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.wetGeo?.dispose();
    this.tideGeo?.dispose();
    this.hud?.remove();
    delete (this.game as any).tideScooterTheft;
  }
}
