/**
 * S1112 - Tram Heist Run: board the tram, work the passengers.
 * No 'tram' kind exists in VEHICLE_SPECS (verified 2026-12-21), so the tram is
 * one merged open-sided shell parked along z at the (-70, -41) stop, 16:00-23:00,
 * 12 m east of the x=-82 street so the whole tram sits on the pavement.
 * Without a run a visitor sees only the dark-green-and-cream tram at its stop,
 * short rails flush with the paving, a wooden shelter and a dim sign - no
 * concrete strip. Boarding starts a 4-minute heist: 4 passengers in order,
 * hold 1 s at each for a wallet (PAY.petty, +25% while wanted), all 4 bank
 * PAY.big. The conductor sweeps the carriage every 20 s - a take mid-sweep
 * costs 10 s - and lingering within 3 m of a passenger without working them
 * spots you for 10 s. One tram shell, at most 5 peds, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { Getaway } from './Getaway';

const CX = -70, CZ = -41; // 12 m east of the x=-82 street; the tram runs along z
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1;
const SWEEP_EVERY = 20;
const SWEEP_LEN = 4;
const SPOT_R = 3;
const SPOT_GRACE = 1.5;
const STOP_X = CX + 4.2; // platform centre, east of the track

const PASSENGERS: { x: number; z: number; label: string }[] = [
  { x: CX, z: CZ - 7.5, label: 'commuter' },
  { x: CX, z: CZ - 2.5, label: 'shopper' },
  { x: CX, z: CZ + 2.5, label: 'tourist' },
  { x: CX, z: CZ + 7.5, label: 'exec' },
];

interface Passenger {
  model: CharacterModel;
  x: number;
  z: number;
  taken: boolean;
  spotted: boolean;
  spotT: number;
}

export class TramHeistRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private sleepers: InstBatch;
  private stripeMat = mats.unique({ color: 0xf6ead2, emissive: 0xffb347, emissiveIntensity: 0, roughness: 0.5 }); // cream stripe, lit only in hours
  private signMat = mats.unique({ color: 0x101418, emissive: 0x37e0c8, emissiveIntensity: 0, roughness: 0.6 }); // lit only in hours
  private windowMat = mats.unique({ color: 0x9fd8e8, emissive: 0xffb347, emissiveIntensity: 0, roughness: 0.15, metalness: 0.4 });
  private lampMat = mats.unique({ color: 0xfff2c8, emissive: 0xffc27a, emissiveIntensity: 0, roughness: 0.4 });
  private passengers: Passenger[] = [];
  private conductor: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: STOP_X, z: CZ, color: '#37e0c8', size: 10 };
  private active = false;
  private idx = 0;
  private taken = 0;
  private endsAt = 0;
  private nextSweepAt = 0;
  private sweepUntil = 0;
  private sweepTargetZ = CZ - 8;
  private sweeping = false;
  private nextAt = 0;
  private disposed = false;
  private tramKind: string | null = null;
  private dummy = new THREE.Matrix4();
  private col = new THREE.Color();
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[-93, -110, 'the coal hatch'], [-110, -175, 'the laundry door'], [-54, -235, 'the ice cellar']], 120, 'wallets');
    (game as any).tramHeistRun = this;
    this.tramKind = 'tram' in VEHICLE_SPECS ? 'tram' : 'tram-like' in VEHICLE_SPECS ? 'tram-like' : null;
    this.group.name = 'tram-heist-run';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: STOP_X, y: 0.06, z: CZ, scale: 3, color: 0x37e0c8, owner: this.group });
    this.sleepers = inst.batch('box', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(3.1, 0.06, 0.32) });
    for (let i = 0; i < 8; i++) {
      this.dummy.makeTranslation(CX, 0.03, CZ - 8.75 + i * 2.5);
      this.sleepers.setMatrixAt(i, this.dummy);
      this.sleepers.setColorAt(i, this.col.setHex(0x4a3a28));
    }
    for (let i = 0; i < PASSENGERS.length; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', female, () => 0.25 + i * 0.13));
      m.object.position.set(PASSENGERS[i].x, 0.5, PASSENGERS[i].z);
      m.object.rotation.y = Math.PI / 2; // face the platform on the east side
      m.object.visible = false;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.passengers.push({ model: m, x: PASSENGERS[i].x, z: PASSENGERS[i].z, taken: false, spotted: false, spotT: 0 });
    }
    this.conductor = new CharacterModel(MODELS.man);
    this.conductor.applyLook(randomLook('worker', false, () => 0.55));
    this.conductor.object.position.set(CX, 0.5, CZ - 8);
    this.conductor.object.rotation.y = Math.PI / 2;
    this.conductor.object.visible = false;
    this.conductor.whenReady.then(() => this.conductor.play('idle', 0)).catch(() => {});
    this.group.add(this.conductor.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ff5e6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'tramheist', name: 'TRAM HEIST', glyph: 'T', bg: '#0f5f57',
        rows: () => [
          { t: 'Tram Heist Run', s: this.active ? `${this.taken}/4 wallets - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : 'Evening tram 16:00-23:00 at -70, -41', c: '#37e0c8' },
          { t: this.active ? 'Heist running' : 'Board the tram', s: this.active ? `${PASSENGERS.length} wallets, finish ${PAY.big} dollars` : `4 wallets, each ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'Went down on the platform'); });
  }

  busy() { return this.active; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 16 && h < 23;
  }

  private wanted(): boolean { return (this.game.wanted?.level ?? 0) > 0; }

  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }

  private box(list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number) {
    const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
    g.translate(x, y, z);
    list.push(g);
  }

  private build() {
    const body: THREE.BufferGeometry[] = [];
    const glass: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    const wood: THREE.BufferGeometry[] = [];
    const cream: THREE.BufferGeometry[] = [];
    const stripe: THREE.BufferGeometry[] = [];
    const brass: THREE.BufferGeometry[] = [];
    // slim iron stop on the pavement: posts, curved roof, bench, round clock
    for (const dz of [-10.5, 10.5]) this.box(dark, STOP_X + 3.0, 1.55, CZ + dz, 0.12, 3.1, 0.12);
    this.box(dark, STOP_X + 3.0, 2.6, CZ, 0.14, 0.14, 21.4);
    for (let i = -1; i <= 1; i++) this.box(cream, STOP_X + 3.0, 3.28 + Math.abs(i) * -0.12, CZ + i * 7, 2.4, 0.08, 7.2);
    this.box(wood, STOP_X + 2.6, 0.55, CZ, 0.5, 0.12, 6);
    this.box(dark, STOP_X + 2.4, 0.28, CZ - 2.8, 0.12, 0.55, 0.12); this.box(dark, STOP_X + 2.4, 0.28, CZ + 2.8, 0.12, 0.55, 0.12);
    this.box(dark, STOP_X + 2.4, 0.75, CZ - 2.8, 0.12, 0.5, 0.12); this.box(dark, STOP_X + 2.4, 0.75, CZ + 2.8, 0.12, 0.5, 0.12);
    // round clock on the stop
    this.box(dark, STOP_X + 1.4, 2.9, CZ - 6, 0.1, 0.1, 0.1);
    const clock = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.08, 20), mats.std({ color: 0xefe4cc, roughness: 0.6 }));
    clock.rotation.z = Math.PI / 2; clock.position.set(STOP_X + 1.4, 2.9, CZ - 6); clock.castShadow = false; this.group.add(clock);
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.3, 0.04), mats.std({ color: 0x1c1c1c, roughness: 0.5 }));
    hand.position.set(STOP_X + 1.33, 2.95, CZ - 6); this.group.add(hand);
    // track rails, tram length only, top flush with the paving
    this.box(dark, CX - 1.15, 0.04, CZ, 0.14, 0.08, 19);
    this.box(dark, CX + 1.15, 0.04, CZ, 0.14, 0.08, 19);
    // tram: polished walnut below, cream above, roof with rounded ends and a raised middle
    this.box(body, CX, 0.42, CZ, 3.4, 0.24, 18);
    this.box(body, CX, 1.55, CZ, 3.4, 1.0, 18);
    this.box(cream, CX, 2.75, CZ, 3.5, 0.5, 18);
    this.box(cream, CX, 3.45, CZ, 3.5, 0.3, 9);
    this.box(body, CX, 1.8, CZ - 9, 3.4, 2.8, 0.24);
    this.box(body, CX, 1.8, CZ + 9, 3.4, 2.8, 0.24);
    this.box(body, CX - 1.68, 0.68, CZ, 0.16, 0.55, 18);
    this.box(body, CX + 1.68, 0.68, CZ, 0.16, 0.55, 18);
    this.box(body, CX - 1.68, 2.92, CZ, 0.2, 0.22, 18);
    this.box(body, CX + 1.68, 2.92, CZ, 0.2, 0.22, 18);
    for (let i = -4; i <= 4; i++) {
      this.box(body, CX - 1.68, 1.8, CZ + i * 2.25, 0.22, 2.8, 0.22);
      this.box(body, CX + 1.68, 1.8, CZ + i * 2.25, 0.22, 2.8, 0.22);
    }
    // twelve arched windows, six a side, with brass rails at the doors
    for (let i = 0; i < 6; i++) {
      const wz = CZ - 7.5 + i * 3;
      for (const sx of [-1.68, 1.68]) {
        this.box(glass, CX + sx, 2.3, wz, 0.06, 0.85, 2.0);
        this.box(cream, CX + sx, 2.82, wz, 0.1, 0.12, 2.0);
      }
      this.box(brass, CX - 1.72, 1.05, wz, 0.06, 0.7, 0.08);
      this.box(brass, CX + 1.72, 1.05, wz, 0.06, 0.7, 0.08);
    }
    // rows of wooden seats inside, both sides
    for (const p of PASSENGERS) {
      this.box(wood, CX - 0.95, 0.95, p.z, 0.55, 0.45, 1.8);
      this.box(wood, CX + 0.95, 0.95, p.z, 0.55, 0.45, 1.8);
      this.box(wood, CX - 1.35, 1.45, p.z, 0.18, 1.0, 1.8);
      this.box(wood, CX + 1.35, 1.45, p.z, 0.18, 1.0, 1.8);
    }
    this.box(dark, CX, 0.28, CZ - 7, 2.2, 0.4, 3.4);
    this.box(dark, CX, 0.28, CZ + 7, 2.2, 0.4, 3.4);
    this.box(stripe, CX - 1.72, 1.15, CZ, 0.06, 0.3, 18);
    this.box(stripe, CX + 1.72, 1.15, CZ, 0.06, 0.3, 18);
    const defs: [THREE.BufferGeometry[], THREE.Material][] = [
      [body, mats.std({ color: 0x6b4a33, roughness: 0.45, metalness: 0.2 })], // polished walnut
      [glass, this.windowMat],
      [dark, mats.std({ color: 0x23262b, roughness: 0.6, metalness: 0.5 })],
      [wood, mats.std({ color: 0x6b4a2e, roughness: 0.85 })],
      [cream, mats.std({ color: 0xf6ead2, roughness: 0.6 })],
      [stripe, this.stripeMat],
      [brass, mats.std({ color: 0xb8924e, roughness: 0.3, metalness: 0.85 })],
    ];
    for (const [list, mat] of defs) {
      if (!list.length) continue;
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // two big round lamps on the roof ends, line board at the stop
    for (const dz of [-8.6, 8.6]) {
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), this.lampMat);
      lamp.position.set(CX, 3.85, CZ + dz); lamp.castShadow = false; this.group.add(lamp);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.1, 12), mats.std({ color: 0x23262b, roughness: 0.5, metalness: 0.6 }));
      cap.position.set(CX, 4.2, CZ + dz); cap.castShadow = false; this.group.add(cap);
    }
    // a forgotten hat on the middle seat
    const hat = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.04, 12), mats.std({ color: 0x3a2e22, roughness: 0.9 }));
    hat.position.set(CX - 0.95, 1.2, CZ + 2.5); hat.castShadow = false; this.group.add(hat);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.55), this.signMat);
    sign.position.set(CX, 2.5, CZ + 9.16);
    sign.castShadow = false;
    this.group.add(sign);
    props.add(this.group, 'sign', { x: STOP_X + 3.0, z: CZ + 11.4, rotY: -Math.PI / 2, text: 'HARBOUR', color: 0x3f5a47 });
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.bus.emit('toast', { big: 'TRAM HEIST CLOSED', small: 'The evening tram runs 16:00-23:00' }); return; }
    if (this.game.time < this.nextAt) { this.game.bus.emit('toast', { big: 'TRAM HEIST', small: 'The next run boards in a moment' }); return; }
    this.active = true;
    this.idx = 0; this.taken = 0;
    this.endsAt = this.game.time + DURATION;
    this.nextSweepAt = this.game.time + SWEEP_EVERY;
    this.sweepUntil = 0; this.sweeping = false;
    this.sweepTargetZ = CZ - 8;
    this.conductor.object.position.set(CX, 0.5, CZ - 8);
    for (const p of this.passengers) {
      p.taken = false; p.spotted = false; p.spotT = 0;
      p.model.object.visible = true;
      p.model.object.position.set(p.x, 0.5, p.z);
    }
    this.conductor.object.visible = true;
    this.ring.setColor(0xffc93f);
    this.game.bus.emit('crime', { kind: 'tram-heist', heat: 40, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'start', id: 'tram-heist-run', text: 'Work 4 passengers on the tram in 4 minutes, then get away' });
    this.game.bus.emit('toast', { big: 'TRAM HEIST LIVE', small: `4 minutes - hold 1 s per wallet, then get away to finish for ${PAY.big} dollars` });
    this.playSound();
  }

  private take(i: number) {
    if (!this.active || i !== this.idx) return;
    const p = this.passengers[i];
    if (!p || p.taken) return;
    const w = this.wanted();
    const pay = w ? Math.round(PAY.petty * 1.25) : PAY.petty;
    if (this.sweeping) {
      this.endsAt -= 10;
      this.game.bus.emit('toast', { big: 'MID-SWEEP TAKE', small: 'The conductor saw it - 10 s off the clock' });
    }
    p.taken = true; p.spotT = 0;
    p.model.object.visible = false;
    this.taken++;
    this.game.bus.emit('cash', { amount: pay, reason: 'tram wallet' });
    this.addHeat(20);
    this.game.bus.emit('toast', { big: `WALLET ${i + 1}/4`, small: `+${pay} dollars${w ? ' (wanted +25%)' : ''} - ${PASSENGERS[i].label}` });
    this.playSound();
    this.idx++;
    if (this.idx >= this.passengers.length) {
      this.ring.setVisible(false);
      for (const p of this.passengers) p.model.object.visible = false;
      this.conductor.object.visible = false;
      this.setHud('');
      this.getaway.start(() => this.finish(true, 'All 4 wallets lifted'), () => this.finish(false, 'The getaway failed'));
    }
  }

  private finish(won: boolean, why: string) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    this.sweeping = false;
    this.nextAt = this.game.time + 20;
    for (const p of this.passengers) p.model.object.visible = false;
    this.conductor.object.visible = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'tram heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tram-heist-run' });
      this.game.bus.emit('toast', { big: 'TRAM HEIST BANKED', small: `All 4 wallets - bonus +${PAY.big} dollars` });
      this.playSound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tram-heist-run' });
      this.game.bus.emit('toast', { big: 'TRAM HEIST FAILED', small: `${why} - ${this.taken}/4 wallets` });
    }
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const lit = this.open(); // stripe and sign lights off by day
    this.stripeMat.emissiveIntensity = lit ? 0.7 + Math.sin(this.game.time * 2.4) * 0.3 : 0;
    this.signMat.emissiveIntensity = lit ? 1.1 : 0;
    this.windowMat.emissiveIntensity = lit ? 0.9 : 0.15;
    this.lampMat.emissiveIntensity = lit ? 1.6 : 0.2;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.active) {
      this.ring.set(STOP_X, 0.06, CZ, 3 + Math.sin(this.game.time * 2) * 0.3);
      this.setHud(this.open() ? '' : 'TRAM HEIST - runs 16:00-23:00, board at the stop');
      if (this.open() && onFoot && this.game.time >= this.nextAt && (p.x - STOP_X) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'tram-heist-board', x: STOP_X, y: 1, z: CZ, r: 7, priority: 4,
          label: `Board the tram heist - 4 wallets, finish ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    if (this.game.time >= this.endsAt) { this.finish(false, 'Time ran out'); return; }

    // Conductor sweep cycle: 4 s sweep every 20 s, alternating ends.
    if (!this.sweeping && this.game.time >= this.nextSweepAt) {
      this.sweeping = true;
      this.sweepUntil = this.game.time + SWEEP_LEN;
      this.sweepTargetZ = this.sweepTargetZ === CZ - 8 ? CZ + 8 : CZ - 8;
      this.game.bus.emit('toast', { big: 'CONDUCTOR SWEEP', small: 'Tickets being checked - a take now costs 10 s' });
      this.conductor.whenReady.then(() => this.conductor.play('walk', 0)).catch(() => {});
    }
    if (this.sweeping) {
      const o = this.conductor.object;
      const dz = this.sweepTargetZ - o.position.z;
      if (Math.abs(dz) > 0.3) {
        const step = Math.min(Math.abs(dz), dt * 4.5);
        o.position.z += Math.sign(dz) * step;
        o.rotation.y = Math.sign(dz) > 0 ? Math.PI : 0;
      }
      if (this.game.time >= this.sweepUntil) {
        this.sweeping = false;
        this.nextSweepAt = this.game.time + SWEEP_EVERY - SWEEP_LEN;
        this.conductor.whenReady.then(() => this.conductor.play('idle', 0)).catch(() => {});
      }
    }

    const cur = this.passengers[this.idx];
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      this.ring.setColor(this.sweeping ? 0xff4444 : 0xffc93f);
      this.ring.set(cur.x, 0.56, cur.z, 3.2 + Math.sin(this.game.time * 3) * 0.3);
      // Spotted: hovering within 3 m without working the passenger.
      const d2 = (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2;
      if (d2 < SPOT_R * SPOT_R) {
        cur.spotT += dt;
        if (cur.spotT > SPOT_GRACE && !cur.spotted) {
          cur.spotted = true;
          this.endsAt -= 10;
          this.addHeat(15);
          this.game.bus.emit('toast', { big: 'SPOTTED!', small: `${PASSENGERS[this.idx].label} saw you - 10 s off the clock` });
          this.playSound();
        }
      } else cur.spotT = 0;
      const left = Math.ceil(this.endsAt - this.game.time);
      this.setHud(`TRAM HEIST - ${left}s - wallet ${this.idx + 1}/4 (${PASSENGERS[this.idx].label}) - taken ${this.taken} - conductor ${this.sweeping ? 'SWEEPING!' : `in ${Math.max(0, Math.ceil(this.nextSweepAt - this.game.time))}s`}${this.wanted() ? ' - wanted +25%' : ''}`);
      if (onFoot && d2 < 12.25) {
        (this.game as any).interact?.offer({
          id: `tram-heist-wallet-${this.idx}`, x: cur.x, y: 1, z: cur.z, r: 3.5, priority: 5, hold: HOLD_S,
          label: `Work ${PASSENGERS[this.idx].label} ${this.idx + 1}/4 - hold, ${this.wanted() ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.sweeping ? ' (sweeping!)' : ''}`,
          act: () => this.take(this.idx),
        });
      }
    }
    if (Math.abs(cam.x - CX) < 120 && Math.abs(cam.z - CZ) < 120) {
      for (const q of this.passengers) if (!q.taken) q.model.update(dt);
      this.conductor.update(dt);
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      open: this.open(), idx: this.idx, taken: this.taken,
      passengers: this.passengers.length, conductor: true,
      sweeping: this.sweeping, tramKind: this.tramKind,
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    this.ring.remove();
    this.sleepers.dispose();
    for (const p of this.passengers) if (p.model.object.parent) p.model.object.parent.remove(p.model.object);
    if (this.conductor.object.parent) this.conductor.object.parent.remove(this.conductor.object);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.geometry?.dispose();
        if (m.material === this.stripeMat || m.material === this.signMat || m.material === this.windowMat || m.material === this.lampMat) (m.material as THREE.Material).dispose();
      }
    });
    this.stripeMat.dispose();
    this.signMat.dispose();
    this.windowMat.dispose();
    this.lampMat.dispose();
    delete (this.game as any).tramHeistRun;
  }
}
