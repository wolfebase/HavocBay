import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -82, CZ = -246;           // road centre (road runs along z = multiples of 82 in x)
const BAY_X = -68;                     // 14 m east of the road centre, on the sidewalk strip
const WALL_X = -66.0;                  // east garage wall; reversing east closes on it
const STAGE = { x: -68, z: -205 };     // start / show-look point
const NEAR = 300;
const RUN_S = 180, HOLD_S = 1.0, CENTRE_TOL = 0.5, OPEN_H = 11, CLOSE_H = 19;
const BAYS = [-32, -16, 0, 16, 32].map((dz) => ({ x: BAY_X, z: CZ + dz }));
const BEEP_URL = '/assets/audio/kenney-interface-sounds/click_001.ogg';
const ECHO_URL = '/assets/audio/kenney-interface-sounds/click_002.ogg';
const OK_URL = '/assets/audio/kenney-interface-sounds/success_001.ogg';
const BAD_URL = '/assets/audio/kenney-interface-sounds/error_001.ogg';
const _m = new THREE.Matrix4();
const _pos = new THREE.Vector3();

export class BeeperGarage implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // wall, trim, markings and run props: run-only
  private disposed = false;
  private bayBatch!: InstBatch;
  private blip: Blip = { x: BAY_X, z: CZ, color: '#35e0ff', size: 10 };
  private run: { bay: number; left: number; hold: number; done: number[] } | null = null;
  private spawned: any = null;
  private beepT = 0;
  private scrapeCool = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private lastStates = '';

  constructor(private game: Game) {
    (game as any).beeperGarage = this;
    this.group.name = 'beeper-garage';
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'beeper-garage-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildWall();
    this.buildMarkings();
    // Stays: one sign with a lamp on the pavement (14 m east of the street x = -82).
    props.add(this.group, 'neon', { x: BAY_X, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'BEEP', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: BAY_X - 2, z: CZ + 12 }); // 12 m off the z=-246 road line, on the pavement
    props.add(this.runGroup, 'barrier', { x: -70.5, z: -232, rotY: Math.PI / 2, color: 0xffb02e });
    props.add(this.runGroup, 'barrier', { x: -70.5, z: -262, rotY: Math.PI / 2, color: 0xffb02e });
    props.add(this.runGroup, 'crates', { x: -71, z: -228, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.runGroup, 'cones', { x: -70, z: -222, rotY: Math.PI / 2, color: 0xff7722 });
    this.bayBatch = inst.batch('ring', BAYS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3.2, 3.2, 3.2) });
    this.refreshBays(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#a8e6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'beeper-garage', name: 'BEEPER GARAGE', glyph: 'B', bg: '#0e6f8f',
        rows: () => [{ t: 'Beeper Garage', s: this.run ? `Bay ${this.run.bay + 1}/5 - ${Math.ceil(this.run.left)}s left` : 'Park by ear, 11:00-19:00', c: '#a8e6ff' },
          { t: 'Start a session', s: `${PAY.job} per bay, ${PAY.gig} for all 5`, act: () => this.start() }],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private buildWall() {
    const parts: THREE.BufferGeometry[] = [];
    const wall = new THREE.BoxGeometry(0.5, 2.4, 88).toNonIndexed(); wall.translate(WALL_X + 0.25, 1.2, CZ); parts.push(wall);
    for (let i = 0; i < 6; i++) { const p = new THREE.BoxGeometry(0.9, 2.9, 0.9).toNonIndexed(); p.translate(WALL_X + 0.25, 1.45, CZ - 36 + i * 14.4); parts.push(p); }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return; this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x9aa1a8, roughness: 0.85 }));
    mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.runGroup.add(mesh);
    const trim = new THREE.BoxGeometry(0.12, 0.18, 88); trim.translate(WALL_X - 0.06, 1.9, CZ);
    this.myGeos.push(trim);
    const glow = new THREE.Mesh(trim, mats.basic({ color: 0x35e0ff }));
    glow.matrixAutoUpdate = false; glow.updateMatrix(); this.runGroup.add(glow);
    // No collider: scrape detection is distance-based, so the wall never blocks the bay entry.
  }

  private buildMarkings() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, d: number, x: number, z: number) => { const g = new THREE.BoxGeometry(w, 0.06, d).toNonIndexed(); g.translate(x, 0.04, z); parts.push(g); };
    for (const b of BAYS) {
      add(0.14, 6.4, -69.9, b.z); add(0.14, 6.4, -66.3, b.z);
      add(3.6, 0.14, BAY_X, b.z - 3.2); add(3.6, 0.14, BAY_X, b.z + 3.2);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return; this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.basic({ color: 0xf2e9c8, transparent: true, opacity: 0.6 }));
    mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.runGroup.add(mesh);
  }

  private refreshBays(force = false) {
    // Wall, trim, markings and bay rings are run-only; the sign and lamp stay.
    this.runGroup.visible = !!this.run;
    this.bayBatch.visible = !!this.run;
    const key = this.run ? `${this.run.bay}:${this.run.done.join(',')}` : 'idle';
    if (!force && key === this.lastStates) return; this.lastStates = key;
    for (let i = 0; i < BAYS.length; i++) {
      _m.makeTranslation(BAYS[i].x, 0.07, BAYS[i].z);
      this.bayBatch.setMatrixAt(i, _m);
      const done = this.run?.done.includes(i);
      const active = this.run?.bay === i;
      this.bayBatch.setColorAt(i, new THREE.Color(done ? 0x3cdc5a : active ? 0x35e0ff : 0x5a6a72));
    }
  }

  private sound(url: string, vol: number, rate = 1, delay = 0, at?: THREE.Vector3) {
    try { (this.game as any).audio?.play(url, { volume: vol, rate, delay, position: at ?? _pos.set(STAGE.x, 1, STAGE.z) }); } catch { /* optional */ }
  }

  private ensureCar() {
    if (this.game.player.vehicle && !this.game.player.vehicle.destroyed) return;
    if (this.spawned && !this.spawned.destroyed) return;
    this.spawned = null;
    try {
      const spawn = (this.game as any).spawnVehicle?.bind(this.game);
      if (typeof spawn === 'function') {
        this.spawned = spawn('sedan', new THREE.Vector3(STAGE.x, 0.9, STAGE.z), Math.PI / 2, 0x35e0ff);
        if (this.spawned) { try { this.game.player.enter(this.spawned); } catch { /* on foot is fine */ } }
      }
    } catch { /* no car: player can bring their own */ }
  }

  start() {
    if (this.disposed || this.run) return;
    this.ensureCar();
    this.run = { bay: 0, left: RUN_S, hold: 0, done: [] };
    this.beepT = 0; this.scrapeCool = 0;
    this.refreshBays(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'beeper-garage', text: 'Park 5 bays by beeper pitch alone' });
    this.game.hud.toast('BEEPER GARAGE', 'Reverse slowly. Rising pitch = wall near. Echo tells you centre.');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.6, 1.2);
  }

  stop() {
    if (!this.run) return;
    this.run = null; this.setHud(''); this.refreshBays(true);
    if (this.spawned && !this.spawned.destroyed && this.game.player.vehicle !== this.spawned) {
      try { this.game.removeVehicle(this.spawned); } catch { /* already gone */ }
      this.spawned = null;
    }
  }

  private finishAll() {
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'beeper garage gig' });
    this.game.hud.toast('GIG COMPLETE', `+${PAY.gig} dollars - five bays by ear`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'beeper-garage' });
    this.sound(OK_URL, 0.7, 1.2);
    this.stop();
  }

  private fail() {
    this.game.hud.toast('TIME UP', 'The beeper fades - try again');
    this.game.bus.emit('mission', { kind: 'fail', id: 'beeper-garage' });
    this.stop();
  }

  private completeBay() {
    const run = this.run!; const idx = run.bay;
    run.done.push(idx);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'beeper garage bay' });
    this.game.hud.toast(`BAY ${idx + 1} CENTRED`, `+${PAY.job} dollars - by ear`);
    this.sound(OK_URL, 0.6, 1.1);
    if (run.done.length >= BAYS.length) { this.finishAll(); return; }
    run.bay++; run.hold = 0; this.refreshBays(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepAudioAndPark(d: number) {
    const run = this.run; if (!run) return;
    const v = this.game.player.vehicle; if (!v || v.destroyed) { this.setHud(`BAY ${run.bay + 1}/5 - GET IN THE CAR  ${Math.ceil(run.left)}s`); return; }
    const bay = BAYS[run.bay];
    const latErr = Math.abs(v.position.z - bay.z);
    const wallDist = Math.max(0, WALL_X - v.position.x);
    const reversing = v.speed < -0.5;
    if (this.scrapeCool > 0) this.scrapeCool -= d;
    if (reversing && wallDist < 0.45 && this.scrapeCool <= 0) {
      this.scrapeCool = 3; run.left = Math.max(0, run.left - 10);
      this.game.hud.toast('SCRAPE!', '-10 seconds - back off from the wall');
      this.sound(BAD_URL, 0.6);
    }
    // beeper: only while reversing near the bay strip; pitch rises as the wall closes
    if (reversing && Math.abs(v.position.z - bay.z) < 26 && wallDist < 18) {
      this.beepT -= d;
      if (this.beepT <= 0) {
        const k = 1 - Math.min(1, wallDist / 18);
        const rate = 0.7 + k * 0.9;
        const interval = 0.12 + wallDist * 0.045;
        this.beepT = interval;
        this.sound(BEEP_URL, 0.5, rate, 0, _pos.set(v.position.x, 1, v.position.z));
        // echo: quieter, delay grows with lateral error - centred = immediate echo
        this.sound(ECHO_URL, 0.32, rate, 0.05 + latErr * 0.09, _pos.set(v.position.x, 1, v.position.z));
      }
    } else this.beepT = Math.min(this.beepT, 0.05);
    // parked: stopped, inside the bay depth, centred laterally under 0.5 m
    const inBay = Math.abs(v.position.x - BAY_X) < 1.4 && latErr < CENTRE_TOL && Math.abs(v.speed) < 0.4;
    if (inBay) { run.hold += d; if (run.hold >= HOLD_S) this.completeBay(); }
    else run.hold = 0;
    if (this.run === run) this.setHud(`BAY ${run.bay + 1}/5  ${Math.ceil(run.left)}s  ${reversing ? 'REVERSE - follow the pitch' : 'reverse into the bay'}`);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { if (this.group.visible) this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const inHours = hour >= OPEN_H && hour < CLOSE_H;
    if ((p.x - STAGE.x) ** 2 + (p.z - STAGE.z) ** 2 < 49 && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'beeper-garage-start', x: STAGE.x, y: 1, z: STAGE.z, r: 7, priority: 4, vehicleOk: true,
        label: this.run ? 'Stop beeper session' : inHours ? `Beeper Garage - ${PAY.job} per bay, ${PAY.gig} for 5` : 'Beeper Garage opens 11:00-19:00',
        act: () => { if (this.run) this.stop(); else if (inHours) this.start(); else this.game.hud.toast('CLOSED', 'Beeper Garage runs 11:00-19:00'); },
      });
    }
    if (!this.run) { if (this.lastHud) this.setHud(''); return; }
    const run = this.run;
    run.left -= d;
    if (run.left <= 0) { this.fail(); return; }
    this.blip.x = BAYS[run.bay].x; this.blip.z = BAYS[run.bay].z;
    this.game.frameBlips.push(this.blip);
    this.stepAudioAndPark(d);
  }

  busy() { return !!this.run; }
  debug() { return { active: !!this.run, visible: this.group.visible, bay: this.run?.bay ?? -1, done: this.run?.done.length ?? 0, timeLeft: this.run ? Math.ceil(this.run.left) : 0, hasCar: !!this.game.player.vehicle }; }

  dispose() {
    this.disposed = true; this.stop();
    if (this.spawned && !this.spawned.destroyed && this.game.player.vehicle !== this.spawned) {
      try { this.game.removeVehicle(this.spawned); } catch { /* gone */ }
    }
    this.spawned = null;
    this.bayBatch?.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose(); this.myGeos.length = 0;
    delete (this.game as any).beeperGarage;
  }
}
