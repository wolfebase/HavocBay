import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';
import { Getaway } from './Getaway';

const CX = 356, CZ = 442; // back yard between the houses; it used to stand on the crossing (164, 82)
const START_X = CX + 12, START_Z = CZ + 9;
const NEAR = 300;
const RUN_S = 120;
const COOLDOWN = 20;
const SPOT_R = 3;

interface ExitDef { id: string; name: string; x: number; z: number; narrow: boolean; desc: string }

const EXITS: readonly ExitDef[] = [
  { id: 'wide', name: 'South Street - wide and clear', x: 356, z: 481, narrow: false, desc: '39 m, broad road, driver calm' },
  { id: 'side', name: 'East Side Street - medium', x: 399, z: 442, narrow: false, desc: '43 m, one corner, driver steady' },
  { id: 'narrow', name: 'West Alley - shortest', x: 339, z: 442, narrow: true, desc: '17 m but a 2 m alley - driver panics' },
];
const PATROL: readonly (readonly [number, number])[] = [
  [CX - 12, CZ - 10], [CX + 12, CZ - 10], [CX + 12, CZ + 10], [CX - 12, CZ + 10],
];

export class GalleryGetawayHeist implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private dyn = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: START_X, z: START_Z, color: '#ffd23f', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private signMat = mats.unique({ color: 0x14101e, emissive: 0xffc23f, emissiveIntensity: 1.1, roughness: 0.5 });
  private painting: THREE.Mesh | null = null;
  private paintingMat = mats.unique({ color: 0xffd23f, emissive: 0xffaa22, emissiveIntensity: 0.8, roughness: 0.4 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private state: 'idle' | 'choosing' | 'run' = 'idle';
  private talking = false;
  private exit: ExitDef | null = null;
  private panicked = false;
  private timeLeft = 0;
  private cooldown = 0;
  private alarmAcc = 0;
  private spotCd = 0;
  private heists = 0;
  private disposed = false;

  private driver: CharacterModel | null = null;
  private alarmPed: CharacterModel | null = null;
  private alarmWp = 0;
  private car: Vehicle | null = null;
  private driverAtCar = false;

  private getaway: Getaway;
  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[317, 481, 'the framer\'s cellar'], [257, 399, 'the old phone box']], 100, 'painting');
    (game as any).galleryGetawayHeist = this;
    this.group.name = 'gallery-getaway-heist';
    this.set.name = 'gallery-getaway-heist-set';
    this.group.add(this.set);
    this.dyn.name = 'gallery-getaway-heist-dyn';
    this.buildGallery();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: START_X, y: 0.06, z: START_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.spawnPeds();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'gallery', name: 'GALLERY', glyph: 'G', bg: '#8a6d1f',
        rows: () => [
          { t: 'Gallery Getaway', s: this.state === 'run' ? `Run - ${Math.ceil(this.timeLeft)}s left${this.panicked ? ' - driver panicked' : ''}` : this.hoursOpen() ? `Open 20:00-02:00 - painting ${PAY.heist} dollars` : 'Closed 20:00-02:00', c: '#ffd23f' },
          { t: 'Start at the case', s: `Pick an exit your driver survives`, act: () => { this.game.hud.toast('GALLERY GETAWAY', 'Steal the painting at the blipped case'); } },
        ],
      });
    } catch { /* phone optional */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state !== 'idle') this.stop(false); });
    this.set.visible = false;
  }

  busy(): boolean { return this.state !== 'idle' || this.talking; }

  debug() {
    return {
      active: this.state !== 'idle' || this.talking,
      visible: this.group.visible && this.dyn.visible,
      state: this.state, exit: this.exit?.id ?? '', panicked: this.panicked,
      timeLeft: this.state === 'run' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), heists: this.heists,
      hasDriver: !!this.driver, hasAlarm: !!this.alarmPed, hasCar: !!this.car,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  private buildGallery() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z); parts.push(g);
    };
    box(30, 0.2, 24, CX, 0.1, CZ);
    box(30, 5, 0.5, CX, 2.5, CZ - 12); box(30, 5, 0.5, CX, 2.5, CZ + 12);
    box(0.5, 5, 24, CX - 15, 2.5, CZ); box(0.5, 5, 24, CX + 15, 2.5, CZ);
    box(30.6, 0.4, 24.6, CX, 5.1, CZ);
    for (let i = 0; i < 5; i++) { const x = CX - 12 + i * 6; box(0.35, 3.4, 0.35, x, 1.7, CZ - 11.6); box(0.35, 3.4, 0.35, x, 1.7, CZ + 11.6); }
    for (let i = 0; i < 4; i++) {
      const x = CX - 9 + i * 6, z = i % 2 ? CZ + 6 : CZ - 6;
      box(2.2, 1.1, 1.1, x, 0.55, z); box(2.4, 0.12, 1.3, x, 1.16, z);
      box(1.6, 1.0, 0.08, x, 1.9, z + (i % 2 ? 0.4 : -0.4));
    }
    box(2.4, 1.2, 1.2, CX, 0.6, CZ); box(2.6, 0.14, 1.4, CX, 1.27, CZ);
    box(1.8, 2.2, 0.15, CX - 5, 1.1, CZ - 11.6); box(1.8, 2.2, 0.15, CX + 5, 1.1, CZ - 11.6);
    box(4, 1.2, 0.5, CX, 2.2, CZ + 11.6, 0.4);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x4a3d55, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.set.add(mesh);
    }
    const signGeo = new THREE.BoxGeometry(10, 1.1, 0.25);
    this.geos.push(signGeo);
    const sign = new THREE.Mesh(signGeo, this.signMat);
    sign.position.set(CX, 4.3, CZ + 12.2); sign.castShadow = false; sign.userData.noBatch = true;
    this.set.add(sign);
    const pg = new THREE.BoxGeometry(1.4, 0.95, 0.06);
    this.geos.push(pg);
    this.painting = new THREE.Mesh(pg, this.paintingMat);
    this.painting.position.set(CX, 1.9, CZ - 0.55); this.painting.castShadow = false; this.painting.userData.noBatch = true;
    this.set.add(this.painting);
  }

  private makePed(female: boolean, kind: string, x: number, z: number): CharacterModel | null {
    try {
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook(kind as never, female, () => 0.45));
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* optional */ } }).catch(() => {});
      this.dyn.add(m.object);
      return m;
    } catch { return null; }
  }

  private spawnPeds() {
    this.driver = this.makePed(true, 'business', CX + 4, CZ + 8);
    this.alarmPed = this.makePed(false, 'worker', PATROL[0][0], PATROL[0][1]);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(file: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5 }); } catch { /* optional */ }
  }

  private addHeat(h: number) { try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ } }

  start() {
    this.set.visible = true;
    if (this.disposed || this.state !== 'idle' || this.talking || this.cooldown > 0) { this.set.visible = false; return; }
    if (!this.hoursOpen() || this.game.player?.vehicle || this.game.dead) { this.set.visible = false; return; }
    this.steal(true);
  }

  stop(ok = false) { this.finish(ok, ok ? 'Driver made it' : 'Heist over'); }

  private steal(auto = false) {
    if (this.state !== 'idle') return;
    if (!this.hoursOpen()) { this.set.visible = false; this.game.hud.toast('GALLERY CLOSED', 'Getaways run 20:00-02:00'); return; }
    if (this.game.player?.vehicle || this.game.dead) return;
    this.set.visible = true;
    this.state = 'choosing';
    this.timeLeft = RUN_S; this.exit = null; this.panicked = false; this.driverAtCar = false;
    if (this.painting) this.painting.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'gallery-getaway', text: 'Pick an exit your driver survives' });
    this.game.hud.toast('PAINTING TAKEN', `Worth ${PAY.heist} dollars once it is away - now pick an exit`);
    this.addHeat(30);
    this.sound('success_001.ogg');
    this.ring.set(CX + 4, 0.06, CZ + 8, 3); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
    this.blip.x = CX + 4; this.blip.z = CZ + 8;
    if (auto) { this.pickExit('wide'); return; }
    void this.askDriver();
  }

  private async askDriver() {
    if (this.talking) return;
    this.talking = true;
    let pick: string | null = null;
    let have = false;
    try { have = typeof (this.game as any).dialogue?.play === 'function'; } catch { have = false; }
    if (have) {
      try {
        pick = await (this.game as any).dialogue.play([
          { who: 'driver', text: 'Painting? Good. Now how are we getting out - I am not driving that alley, you know that, right?' },
          { who: 'player', text: 'Pick the exit. I have a feeling one of them is a bad idea.', choice: [
            { label: 'South Street - wide, 39 m', value: 'wide' },
            { label: 'East Side Street - 43 m', value: 'side' },
            { label: 'West Alley - shortest, 17 m', value: 'narrow' },
          ] },
          { who: 'driver', text: 'Fine. Floor it the second you reach the car.' },
        ], { at: { x: CX + 4, y: 0, z: CZ + 8 } });
      } catch { pick = null; }
    }
    this.talking = false;
    if (this.disposed || this.state !== 'choosing') return;
    if (!have) { this.pickExit('side'); return; }
    if (pick === null) { this.game.hud.toast('DRIVER WAITING', 'Press again to pick an exit'); return; }
    this.pickExit(pick);
  }

  private pickExit(id: string) {
    const ex = EXITS.find((e) => e.id === id) ?? EXITS[0];
    this.exit = ex; this.panicked = ex.narrow;
    this.state = 'run';
    if (this.panicked) {
      this.timeLeft -= 10;
      this.game.hud.toast('DRIVER PANICKED', 'Narrow alley - 10 seconds off the run');
      this.sound('error_001.ogg');
    } else {
      this.game.hud.toast('EXIT PICKED', `${ex.name} - calm driver`);
      this.sound('bong_001.ogg');
    }
    this.spawnCar(ex.x, ex.z);
    this.ring.set(ex.x, 0.06, ex.z, 4); this.ring.setColor(this.panicked ? 0xff4444 : 0x3cdc5a); this.ring.setVisible(true);
    this.blip.x = ex.x; this.blip.z = ex.z;
    if (this.driver) { this.driver.object.position.set(CX + 4, 0, CZ + 8); }
    this.driverAtCar = false;
  }

  private spawnCar(x: number, z: number) {
    this.clearCar();
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(x, 0.9, z), Math.PI / 2, this.panicked ? 0xd84f30 : 0x2fb8a6);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
  }

  private finish(ok: boolean, why = '') {
    this.getaway.stop();
    this.set.visible = false;
    if (this.state === 'idle') return;
    this.state = 'idle'; this.talking = false;
    if (ok && this.exit) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'gallery painting' });
      this.heists++;
      if (!this.panicked) {
        this.game.bus.emit('cash', { amount: PAY.big, reason: 'calm driver bonus' });
        this.game.hud.toast('CLEAN GETAWAY', `Calm driver bonus +${PAY.big} dollars`);
      } else {
        this.game.hud.toast('GETAWAY - JUST', 'Driver panicked, no bonus');
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'gallery-getaway' });
      this.sound('success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'gallery-getaway' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time');
      this.sound('error_001.ogg');
    }
    this.exit = null; this.panicked = false; this.cooldown = COOLDOWN;
    this.clearCar();
    if (this.painting) this.painting.visible = true;
    this.ring.setVisible(false); if (this.driver) this.driver.object.visible = true;
    this.setHud('');
  }

  private movePed(m: CharacterModel | null, tx: number, tz: number, speed: number, dt: number, wobble = 0): number {
    if (!m) return 0;
    const o = m.object;
    let dx = tx - o.position.x, dz = tz - o.position.z;
    if (wobble) { const s = Math.sin(this.game.time * 9) * wobble; dx += -dz * s; dz += dx * s * 0.2; }
    const dist = Math.hypot(dx, dz);
    if (dist < 1.1) { try { m.play('idle', 0); } catch { /* optional */ } return 0; }
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { m.locomote(speed); } catch { /* optional */ }
    return dist;
  }

  private updatePeds(dt: number) {
    const p = this.game.player.position;
    if (this.alarmPed && Math.hypot(p.x - CX, p.z - CZ) < 140) {
      const [tx, tz] = PATROL[this.alarmWp];
      if (this.movePed(this.alarmPed, tx, tz, 2.0, dt) < 1.1) this.alarmWp = (this.alarmWp + 1) % PATROL.length;
    }
    if (this.driver) {
      if (this.state === 'run' && this.exit) {
        const d = this.movePed(this.driver, this.exit.x, this.exit.z, this.panicked ? 2.8 : 4.6, dt, this.panicked ? 0.25 : 0);
        this.driverAtCar = d < 2;
      } else if (this.state !== 'idle') {
        this.movePed(this.driver, CX + 4, CZ + 8, 3, dt);
      }
      try { this.driver.update(dt); } catch { /* optional */ }
    }
    if (this.alarmPed) { try { this.alarmPed.update(dt); } catch { /* optional */ } }
  }

  private alarmCheck() {
    if (this.state === 'idle' || this.spotCd > 0 || !this.alarmPed) return;
    const p = this.game.player.position, a = this.alarmPed.object.position;
    if (Math.hypot(p.x - a.x, p.z - a.z) < SPOT_R) {
      this.spotCd = 5;
      this.addHeat(50);
      this.game.hud.toast('SPOTTED BY ALARM GUARD', '+50 heat');
      this.sound('error_001.ogg');
      try { (this.game as any).pedestrians?.scare?.(a, 20); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed || dt <= 0) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (this.state !== 'idle') this.finish(false, 'Heist over'); this.setHud(''); return; }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    this.dyn.visible = !camFar;
    if (camFar) { this.setHud(''); return; }
    this.signMat.emissiveIntensity = this.state === 'run' ? 1.8 + Math.sin(this.game.time * 6) * 0.6 : (this.hoursOpen() ? 1.1 : 0.2);

    this.alarmAcc += dt;
    if (this.alarmAcc >= 1) { this.alarmAcc = 0; this.alarmCheck(); }
    this.updatePeds(dt);

    const onFoot = !this.game.player.vehicle;
    const inter = (this.game as any).interact;

    if (this.state === 'run') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the car left without you'); return; }
      if (!onFoot) { this.finish(false, 'You got in a car too early'); return; }
      const ex = this.exit;
      const nearCar = ex && Math.hypot(p.x - ex.x, p.z - ex.z) < 3.5;
      this.setHud(`GALLERY GETAWAY - ${Math.ceil(this.timeLeft)}s - ${ex?.name ?? ''}${this.panicked ? ' - DRIVER PANICKED' : ''}${this.driverAtCar ? ' - driver waiting' : ''}`);
      this.blip.x = ex?.x ?? CX; this.blip.z = ex?.z ?? CZ;
      this.game.frameBlips.push(this.blip);
      if (nearCar) { // now drive the painting away
        this.setHud(''); this.ring.setVisible(false); if (this.driver) this.driver.object.visible = false;
        if (this.car && !this.car.destroyed) try { this.game.player.enter(this.car); this.game.bus.emit('playerEnterVehicle', { vehicle: this.car }); } catch { /* on foot is fine */ }
        this.getaway.start(() => this.finish(true), () => this.finish(false, 'The getaway failed'));
        return;
      }
      return;
    }

    if (this.state === 'choosing') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'The driver left without you'); return; }
      this.setHud('PAINTING STOLEN - pick an exit with your driver');
      this.blip.x = CX + 4; this.blip.z = CZ + 8;
      this.game.frameBlips.push(this.blip);
      if (inter && onFoot && !this.talking && Math.hypot(p.x - (CX + 4), p.z - (CZ + 8)) < 5) {
        inter.offer({ id: 'gallery-exit', x: CX + 4, y: 1, z: CZ + 8, r: 5, priority: 8,
          label: 'Choose the exit - wide, side or narrow?', act: () => { void this.askDriver(); } });
      }
      return;
    }

    // idle
    this.ring.set(START_X, 0.06, START_Z, 3);
    this.ring.setColor(this.hoursOpen() ? 0xffd23f : 0x888888);
    this.ring.setVisible(true);
    if (!this.hoursOpen()) {
      this.setHud('GALLERY GETAWAY 20:00-02:00 - painting pays 5000 dollars');
      if (inter && onFoot && Math.hypot(p.x - START_X, p.z - START_Z) < 6) {
        inter.offer({ id: 'gallery-closed', x: START_X, y: 1, z: START_Z, r: 6, priority: 3, label: 'Gallery getaways 20:00-02:00', act: () => this.game.hud.toast('GALLERY CLOSED', 'Getaways run 20:00-02:00') });
      }
      return;
    }
    if (this.cooldown > 0) { this.setHud(`GALLERY GETAWAY - alarm resetting (${Math.ceil(this.cooldown)}s)`); return; }
    this.blip.x = START_X; this.blip.z = START_Z;
    this.game.frameBlips.push(this.blip);
    this.setHud(`GALLERY GETAWAY - steal the painting: ${PAY.heist} dollars, calm driver bonus ${PAY.big} dollars`);
    if (inter && onFoot && Math.hypot(p.x - START_X, p.z - START_Z) < 6) {
      inter.offer({ id: 'gallery-steal', x: START_X, y: 1, z: START_Z, r: 6, priority: 8,
        label: `Steal the painting - ${PAY.heist} dollars`, act: () => this.steal() });
    }
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.set.visible = false;
    this.state = 'idle'; this.talking = false;
    this.clearCar();
    if (this.driver) { this.dyn.remove(this.driver.object); this.driver = null; }
    if (this.alarmPed) { this.dyn.remove(this.alarmPed.object); this.alarmPed = null; }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.signMat.dispose(); this.paintingMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).galleryGetawayHeist;
  }
}
