/**
 * S1522/S1729 - Wedding Escort: keep the guests together.
 * The fun is a guest that scatters: escort the wedding cars in order under
 * 14 m/s (procession speed), shepherd the guest peds who panic and scatter
 * when a car passes them too fast, and keep the bouquet ped in the limo's
 * slipstream. Start at the groom's house (22,-103), 11:00-17:00, then escort
 * the limo to four blipped venues in 4 minutes. Arriving at 30-50 km/h with
 * the guests together pays PAY.job each; over 70 km/h costs 10 s; all four
 * pay PAY.gig. Limo + two following cars, 6 guests + bouquet ped, one blip.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const HX = 22, HZ = -112.5; // groom's house on the sidewalk: 22 m east of the x=0 road, 21 m south of the z=-82 road, 20 m north of the z=-123 road
const NEAR = 300;
const RUN_S = 240;
const VENUES = [
  { x: 82, z: -93, name: 'Rose Chapel' },
  { x: -82, z: -123, name: 'Ivory Gardens' },
  { x: -41, z: -164, name: 'Grand Reception' },
  { x: 82, z: -164, name: 'The Bay Registry' },
];
const ARRIVE_R = 10, PHOTO_R = 16, ADVANCE_R = 20;
const PROCESSION_MS = 14; // over this, guests scatter and the bouquet falls out
const SLIP_BACK = 8, SLIP_HALF = 2.6, SLIP_OUT_S = 4;

type GuestState = 'idle' | 'follow' | 'panic' | 'return';
interface Guest { m: CharacterModel; state: GuestState; fleeX: number; fleeZ: number; fleeT: number; }

export class WeddingEscort implements System {
  static anchor = { x: HX, z: HZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // gantries, floodlights and tent: visible only during a run
  private rings: InstHandle[] = [];
  private guests: Guest[] = [];
  private followers: Vehicle[] = [];
  private bouquet: CharacterModel | null = null;
  private bouquetOrb: InstHandle | null = null;
  private bouquetIn = false;
  private bouquetDropped = false;
  private bouquetOutT = 0;
  private limo: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: HX, z: HZ, color: '#ffd23f', size: 9 };
  private active = false;
  private venue = 0;
  private left = 0;
  private patience = 100;
  private perfect = 0;
  private arrived = false;
  private photoT = 0; // >0: photo pose running, clock frozen
  private acc = 0;
  private lastSpeed = 0;
  private talkT = 0; // throttle for guest grumbles
  private panicCd = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).weddingEscort = this;
    this.group.name = 'wedding-escort';
    this.runGroup.name = 'wedding-run'; this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.makeGuests();
    this.makeBouquetPed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false); });
  }

  private build() {
    // Run only: gantry, floodlight and tent at the house and at every venue.
    // Staying for visitors: the cream flower stall (with a green sign) and the bench.
    props.add(this.runGroup, 'gantry', { x: HX, z: HZ, text: 'JUST MARRIED', color: 0xd8a838 });
    props.add(this.runGroup, 'floodlight', { x: HX - 11, z: HZ - 4, rotY: 0.6, color: 0xffe9a8 }); // 11 m from both road lines
    props.add(this.runGroup, 'tent', { x: HX - 8, z: HZ - 5, text: 'WEDDING', color: 0xd8a838 });
    props.add(this.group, 'bench', { x: HX + 6, z: HZ + 2.8, rotY: -0.3 });
    props.add(this.group, 'stall', { x: HX - 9, z: HZ + 3, text: 'FLOWERS', color: 0xf2e8d5 });
    props.add(this.group, 'sign', { x: HX - 11, z: HZ + 1, rotY: Math.PI / 4, text: 'FLOWERS', color: 0x3a7a4a });
    VENUES.forEach((v, i) => {
      props.add(this.runGroup, 'gantry', { x: v.x, z: v.z, text: v.name.toUpperCase(), color: 0xff7ab8 });
      // Floodlight on the sidewalk: 11 m off any road line the venue sits on.
      const fx = v.x % 82 === 0 ? v.x + 11 : v.x;
      const fz = v.z % 82 === 0 ? v.z + 11 : v.z;
      props.add(this.runGroup, 'floodlight', { x: fx, z: fz, rotY: -0.6, color: 0xffe9a8 });
      this.rings.push(inst.add('ring', { x: v.x, y: 0.06, z: v.z, scale: 3, color: 0xffd23f, owner: this.group, visible: false }));
      void i;
    });
  }

  private makeGuests() {
    const spots: [number, number, number][] = [
      [HX - 3, HZ + 2, 0.4], [HX - 1.5, HZ + 2.5, 0.2], [HX + 2, HZ + 2, -0.3],
      [HX + 4, HZ + 2.5, -0.5], [HX - 4.5, HZ + 1.5, 0.6], [HX + 5.5, HZ + 1.5, -0.7],
    ];
    for (let i = 0; i < spots.length; i++) {
      const female = i % 2 === 0;
      const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('business', female, () => 0.15 + i * 0.11));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.guests.push({ m, state: 'idle', fleeX: 0, fleeZ: 0, fleeT: 0 });
    }
  }

  private makeBouquetPed() {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('business', true, () => 0.33));
    m.object.position.set(HX - 0.2, 0, HZ + 1.6);
    m.object.rotation.y = 0.3;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.bouquet = m;
    this.bouquetOrb = inst.add('orb', { x: HX - 0.2, y: 1.5, z: HZ + 1.2, scale: 0.32, color: 0xff7ab8, owner: this.group });
  }

  private gatherGuests(x: number, z: number, dancing: boolean) {
    for (let i = 0; i < this.guests.length; i++) {
      const g = this.guests[i];
      g.state = 'idle';
      g.m.object.position.set(x - 4 + i * 1.7, 0, z + 5 + (i % 2) * 1.2);
      g.m.object.rotation.y = Math.atan2(x - g.m.object.position.x, z - g.m.object.position.z);
      g.m.whenReady.then(() => g.m.play(dancing ? 'dance' : 'idle', 0.15)).catch(() => {});
    }
    if (this.bouquet) {
      this.bouquet.object.position.set(x - 1, 0, z + 4.2);
      this.bouquet.object.rotation.y = Math.atan2(1, -4.2);
      this.bouquet.whenReady.then(() => this.bouquet!.play(dancing ? 'dance' : 'idle', 0.15)).catch(() => {});
      this.bouquetOrb?.set(x - 1, 1.5, z + 4.2, 0.32);
    }
  }

  private spawnLimo() {
    this.clearLimo();
    if (typeof this.game.spawnVehicle === 'function' && 'suv-luxury' in VEHICLE_SPECS) {
      this.limo = this.game.spawnVehicle('suv-luxury', new THREE.Vector3(HX + 4, 0.9, HZ - 1.6), Math.PI / 2, 0x14161c);
      this.limo.input.handbrake = true;
    }
  }

  private spawnFollowers() {
    const kinds = ['sedan', 'suv'].filter((k) => k in VEHICLE_SPECS);
    for (let i = 0; i < kinds.length; i++) {
      const v = this.game.spawnVehicle(kinds[i], new THREE.Vector3(HX + 4 - (i + 1) * 9, 0.9, HZ - 1.6), Math.PI / 2, i ? 0xffffff : 0xf2e8d5);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.followers.push(v);
    }
  }

  private clearLimo() {
    if (this.limo && !this.limo.destroyed && this.game.player.vehicle !== this.limo) this.game.removeVehicle(this.limo);
    this.limo = null;
    for (const f of this.followers) {
      if (!f.destroyed && this.game.player.vehicle !== f) { f.input.throttle = 0; f.input.steer = 0; f.input.handbrake = true; this.game.removeVehicle(f); }
    }
    this.followers.length = 0;
  }

  private ridePos(out: THREE.Vector3): THREE.Vector3 {
    if (this.limo && !this.limo.destroyed) return out.copy(this.limo.position);
    return out.copy(this.game.player.position);
  }

  private rideSpeed(): number {
    if (this.limo && !this.limo.destroyed) return this.limo.speedKmh;
    return 40; // on-foot fallback: judge the arrival as civilised
  }

  private leadCar(): Vehicle | null {
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed) return pv;
    return this.limo && !this.limo.destroyed ? this.limo : null;
  }

  private leadSpeedMs(): number { const c = this.leadCar(); return c ? Math.abs(c.speed) : 0; }

  /** Move a model toward (tx,tz) at up to maxSpeed; returns actual speed. */
  private moveToward(m: CharacterModel, tx: number, tz: number, maxSpeed: number, dt: number): number {
    const o = m.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.15) { try { m.locomote(0); } catch { /* not ready */ } return 0; }
    const sp = Math.min(maxSpeed, dist / Math.max(dt, 0.001));
    o.position.x += (dx / dist) * sp * dt;
    o.position.z += (dz / dist) * sp * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { m.locomote(sp); } catch { /* not ready */ }
    return sp;
  }

  private guestsTogether(): boolean {
    return this.guests.every((g) => g.state === 'follow') && !this.bouquetDropped && this.bouquetIn;
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 11 && h < 17;
  }

  private async start() {
    if (this.active || this.disposed) return;
    if (!this.openHours()) {
      this.game.hud.toast('WEDDING CLOSED', 'The groom only hires out 11:00 to 17:00');
      return;
    }
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      const pick = await dlg.play([
        { who: 'Groom', text: 'Four venues, one bride, and I cannot be late again. Drive like you care about flowers.' },
        { who: 'player', text: 'What is in it for me?', choice: [{ label: 'Take the escort', value: 'yes' }, { label: 'Not today', value: 'no' }] },
      ]);
      if (pick === 'no' || this.disposed) return;
    }
    this.active = true; this.venue = 0; this.left = RUN_S;
    this.patience = 100; this.perfect = 0; this.arrived = false; this.photoT = 0; this.lastSpeed = 0;
    this.bouquetIn = false; this.bouquetDropped = false; this.bouquetOutT = 0;
    this.spawnLimo();
    if (this.limo && !this.limo.destroyed) this.spawnFollowers();
    this.gatherGuests(HX, HZ, false);
    for (const g of this.guests) g.state = 'follow';
    this.game.bus.emit('mission', { kind: 'start', id: 'wedding-escort', text: 'Escort the wedding cars in order, under 14 m/s, guests together' });
    this.game.hud.toast('WEDDING ESCORT', 'Keep the cars under 14 m/s - guests scatter when they pass too fast');
  }

  private arrive() {
    const v = VENUES[this.venue];
    this.arrived = true;
    const together = this.guestsTogether();
    const s = this.lastSpeed;
    if (s >= 30 && s <= 50 && together) {
      this.perfect++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wedding venue' });
      this.game.hud.toast('PERFECT ARRIVAL', `${v.name} - guests together, +${PAY.job} dollars`);
    } else if (s >= 30 && s <= 50 && !together) {
      this.patience = Math.max(0, this.patience - 5);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wedding venue, guests scattered' });
      this.game.hud.toast('GUESTS SCATTERED', `${v.name} - +${PAY.petty} dollars, shepherd them next time`);
    } else if (s > 70) {
      this.left = Math.max(1, this.left - 10);
      this.patience = Math.max(0, this.patience - 15);
      this.game.hud.toast('TOO FAST!', 'The flowers left the car - 10 seconds lost');
    } else {
      this.patience = Math.max(0, this.patience - 5);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wedding venue' });
      this.game.hud.toast('MADE IT', `${v.name} - +${PAY.petty} dollars (30-50 km/h pays best)`);
    }
    this.gatherGuests(v.x, v.z, false);
  }

  private takePhoto() {
    if (!this.active || !this.arrived || this.photoT > 0) return;
    this.photoT = 4;
    this.gatherGuests(VENUES[this.venue].x, VENUES[this.venue].z, true);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wedding photo stop' });
    this.game.hud.toast('PHOTO STOP', `+${PAY.petty} dollars - pose, the clock waits`);
  }

  private advance() {
    this.venue++;
    this.arrived = false;
    for (const g of this.guests) g.state = 'follow';
    if (this.venue >= VENUES.length) this.end(true);
  }

  private end(ok: boolean) {
    if (!this.active) return;
    this.active = false; this.photoT = 0; this.runGroup.visible = false;
    for (const r of this.rings) r.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'wedding-escort' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'wedding escort complete' });
      this.game.hud.toast('THE WEDDING IS SAVED', `All four venues - +${PAY.gig} dollars gig bonus`);
    } else {
      this.game.hud.toast('THE GROOM WALKS', 'The wedding left without you');
    }
    this.clearLimo();
    this.gatherGuests(HX, HZ, false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private breatheGuests(dt: number) {
    const cam = this.game.gfx.camera.position;
    for (const g of this.guests) {
      const o = g.m.object;
      if ((cam.x - o.position.x) ** 2 + (cam.z - o.position.z) ** 2 > 3600) continue;
      try { if (g.m.current !== 'idle') g.m.play('idle', 0.15); g.m.update(dt); } catch { /* not ready */ }
    }
    if (this.bouquet) {
      const o = this.bouquet.object;
      if ((cam.x - o.position.x) ** 2 + (cam.z - o.position.z) ** 2 < 3600) {
        try { if (this.bouquet.current !== 'idle') this.bouquet.play('idle', 0.15); this.bouquet.update(dt); } catch { /* not ready */ }
      }
      this.bouquetOrb?.set(o.position.x, 1.5, o.position.z, 0.32);
    }
  }

  private stepFollowers() {
    const lead = this.leadCar();
    for (let i = 0; i < this.followers.length; i++) {
      const f = this.followers[i];
      if (f.destroyed || this.game.player.vehicle === f) continue;
      if (!lead) { f.input.throttle = 0; f.input.steer = 0; f.input.handbrake = true; continue; }
      const fx = Math.sin(lead.yaw), fz = Math.cos(lead.yaw);
      const lat = i % 2 === 0 ? -1.1 : 1.1;
      const tx = lead.position.x - fx * (10 + i * 9) + Math.cos(lead.yaw) * lat;
      const tz = lead.position.z - fz * (10 + i * 9) - Math.sin(lead.yaw) * lat;
      const dx = tx - f.position.x, dz = tz - f.position.z;
      const dist = Math.hypot(dx, dz);
      const diff = Math.atan2(Math.sin(Math.atan2(dx, dz) - f.yaw), Math.cos(Math.atan2(dx, dz) - f.yaw));
      if (dist < 3 && Math.abs(f.speed) < 1.5) { f.input.throttle = 0; f.input.steer = 0; f.input.handbrake = true; continue; }
      f.input.handbrake = false;
      f.input.steer = THREE.MathUtils.clamp(-diff * 1.6, -1, 1);
      f.input.throttle = Math.abs(diff) > 2.2 ? -0.6 : Math.abs(f.speed) > 13.5 ? -0.6 : Math.abs(f.speed) > 12 ? 0.15 : dist > 6 ? 0.75 : 0.45;
    }
  }

  private stepProcession(dt: number) {
    this.stepFollowers();
    this.panicCd = Math.max(0, this.panicCd - dt);
    const cam = this.game.gfx.camera.position;
    const lead = this.leadCar();
    const fx = lead ? Math.sin(lead.yaw) : 0, fz = lead ? Math.cos(lead.yaw) : 0;
    const rx = Math.cos(lead ? lead.yaw : 0), rz = -Math.sin(lead ? lead.yaw : 0);
    const p = this.game.player.position;
    for (let i = 0; i < this.guests.length; i++) {
      const g = this.guests[i], o = g.m.object;
      if (!lead) { try { g.m.locomote(0); if ((cam.x - o.position.x) ** 2 + (cam.z - o.position.z) ** 2 < 3600) g.m.update(dt); } catch { /* not ready */ } continue; }
      const back = 6.5 + i * 2.3, lat = (i % 2 === 0 ? -1.7 : 1.7) + (i % 3) * 0.35;
      const tx = lead.position.x - fx * back + rx * lat, tz = lead.position.z - fz * back + rz * lat;
      if (g.state === 'idle') g.state = 'follow';
      if (g.state === 'follow') {
        for (let ci = 0; ci <= this.followers.length; ci++) {
          const car = ci === 0 ? lead : this.followers[ci - 1];
          if (car.destroyed || Math.abs(car.speed) <= PROCESSION_MS) continue;
          const dx = o.position.x - car.position.x, dz = o.position.z - car.position.z;
          if (dx * dx + dz * dz < 144) {
            const d = Math.hypot(dx, dz) || 1;
            g.fleeX = dx / d + (Math.random() - 0.5) * 0.6; g.fleeZ = dz / d + (Math.random() - 0.5) * 0.6;
            g.fleeT = 3 + Math.random() * 1.5; g.state = 'panic';
            if (this.panicCd <= 0) {
              this.panicCd = 4;
              this.game.hud.toast('GUEST SCATTERED!', 'Too fast - get near them to shepherd them back');
              try { (this.game as any).pedestrians?.scare?.(_scareV.set(o.position.x, 1, o.position.z), 18); } catch { /* optional */ }
            }
            break;
          }
        }
      }
      if (g.state === 'panic') {
        if ((p.x - o.position.x) ** 2 + (p.z - o.position.z) ** 2 < 30.25) g.state = 'return';
        else {
          this.moveToward(g.m, o.position.x + g.fleeX * 8, o.position.z + g.fleeZ * 8, 5.8, dt);
          g.fleeT -= dt;
          if (g.fleeT <= 0) g.state = 'return';
        }
      } else if (g.state === 'return') {
        const sp = this.moveToward(g.m, tx, tz, 4.6, dt);
        if (sp === 0 || Math.hypot(tx - o.position.x, tz - o.position.z) < 1.2) g.state = 'follow';
      } else this.moveToward(g.m, tx, tz, 6.0, dt);
      if (g.state === 'panic' && (p.x - o.position.x) ** 2 + (p.z - o.position.z) ** 2 < 36) {
        (this.game as any).interact?.offer({ id: `wedding-shepherd-${i}`, x: o.position.x, y: 1, z: o.position.z, r: 6, priority: 5, label: 'Shepherd the guest back', act: () => { g.state = 'return'; } });
      }
      if ((cam.x - o.position.x) ** 2 + (cam.z - o.position.z) ** 2 < 3600) { try { g.m.update(dt); } catch { /* not ready */ } }
    }
    if (!this.bouquet || !lead) return;
    const b = this.bouquet.object;
    const btx = lead.position.x - fx * SLIP_BACK + rx * 1.2, btz = lead.position.z - fz * SLIP_BACK + rz * 1.2;
    const relX = b.position.x - lead.position.x, relZ = b.position.z - lead.position.z;
    const backDist = -(relX * fx + relZ * fz), latDist = relX * rx + relZ * rz;
    const inSlip = backDist > 4 && backDist < 12 && Math.abs(latDist) < SLIP_HALF;
    if (inSlip) {
      if (this.bouquetDropped) { this.bouquetDropped = false; this.game.hud.toast('BOUQUET RECOVERED', 'Back in the slipstream'); }
      this.bouquetIn = true; this.bouquetOutT = 0;
    } else {
      this.bouquetIn = false; this.bouquetOutT += dt;
      if (this.bouquetOutT > SLIP_OUT_S && !this.bouquetDropped) {
        this.bouquetDropped = true; this.patience = Math.max(0, this.patience - 10);
        this.game.hud.toast('BOUQUET LOST!', 'The bouquet ped fell out of the slipstream - slow to 14 m/s or less');
      }
    }
    this.moveToward(this.bouquet, btx, btz, this.bouquetDropped ? 5 : 7.5, dt);
    this.bouquetOrb?.set(b.position.x, 1.5, b.position.z, 0.32);
    if ((cam.x - b.position.x) ** 2 + (cam.z - b.position.z) ** 2 < 3600) { try { this.bouquet.update(dt); } catch { /* not ready */ } }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, venue: this.active ? VENUES[this.venue]?.name ?? null : null,
      patience: Math.round(this.patience), left: Math.ceil(this.left), perfect: this.perfect,
      guests: this.guests.length, limo: !!this.limo, followers: this.followers.length,
      leadSpeedMs: Math.round(this.leadSpeedMs() * 10) / 10,
      guestsTogether: this.guests.every((g) => g.state === 'follow'),
      scattered: this.guests.filter((g) => g.state !== 'follow').length,
      bouquetIn: this.bouquetIn, bouquetDropped: this.bouquetDropped,
    };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const nearAnchor = (cam.x - HX) * (cam.x - HX) + (cam.z - HZ) * (cam.z - HZ) < NEAR * NEAR;
    if (!this.active && !nearAnchor) { this.group.visible = false; this.runGroup.visible = false; return; }
    this.group.visible = true;
    this.runGroup.visible = this.active;

    // Start offer at the groom's house (also offered while driving).
    const p = this.game.player.position;
    const open = this.openHours();
    if (!this.active && !this.game.dead && (p.x - HX) ** 2 + (p.z - HZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'wedding-escort-start', x: HX, y: 1, z: HZ, r: 7, priority: 3, vehicleOk: true,
        label: open ? `Escort the wedding - ${PAY.job} dollars per venue` : 'Wedding escort (11:00-17:00)',
        act: () => void this.start(),
      });
    }

    if (!this.active) {
      if (!open) this.setHud('');
      else if ((p.x - HX) ** 2 + (p.z - HZ) ** 2 < 400) this.setHud('Wedding escort at the groom\'s house');
      else this.setHud('');
      this.breatheGuests(dt);
      return;
    }

    const v = VENUES[this.venue];
    this.blip.x = v.x; this.blip.z = v.z;
    this.blip.color = this.arrived ? '#ff7ab8' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < this.rings.length; i++) this.rings[i].setVisible(i === this.venue);

    // Photo pose: clock frozen, guests dancing, ring turns pink.
    if (this.photoT > 0) {
      this.photoT -= dt;
      this.setHud(`PHOTO STOP - ${Math.ceil(this.photoT)}s - pose with the wedding party`);
      for (const g of this.guests) { const o = g.m.object; if ((cam.x - o.position.x) ** 2 + (cam.z - o.position.z) ** 2 < 3600) g.m.update(dt); }
      if (this.photoT <= 0) { this.gatherGuests(v.x, v.z, false); this.advance(); }
      return;
    }

    this.left -= dt;
    if (this.left <= 0 || this.patience <= 0) { this.end(false); return; }

    const _pos = _scratch;
    this.ridePos(_pos);
    const dist = Math.hypot(_pos.x - v.x, _pos.z - v.z);

    // Photo-stop offer after arrival (tap on phones, E on desktop).
    if (this.arrived && dist < PHOTO_R) {
      (this.game as any).interact?.offer({
        id: 'wedding-photo-stop', x: v.x, y: 1, z: v.z, r: 9, priority: 4, vehicleOk: true,
        label: `Photo stop - +${PAY.petty} dollars`,
        act: () => this.takePhoto(),
      });
    }
    if (this.arrived && dist > ADVANCE_R) this.advance();
    if (!this.arrived && dist < ARRIVE_R) this.arrive();

    // 1 Hz speed / patience check.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.lastSpeed = this.rideSpeed();
      this.talkT -= 1;
      if (!this.arrived && this.leadCar()) {
        if (this.leadSpeedMs() > PROCESSION_MS) {
          this.patience = Math.max(0, this.patience - 4);
          if (this.talkT <= 0) { this.talkT = 4; this.game.hud.toast('GROOM', 'Slower! The guests are scattering!'); }
        } else if (this.lastSpeed < 15 && dist > 25) {
          this.patience = Math.max(0, this.patience - 1);
          if (this.talkT <= 0) { this.talkT = 5; this.game.hud.toast('GROOM', 'We are late - gently, please'); }
        }
      }
      if (this.patience < 35 && this.talkT <= 0) { this.talkT = 6; this.game.hud.toast('THE GROOM IS FURIOUS', 'Patience is running out'); }
    }

    if (this.arrived) {
      for (const g of this.guests) { const o = g.m.object; if ((cam.x - o.position.x) ** 2 + (cam.z - o.position.z) ** 2 < 3600) { try { g.m.update(dt); } catch { /* not ready */ } } }
      if (this.bouquet) { const o = this.bouquet.object; if ((cam.x - o.position.x) ** 2 + (cam.z - o.position.z) ** 2 < 3600) { try { this.bouquet.update(dt); } catch { /* not ready */ } } }
    } else this.stepProcession(dt);
    const together = this.guests.filter((g) => g.state === 'follow').length;
    this.setHud(`${v.name} ${this.venue + 1}/4 - ${Math.ceil(this.left)}s - patience ${Math.round(this.patience)}% - ${Math.round(this.leadSpeedMs() * 3.6)} km/h (max ${PROCESSION_MS * 3.6 | 0}) - guests ${together}/${this.guests.length} - bouquet ${this.bouquetIn ? 'IN SLIPSTREAM' : this.bouquetDropped ? 'LOST' : 'OUT'}`);
  }

  dispose() {
    this.disposed = true;
    this.clearLimo();
    this.bouquetOrb?.remove(); this.bouquetOrb = null;
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).weddingEscort;
  }
}

const _scratch = new THREE.Vector3();
const _scareV = new THREE.Vector3();
