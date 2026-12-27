import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const ROAD_X = 164;            // road centre (multiple of 82), runs along z
const WIRE_Z = 410;            // trap wire across the road
const SIDE_X = 153;            // 11 m off the road centre: sidewalk / cop post
const POST_Z = 422;            // 12 m south of the z=410 road: post, lamp and crates clear both road lines
const COP_Z = POST_Z;
const CAR_X = 151, CAR_Z = 424; // cop car parked on the sidewalk, lanes stay free
const OPEN_H = 10, CLOSE_H = 20;
const COAST_MAX = 30;          // m/s: under this the wire lets you through
const BRIBE = 40;
const RUN_HEAT = 15;
const NEED = 3;
const NEAR = 300;
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _v = new THREE.Vector3();

type Choice = 'coast' | 'bribe' | 'run';

export class SpeedTrapBargain implements System {
  static anchor = { x: SIDE_X, z: POST_Z, r: 140 };
  private group = new THREE.Group(); // rest: SPEED TRAP sign + ring only
  private runGroup = new THREE.Group(); // run only: post, cop, car, speed board, cones
  private restRing!: InstHandle;
  private cop: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private fallback: THREE.Mesh | null = null;
  private fallbackGeo: THREE.BufferGeometry | null = null;
  private cones!: InstBatch;
  private wireRing!: InstHandle;
  private boardCv: HTMLCanvasElement | null = null;
  private boardTex: THREE.CanvasTexture | null = null;
  private boardMat: THREE.Material | null = null;
  private boardKey = '';
  private boardAcc = 0;
  private lastSpeed = -1;
  private blip: Blip = { x: SIDE_X, z: POST_Z, color: '#ffcf3f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private armed = false;
  private caught = false;
  private talking = false;
  private cleared = 0;
  private paid = 0;
  private prevZ = WIRE_Z + 20;
  private acc = 0;
  private patience = 0;
  private lastChoice: Choice | '' = '';

  constructor(private game: Game) {
    (game as any).speedTrapBargain = this;
    this.group.name = 'speed-trap-bargain';
    this.runGroup.name = 'speed-trap-bargain-run';
    this.runGroup.visible = false;
    this.runGroup.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private addHeat(h: number) { try { this.game.wanted?.addHeat(h); } catch { /* heat optional */ } }
  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: _v.set(ROAD_X, 1.5, WIRE_Z) }); } catch { /* no audio */ }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  busy(): boolean { return this.active; }

  private drawBoard(speed: number) {
    if (!this.boardCv || !this.boardTex) return;
    const key = `${speed}`;
    if (key === this.boardKey) return;
    this.boardKey = key;
    const c = this.boardCv.getContext('2d'); if (!c) return;
    c.fillStyle = '#f2ece0'; c.fillRect(0, 0, 256, 160);
    c.strokeStyle = '#24384e'; c.lineWidth = 8; c.strokeRect(6, 6, 244, 148);
    c.fillStyle = '#24384e'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = '700 26px Rajdhani, Arial, sans-serif'; c.fillText('LAST CAR', 128, 34);
    c.font = '700 62px Rajdhani, Arial, sans-serif'; c.fillText(speed < 0 ? '--' : `${speed}`, 128, 92);
    c.font = '700 22px Rajdhani, Arial, sans-serif'; c.fillText('km/h  LIMIT 30 m/s', 128, 136);
    this.boardTex.needsUpdate = true;
  }

  private build() {
    // At rest: only the SPEED TRAP sign + 2.5 m ring on the pavement.
    props.add(this.group, 'sign', { x: SIDE_X, z: POST_Z, rotY: Math.PI / 2, text: 'SPEED TRAP', color: 0x24384e });
    this.restRing = inst.add('ring', { x: SIDE_X, y: 0.06, z: POST_Z, scale: 2.5, color: 0xffcf3f, owner: this.group });
    // Run only: sleepy police post, folding chair, thermos, faded-blue parasol, tripod speed board.
    props.add(this.runGroup, 'lamp', { x: SIDE_X - 4, z: POST_Z + 2, color: 0xffcf3f });
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, color: number) => { g.translate(x, y, z); parts.push(g.setAttribute('color', new THREE.BufferAttribute((() => { const c = new THREE.Color(color); const a = new Float32Array(g.getAttribute('position').count * 3); for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; } return a; })(), 3))); };
    // Folding chair (seat, back, four legs) facing the road.
    add(new THREE.BoxGeometry(0.5, 0.05, 0.45), SIDE_X, 0.45, POST_Z - 1.5, 0x9a7b58);
    add(new THREE.BoxGeometry(0.5, 0.55, 0.05), SIDE_X, 0.75, POST_Z - 1.72, 0x9a7b58);
    for (const dx of [-0.2, 0.2]) for (const dz of [-0.18, 0.18]) add(new THREE.BoxGeometry(0.04, 0.45, 0.04), SIDE_X + dx, 0.22, POST_Z - 1.5 + dz, 0x39434e);
    // Thermos on the ground beside the chair.
    add(new THREE.CylinderGeometry(0.09, 0.09, 0.32, 10), SIDE_X + 0.45, 0.16, POST_Z - 1.2, 0xd8dde2);
    add(new THREE.CylinderGeometry(0.05, 0.05, 0.06, 10), SIDE_X + 0.45, 0.35, POST_Z - 1.2, 0x24384e);
    // Parasol in faded blue, tilted against a breeze.
    const pole = new THREE.CylinderGeometry(0.035, 0.035, 2.4, 6); pole.rotateZ(0.18); pole.translate(SIDE_X - 1.2, 1.2, POST_Z - 1.6); parts.push(pole.setAttribute('color', new THREE.BufferAttribute((() => { const c = new THREE.Color(0x6a7f92); const a = new Float32Array(pole.getAttribute('position').count * 3); for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; } return a; })(), 3)));
    const canopy = new THREE.ConeGeometry(1.5, 0.45, 8); canopy.rotateZ(0.18); canopy.translate(SIDE_X - 1.2 + Math.sin(0.18) * 2.3, 2.38, POST_Z - 1.6); parts.push(canopy.setAttribute('color', new THREE.BufferAttribute((() => { const c = new THREE.Color(0x7d9bb5); const a = new Float32Array(canopy.getAttribute('position').count * 3); for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; } return a; })(), 3)));
    const merged = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); mesh.userData.noBatch = true;
      this.runGroup.add(mesh);
    }
    // Tripod speed board: three legs, a framed canvas face toward the road.
    parts.length = 0; // the post above is merged already
    for (let i = 0; i < 3; i++) {
      const leg = new THREE.CylinderGeometry(0.035, 0.035, 1.7, 6);
      leg.rotateX(0.35); leg.rotateY((i / 3) * Math.PI * 2); leg.translate(SIDE_X - 3.4, 0.8, POST_Z + 4);
      parts.push(leg);
    }
    const frame = new THREE.BoxGeometry(1.5, 1.0, 0.08); frame.translate(SIDE_X - 3.4, 1.55, POST_Z + 4);
    parts.push(frame);
    const legGeo = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (legGeo) {
      const mesh = new THREE.Mesh(legGeo, mats.std({ color: 0x39434e, roughness: 0.6, metalness: 0.3 }));
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); mesh.userData.noBatch = true;
      this.runGroup.add(mesh);
    }
    this.boardCv = document.createElement('canvas'); this.boardCv.width = 256; this.boardCv.height = 160;
    this.boardTex = new THREE.CanvasTexture(this.boardCv); this.boardTex.colorSpace = THREE.SRGBColorSpace;
    this.boardMat = mats.uniqueBasic({ map: this.boardTex, toneMapped: false });
    const face = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.87), this.boardMat);
    face.position.set(SIDE_X - 3.2, 1.55, POST_Z + 4); face.rotation.y = Math.PI / 2; // face east, toward the road
    face.castShadow = false; face.userData.noBatch = true; this.runGroup.add(face);
    this.drawBoard(-1);
    this.wireRing = inst.add('ring', { x: ROAD_X, y: 0.06, z: WIRE_Z, scale: 11, color: 0xffcf3f, owner: this.runGroup, visible: false }); // run only
    this.cones = inst.batch(prop('coneUnit'), 12, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff6a22 });
    for (let i = 0; i < 9; i++) this.cones.setMatrixAt(i, _m.makeTranslation(SIDE_X - 1.2, 0, POST_Z - 6 + i * 2.25));
    for (let i = 0; i < 3; i++) this.cones.setMatrixAt(9 + i, _m.makeTranslation(SIDE_X - 1, 0, POST_Z - 3 + i * 6));
    this.cones.visible = false; // run only
  }

  private makeCop() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.31));
    m.object.position.set(SIDE_X, 0, COP_Z);
    m.object.rotation.y = Math.PI / 2; // face the road
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.runGroup.add(m.object);
    this.cop = m;
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    this.car = null;
    try {
      const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CAR_X, 0.9, CAR_Z), Math.PI / 2, 0x2a4fd8);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
    if (!this.car) this.fallbackCar();
  }

  private fallbackCar() {
    if (this.fallback) return;
    const body = new THREE.BoxGeometry(1.9, 0.85, 4.4); body.translate(CAR_X, 0.7, CAR_Z);
    const cab = new THREE.BoxGeometry(1.7, 0.65, 2.2); cab.translate(CAR_X, 1.45, CAR_Z);
    const bar = new THREE.BoxGeometry(1.4, 0.22, 0.5); bar.translate(CAR_X, 1.9, CAR_Z);
    const parts: THREE.BufferGeometry[] = [body.toNonIndexed(), cab.toNonIndexed(), bar.toNonIndexed()];
    for (const dz of [-1.45, 1.45]) for (const dx of [-0.95, 0.95]) {
      const wh = new THREE.CylinderGeometry(0.38, 0.38, 0.3, 12); wh.rotateZ(Math.PI / 2); wh.translate(CAR_X + dx, 0.38, CAR_Z + dz); parts.push(wh.toNonIndexed());
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.fallbackGeo = geo;
    this.fallback = new THREE.Mesh(geo, mats.std({ color: 0x2a4fd8, roughness: 0.4, metalness: 0.6 }));
    this.fallback.castShadow = false; this.fallback.userData.noBatch = true;
    this.runGroup.add(this.fallback);
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-speed-trap') ?? '{}');
      this.patience = Math.max(0, Math.min(9, Number(s.patience) || 0));
      if (s.last === 'coast' || s.last === 'bribe' || s.last === 'run') this.lastChoice = s.last;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-speed-trap', JSON.stringify({ patience: this.patience, last: this.lastChoice })); } catch { /* private mode */ }
  }
  private remember(c: Choice) { this.lastChoice = c; this.save(); }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.armed = true; this.caught = false;
    this.cleared = 0; this.paid = 0;
    this.prevZ = this.game.player.position.z;
    this.runGroup.visible = true;
    if (!this.cop) this.makeCop();
    this.ensureCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'speed-trap-bargain', text: 'Clear 3 traps: coast under 30 m/s, bribe, or run' });
    this.game.hud.toast('TRAP LIVE', this.lastChoice ? `Last pass: ${this.lastChoice}. Coast under 30 m/s - free` : 'Coast under 30 m/s through, or get caught and bargain');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }
  stop() {
    this.runGroup.visible = false;
    if (!this.active) { this.setHud(''); return; }
    this.active = false; this.armed = false; this.caught = false; this.talking = false;
    this.removeCar();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'speed-trap-bargain' });
  }
  cancel() { this.stop(); }

  private finish() {
    this.active = false; this.armed = false; this.caught = false;
    this.runGroup.visible = false;
    this.removeCar();
    this.setHud('');
    if (this.cleared >= NEED && this.paid < 20) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'speed trap bargain - cheap run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'speed-trap-bargain', text: `3 traps, ${this.paid} dollars paid - +${PAY.gig}` });
      this.game.hud.toast('GIG BANKED!', `3 traps cleared, only ${this.paid} dollars paid - +${PAY.gig} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'speed-trap-bargain', text: `3 traps, ${this.paid} dollars paid` });
      this.game.hud.toast('TRAPS CLEARED', `Paid ${this.paid} dollars - the cheap gig needs under 20. Coast next time.`);
    }
  }

  private resolve(c: Choice) {
    if (!this.active || !this.caught) return;
    this.caught = false;
    if (c === 'bribe') {
      if (this.game.player.cash < BRIBE) { this.game.hud.toast('SHORT ON CASH', `${BRIBE} dollars needed - the wire stays live`); this.armed = true; return; }
      this.game.bus.emit('cash', { amount: -BRIBE, reason: 'speed trap bribe' });
      this.paid += BRIBE; this.patience = Math.min(9, this.patience + 1);
      if (this.patience >= 2) this.addHeat(-10);
      this.game.hud.toast('POCKETED', `${BRIBE} dollars - patience ${this.patience}. He remembers`);
    } else if (c === 'run') {
      this.addHeat(RUN_HEAT);
      this.patience = Math.max(0, this.patience - 1);
      this.game.hud.toast('GONE!', `+${RUN_HEAT} heat - patience ${this.patience}. He remembers`);
      this.sound('/assets/audio/kenney-impact-sounds/thud_001.ogg');
    } else {
      this.game.hud.toast('COASTED', 'Under the wire - free');
    }
    this.remember(c);
    this.cleared++;
    if (this.cleared >= NEED) { this.finish(); return; }
    this.game.hud.toast(`TRAP ${this.cleared}/${NEED}`, `Paid ${this.paid} dollars - go again, same wire`);
    this.armed = false; // re-arms once the player is clear of the wire
  }

  private async talk() {
    if (this.talking || !this.caught || this.disposed) return;
    const dialogue = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
    if (!dialogue || typeof dialogue.play !== 'function') return; // offers below take over
    this.talking = true;
    try {
      const memory = this.lastChoice ? `Last time you ${this.lastChoice === 'bribe' ? 'paid up' : this.lastChoice === 'run' ? 'ran' : 'coasted through'}.` : 'First time at my wire.';
      const pick = await dialogue.play([
        { who: 'officer', text: `${memory} Patience ${this.patience}. Speeding again - so, driver?` },
        { who: 'player', text: 'My fault, officer. Quietly?', choice: [
          { label: `Bribe - ${BRIBE} dollars`, value: 'bribe' },
          { label: 'Outrun him - take the heat', value: 'run' },
          { label: 'Not now', value: 'leave' },
        ] },
      ]);
      if (this.disposed || !this.caught) return;
      if (pick === 'bribe') this.resolve('bribe');
      else if (pick === 'run') this.resolve('run');
      else { this.caught = false; this.armed = false; this.game.hud.toast('NOT NOW', 'The wire stays live - come back under 30 m/s'); }
    } catch { /* dialogue torn down */ }
    finally { this.talking = false; }
  }

  private tick1Hz() {
    const p = this.game.player.position;
    if (!this.active || this.game.dead) { this.prevZ = p.z; return; }
    const dz = Math.abs(p.z - WIRE_Z);
    if (this.armed && this.game.player.vehicle && !this.game.player.vehicle.destroyed) {
      const v = this.game.player.vehicle;
      const crossed = (this.prevZ < WIRE_Z && p.z >= WIRE_Z) || (this.prevZ > WIRE_Z && p.z <= WIRE_Z);
      if (crossed && Math.abs(p.x - ROAD_X) < 11) {
        this.armed = false;
        if (Math.abs(v.speed) <= COAST_MAX) {
          this.caught = false;
          this.remember('coast');
          this.cleared++;
          this.game.hud.toast(`TRAP ${this.cleared}/${NEED} COASTED`, `Under 30 m/s - free. Paid ${this.paid} dollars`);
          this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg');
          if (this.cleared >= NEED) this.finish();
        } else {
          this.caught = true;
          this.game.hud.toast('PULLED OVER', `Radar: ${Math.round(Math.abs(v.speed))} m/s - stop and bargain, or run`);
          this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
        }
      }
    } else if (!this.armed && !this.caught && dz > 16 && this.cleared < NEED) {
      this.armed = true; // back at the wire for the next trap
    }
    // caught but drove off without talking: counts as running it
    if (this.caught && !this.talking && dz > 30 && Math.abs(p.x - ROAD_X) < 11) {
      this.game.hud.toast('LEFT IN A HURRY', 'He writes it up as a flee - +15 heat');
      this.resolve('run');
    }
    this.prevZ = p.z;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - ROAD_X, dzc = cam.z - WIRE_Z;
    this.group.visible = dxc * dxc + dzc * dzc < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    // Run-only dressing: post, cop, car, speed board, wire ring + cones.
    this.runGroup.visible = this.active;
    this.wireRing.setVisible(this.active);
    this.cones.visible = this.active;
    if (this.active) {
      // Speed board: redrawn at most once per second, from the last car seen.
      this.boardAcc += d;
      if (this.boardAcc >= 1) {
        this.boardAcc = 0;
        const v = this.game.player.vehicle;
        const spd = v && !v.destroyed ? Math.round(Math.abs(v.speed) * 3.6) : this.lastSpeed;
        if (spd !== this.lastSpeed) { this.lastSpeed = spd; this.drawBoard(spd); }
      }
    }
    const nearCop = (p.x - SIDE_X) ** 2 + (p.z - COP_Z) ** 2 < 196;
    if (this.active && dzc * dzc + dxc * dxc < 120 * 120 && this.cop) this.cop.update(d);
    if (this.active) {
      this.acc += d;
      if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }
      if (this.caught) this.talk();
      const v = this.game.player.vehicle;
      this.setHud(this.caught ? `PULLED OVER - trap ${this.cleared + 1}/${NEED} - bribe ${BRIBE} or run, +${RUN_HEAT} heat`
        : this.armed && v ? `TRAP ${this.cleared + 1}/${NEED} - ${Math.round(Math.abs(v.speed))} m/s - under 30 is free, paid ${this.paid}`
        : `TRAP ${this.cleared + 1}/${NEED} - turn back to the wire, paid ${this.paid}`);
    } else {
      this.setHud(nearCop && this.inHours() ? `SPEED TRAP - 3 traps, cheap run pays ${PAY.gig} dollars` : '');
      this.prevZ = p.z;
    }
    if ((p.x - ROAD_X) ** 2 + (p.z - WIRE_Z) ** 2 < 900) this.game.frameBlips.push(this.blip);
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    if (!this.active) {
      if (this.inHours() && nearCop && !this.game.dead) {
        interact.offer({ id: 'speed-trap-start', x: SIDE_X, y: 1, z: COP_Z, r: 14, priority: 5, vehicleOk: true,
          label: `Run the speed trap - 3 traps, cheap run pays ${PAY.gig} dollars`, act: () => this.start() });
      }
    } else if (this.caught && nearCop && !this.talking) {
      interact.offer({ id: 'speed-trap-bribe', x: SIDE_X, y: 1, z: COP_Z, r: 10, priority: 8, vehicleOk: true,
        label: `Bribe the cop - ${BRIBE} dollars`, act: () => this.resolve('bribe') });
      interact.offer({ id: 'speed-trap-run', x: SIDE_X, y: 1, z: COP_Z, r: 10, priority: 8, vehicleOk: true,
        label: `Outrun him - +${RUN_HEAT} heat`, act: () => this.resolve('run') });
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, armed: this.armed, caught: this.caught,
      cleared: this.cleared, paid: this.paid, patience: this.patience, lastChoice: this.lastChoice || null,
      hours: this.inHours(), car: !!this.car, cop: !!this.cop,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.cones?.dispose();
    this.wireRing?.remove();
    this.restRing?.remove();
    this.boardTex?.dispose(); this.boardMat?.dispose();
    this.fallbackGeo?.dispose();
    this.hud?.remove();
    delete (this.game as any).speedTrapBargain;
  }
}
