import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 176, CZ = -152;
const NEAR = 280;
const OPEN_H = 9, CLOSE_H = 23;
const DESTS: { x: number; z: number; name: string }[] = [
  { x: 92, z: -118, name: 'Harbour Steps' },
  { x: 236, z: -96, name: 'Neon Arcade' },
  { x: 120, z: -238, name: 'South Market' },
  { x: 208, z: -246, name: 'Cliffside Lookout' },
  { x: 64, z: -204, name: 'Old Lighthouse Road' },
  { x: 264, z: -182, name: 'East Gate Plaza' },
];
const NAMES = ['Rae', 'Milo', 'Juno', 'Theo', 'Sable', 'Kit', 'Nadia', 'Orin'];

export class PassengerPanicCab implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private disposed = false;
  private standRing!: InstHandle;
  private destRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ped: CharacterModel | null = null;
  private pedState: 'waiting' | 'riding' | 'fleeing' | 'none' = 'none';
  private fleeT = 0;
  private fleeYaw = 0;
  private fleeX = CX; private fleeZ = CZ;

  private fare = false;
  private talking = false;
  private calmCooldown = 0;
  private destIdx = -1;
  private dest: { x: number; z: number; name: string } = DESTS[0];
  private destName = '';
  private panic = 0;
  private pot = 0;
  private elapsed = 0;
  private everHigh = false;
  private changedDest = false;
  private changeCooldown = 0;
  private grabbing = false;
  private onFootT = 0;
  private lastDist = -1;
  private acc = 0;
  private ownTaxi: Vehicle | null = null;
  private seed = 1;

  constructor(private game: Game) {
    (game as any).passengerPanicCab = this;
    this.group.name = 'passenger-panic-cab';
    game.gfx.scene.add(this.group);
    this.buildStand();
    this.standRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.destRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.destRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.fare) this.endFare('driver down'); });
    this.registerPhone();
  }

  private buildStand() {
    const dark: THREE.BufferGeometry[] = [], yellow: THREE.BufferGeometry[] = [];
    const box = (arr: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed(); g.translate(x, y, z); arr.push(g);
    };
    props.add(this.group, 'bench', { x: CX - 24, z: CZ + 12, scale: 5 / 1.8 });
    box(yellow, CX, 3.1, CZ, 0.22, 3.1, 0.22); // sign pole
    box(yellow, CX, 3.85, CZ, 2.6, 0.9, 0.3); // taxi sign
    box(yellow, CX + 2.2, 0.5, CZ + 1.2, 0.5, 1, 0.5); // luggage trolley-ish block
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return;
      const m = new THREE.Mesh(geo, mat); m.castShadow = false; m.receiveShadow = true;
      m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m);
    };
    if (dark.length) mk(dark, mats.std({ color: 0x3a4048, roughness: 0.85 }));
    mk(yellow, mats.std({ color: 0xffc51f, roughness: 0.5, emissive: 0x664d00, emissiveIntensity: 0.4 }));
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private camNear(r = NEAR): boolean { const c = this.game.gfx.camera.position; const dx = c.x - CX, dz = c.z - CZ; return dx * dx + dz * dz < r * r; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(name: string) { try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5 }); } catch { /* optional */ } }

  private makePed() {
    if (this.ped) return;
    const female = Math.random() < 0.5;
    const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    try { m.applyLook(randomLook(female ? 'casual' : 'worker', female, Math.random)); } catch { /* default look */ }
    this.ped = m; this.pedState = 'waiting';
    m.object.position.set(CX + 1.6, 0, CZ + 1.4); m.object.rotation.y = Math.PI * 0.75;
    m.whenReady.then(() => { if (!this.disposed && this.ped === m && this.pedState === 'waiting') m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
  }
  private removePed() {
    if (!this.ped) return;
    this.group.remove(this.ped.object); this.ped = null; this.pedState = 'none';
  }

  private pickDest(avoid = -1): number {
    let i = Math.floor(Math.random() * DESTS.length);
    for (let tries = 0; i === avoid && tries < 8; tries++) i = Math.floor(Math.random() * DESTS.length);
    return i;
  }

  start() {
    if (this.disposed || this.fare) return;
    if (!this.game.player.vehicle) {
      const kind = 'taxi' in VEHICLE_SPECS ? 'taxi' : 'sedan';
      try { this.ownTaxi = this.game.spawnVehicle(kind, new THREE.Vector3(166, 0.9, -145), Math.PI * 0.25, 0xffc51f); } catch { this.ownTaxi = null; }
    }
    this.beginFare(70, 0);
  }
  stop() { if (this.fare) this.endFare('stopped'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.fare; }

  private async beginFare(base: number, panicStart: number) {
    if (this.fare || this.talking) return;
    this.talking = true;
    const name = NAMES[Math.floor(Math.random() * NAMES.length)];
    const dest = this.pickDest();
    let pick: string | null = null;
    const dlg = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
    if (dlg && typeof dlg.play === 'function') {
      try {
        pick = await dlg.play([
          { who: name, text: `Oh thank goodness. I am scared to be out here alone - please, drive gently, driver.` },
          { who: 'player', text: `What is the fare, and how careful do you need me to be?`, choice: [
            { label: 'Quick trip - 45 dollars', value: 'rush' },
            { label: 'Calm ride - 70 dollars', value: 'calm' },
            { label: 'Scenic tour - 90 dollars', value: 'tour' },
          ] },
        ]);
      } catch { pick = null; }
    }
    if (this.disposed || this.fare) { this.talking = false; return; }
    this.talking = false;
    let pot = base, panic = panicStart;
    if (pick === 'rush') { pot = 45; panic = 12; }
    else if (pick === 'tour') { pot = 90; }
    this.startFare(pot, panic, dest, name);
  }

  private startFare(pot: number, panic: number, dest: number, name: string) {
    this.fare = true; this.pot = pot; this.panic = panic; this.elapsed = 0;
    this.destIdx = dest; this.destName = DESTS[dest].name; this.dest = DESTS[dest];
    this.everHigh = panic >= 40; this.changedDest = false; this.changeCooldown = 0;
    this.grabbing = false; this.onFootT = 0; this.lastDist = -1; this.calmCooldown = 0;
    this.blip.x = this.dest.x; this.blip.z = this.dest.z;
    this.destRing.set(this.dest.x, 0.05, this.dest.z, 3); this.destRing.setColor(0x3cdc5a); this.destRing.setVisible(true);
    this.makePed();
    if (this.ped) { this.pedState = 'riding'; this.ped.whenReady.then(() => { if (!this.disposed && this.pedState === 'riding') this.ped?.play('drive', 0); }).catch(() => {}); }
    this.game.bus.emit('mission', { kind: 'start', id: 'passenger-panic-cab', text: `Drive ${name} to ${this.destName} - keep panic low` });
    this.game.hud.toast('FARE PICKED UP', `${name} to ${this.destName} - ${Math.round(pot)} dollars`);
    this.sound('bong_001.ogg');
  }

  private endFare(why: string) {
    if (!this.fare && this.pedState !== 'fleeing') return;
    this.fare = false; this.destRing.setVisible(false);
    if (why === 'panic-out') { this.jumpOut(); }
    else if (this.pedState === 'riding') { this.removePed(); this.pedState = 'none'; }
    this.setHud('');
    if (this.ownTaxi && !this.ownTaxi.destroyed && this.game.player.vehicle !== this.ownTaxi) { try { this.game.removeVehicle(this.ownTaxi); } catch { /* gone */ } this.ownTaxi = null; }
  }

  private jumpOut() {
    const v = this.game.player.vehicle;
    if (v && !v.destroyed) { this.fleeX = v.position.x + Math.sin(v.yaw + 1.2) * 3; this.fleeZ = v.position.z + Math.cos(v.yaw + 1.2) * 3; this.fleeYaw = v.yaw + 1.2; }
    else { this.fleeX = CX + 4; this.fleeZ = CZ + 4; this.fleeYaw = Math.PI * 0.25; }
    this.pedState = 'fleeing'; this.fleeT = 7;
    if (this.ped) {
      this.ped.object.position.set(this.fleeX, 0, this.fleeZ); this.ped.object.rotation.y = this.fleeYaw;
      this.ped.whenReady.then(() => { if (!this.disposed && this.pedState === 'fleeing') this.ped?.play('run', 0); }).catch(() => {});
    }
    this.game.wanted.addHeat(25);
    this.game.bus.emit('mission', { kind: 'fail', id: 'passenger-panic-cab' });
    this.game.hud.toast('PASSENGER JUMPED OUT', 'Pot lost - 25 heat');
    this.sound('error_001.ogg');
    this.fare = false; this.destRing.setVisible(false); this.setHud('');
  }

  private dropoff() {
    if (!this.fare || this.destIdx < 0) return;
    const calm = !this.everHigh;
    const pay = Math.round(this.pot * (calm ? 2 : 1));
    this.game.bus.emit('cash', { amount: pay, reason: 'panic cab fare' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'passenger-panic-cab' });
    this.game.hud.toast(calm ? 'CALM DROP-OFF - DOUBLED' : 'FARE DELIVERED', `+${pay} dollars`);
    this.sound('success_001.ogg');
    this.fare = false; this.destRing.setVisible(false); this.removePed(); this.setHud('');
  }

  private async calmScene() {
    if (!this.fare || this.talking || this.calmCooldown > 0) return;
    this.talking = true; this.calmCooldown = 9;
    const panic = Math.round(this.panic);
    const dlg = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
    if (!dlg || typeof dlg.play !== 'function') { this.talking = false; this.panic = Math.max(0, this.panic - 25); return; }
    let pick: string | null = null;
    try {
      pick = await dlg.play([
        { who: 'player', text: panic >= 70 ? 'Hey - breathe. Hands off the wheel. I have got this.' : 'You look tense. We are fine. Tell me what is worrying you.' },
        { who: 'player', text: 'How do I settle them?', choice: [
          { label: 'Talk it down - panic -25', value: 'calm' },
          { label: 'Distract - snack, panic -18, pot -8', value: 'distract' },
          { label: 'Bribe 25 dollars - panic -40, pot +10', value: 'bribe' },
        ] },
      ]);
    } catch { pick = null; }
    if (this.disposed) { this.talking = false; return; }
    this.talking = false;
    if (pick === 'calm') { this.panic = Math.max(0, this.panic - 25); this.game.hud.toast('CALMED DOWN', 'Panic -25'); }
    else if (pick === 'distract') { this.panic = Math.max(0, this.panic - 18); this.pot = Math.max(20, this.pot - 8); this.game.hud.toast('DISTRACTED', 'Panic -18, pot -8'); }
    else if (pick === 'bribe') {
      if (this.game.player.cash >= 25) { this.game.bus.emit('cash', { amount: -25, reason: 'panic cab bribe' }); this.panic = Math.max(0, this.panic - 40); this.pot += 10; this.game.hud.toast('BRIBED CALM', 'Panic -40, pot +10'); }
      else this.game.hud.toast('NOT ENOUGH CASH', 'Bribe needs 25 dollars');
    }
  }

  private stepPanic() {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) { this.onFootT++; if (this.onFootT > 30) this.endFare('left on foot'); return; }
    this.onFootT = 0;
    const kmh = v.speedKmh;
    if (kmh > 85) this.panic += 7;
    else if (kmh > 60) this.panic += Math.round((kmh - 60) * 0.25) + 1;
    if (v.slip > 0.5 && kmh > 30) this.panic += 5;
    const dx = this.dest.x - v.position.x, dz = this.dest.z - v.position.z;
    const dist = Math.hypot(dx, dz);
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
    if (kmh > 15 && (fx * dx + fz * dz) / (dist || 1) < -0.3) this.panic += 4;
    if (this.lastDist > 0 && dist > this.lastDist + 2 && kmh > 15) this.panic += 3;
    if (kmh < 20) this.panic -= 4; else this.panic -= 1;
    this.lastDist = dist;
    this.panic = Math.max(0, Math.min(100, this.panic));
    if (this.panic >= 40) this.everHigh = true;
    if (this.panic >= 70 && !this.changedDest && this.changeCooldown <= 0) {
      this.changedDest = true; this.changeCooldown = 999;
      const old = this.destName; const nd = this.pickDest(this.destIdx);
      this.destIdx = nd; this.dest = DESTS[nd]; this.destName = this.dest.name;
      this.blip.x = this.dest.x; this.blip.z = this.dest.z;
      this.destRing.set(this.dest.x, 0.05, this.dest.z, 3);
      this.game.hud.toast('FARE CHANGED DESTINATION', `${old} to ${this.destName}`);
      this.panic = Math.min(this.panic, 78);
    }
    if (this.panic >= 90) {
      if (!this.grabbing) { this.grabbing = true; this.game.hud.toast('GRABBING THE WHEEL', 'Slow down or they will jump'); }
    } else if (this.panic < 60) this.grabbing = false;
    if (this.panic >= 100) this.jumpOut();
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({ key: 'paniccab', name: 'PANIC CAB', glyph: 'P', bg: '#c9a227', rows: () => [
        { t: 'Panic Cab Stand', s: this.fare ? `Fare live - panic ${Math.round(this.panic)}%, pot ${Math.round(this.pot)}` : this.openNow() ? 'Open 09:00-23:00 - drive to the stand' : 'Closed - opens 09:00', c: '#ffd23f' },
        { t: 'Start a fare', s: this.fare ? 'Already riding' : 'Talk the fare down', act: () => this.start() },
      ] });
    } catch { /* phone optional */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const near = this.camNear();
    this.group.visible = near || this.fare;
    if (!near && !this.fare) { this.setHud(''); return; }
    if (this.calmCooldown > 0) this.calmCooldown -= dt;
    if (this.changeCooldown > 0 && this.changeCooldown < 900) this.changeCooldown -= dt;

    if (!this.fare && this.pedState === 'none' && this.openNow() && !this.talking) this.makePed();
    if (!this.openNow() && this.pedState === 'waiting') this.removePed();

    const p = this.game.player.position;
    const inCar = !!this.game.player.vehicle;
    const dxStand = p.x - CX, dzStand = p.z - CZ;
    const nearStand = dxStand * dxStand + dzStand * dzStand < 200; // ~14 m

    if (!this.fare && !this.talking && inCar && nearStand && this.openNow()) {
      (this.game as any).interact?.offer({
        id: 'panic-cab-pickup', x: CX, y: 1, z: CZ, r: 14, priority: 4, vehicleOk: true,
        label: 'Pick up a nervous fare',
        act: () => { void this.beginFare(70, 0); },
      });
    }

    if (this.fare) {
      this.elapsed += dt;
      if (this.elapsed > 240) { this.game.bus.emit('mission', { kind: 'fail', id: 'passenger-panic-cab' }); this.game.hud.toast('FARE LOST', 'Four minutes are over: the passenger takes the tram'); this.endFare('late'); return; }
      this.pot += dt * (10 / 60);
      this.acc += dt;
      if (this.acc >= 1) { this.acc = 0; this.stepPanic(); }
      const v = this.game.player.vehicle;
      if (v && !v.destroyed) {
        const dx = this.dest.x - v.position.x, dz = this.dest.z - v.position.z;
        if (dx * dx + dz * dz < 64 && v.speedKmh < 15) {
          (this.game as any).interact?.offer({
            id: 'panic-cab-drop', x: this.dest.x, y: 1, z: this.dest.z, r: 8, priority: 5, vehicleOk: true,
            label: `Drop off at ${this.destName} - ${Math.round(this.pot)} dollars${this.everHigh ? '' : ' (doubles if calm)'}`,
            act: () => this.dropoff(),
          });
        }
        if (this.panic > 15 && this.calmCooldown <= 0) {
          (this.game as any).interact?.offer({
            id: 'panic-cab-calm', x: v.position.x, y: 1, z: v.position.z, r: 6, priority: 3, vehicleOk: true,
            label: `Calm the passenger (panic ${Math.round(this.panic)}%)`,
            act: () => { void this.calmScene(); },
          });
        }
        this.blip.x = this.dest.x; this.blip.z = this.dest.z;
        this.blip.color = this.panic >= 70 ? '#ff4444' : this.panic >= 40 ? '#ffb133' : '#3cdc5a';
        this.game.frameBlips.push(this.blip);
        if (this.destRing.visible) {
          this.destRing.setColor(this.panic >= 70 ? 0xff4444 : this.panic >= 40 ? 0xffb133 : 0x3cdc5a);
        }
      }
      this.setHud(`PANIC CAB - panic ${Math.round(this.panic)}%  pot ${Math.round(this.pot)} dollars  ${this.destName}  ${Math.ceil(240 - this.elapsed)}s`);
    } else this.setHud('');

    // passenger ped
    if (this.ped) {
      if (this.pedState === 'riding' && inCar) {
        const v = this.game.player.vehicle!;
        if (!v.destroyed) {
          const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
          this.ped.object.position.set(v.position.x + fz * 0.65, v.position.y + 0.35, v.position.z - fx * 0.65);
          this.ped.object.rotation.y = v.yaw;
          if (this.camNear(120)) this.ped.update(dt);
        }
      } else if (this.pedState === 'waiting') {
        if (this.camNear(120)) this.ped.update(dt);
      } else if (this.pedState === 'fleeing') {
        this.fleeT -= dt;
        this.ped.object.position.set(this.fleeX, 0, this.fleeZ);
        this.fleeX += Math.sin(this.fleeYaw) * 4.5 * dt; this.fleeZ += Math.cos(this.fleeYaw) * 4.5 * dt;
        if (this.camNear(140)) this.ped.update(dt);
        if (this.fleeT <= 0) this.removePed();
      }
    }
  }

  debug() {
    return { active: this.fare, visible: this.group.visible, panic: Math.round(this.panic), pot: Math.round(this.pot), dest: this.fare ? this.destName : '', ped: this.pedState };
  }

  dispose() {
    this.disposed = true;
    this.fare = false;
    this.removePed();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    try { this.standRing.remove(); this.destRing.remove(); } catch { /* already gone */ }
    if (this.ownTaxi && !this.ownTaxi.destroyed && this.game.player.vehicle !== this.ownTaxi) { try { this.game.removeVehicle(this.ownTaxi); } catch { /* gone */ } }
    this.ownTaxi = null;
    this.hud?.remove();
    delete (this.game as any).passengerPanicCab;
  }
}
