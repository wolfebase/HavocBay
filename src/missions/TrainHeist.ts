/**
 * S190 - The Freight Train Heist: plan at the signal box (-257.9, -432), pick a
 * tool, board the moving caboose, cut 3 sealed wagon doors while the train
 * runs east, grab up to 6 cargo crates against the clock, then jump to the
 * getaway car at (246, -410). Train geometry comes from FreightRailway.debug()
 * (loco x + dir) with its own wagon/caboose offsets (9.05 / 8.3 / 7.8).
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const TRACK_Z = -428;
const BOX = { x: -257.9, z: -428 };
const CAR_POS = new THREE.Vector3(246, 0.9, -410);
const HAUL_TIME = 90;
const CRATE_VALUES = 6;

type Phase = 'idle' | 'board' | 'breach' | 'haul' | 'getaway';
interface Tool { id: string; name: string; cost: number; cut: number; delay: number; desc: string; }
const TOOLS: Tool[] = [
  { id: 'cutters', name: 'BOLT CUTTERS', cost: 100, cut: 2.5, delay: 4, desc: 'Fast seals. Alarm trips in 4 s.' },
  { id: 'lockpick', name: 'LOCKPICK SET', cost: 150, cut: 4, delay: 12, desc: 'Steady. Alarm takes 12 s.' },
  { id: 'disguise', name: 'DISGUISE', cost: 200, cut: 5, delay: 20, desc: 'Slowest cuts, conductor fooled for 20 s.' },
];

export class TrainHeist implements System {
  private group = new THREE.Group();
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private panelTitle = document.createElement('div');
  private panelBody = document.createElement('div');
  private objective = document.createElement('div');
  private doors!: THREE.InstancedMesh;
  private crates!: THREE.InstancedMesh;
  private ring!: THREE.Mesh;
  private conductor!: CharacterModel;
  private conductorOff = 6;
  private conductorDir = 1;
  private phase: Phase = 'idle';
  private tool: Tool = TOOLS[0];
  private aboard = false;
  private prevTrainX = 0;
  private doorIdx = 0;
  private cut = 0;
  private doorsCut = [false, false, false];
  private alarmIn = -1;
  private alarmed = false;
  private catchT = 0;
  private haul = 0;
  private timer = 0;
  private crateTaken: boolean[] = [];
  private crateValues: number[] = [];
  private cooldownUntil = 0;
  private getaway: Vehicle | null = null;
  private clock = 0;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).trainHeist = this;
    const ui = document.getElementById('ui') ?? document.body;
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:450px;background:rgba(12,16,10,.96);border:1px solid #c9a227;border-radius:10px;padding:16px 18px;color:#ffe9c4;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(201,162,39,.35)';
    this.panelTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:8px;color:#ffd76a';
    this.panelTitle.textContent = 'FREIGHT HEIST - PICK A TOOL';
    this.panelBody.style.cssText = 'font-size:16px;line-height:1.5;text-align:center';
    const close = document.createElement('button');
    close.textContent = 'BACK OUT';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#5a1016;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => { this.panel.style.display = 'none'; });
    this.panel.append(this.panelTitle, this.panelBody, close);
    this.objective.style.cssText = 'position:fixed;left:50%;top:110px;transform:translateX(-50%);font-family:"Bebas Neue",sans-serif;font-size:22px;letter-spacing:3px;color:#ffd76a;text-shadow:0 0 12px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    ui.append(this.hint, this.panel, this.objective);
    this.build();
    this.buildConductor();
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const t = this.trainInfo();
    return {
      active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase, haul: this.haul,
      tool: this.tool.id, doorsCut: this.doorsCut.filter(Boolean).length, aboard: this.aboard,
      cut: +this.cut.toFixed(2), timer: Math.max(0, Math.round(this.timer)), alarmed: this.alarmed,
      cratesLeft: this.crateTaken.filter((x) => !x).length, trainX: t ? +t.x.toFixed(1) : 0,
      dir: t ? t.dir : 0, cooldown: Math.max(0, Math.round((this.cooldownUntil - Date.now()) / 1000)),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private onCooldown() { return Date.now() < this.cooldownUntil; }
  private trainInfo(): { x: number; dir: number } | null {
    try {
      const d = (this.game as any).freight?.debug?.() as { x?: number; dir?: number } | undefined;
      if (d && typeof d.x === 'number' && typeof d.dir === 'number') return { x: d.x, dir: d.dir };
    } catch { /* freight not ready yet */ }
    return null;
  }
  private wagonX(i: number, t: { x: number; dir: number }) { return t.x - t.dir * (9.05 + i * 8.3); }
  private cabooseX(t: { x: number; dir: number }) { return t.x - t.dir * 33.45; }

  private build() {
    // Signal box beside the -246 station (south side of the track).
    const k = new DressKit(256);
    k.box(BOX.x, 0, BOX.z - 4, 4.5, 3, 3.5, 0x6a5a3a);
    k.box(BOX.x, 3, BOX.z - 4, 5.2, 0.25, 4.2, 0x8a2a20, 0, 0.9);
    k.box(BOX.x, 1.6, BOX.z - 2.6, 3, 1.1, 0.1, 0xffd9a0, 0, 1.3);
    k.prism(BOX.x + 2.2, 0, BOX.z - 1.6, 0.12, 2.2, 0x2c333a, 6);
    k.box(BOX.x + 2.2, 2.2, BOX.z - 1.6, 0.5, 0.5, 0.5, 0xff2233, 0, 1.6);
    k.box(BOX.x, 0, BOX.z - 2, 1.2, 0.15, 0.8, 0x9aa4ad);
    k.flush(this.group, 'trainheist-box', sharedDressMaterial(), 420, true);
    // Sealed-door markers, one per wagon (follow the train).
    this.doors = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1.3, 1.9, 0.12),
      new THREE.MeshStandardMaterial({ color: 0xff3344, emissive: 0xff2233, emissiveIntensity: 2.2, roughness: 0.4 }),
      3,
    );
    this.doors.name = 'trainheist-doors';
    this.group.add(this.doors);
    // Cargo crates (2 per wagon).
    const crateMat = new THREE.MeshStandardMaterial({ color: 0xd9a419, emissive: 0x665500, emissiveIntensity: 0.4, roughness: 0.6, metalness: 0.3 });
    this.crates = new THREE.InstancedMesh(new THREE.BoxGeometry(1.15, 1.15, 1.15), crateMat, CRATE_VALUES);
    this.crates.name = 'trainheist-crates';
    const cols = [0xd9a419, 0x2e8b8b, 0xb03a2e, 0x4a8a4a, 0x7a4a9e, 0x2e6da8];
    for (let i = 0; i < CRATE_VALUES; i++) this.crates.setColorAt(i, new THREE.Color(cols[i]));
    if (this.crates.instanceColor) this.crates.instanceColor.needsUpdate = true;
    this.group.add(this.crates);
    // Getaway ring.
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(3.2, 3.8, 32),
      new THREE.MeshBasicMaterial({ color: 0xffd76a, transparent: true, opacity: 0.85, side: THREE.DoubleSide }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.set(CAR_POS.x, 0.25, CAR_POS.z);
    this.ring.name = 'trainheist-ring';
    this.ring.visible = false;
    this.group.add(this.ring);
    this.hideProps();
  }

  private hideProps() {
    for (let i = 0; i < 3; i++) { this._s.set(0, 0, 0); this._m.compose(this._p.set(0, -10, 0), this._q, this._s); this.doors.setMatrixAt(i, this._m); }
    this.doors.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < CRATE_VALUES; i++) { this._s.set(0, 0, 0); this._m.compose(this._p.set(0, -10, 0), this._q, this._s); this.crates.setMatrixAt(i, this._m); }
    this.crates.instanceMatrix.needsUpdate = true;
    if (this.conductor) this.conductor.object.visible = false;
  }

  private buildConductor() {
    const look = randomLook('police', false, () => 0.57);
    this.conductor = new CharacterModel(MODELS.man);
    this.conductor.applyLook(look);
    this.conductor.object.visible = false;
    this.conductor.whenReady.then(() => this.conductor.play('walk', 0)).catch(() => {});
    this.group.add(this.conductor.object);
  }

  private openToolMenu() {
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode('The Bayline freight is due through. Pick a tool - cash now, alarm later.'));
    for (const t of TOOLS) {
      const b = document.createElement('button');
      b.textContent = `${t.name} - ${t.cost} dollars - cut ${t.cut} s - alarm in ${t.delay} s`;
      b.title = t.desc;
      b.style.cssText = 'display:block;margin:8px auto 0;padding:8px 16px;background:#1f3a1f;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
      b.addEventListener('click', () => {
        if (this.game.player.cash < t.cost) { this.game.bus.emit('toast', { big: 'TOO POOR', small: `You need ${t.cost} dollars for the ${t.name.toLowerCase()}.` }); return; }
        this.game.bus.emit('cash', { amount: -t.cost, reason: `heist tool: ${t.id}` });
        this.tool = t; this.panel.style.display = 'none';
        this.phase = 'board'; this.alarmIn = -1; this.alarmed = false; this.cut = 0;
        this.doorsCut = [false, false, false]; this.doorIdx = 0; this.aboard = false; this.catchT = 0;
        this.game.bus.emit('mission', { kind: 'start', id: 'train-heist', text: t.name });
        this.game.bus.emit('toast', { big: 'HEIST ON', small: `${t.name} ready. Board the caboose when the train passes.` });
      });
    }
    this.panel.style.display = 'block';
  }

  private tripAlarm() {
    this.alarmed = true; this.alarmIn = -1;
    this.game.bus.emit('crime', { kind: 'train-heist', heat: 200, position: this.game.player.position.clone() });
    this.game.bus.emit('toast', { big: 'ALARM!', small: 'The conductor knows. Cut faster, grab more.' });
    this.game.shake += 0.1;
  }

  private startHaul() {
    this.phase = 'haul'; this.timer = HAUL_TIME; this.haul = 0;
    this.crateTaken = new Array(CRATE_VALUES).fill(false);
    this.crateValues = [];
    for (let i = 0; i < CRATE_VALUES; i++) this.crateValues.push(300 + Math.floor(Math.random() * 601));
    this.game.bus.emit('mission', { kind: 'objective', id: 'train-heist', text: 'Grab the cargo crates' });
    this.game.bus.emit('toast', { big: 'SEALS CUT', small: 'Six crates, 90 seconds. The conductor is patrolling.' });
  }

  private startGetaway() {
    this.phase = 'getaway'; this.hideProps();
    if (!this.getaway || !this.game.vehicles.includes(this.getaway)) {
      this.getaway = this.game.spawnVehicle('sports', CAR_POS.clone(), 0, 0xc2262c);
      this.getaway.input.handbrake = true;
    }
    this.ring.visible = true;
    this.game.bus.emit('mission', { kind: 'objective', id: 'train-heist', text: 'Get to the getaway car, marked on your map' });
    this.game.bus.emit('toast', { big: 'GETAWAY', small: `Haul ${this.haul} dollars. Reach the getaway car by car for full pay, on foot for half.` });
    this.game.frameBlips.push({ x: CAR_POS.x, z: CAR_POS.z, color: '#ff5a4a' });
  }

  private end(success: boolean, full: boolean) {
    const amount = success ? Math.round(this.haul * (full ? 1 : 0.5)) : 0;
    if (amount > 0) this.game.bus.emit('cash', { amount, reason: 'train heist haul' });
    this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'train-heist', text: success ? `+${amount}` : 'haul lost' });
    this.game.bus.emit('toast', { big: success ? (full ? 'HAUL BANKED' : 'ESCAPED ON FOOT') : 'HEIST FAILED', small: success ? `+${amount} dollars. Next heist in 10 minutes.` : 'The haul is gone. Try again when you are ready.' });
    if (this.getaway && this.game.vehicles.includes(this.getaway)) this.game.removeVehicle(this.getaway);
    this.getaway = null; this.phase = 'idle'; this.aboard = false; this.haul = 0; this.cut = 0; this.alarmed = false; this.alarmIn = -1;
    this.ring.visible = false; this.hideProps();
    if (success) this.cooldownUntil = Date.now() + 600000;
    this.hint.style.opacity = '0'; this.objective.style.opacity = '0';
  }

  private failCaught() {
    this.game.bus.emit('crime', { kind: 'train-heist-caught', heat: 100, position: this.game.player.position.clone() });
    if (this.game.player.vehicle) this.game.player.exit();
    const spot = (this.game as any).civic?.respawnPoint?.('busted') as THREE.Vector3 | undefined;
    this.game.player.teleport(spot ?? new THREE.Vector3(101, 0.18, -141.2));
    this.end(false, false);
  }

  private placeProps(t: { x: number; dir: number }) {
    this._e.set(0, 0, 0); this._q.setFromEuler(this._e);
    for (let i = 0; i < 3; i++) {
      const done = this.doorsCut[i] || this.phase === 'haul' || this.phase === 'getaway';
      this._s.set(done ? 0 : 1, done ? 0 : 1, done ? 0 : 1);
      this._m.compose(this._p.set(this.wagonX(i, t), done ? -10 : 1.9, TRACK_Z + 1.35), this._q, this._s);
      this.doors.setMatrixAt(i, this._m);
    }
    this.doors.instanceMatrix.needsUpdate = true;
    if (this.phase === 'haul') {
      for (let i = 0; i < CRATE_VALUES; i++) {
        const w = Math.floor(i / 2);
        const hidden = this.crateTaken[i];
        this._s.set(hidden ? 0 : 1, hidden ? 0 : 1, hidden ? 0 : 1);
        this._m.compose(this._p.set(this.wagonX(w, t) + (i % 2 === 0 ? -2.2 : 2.2) * t.dir, hidden ? -10 : 1.5, TRACK_Z), this._q, this._s);
        this.crates.setMatrixAt(i, this._m);
      }
      this.crates.instanceMatrix.needsUpdate = true;
    }
    if (this.phase === 'breach' || this.phase === 'haul') {
      this.conductorOff += this.conductorDir * 4.2 * 0.016;
      if (this.conductorOff > 30) { this.conductorOff = 30; this.conductorDir = -1; }
      if (this.conductorOff < 6) { this.conductorOff = 6; this.conductorDir = 1; }
      this.conductor.object.visible = true;
      this.conductor.object.position.set(t.x - t.dir * this.conductorOff, 1.0, TRACK_Z);
      this.conductor.object.rotation.y = t.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      this.conductor.update(0.016);
    } else this.conductor.object.visible = false;
  }

  update(dt: number) {
    this.clock += dt;
    const p = this.game.player.position;
    const t = this.trainInfo();
    if (Math.hypot(p.x - BOX.x, p.z - BOX.z) < 150) this.game.frameBlips.push({ x: BOX.x, z: BOX.z, color: '#ffd76a' });
    if (this.phase === 'idle') {
      if (t && this.phase === 'idle') { /* idle kit stays drawn */ }
      const nearBox = Math.hypot(p.x - BOX.x, p.z - BOX.z) < 4.5 && !this.game.player.vehicle;
      this.hint.textContent = nearBox ? (this.onCooldown() ? `HEIST ON COOL-DOWN - ${Math.ceil((this.cooldownUntil - Date.now()) / 1000)} s` : 'E - Plan the freight heist') : '';
      this.hint.style.opacity = this.hint.textContent ? '1' : '0';
      this.objective.style.opacity = '0';
      if (nearBox && this.game.input.pressed('KeyE') && !this.onCooldown()) this.openToolMenu();
      return;
    }
    if (!t) { this.hint.style.opacity = '0'; return; }
    if (this.phase !== 'getaway') this.placeProps(t);
    let obj = '';
    if (this.phase === 'board') obj = `BOARD THE CABOOSE - ${Math.round(Math.abs(p.x - this.cabooseX(t)))} m away`;
    else if (this.phase === 'breach') obj = `BREACH DOOR ${this.doorIdx + 1}/3 - HOLD E ${Math.ceil(Math.max(0, this.tool.cut - this.cut))} s${this.alarmIn >= 0 ? ` - alarm in ${Math.ceil(this.alarmIn)} s` : ' - ALARM!'}`;
    else if (this.phase === 'haul') obj = `HAUL ${this.haul} dollars - ${this.crateTaken.filter((x) => !x).length} crates - ${Math.ceil(this.timer)} s`;
    else if (this.phase === 'getaway') obj = `GETAWAY - haul ${this.haul} dollars - reach the getaway car`;
    this.objective.textContent = obj;
    this.objective.style.opacity = obj ? '1' : '0';

    if (this.phase === 'getaway') {
      this.ring.scale.setScalar(1 + Math.sin(this.clock * 5) * 0.08);
      if (this.getaway && !this.game.vehicles.includes(this.getaway)) { this.end(false, false); return; }
      const d = Math.hypot(p.x - CAR_POS.x, p.z - CAR_POS.z);
      this.hint.textContent = d < 16 ? (this.game.player.vehicle ? 'You are at the car - bank it!' : 'On foot: half pay. Jump in the car for full!') : 'Reach the getaway car';
      this.hint.style.opacity = '1';
      if (d < 14) this.end(true, !!this.game.player.vehicle);
      return;
    }

    const onFoot = !this.game.player.vehicle;
    if (!onFoot) { this.aboard = false; this.cut = 0; }
    // Boarding / riding.
    if (!this.aboard) {
      const nearCab = onFoot && Math.abs(p.x - this.cabooseX(t)) < 5 && Math.abs(p.z - TRACK_Z) < 5;
      this.hint.textContent = nearCab ? 'E - Climb into the caboose' : 'Wait for the caboose to pass, then press E beside it';
      this.hint.style.opacity = '1';
      if (nearCab && this.game.input.pressed('KeyE')) {
        this.aboard = true; this.prevTrainX = t.x;
        this.game.player.teleport(new THREE.Vector3(this.cabooseX(t), 1.0, TRACK_Z));
        this.game.bus.emit('toast', { big: 'ABOARD', small: this.phase === 'board' ? 'Cut the wagon seals - hold E at each door.' : 'Back on the train.' });
        if (this.phase === 'board') this.phase = 'breach';
      }
      return;
    }
    // Carry the player with the train; walking off the span steps off.
    const delta = t.x - this.prevTrainX;
    this.prevTrainX = t.x;
    const rear = this.cabooseX(t) - t.dir * 3.5;
    const front = t.x + t.dir * 4.5;
    this.game.player.teleport(new THREE.Vector3(p.x + delta, 1.0, TRACK_Z));
    if ((t.dir > 0 && (p.x < rear - 1 || p.x > front + 1)) || (t.dir < 0 && (p.x > rear + 1 || p.x < front - 1))) {
      this.aboard = false; this.cut = 0;
      this.game.player.teleport(new THREE.Vector3(this.cabooseX(t) - t.dir * 5, 0.2, TRACK_Z + 6));
      this.game.bus.emit('toast', { big: 'STEPPED OFF', small: 'The seal cut resets. Re-board the caboose.' });
      return;
    }
    // Alarm countdown.
    if (this.phase === 'breach' && this.alarmIn < 0 && !this.alarmed) this.alarmIn = this.tool.delay;
    if (this.phase === 'breach' && this.alarmIn >= 0) { this.alarmIn -= dt; if (this.alarmIn < 0) this.tripAlarm(); }
    // Conductor catch.
    if (this.phase === 'breach' || this.phase === 'haul') {
      const nearCond = Math.hypot(p.x - this.conductor.object.position.x, p.z - TRACK_Z) < 2.2;
      if (nearCond) { this.catchT += dt; if (this.catchT >= (this.tool.id === 'disguise' ? 2.0 : 1.2)) { this.failCaught(); return; } }
      else this.catchT = Math.max(0, this.catchT - dt * 2);
    }
    if (this.phase === 'breach') {
      const nearDoor = Math.abs(p.x - this.wagonX(this.doorIdx, t)) < 2.8;
      this.hint.textContent = nearDoor ? (this.cut > 0 ? `HOLD E - CUTTING ${Math.round((this.cut / this.tool.cut) * 100)}%` : `HOLD E - Cut seal ${this.doorIdx + 1} of 3 (${this.tool.cut} s)`) : 'Walk along the train to the glowing door';
      this.hint.style.opacity = '1';
      if (nearDoor && this.game.input.down('KeyE')) {
        this.cut += dt;
        if (this.cut >= this.tool.cut) {
          this.doorsCut[this.doorIdx] = true; this.doorIdx++; this.cut = 0;
          if (this.doorIdx >= 3) { this.startHaul(); return; }
          this.game.bus.emit('toast', { big: `SEAL ${this.doorIdx}/3 CUT`, small: 'Next wagon door ahead.' });
        }
      } else this.cut = Math.max(0, this.cut - dt * 1.5);
      return;
    }
    if (this.phase === 'haul') {
      this.timer -= dt;
      let nearCrate = -1;
      for (let i = 0; i < CRATE_VALUES; i++) {
        if (this.crateTaken[i]) continue;
        const cx = this.wagonX(Math.floor(i / 2), t) + (i % 2 === 0 ? -2.2 : 2.2) * t.dir;
        if (Math.abs(p.x - cx) < 2.0) nearCrate = i;
      }
      this.hint.textContent = nearCrate >= 0 ? `E - Grab crate (${this.crateValues[nearCrate]} dollars)` : `Grab crates - ${Math.ceil(this.timer)} s left`;
      this.hint.style.opacity = '1';
      if (nearCrate >= 0 && this.game.input.pressed('KeyE')) {
        this.crateTaken[nearCrate] = true; this.haul += this.crateValues[nearCrate];
        this.game.bus.emit('toast', { big: `CRATE +${this.crateValues[nearCrate]}`, small: `${this.crateTaken.filter((x) => !x).length} left` });
        if (this.crateTaken.every(Boolean)) { this.startGetaway(); return; }
      }
      if (this.timer <= 0) { if (this.haul > 0) this.startGetaway(); else this.end(false, false); return; }
      if (t.dir > 0 && t.x >= 240) { this.startGetaway(); return; }
      return;
    }
  }
}
