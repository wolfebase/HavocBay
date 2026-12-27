/**
 * S1827 Tide Wait - launch only inside the water line.
 * The fun is waiting for the water: the tide marker rides a 40 s cycle
 * between 0 and 6 m and the channel only opens while it sits in the
 * 3 m green band (2.0-5.0 m). Launch inside the band and the boat crosses
 * to -287; launch outside and it capsizes (10 s, 50 dollars). A crossing
 * that runs past the band is washed back. Three good crossings bank PAY.gig.
 * 08:00-16:00, launch point (-308, 257) - 11 m off the z=246 road.
 * One boat, one band batch, one blip, 1 Hz tide tick, camera > 300 m returns.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = -308, CZ = 257;          // launch point, 11 m off the road centre
const DEST_X = -267, DEST_Z = 257;
const DOCK_X = -310;
const OPEN_H = 8, CLOSE_H = 16;
const CYCLE_S = 40, BAND_LO = 2.0, BAND_HI = 5.0;
const GOAL = 3, CROSS_S = 7, RETURN_S = 3, CAPSIZE_S = 10, CAPSIZE_COST = 50;
const FAR = 300;
const GAUGE_X = -306, GAUGE_Z = 256;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

type State = 'idle' | 'crossing' | 'returning' | 'capsized';

export class TideWaitHarbour implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private boat = new THREE.Group();
  private water: THREE.Mesh | null = null;
  private waterMat: THREE.MeshBasicMaterial | null = null;
  private band: InstBatch;
  private marker: InstHandle;
  private launchRing: InstHandle;
  private destRing: InstHandle;
  private postA: InstHandle;
  private postB: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9 };
  private car: any = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;

  private active = false;
  private state: State = 'idle';
  private stateT = 0;
  private phase = 0;
  private tide = 3;
  private inBand = true;
  private lastInBand = true;
  private successes = 0;
  private capsizes = 0;
  private wins = 0;
  private acc = 0;
  private boatX = DOCK_X;

  constructor(private game: Game) {
    (game as any).tideWaitHarbour = this;
    this.group.name = 'tide-wait-harbour';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildBoat();
    this.buildWater();
    // One band batch: 6 gauge segments up the tide pole, green in the band.
    this.band = inst.batch('box', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.38, 0.8, 0.38) });
    for (let i = 0; i < 6; i++) {
      _m.makeTranslation(GAUGE_X, 0.7 + i * 0.85, GAUGE_Z);
      this.band.setMatrixAt(i, _m);
      this.band.setColorAt(i, _c.setHex(i >= 2 && i <= 4 ? 0x3cdc5a : 0x3a6a8a));
    }
    this.marker = inst.add('orb', { x: GAUGE_X, y: 2.55, z: GAUGE_Z, scale: 0.35, color: 0x3cdc5a, owner: this.group });
    this.launchRing = inst.add('ring', { x: DOCK_X, y: 0.06, z: CZ, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.destRing = inst.add('ring', { x: DEST_X, y: 0.06, z: DEST_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.postA = inst.add('pole', { x: -316, y: 0, z: 256, owner: this.group });
    this.postB = inst.add('pole', { x: -259, y: 0, z: 264, owner: this.group });
    this.postA.setTRS(-316, 0, 256, 0.12, 3.2, 0.12);
    this.postB.setTRS(-259, 0, 264, 0.12, 3.2, 0.12);
    this.postA.setColor(0x2fd8ff); this.postB.setColor(0x2fd8ff);
    this.group.add(this.boat);
    this.spawnDisplayCar();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'tidewait', name: 'TIDE', glyph: 'T', bg: '#1f7fb8',
        rows: () => [
          { t: 'Tide Wait', s: this.active ? `Crossings ${this.successes}/${GOAL} - tide ${this.tide.toFixed(1)}m` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - band ${BAND_LO}-${BAND_HI}m`, c: '#2fd8ff' },
          { t: 'Start a session', s: `${GOAL} crossings bank ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    }
  }

  busy(): boolean { return this.active || this.state !== 'idle'; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, state: this.state,
      tide: +this.tide.toFixed(2), inBand: this.inBand, band: [BAND_LO, BAND_HI],
      successes: this.successes, goal: GOAL, capsizes: this.capsizes, wins: this.wins,
      hoursOpen: this.hoursOpen(), boatX: Math.round(this.boatX),
    };
  }

  start() {
    if (this.disposed || this.active) return;
    if (!this.hoursOpen()) { this.game.hud.toast('TIDE WAIT CLOSED', `Runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.successes = 0; this.capsizes = 0;
    this.state = 'idle'; this.stateT = 0; this.boatX = DOCK_X;
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-wait-harbour', text: `Launch ${GOAL} crossings inside the tide band` });
    this.game.hud.toast('TIDE WAIT', `Watch the gauge - launch in the green band, ${GOAL} crossings for ${PAY.gig} dollars`);
    this.sound('bong_001.ogg');
  }

  stop() {
    this.active = false; this.state = 'idle'; this.stateT = 0; this.boatX = DOCK_X;
    this.setHud('');
  }

  private hoursOpen() {
    const h = this.game.gfx?.timeOfDay ?? 11;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(file: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnDisplayCar() {
    try {
      const g: any = this.game as any;
      if (typeof g.spawnVehicle !== 'function' || !Array.isArray(g.vehicles)) return;
      const v = g.spawnVehicle('sedan', new THREE.Vector3(-300, 0.9, 238.25), Math.PI / 2, 0x2a6fd8); // kerb bay: 7.75 m off the z = 246 street
      if (v) { v.input = v.input ?? {}; v.input.handbrake = true; this.car = v; }
    } catch { this.car = null; }
  }

  private buildDressing() {
    props.add(this.group, 'gantry', { x: -308, z: 246, rotY: Math.PI / 2, text: 'TIDE WAIT', color: 0x2fd8ff });
    props.add(this.group, 'neon', { x: -310, y: 4.2, z: 255, rotY: Math.PI, text: 'TIDE', color: 0x2fd8ff });
    props.add(this.group, 'desk', { x: CX, z: CZ, rotY: Math.PI, text: 'LAUNCH', color: 0x2fd8ff });
    props.add(this.group, 'barrels', { x: CX + 3, z: CZ + 2, rotY: 0.3, color: 0x2fd8ff });
    props.add(this.group, 'crates', { x: CX - 3, z: CZ + 2, rotY: 0.35 });
    props.add(this.group, 'lamp', { x: CX + 4.5, z: CZ - 1 });
    props.add(this.group, 'floodlight', { x: DEST_X - 3, z: DEST_Z + 3, rotY: -0.5 });
    props.add(this.group, 'barrier', { x: DEST_X + 3, z: DEST_Z - 2, rotY: 0.2, color: 0xffd23f });
    // Tide pole: a plain cylinder under the gauge segments.
    const poleGeo = new THREE.CylinderGeometry(0.09, 0.09, 5.4, 8);
    this.myGeos.push(poleGeo);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x8a6a3a, roughness: 0.7, metalness: 0.4 }));
    pole.position.set(GAUGE_X, 2.7, GAUGE_Z); pole.castShadow = false;
    this.group.add(pole);
  }

  private buildBoat() {
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, rotX = 0, rotZ = 0) => {
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z); m.rotation.set(rotX, 0, rotZ); m.castShadow = false;
      this.boat.add(m);
    };
    add(new THREE.BoxGeometry(4.4, 0.75, 1.9), mats.std({ color: 0xb03a2e, roughness: 0.6 }), 0, 0.45, 0);
    add(new THREE.BoxGeometry(4.6, 0.18, 2.0), mats.std({ color: 0x2fd8ff, roughness: 0.5 }), 0, 0.88, 0);
    add(new THREE.BoxGeometry(1.5, 0.9, 1.4), mats.std({ color: 0xfbf3df, roughness: 0.7 }), -0.4, 1.35, 0);
    add(new THREE.BoxGeometry(0.12, 2.6, 0.12), mats.std({ color: 0x6a4a2a, roughness: 0.8 }), 0.9, 2.2, 0);
    add(new THREE.BoxGeometry(0.08, 1.5, 1.1), mats.basic({ color: 0xffffff }), 0.9, 2.6, 0, 0, -0.35);
    this.boat.position.set(DOCK_X, 0.3, CZ);
  }

  private buildWater() {
    const geo = new THREE.PlaneGeometry(62, 12).rotateX(-Math.PI / 2);
    this.myGeos.push(geo);
    this.waterMat = mats.uniqueBasic({ color: 0x1f7fb8, transparent: true, opacity: 0.55 });
    this.water = new THREE.Mesh(geo, this.waterMat);
    this.water.position.set(-285, 0.12, 259);
    this.group.add(this.water);
  }

  private tryLaunch() {
    if (this.disposed || this.state !== 'idle') return;
    if (!this.hoursOpen()) { this.game.hud.toast('TIDE WAIT CLOSED', `Runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.active) this.start();
    if (!this.active) return;
    if (this.inBand) {
      this.state = 'crossing'; this.stateT = 0;
      this.game.hud.toast('LAUNCHED!', 'Crossing - keep the tide in the band');
      this.sound('bong_001.ogg');
    } else {
      this.state = 'capsized'; this.stateT = 0; this.capsizes++;
      try { this.game.bus.emit('cash', { amount: -CAPSIZE_COST, reason: 'tide wait capsize' }); } catch { /* cash optional */ }
      this.game.hud.toast('CAPSIZED!', `Tide ${this.tide.toFixed(1)}m is outside ${BAND_LO}-${BAND_HI}m - 10 s and ${CAPSIZE_COST} dollars`);
      this.sound('error_001.ogg');
    }
  }

  private finishCrossing() {
    if (this.inBand) {
      this.successes++;
      if (this.successes >= GOAL) {
        this.wins++;
        this.successes = 0;
        try { this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tide wait - three crossings' }); } catch { /* cash optional */ }
        this.game.bus.emit('mission', { kind: 'pass', id: 'tide-wait-harbour' });
        this.game.hud.toast('CHANNEL CLEANED!', `${GOAL} crossings in the band - banked ${PAY.gig} dollars`);
        this.sound('success_001.ogg');
      } else {
        this.game.hud.toast(`CROSSED ${this.successes}/${GOAL}`, 'Boat is back - launch again in the band');
      }
    } else {
      this.game.hud.toast('WAVE CLOSED IT', 'The tide left the band - the boat was washed back');
    }
    this.state = 'returning'; this.stateT = 0;
  }

  private tick1Hz() {
    // 1 Hz tide verdict: drives the ring colour and the HUD's IN BAND call.
    if (this.inBand !== this.lastInBand) {
      this.lastInBand = this.inBand;
      this.launchRing.setColor(this.inBand ? 0x3cdc5a : 0xff4444);
      this.marker.setColor(this.inBand ? 0x3cdc5a : 0xff4444);
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > FAR * FAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;

    this.phase += dt * (Math.PI * 2 / CYCLE_S);
    this.tide = 3 + 3 * Math.sin(this.phase);
    this.inBand = this.tide >= BAND_LO && this.tide <= BAND_HI;

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }

    if (this.water) this.water.position.y = 0.1 + this.tide * 0.04;
    this.marker.set(GAUGE_X, 0.3 + this.tide * 0.8, GAUGE_Z, 0.35);

    const bob = Math.sin(this.game.time * 1.8) * 0.06;
    if (this.state === 'crossing') {
      this.stateT += dt;
      const p = Math.min(1, this.stateT / CROSS_S);
      this.boatX = DOCK_X + (DEST_X - DOCK_X) * p;
      if (p >= 1) this.finishCrossing();
    } else if (this.state === 'returning') {
      this.stateT += dt;
      const p = Math.min(1, this.stateT / RETURN_S);
      this.boatX = DEST_X + (DOCK_X - DEST_X) * p;
      if (p >= 1) { this.state = 'idle'; this.boatX = DOCK_X; }
    } else if (this.state === 'capsized') {
      this.stateT += dt;
      if (this.stateT >= CAPSIZE_S) { this.state = 'idle'; this.stateT = 0; this.boatX = DOCK_X; }
    }
    this.boat.position.set(this.boatX, 0.3 + this.tide * 0.05 + bob, CZ);
    this.boat.rotation.z = this.state === 'capsized' ? 1.1 : Math.sin(this.game.time * 1.3) * 0.04;
    this.boat.rotation.x = Math.sin(this.game.time * 1.1) * 0.03;

    const open = this.hoursOpen();
    if (open) this.game.frameBlips.push(this.blip);
    const p = this.game.player?.position;
    const playerNear = p ? (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 22 * 22 : false;

    if (open && playerNear && this.state === 'idle') {
      (this.game as any).interact?.offer({
        id: 'tide-wait-launch', x: CX, y: 1, z: CZ, r: 6, priority: 4, vehicleOk: true,
        label: this.inBand ? `LAUNCH BOAT - tide ${this.tide.toFixed(1)}m IN BAND!` : `LAUNCH BOAT - tide ${this.tide.toFixed(1)}m, band ${BAND_LO}-${BAND_HI}m`,
        act: () => this.tryLaunch(),
      });
    }

    if (!open) this.setHud(playerNear ? `TIDE WAIT - runs ${OPEN_H}:00-${CLOSE_H}:00` : '');
    else if (this.state === 'capsized') this.setHud(`CAPSIZED - ${Math.ceil(CAPSIZE_S - this.stateT)}s - tide ${this.tide.toFixed(1)}m`);
    else if (this.state === 'crossing') this.setHud(`CROSSING ${this.successes + 1}/${GOAL} - tide ${this.tide.toFixed(1)}m ${this.inBand ? 'IN BAND' : 'OUT OF BAND!'}`);
    else if (this.state === 'returning') this.setHud(`TIDE WAIT ${this.successes}/${GOAL} - boat returning`);
    else if (playerNear || this.active) this.setHud(`TIDE WAIT ${this.successes}/${GOAL} - tide ${this.tide.toFixed(1)}m ${this.inBand ? 'IN BAND' : 'WAIT FOR BAND'}`);
    else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.launchRing.remove(); this.destRing.remove();
    this.marker.remove(); this.postA.remove(); this.postB.remove();
    this.band.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.waterMat?.dispose(); this.waterMat = null;
    this.hud?.remove();
    delete (this.game as any).tideWaitHarbour;
  }
}
