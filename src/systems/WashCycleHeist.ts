import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -142, CZ = -210; // moved +22 x, +20 z: walls >= 11 m off every road line
const NEAR = 300;
const HEIST_TIME = 240;
const CYCLE_TIME = 12;
const DOOR = { x: -142, z: -220 };
const WASHERS = [
  { x: -150, z: -213 }, { x: -146, z: -213 }, { x: -138, z: -213 }, { x: -134, z: -213 },
];
const PATROL: readonly (readonly [number, number])[] = [
  [-144, -218], [-140, -218], [-140, -200], [-144, -200],
];
const _m = new THREE.Matrix4();

interface Washer { x: number; z: number; ring: InstHandle; drum: THREE.Mesh; mat: THREE.MeshBasicMaterial; running: boolean; left: number; done: boolean; }
interface Attendant { model: CharacterModel; x: number; z: number; yaw: number; wp: number; pause: number; speed: number; }

export class WashCycleHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private washers: Washer[] = [];
  private attendants: Attendant[] = [];
  private bottles: InstBatch | null = null;
  private doorRing!: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private blip: Blip = { x: DOOR.x, z: DOOR.z, color: '#35e0ff', size: 9 };
  private timeLeft = HEIST_TIME;
  private cycles = 0;
  private pot = 0;
  private suspicion = 0;
  private acc = 0;
  private caughtCd = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private best = 0;

  constructor(private game: Game) {
    (game as any).washCycleHeist = this;
    this.group.name = 'wash-cycle-heist';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-wash-heist') ?? '{}').best) || 0; } catch { this.best = 0; }
    this.buildShell();
    this.buildWashers();
    this.buildAttendants();
    this.doorRing = inst.add('ring', { x: DOOR.x, y: 0.06, z: DOOR.z, scale: 2.2, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ecff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You did not make it out'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'wash', name: 'LAUNDRY', glyph: 'L', bg: '#1a6f8a',
      rows: () => [
        { t: 'Wash Cycle Heist', s: this.active ? `${this.cycles}/4 cycles - pot ${this.pot} - ${Math.ceil(this.timeLeft)}s` : 'Open 21:00-02:00, on foot', c: '#35e0ff' },
        { t: 'Start the heist', s: `${PAY.job} per cycle, ${PAY.heist} for all 4`, act: () => { void this.startWithDialogue(); } },
      ],
    });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 21 || h < 2;
  }

  busy(): boolean { return this.active; }
  start() { this.beginHeist(); }
  stop() { if (this.active) this.end(false, 'Called off'); }

  private pushBox(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    parts.push(g.toNonIndexed());
  }

  private mergeMesh(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildShell() {
    const walls: THREE.BufferGeometry[] = [], trim: THREE.BufferGeometry[] = [];
    this.pushBox(walls, 22, 0.3, 30, CX, -0.15, CZ - 4);
    this.pushBox(walls, 1.2, 5.6, 30, CX - 10.5, 2.8, CZ - 4);
    this.pushBox(walls, 1.2, 5.6, 30, CX + 10.5, 2.8, CZ - 4);
    this.pushBox(walls, 22, 5.6, 1.2, CX, 2.8, CZ - 19);
    this.pushBox(walls, 22, 0.5, 30, CX, 5.85, CZ - 4);
    this.pushBox(walls, 22, 0.6, 0.8, CX, 5.2, CZ + 11);
    this.pushBox(walls, 4.2, 3.4, 1, DOOR.x, 1.7, CZ - 18.2);
    this.pushBox(trim, 22, 0.5, 1.4, CX, 3.4, CZ + 11);
    this.pushBox(trim, 1.6, 0.5, 30, CX - 10.5, 5.2, CZ - 4);
    this.pushBox(trim, 1.6, 0.5, 30, CX + 10.5, 5.2, CZ - 4);
    this.mergeMesh(walls, mats.std({ color: 0x6f7d8c, roughness: 0.85 }));
    this.mergeMesh(trim, mats.std({ color: 0x35e0ff, roughness: 0.4, emissive: 0x0a5566, emissiveIntensity: 0.8 }));
    props.add(this.group, 'neon', { x: CX, y: 4.3, z: CZ + 10.4, rotY: Math.PI, text: 'LAUNDRY', color: 0x35e0ff });
    props.add(this.group, 'sign', { x: CX - 8, z: CZ + 11.2, rotY: Math.PI, text: 'WASH\nDRY', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 12, z: -218 });
    props.add(this.group, 'lamp', { x: CX + 12, z: -198 });
    props.add(this.group, 'crates', { x: CX - 13, z: -218, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX + 13, z: -199, rotY: -0.25 });
    props.add(this.group, 'barrels', { x: CX + 12, z: -216, rotY: 0.2 });
    props.add(this.group, 'bench', { x: CX - 7, z: -220, rotY: 0.1 });
    props.add(this.group, 'trolley', { x: CX + 6, z: -218, rotY: -0.4 });
    props.add(this.group, 'floodlight', { x: CX - 11, z: -192, color: 0xbfefff });
    const dry: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      this.pushBox(dry, 0.12, 2.6, 0.12, CX - 8 + i * 3, 1.3, -198);
      this.pushBox(dry, 3.2, 0.1, 0.1, CX - 6.5 + i * 3, 2.4, -198);
    }
    this.mergeMesh(dry, mats.std({ color: 0xc8d2da, roughness: 0.5, metalness: 0.6 }));
    this.bottles = inst.batch('orb', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.16, 0.3, 0.16) });
    for (let i = 0; i < 12; i++) { _m.makeTranslation(CX - 8 + (i % 6) * 1.4, 1.0 + Math.floor(i / 6) * 0.5, -206.5); this.bottles.setMatrixAt(i, _m); }
    this.bottles.instanceMatrix.needsUpdate = true;
  }

  private buildWashers() {
    const body: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [];
    for (const w of WASHERS) {
      this.pushBox(body, 3.2, 1.7, 1.6, w.x, 0.85, w.z);
      this.pushBox(body, 3.4, 0.25, 1.8, w.x, 1.82, w.z);
      this.pushBox(dark, 3.2, 0.5, 0.15, w.x, 1.45, w.z + 0.82);
      this.pushBox(dark, 2.4, 0.18, 0.15, w.x, 0.35, w.z + 0.82);
      const ring = inst.add('ring', { x: w.x, y: 0.06, z: w.z + 1.6, scale: 1.7, color: 0x35e0ff, owner: this.group });
      const mat = mats.uniqueBasic({ color: 0x9be8ff, transparent: true, opacity: 0.85 });
      this.myMats.push(mat);
      const geo = new THREE.CircleGeometry(0.55, 18);
      this.myGeos.push(geo);
      const drum = new THREE.Mesh(geo, mat);
      drum.position.set(w.x, 0.95, w.z + 0.86);
      this.group.add(drum);
      this.washers.push({ x: w.x, z: w.z, ring, drum, mat, running: false, left: 0, done: false });
    }
    this.mergeMesh(body, mats.std({ color: 0xdde6ec, roughness: 0.45, metalness: 0.35 }));
    this.mergeMesh(dark, mats.std({ color: 0x27323d, roughness: 0.6, metalness: 0.4 }));
  }

  private buildAttendants() {
    for (let i = 0; i < 2; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('worker', i % 2 === 1, () => 0.3 + i * 0.17));
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      const wp = PATROL[i];
      this.group.add(model.object);
      this.attendants.push({ model, x: wp[0], z: wp[1], yaw: 0, wp: i, pause: 0, speed: 1.2 + i * 0.2 });
    }
  }

  private async startWithDialogue() {
    if (this.active || this.disposed || !this.open()) {
      if (!this.open() && !this.active) this.game.hud.toast('LAUNDRY CLOSED', 'Open 21:00 to 02:00');
      return;
    }
    const d = (this.game as any).dialogue;
    if (d && typeof d.play === 'function') {
      const pick = await d.play([
        { who: 'Attendant', text: 'Late-night wash, folks? The machines are hungry tonight.' },
        { who: 'player', text: 'Four loads, quiet as mice. What do I get for staying?', choice: [{ label: 'Stay for all four', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      ]);
      if (this.disposed || pick === 'no') return;
    }
    this.beginHeist();
  }

  private beginHeist() {
    if (this.active || this.disposed) return;
    this.active = true; this.timeLeft = HEIST_TIME; this.cycles = 0; this.pot = 0; this.suspicion = 0; this.caughtCd = 0;
    for (const w of this.washers) { w.running = false; w.left = 0; w.done = false; w.ring.setColor(0x35e0ff); w.mat.color.setHex(0x9be8ff); }
    this.game.bus.emit('mission', { kind: 'start', id: 'wash-cycle-heist', text: 'Wash four loads - cash out before they call it in' });
    this.game.hud.toast('WASH CYCLE HEIST', 'Run the washers. Stay one more load, or cash out cold.');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(DOOR.x, 1, DOOR.z) });
  }

  private startCycle(i: number) {
    const w = this.washers[i];
    if (!this.active || !w || w.running || w.done || this.game.dead) return;
    w.running = true; w.left = CYCLE_TIME;
    w.ring.setColor(0xffc833); w.mat.color.setHex(0xffd23f);
    this.game.hud.toast('WASHER RUNNING', `Load ${this.cycles + 1} of 4 - hands free, 12 seconds`);
  }

  private finishCycle(w: Washer) {
    w.running = false; w.done = true; w.left = 0;
    this.cycles++; this.pot += PAY.job;
    w.ring.setColor(0x3cdc5a); w.mat.color.setHex(0x3cdc5a);
    this.game.wanted?.addHeat?.(10);
    this.suspicion = Math.min(100, this.suspicion + 12);
    this.game.hud.toast(`LOAD ${this.cycles}/4 BANKED`, `+${PAY.job} banked - pot ${this.pot} dollars, +10 heat`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(w.x, 1, w.z) });
    if (this.cycles >= 4) this.game.hud.toast('ALL FOUR LOADS', 'Cash out now for the heist payout');
  }

  private cashOut() {
    if (!this.active || this.cycles <= 0) return;
    const payout = this.cycles >= 4 ? PAY.heist : this.pot;
    const wasFull = this.cycles >= 4;
    this.end(true, wasFull ? 'Full house - four loads, one clean exit' : 'Walked away cold with the pot');
    this.game.bus.emit('cash', { amount: payout, reason: 'wash cycle heist' });
    this.game.hud.toast(wasFull ? 'HEIST BANKED' : 'CASHED OUT', `+${payout} dollars`);
    if (this.cycles > this.best) { this.best = this.cycles; try { localStorage.setItem('havocbay-wash-heist', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    for (const w of this.washers) { w.running = false; w.ring.setColor(0x35e0ff); }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'wash-cycle-heist' });
    if (!ok && why) this.game.hud.toast('HEIST OVER', why);
    this.setHud('');
  }

  private caught() {
    this.suspicion = 0; this.caughtCd = 6;
    this.game.wanted?.addHeat?.(25);
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('ATTENDANT CALLED IT IN', '+25 heat, 10 seconds lost');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(DOOR.x, 1, DOOR.z) });
  }

  private heatCheck() {
    if (!this.active || this.caughtCd > 0 || this.game.dead) return;
    const p = this.game.player.position;
    let anyRunning = false;
    for (const w of this.washers) if (w.running) anyRunning = true;
    let nearAttendant = false;
    for (const a of this.attendants) if ((p.x - a.x) ** 2 + (p.z - a.z) ** 2 < 81) nearAttendant = true;
    if (anyRunning && nearAttendant) this.suspicion = Math.min(100, this.suspicion + 28);
    else this.suspicion = Math.max(0, this.suspicion - 14);
    if (this.suspicion >= 100) this.caught();
  }

  private stepAttendant(a: Attendant, dt: number) {
    if (a.pause > 0) {
      a.pause -= dt;
      a.yaw += Math.sin(this.game.time * 0.8 + a.x) * dt * 0.7;
      a.model.locomote(0);
    } else {
      const t = PATROL[a.wp];
      const dx = t[0] - a.x, dz = t[1] - a.z, d = Math.hypot(dx, dz);
      if (d < 0.6) { a.wp = (a.wp + 1) % PATROL.length; a.pause = 1.8; }
      else {
        a.x += (dx / d) * a.speed * dt; a.z += (dz / d) * a.speed * dt;
        const want = Math.atan2(dx, dz);
        a.yaw += Math.atan2(Math.sin(want - a.yaw), Math.cos(want - a.yaw)) * Math.min(1, dt * 5);
        a.model.locomote(a.speed);
      }
    }
    a.model.object.position.set(a.x, 0, a.z);
    a.model.object.rotation.y = a.yaw;
    a.model.update(dt);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    for (const a of this.attendants) this.stepAttendant(a, d);
    this.caughtCd = Math.max(0, this.caughtCd - dt);
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.heatCheck(); }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'The night shift changed - heist over'); return; }
      for (const w of this.washers) {
        if (w.running) {
          w.left -= d;
          w.drum.rotation.z -= d * 6;
          if (w.left <= 0) this.finishCycle(w);
        }
      }
      this.setHud(`WASH ${this.cycles}/4 - POT ${this.pot} - ${Math.ceil(this.timeLeft)}s - SUSPICION ${Math.round(this.suspicion)}%`);
      if (interact?.offer && onFoot) {
        if (this.cycles > 0 && (p.x - DOOR.x) ** 2 + (p.z - DOOR.z) ** 2 < 36) {
          interact.offer({ id: 'wash-cashout', x: DOOR.x, y: 1, z: DOOR.z, r: 6, priority: 5, label: this.cycles >= 4 ? `Cash out - ${PAY.heist} dollars` : `Cash out - ${this.pot} dollars`, act: () => this.cashOut() });
        }
        for (let i = 0; i < this.washers.length; i++) {
          const w = this.washers[i];
          if (!w.done && !w.running && (p.x - w.x) ** 2 + (p.z - w.z) ** 2 < 20) {
            interact.offer({ id: `wash-cycle-${i}`, x: w.x, y: 1, z: w.z, r: 4.5, priority: 4, label: `Run wash cycle - bank ${PAY.job} dollars`, act: () => this.startCycle(i) });
          }
        }
        const next = this.washers.find((w) => !w.done);
        if (next) { this.blip.x = next.x; this.blip.z = next.z; this.game.frameBlips.push(this.blip); }
        else { this.blip.x = DOOR.x; this.blip.z = DOOR.z; this.game.frameBlips.push(this.blip); }
      }
    } else {
      this.setHud('');
      if (interact?.offer && onFoot && this.open() && (p.x - DOOR.x) ** 2 + (p.z - DOOR.z) ** 2 < 36) {
        interact.offer({ id: 'wash-door', x: DOOR.x, y: 1, z: DOOR.z, r: 6, priority: 3, label: `Start wash heist - ${PAY.heist} dollars for all 4`, act: () => { void this.startWithDialogue(); } });
      }
      if (this.open() && (p.x - DOOR.x) ** 2 + (p.z - DOOR.z) ** 2 < 6400) {
        this.blip.x = DOOR.x; this.blip.z = DOOR.z;
        this.game.frameBlips.push(this.blip);
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, cycles: this.cycles, pot: this.pot, washers: this.washers.length, attendants: this.attendants.length, timeLeft: Math.ceil(this.timeLeft), suspicion: Math.round(this.suspicion), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    for (const w of this.washers) w.ring.remove();
    this.bottles?.dispose();
    this.doorRing?.remove();
    this.hud?.remove();
    delete (this.game as any).washCycleHeist;
  }
}
