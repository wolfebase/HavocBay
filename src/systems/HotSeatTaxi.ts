import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Hot Seat Taxi - the fun is driving on gossip: the passenger shouts LEFT or
// RIGHT at every corner and sometimes lies, so you read the person against
// the blip instead of trusting either one blindly. A right turn pays, all
// four pays the gig tip; a wrong turn costs 10 seconds.
const CX = 353, CZ = 82;
const NEAR = 300, PITCH = 82;
const FARE_S = 240, OPEN_H = 11, CLOSE_H = 21;
const ZONE_R = 11, DECIDE_S = 6, WRONG_S = 10;
const START: { x: number; z: number } = { x: 348, z: 82 };

const NAMES = ['Marisol', 'Brisk', 'Wren', 'Hollis', 'Doc', 'Ace', 'Lux', 'Corva'];
const LINES = ['Mind the kerb, love.', 'I know these streets - mostly.', 'My feet have a map. Listen to them.', 'Take it slow at the lights.'];

function wrap(a: number): number { return Math.atan2(Math.sin(a), Math.cos(a)); }

export class HotSeatTaxi implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private fareT = 0;
  private points: { x: number; z: number }[] = [];
  private corner = 0;
  private correct = 0;
  private liar = false;
  private lied: boolean[] = [];
  private passengerName = 'Marisol';
  private cab: Vehicle | null = null;
  private peds: CharacterModel[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private ring: InstHandle | null = null;
  private cabRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private hzAcc = 0;
  private pending = false;
  private pendingT = 0;
  private entryHeading = 0;
  private lastX = 0;
  private lastZ = 0;
  private shout = '';
  private hasHeading = false;

  constructor(private game: Game) {
    (game as any).hotSeatTaxi = this;
    this.group.name = 'hot-seat-taxi';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.buildStand();
    this.buildPeds();
    this.spawnCab();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Passenger left in a hurry'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'hotseat', name: 'HOT SEAT', glyph: 'T', bg: '#c9a227',
        rows: () => [{ t: 'Hot Seat Taxi', s: this.active ? `Corner ${this.corner}/4 - ${Math.ceil(this.fareT)}s left` : (this.isOpen() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - shouts over sat-nav` : `Opens ${OPEN_H}:00`), act: () => this.start() }],
      });
    } catch { /* phone optional */ }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private near(x: number, z: number, r: number): boolean { const p = this.game.player.position; return (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z) < r * r; }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private sfx(name: string) { try { (this.game as any).audio?.play?.(`/assets/audio/kenney-interface-sounds/${name}`, { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ } }

  private buildStand() {
    props.add(this.group, 'desk', { x: CX, z: 93.5, text: 'CAB RANK', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 344.5, z: 93.5 });
    props.add(this.group, 'lamp', { x: 361.5, z: 93.5 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 94.6, rotY: Math.PI, text: 'CAB', color: 0xffd23f });
    props.add(this.group, 'crates', { x: 341.5, z: 94.5, rotY: 0.2 });
    props.add(this.group, 'barrels', { x: 364.5, z: 94.5, rotY: -0.15 });
    props.add(this.group, 'bench', { x: CX, z: 96.5, rotY: Math.PI });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: 93.5, scale: 3.2, color: 0xffd23f, owner: this.group });
    this.cabRing = inst.add('ring', { x: START.x, y: 0.06, z: 89.75, scale: 2.6, color: 0xffd23f, owner: this.group });
  }

  private buildPeds() {
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS[i ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', i === 1, () => 0.3 + i * 0.13)); } catch { /* look optional */ }
      m.object.position.set(CX - 1.6 + i * 3.2, 0, 92.2);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private spawnCab() {
    if (this.cab && !this.cab.destroyed) return;
    try {
      const kind = 'taxi' in VEHICLE_SPECS ? 'taxi' : 'sedan';
      this.cab = this.game.spawnVehicle(kind, new THREE.Vector3(START.x, 0.9, 89.75), Math.PI / 2, 0xffcc22);
      this.cab.input.handbrake = true;
    } catch { this.cab = null; }
  }

  private makeRoute() {
    this.points = [START];
    let cx = START.x, cz = START.z, axis = -1;
    for (let i = 0; i < 5; i++) {
      const a = axis === 0 ? 1 : 0;
      const dir = Math.random() < 0.5 ? -1 : 1;
      if (a === 0) cx += dir * PITCH; else cz += dir * PITCH;
      this.points.push({ x: cx, z: cz });
      axis = a;
    }
    this.liar = Math.random() < 0.45;
    this.lied = [];
    for (let i = 0; i < 4; i++) this.lied.push(this.liar && Math.random() < 0.5);
    if (this.liar && !this.lied.some(Boolean)) this.lied[Math.floor(Math.random() * 4)] = true;
    this.passengerName = NAMES[Math.floor(Math.random() * NAMES.length)];
  }

  private truthAt(c: number): 'LEFT' | 'RIGHT' {
    const a = this.points[c - 1], b = this.points[c], n = this.points[c + 1];
    const d = wrap(Math.atan2(n.x - b.x, n.z - b.z) - Math.atan2(b.x - a.x, b.z - a.z));
    return d > 0 ? 'LEFT' : 'RIGHT';
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.isOpen()) { this.game.hud.toast('CAB RANK CLOSED', `The rank opens ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.spawnCab();
    this.makeRoute();
    this.active = true; this.fareT = FARE_S; this.corner = 1; this.correct = 0;
    this.pending = false; this.shout = ''; this.hasHeading = false;
    const target = this.points[1];
    this.blip.x = target.x; this.blip.z = target.z;
    this.game.bus.emit('mission', { kind: 'start', id: 'hot-seat-taxi', text: 'Hot Seat Taxi: follow the shouts, spot the liar' });
    this.game.hud.toast('FARE ON!', `${this.passengerName} is in. Four corners - the passenger calls LEFT or RIGHT`);
    this.sfx('bong_001.ogg');
    try {
      const d = (this.game as any).dialogue;
      if (d && typeof d.play === 'function') {
        void d.play([
          { who: this.passengerName, text: `${LINES[Math.floor(Math.random() * LINES.length)]} Home is ${this.points[5].z > 82 ? 'south' : 'north'} of here. Trust me - or trust the blip.` },
          { who: 'player', text: 'Fair enough. Shout when we hit a corner.' },
        ]).catch(() => {});
      }
    } catch { /* dialogue optional */ }
  }
  stop() { if (this.active) this.end(false, 'Fare called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy(): boolean { return this.active; }

  private resolveCorner(ok: boolean) {
    this.pending = false;
    if (ok) {
      this.correct++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'hot seat - right turn' });
      this.game.hud.toast('RIGHT TURN!', `+${PAY.job} dollars - ${this.correct}/4 corners clean`);
      this.sfx('confirmation_001.ogg');
    } else {
      this.fareT = Math.max(0, this.fareT - WRONG_S);
      this.game.hud.toast(this.shout ? 'WRONG TURN!' : 'MISSED THE TURN!', `-${WRONG_S} seconds - the passenger is fuming`);
      this.sfx('error_001.ogg');
    }
    this.shout = '';
    this.corner++;
    if (this.corner <= 4) { const t = this.points[this.corner]; this.blip.x = t.x; this.blip.z = t.z; }
    else { const t = this.points[5]; this.blip.x = t.x; this.blip.z = t.z; }
    this.hasHeading = false;
  }

  private hzTick() {
    if (!this.active || this.game.dead) return;
    const p = this.game.player.position;
    const dx = p.x - this.lastX, dz = p.z - this.lastZ;
    const moved = Math.hypot(dx, dz);
    if (moved > 0.6) { this.entryHeading = Math.atan2(dx, dz); this.hasHeading = true; }
    this.lastX = p.x; this.lastZ = p.z;
    if (this.corner > 4) {
      const home = this.points[5];
      if ((p.x - home.x) ** 2 + (p.z - home.z) ** 2 < 100) this.end(true, '');
      return;
    }
    const c = this.points[this.corner];
    const dist = Math.hypot(p.x - c.x, p.z - c.z);
    if (!this.pending && dist < ZONE_R) {
      this.pending = true; this.pendingT = 0;
      const truth = this.truthAt(this.corner);
      this.shout = this.lied[this.corner - 1] ? (truth === 'LEFT' ? 'RIGHT!' : 'LEFT!') : `${truth}!`;
      this.game.hud.toast(`${this.passengerName.toUpperCase()} SHOUTS`, this.shout);
      this.sfx('select_001.ogg');
      return;
    }
    if (!this.pending || !this.hasHeading) return;
    this.pendingT += 1;
    const a = this.points[this.corner - 1], b = this.points[this.corner], n = this.points[this.corner + 1];
    const outA = Math.atan2(n.x - b.x, n.z - b.z);
    const inA = Math.atan2(b.x - a.x, b.z - a.z);
    const turn = wrap(outA - inA);
    const wrongA = inA - turn;
    const offOut = Math.abs(wrap(outA - this.entryHeading));
    const offWrong = Math.abs(wrap(wrongA - this.entryHeading));
    if (Math.abs(wrap(this.entryHeading - inA)) > 0.7) {
      if (offOut < 0.6) this.resolveCorner(true);
      else if (offWrong < 0.6) this.resolveCorner(false);
    } else if (this.pendingT >= DECIDE_S) this.resolveCorner(false);
  }

  private end(win: boolean, reason: string) {
    if (!this.active) return;
    this.active = false; this.pending = false; this.shout = '';
    this.setHud('');
    if (win && this.correct >= 4) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'hot seat gig - all four corners right' });
      this.game.hud.toast('HOME AT LAST!', `All 4 turns right - +${PAY.gig} dollars gig tip`);
    } else if (win) {
      this.game.hud.toast('HOME AT LAST!', `${this.correct}/4 corners right - the tip stayed in their pocket`);
    }
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'hot-seat-taxi' });
    if (!win && reason) this.game.hud.toast('FARE OVER', reason);
    this.sfx(win ? 'confirmation_001.ogg' : 'error_001.ogg');
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far && !this.active) return;
    const p = this.game.player.position;
    if (!this.active) {
      this.lastX = p.x; this.lastZ = p.z;
      this.setHud(this.near(CX, 93, 10) ? (this.isOpen() ? 'Hot Seat Taxi - passenger calls the turns' : `Cab rank opens ${OPEN_H}:00-${CLOSE_H}:00`) : '');
      const inter = (this.game as any).interact;
      if (inter && typeof inter.offer === 'function' && this.near(CX, 93, 8)) {
        inter.offer({ id: 'hot-seat-start', x: CX, y: 1, z: 93, r: 8, priority: 4, vehicleOk: true, label: this.isOpen() ? `Start a fare - 4 corners, ${PAY.gig} dollars if all go right` : `Cab rank opens ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.start() });
      }
      return;
    }
    this.fareT -= d;
    if (this.fareT <= 0) { this.end(false, 'Out of time - passenger walked off'); return; }
    this.game.frameBlips.push(this.blip);
    this.hzAcc += d;
    if (this.hzAcc >= 1) { this.hzAcc = 0; this.hzTick(); }
    const stage = this.corner <= 4 ? `Corner ${this.corner}/4` : 'Drive home to the blip';
    this.setHud(`${stage} - ${Math.ceil(this.fareT)}s - right turns ${this.correct}/4${this.shout ? ` - ${this.passengerName.toUpperCase()}: ${this.shout}` : ' - wait for the shout'}`);
    if (!far) {
      for (const m of this.peds) { try { m.update(d); } catch { /* clip optional */ } }
      const facing = Math.atan2(p.x - CX, p.z - 92.2);
      for (const m of this.peds) m.object.rotation.y += wrap(facing - m.object.rotation.y) * Math.min(1, d * 3);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, corner: this.corner, correct: this.correct, liar: this.liar, timeLeft: Math.ceil(this.fareT), open: this.isOpen(), peds: this.peds.length, hasCab: !!this.cab && !this.cab.destroyed };
  }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.cab && !this.cab.destroyed && this.game.player.vehicle !== this.cab) { try { this.game.removeVehicle(this.cab); } catch { /* already gone */ } }
    this.cab = null;
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove(); this.cabRing?.remove();
    this.ring = null; this.cabRing = null;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !(o as any).isInstancedMesh) { try { m.geometry.dispose(); } catch { /* prop geometry shared */ } } });
    this.peds.length = 0;
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).hotSeatTaxi;
  }
}
