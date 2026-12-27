/**
 * S1710 Hotwire Hide - steal it before he returns.
 * 18:00-23:00 on a hillside clearing at (124, -674). The owner paces a 13 m sight cone
 * along z=-680 and dwells facing his car; hotwire the parked sedan unseen
 * (hold offer), then drive it 40 m east to the HIDE stall at (166, -674)
 * before the 75 s countdown runs out. Being seen costs 10 s and +15 heat.
 * A clean hide pays PAY.job; two clean hides in a row pay PAY.gig.
 * game.wanted is used with ?. (typed core, probed defensively) and the owner
 * is a local CharacterModel (R9) - the city pedestrians system is only
 * probed in debug(), never depended on. One car, one ped, one cone, 5 Hz sight.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 124, CZ = -674;                // car / show spot, ground 0.5 m
const HIDE_X = 166, HIDE_Z = -674;        // 42 m east, same clearing line
const PACE_Z = -680, PACE_A = 111, PACE_B = 137; // owner paces 6 m north of the car
const NEAR = 300;
const OPEN_H = 18, CLOSE_H = 23;
const STEAL_S = 75, VIEW = 13, HALF = 0.55, NEED_M = 40;
const _eye = new THREE.Vector3(), _you = new THREE.Vector3();

export class HotwireHide implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private gy = 0; private gyHide = 0;
  private group = new THREE.Group();
  private carRing: InstHandle | null = null;
  private hideRing: InstHandle | null = null;
  private coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.25, depthWrite: false });
  private coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
  private cone: THREE.Mesh;
  private padGeo: THREE.BoxGeometry;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };

  private state: 'idle' | 'steal' = 'idle';
  private car: Vehicle | null = null;
  private owner: CharacterModel | null = null;
  private ox = PACE_A; private dir = 1; private dwell = 0; private yaw = Math.PI / 2;
  private left = 0; private traveled = 0; private clean = true; private seenCd = 0; private seeT = 0; private flashT = 0;
  private lastCarX = 0; private lastCarZ = 0; private entered = false; private nextSpawn = 0;
  private streak = 0; private hides = 0; private fails = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).hotwireHide = this;
    try { this.gy = this.game.city.heightAt(CX, CZ); this.gyHide = this.game.city.heightAt(HIDE_X, HIDE_Z); } catch { /* flat fallback */ }
    this.group.name = 'hotwire-hide';
    this.cone = new THREE.Mesh(this.coneGeo, this.coneMat);
    this.cone.position.set(this.ox, this.gy + 0.09, PACE_Z);
    this.cone.renderOrder = 2;
    this.group.add(this.cone);
    this.padGeo = new THREE.BoxGeometry(16, 0.1, 8);
    const pad = new THREE.Mesh(this.padGeo, mats.std({ color: 0x3a3f45, roughness: 0.95 }));
    pad.position.set(CX, this.gy + 0.05, CZ); pad.receiveShadow = true; pad.castShadow = false;
    this.group.add(pad);
    this.build();
    game.gfx.scene.add(this.group);
    this.carRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.hideRing = inst.add('ring', { x: HIDE_X, y: this.gyHide + 0.06, z: HIDE_Z, scale: 4.5, color: 0x35e0ff, owner: this.group });
    this.makeOwner();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'hotwire-hide', name: 'HOTWIRE', glyph: 'H', bg: '#7a2f1d',
        rows: () => [
          { t: 'Hotwire Hide', s: this.state === 'steal' ? `Owner back in ${Math.ceil(this.left)} s - ${Math.round(this.traveled)} m / 40 m, ${this.clean ? 'clean' : 'spotted'}` : `${OPEN_H}:00-${CLOSE_H}:00 at (124, -674) - clean hide ${PAY.job} dollars, two in a row ${PAY.gig}`, c: '#ffd23f' },
          { t: this.state === 'steal' ? 'Drive east to the HIDE stall' : 'Hotwire the sedan', s: this.state === 'steal' ? '42 m east, before the owner returns' : 'Hold by the car, stay out of the green cone', act: () => { if (!this.disposed && this.state === 'idle') this.start(); } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.state === 'steal'; }

  debug() {
    const peds = (this.game as any).pedestrians?.peds;
    return {
      active: this.state === 'steal', visible: this.group.visible, state: this.state,
      left: Math.ceil(this.left), traveled: Math.round(this.traveled), clean: this.clean,
      car: !!this.car, owner: !!this.owner, open: this.hoursOpen(),
      streak: this.streak, hides: this.hides, fails: this.fails,
      wanted: (this.game as any).wanted?.level ?? 0, pedestrians: Array.isArray(peds) ? peds.length : -1,
    };
  }

  start() {
    if (this.disposed || this.state !== 'idle' || !this.hoursOpen()) return;
    this.ensureCar();
    if (this.car) this.beginSteal();
  }
  stop() { this.endSteal(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ - 3 });
    props.add(this.group, 'cones', { x: CX + 7, z: CZ - 3, rotY: 0.2, color: 0xff7a2a });
    props.add(this.group, 'stall', { x: HIDE_X, z: HIDE_Z, rotY: Math.PI / 2, text: 'HIDE', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: HIDE_X - 3.5, z: HIDE_Z + 1.5, rotY: 0.4, color: 0x6b4a2e });
    props.add(this.group, 'lamp', { x: HIDE_X - 2, z: HIDE_Z - 4 });
    props.add(this.group, 'neon', { x: HIDE_X, y: this.gyHide + 4.2, z: HIDE_Z - 4.5, text: 'HIDE', color: 0x35e0ff });
  }

  private makeOwner() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('casual', false, () => 0.3));
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      m.object.position.set(this.ox, this.gy, PACE_Z);
      this.group.add(m.object);
      this.owner = m;
    } catch { /* cone still reads the spot without a body */ }
  }

  private ensureCar() {
    if (this.car || !this.hoursOpen() || this.game.time < this.nextSpawn) return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sedan-sports';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX, this.gy + 0.9, CZ), Math.PI / 2, 0xd83a5a);
      v.input.handbrake = true;
      this.car = v; this.lastCarX = CX; this.lastCarZ = CZ;
    } catch { /* no car this hour: offers stay hidden, neon still shows */ }
  }

  private dropCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private beginSteal() {
    if (this.state !== 'idle' || !this.car || this.game.dead) return;
    this.state = 'steal'; this.left = STEAL_S; this.traveled = 0; this.clean = true;
    this.seenCd = 0; this.seeT = 0; this.entered = false;
    this.lastCarX = this.car.position.x; this.lastCarZ = this.car.position.z;
    this.game.bus.emit('mission', { kind: 'start', id: 'hotwire-hide', text: 'Hotwired - drive 40 m to the HIDE stall' });
    this.game.hud.toast('HOTWIRED', 'Drive east 40 m to the HIDE stall before he returns');
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private endSteal(ok: boolean) {
    if (this.state === 'idle') return;
    this.state = 'idle'; this.left = 0; this.entered = false;
    this.nextSpawn = this.game.time + (ok ? 3 : 4);
    this.setHud('');
  }

  private fail(reason: string) {
    this.fails++; this.streak = 0;
    this.game.bus.emit('mission', { kind: 'fail', id: 'hotwire-hide' });
    this.game.hud.toast('OWNER RETURNS', reason);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
    this.endSteal(false);
  }

  private hideCar() {
    if (this.state !== 'steal' || !this.car) return;
    if (this.traveled < NEED_M) {
      this.game.hud.toast('TOO CLOSE', `${Math.round(this.traveled)} m driven - the hide needs ${NEED_M} m`);
      return;
    }
    this.hides++;
    const pay = this.clean ? (this.streak + 1 >= 2 ? PAY.gig : PAY.job) : PAY.petty;
    if (this.clean) this.streak++; else this.streak = 0;
    this.game.bus.emit('cash', { amount: pay, reason: 'hotwire hide' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'hotwire-hide' });
    this.game.hud.toast('CAR HIDDEN', `+${pay} dollars${this.clean ? (this.streak >= 2 ? ' - two clean in a row' : ' - clean') : ' - spotted'}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.55);
    this.endSteal(true);
  }

  private addHeat(h: number) {
    try { (this.game as any).wanted?.addHeat?.(h); } catch { /* wanted optional */ }
  }
  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, this.gy + 1, CZ) }); } catch { /* optional */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepOwner(d: number) {
    const speed = 1.6;
    if (this.dwell > 0) {
      this.dwell -= d;
      this.yaw = Math.PI; // face south, straight at the car
    } else {
      this.ox += this.dir * speed * d;
      if (this.ox >= PACE_B) { this.ox = PACE_B; this.dir = -1; this.dwell = 2.5; }
      else if (this.ox <= PACE_A) { this.ox = PACE_A; this.dir = 1; this.dwell = 2.5; }
      this.yaw = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    }
    let oy = this.gy; try { oy = this.game.city.heightAt(this.ox, PACE_Z); } catch { /* flat fallback */ }
    this.cone.position.set(this.ox, oy + 0.09, PACE_Z);
    this.cone.rotation.y = this.yaw;
    if (this.owner) {
      this.owner.object.position.set(this.ox, oy, PACE_Z);
      this.owner.object.rotation.y = this.yaw;
      this.owner.locomote(this.dwell > 0 ? 0 : speed);
      this.owner.update(d);
    }
  }

  private stepSight(d: number) {
    this.seeT -= d; this.seenCd -= d; this.flashT -= d;
    if (this.seeT > 0) return;
    this.seeT = 0.2; // 5 Hz
    const p = this.game.player.position;
    const dx = p.x - this.ox, dz = p.z - PACE_Z;
    const dist = Math.hypot(dx, dz);
    let seen = false;
    if (dist < VIEW) {
      const off = Math.atan2(dx, dz) - this.yaw;
      const ang = Math.atan2(Math.sin(off), Math.cos(off));
      if (Math.abs(ang) < HALF) seen = los(this.game, _eye.set(this.ox, 1.6, PACE_Z), _you.set(p.x, p.y + 0.6, p.z));
    }
    this.coneMat.color.setHex(this.flashT > 0 ? 0xff4433 : seen ? 0xffc833 : 0x66ff99);
    if (seen && this.seenCd <= 0 && this.state === 'steal') {
      this.seenCd = 2.5; this.flashT = 0.6;
      this.left -= 10; this.clean = false;
      this.addHeat(15);
      this.game.hud.toast('SPOTTED!', '-10 s and +15 heat - break line of sight');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) { this.setHud(''); return; }

    const open = this.hoursOpen();
    this.cone.visible = open;
    this.carRing?.setVisible(open && this.state === 'idle');
    this.hideRing?.setVisible(this.state === 'steal');
    if (!open && this.state === 'steal') this.endSteal(false);
    if (open && this.state === 'idle') this.ensureCar();
    if (!open) { this.dropCar(); if (this.owner) this.owner.object.visible = false; }
    else if (this.owner) this.owner.object.visible = true;
    this.stepOwner(d);

    const p = this.game.player.position;
    const inter = (this.game as any).interact;

    if (this.state === 'idle') {
      if (this.car && open && !this.game.player.vehicle && !this.game.dead
        && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        inter?.offer({
          id: 'hotwire-hide-hotwire', x: CX, y: 1, z: CZ, r: 6, priority: 8, hold: 1.5,
          label: `Hotwire the sedan - ${STEAL_S} s before he returns`,
          act: () => this.beginSteal(),
        });
        this.setHud(`HOTWIRE HIDE - hold by the car, stay out of the green cone - clean hide pays ${PAY.job} dollars`);
      } else {
        this.setHud(open ? '' : `HOTWIRE HIDE ${OPEN_H}:00-${CLOSE_H}:00`);
      }
      return;
    }

    // steal live
    if (this.game.dead) { this.stop(); return; }
    this.left -= d;
    if (this.left <= 0) { this.fail('The owner found his car - gone'); return; }
    this.stepSight(d);
    const car = this.car;
    if (car && !car.destroyed) {
      const dx = car.position.x - this.lastCarX, dz = car.position.z - this.lastCarZ;
      if (this.game.player.vehicle === car) {
        this.traveled += Math.hypot(dx, dz);
        if (!this.entered) { this.entered = true; this.game.hud.toast('GO!', 'East to the HIDE stall - 40 m'); }
      }
      this.lastCarX = car.position.x; this.lastCarZ = car.position.z;
    }
    const nearHide = car ? (car.position.x - HIDE_X) ** 2 + (car.position.z - HIDE_Z) ** 2 < 64 : false;
    if (car && this.game.player.vehicle === car && nearHide && inter && !this.game.dead) {
      inter.offer({
        id: 'hotwire-hide-hide', x: HIDE_X, y: 1, z: HIDE_Z, r: 8, priority: 9, hold: 1, vehicleOk: true,
        label: this.traveled >= NEED_M ? `Hide the car - ${this.clean ? PAY.job : PAY.petty} dollars` : `Hide spot - drive ${NEED_M - Math.round(this.traveled)} m more`,
        act: () => this.hideCar(),
      });
    }
    this.blip.x = HIDE_X; this.blip.z = HIDE_Z;
    this.game.frameBlips.push(this.blip);
    this.setHud(`HOTWIRE ${Math.ceil(this.left)} s - ${Math.round(this.traveled)}/${NEED_M} m${this.clean ? ' - CLEAN' : ' - SPOTTED'} - drive east to HIDE`);
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.dropCar();
    this.game.gfx.scene.remove(this.group);
    this.coneGeo.dispose();
    this.coneMat.dispose();
    this.padGeo.dispose();
    this.carRing?.remove();
    this.hideRing?.remove();
    this.hud?.remove();
    delete (this.game as any).hotwireHide;
  }
}
