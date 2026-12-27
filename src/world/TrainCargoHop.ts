/**
 * S946 - Freight Train Cargo Hop. A scripted 5-car freight (loco + 4 crate
 * cars) runs a straight siding through (-246, 41) 06:00-18:00. Hold to board
 * the moving train at 12 m/s, then work 1.5 s on each crate car in order for
 * PAY.petty; strip all four in a 4-minute hop for PAY.big. The train gains
 * 1 m/s every 30 s, stepping between cars costs 10 s on the coupling, and a
 * conductor sweeps one car per minute - caught within 4 m forfeits that car.
 * The real Bayline train (FreightRailway, z=-428) has no exposed API, so this
 * runs its own train; it only reads game.feature('FreightRailway') for heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -246, CZ = 41;
const PAD_X = CX + 13; // boarding pad on the kerb, clear of street x -246
const X_MIN = -420, X_MAX = -72;
const SPACING = 10.5, CAR_LEN = 9;
const HOP_SECS = 240, STRIP_HOLD = 1.5, STEP_SECS = 10;
const OPEN_H = 6, CLOSE_H = 18;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z), hex);
}
function carParts(off: number, kind: number): THREE.BufferGeometry[] {
  const p: THREE.BufferGeometry[] = [
    box(CAR_LEN, 0.5, 2.3, off, 0.55, 0, 0x23272e),
    box(1.5, 0.35, 1.8, off - 2.8, 0.35, 0, 0x171a1f),
    box(1.5, 0.35, 1.8, off + 2.8, 0.35, 0, 0x171a1f),
  ];
  if (kind === 0) { // loco
    p.push(box(5.2, 1.7, 2.4, off + 2.1, 1.55, 0, 0x1f6e5a));
    p.push(box(2.6, 1.9, 2.4, off - 3.1, 1.65, 0, 0x8a4a22));
    p.push(box(2.7, 0.25, 2.5, off - 3.1, 2.75, 0, 0x23272e));
    p.push(box(5.3, 0.4, 2.45, off + 2.1, 2.45, 0, 0xd9a419));
    p.push(box(0.25, 0.9, 0.9, off + 4.55, 1.5, 0, 0xffe9a0));
    p.push(box(0.3, 0.5, 0.5, off - 4.55, 1.4, -0.7, 0xff5544));
    p.push(box(0.3, 0.5, 0.5, off - 4.55, 1.4, 0.7, 0xff5544));
  } else { // crate car: open wagon with side rails
    const cols = [0xb03a2e, 0x2e8b8b, 0xd9a419, 0x4a8a4a];
    p.push(box(8.2, 1.1, 2.4, off, 1.25, 0, 0x9aa0a6));
    p.push(box(8.4, 0.7, 0.18, off, 1.95, -1.18, cols[kind - 1]));
    p.push(box(8.4, 0.7, 0.18, off, 1.95, 1.18, cols[kind - 1]));
    p.push(box(0.18, 0.7, 2.4, off - 4.1, 1.95, 0, cols[kind - 1]));
    p.push(box(0.18, 0.7, 2.4, off + 4.1, 1.95, 0, cols[kind - 1]));
  }
  return p;
}

export class TrainCargoHop implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private trainMesh!: THREE.Mesh;
  private headX = -300;
  private dir: 1 | -1 = 1;
  private speed = 12;
  private riding = false;
  private carIdx = 0;
  private hopLeft = HOP_SECS;
  private accelT = 30;
  private transit: { to: number; left: number } | null = null;
  private crates: ('pending' | 'stripped' | 'lost')[] = ['pending', 'pending', 'pending', 'pending'];
  private target = 0; // crate index, maps to unit target+1
  private conductorUnit = 1;
  private conductorT = 60;
  private conductorGrace = 0;
  private catchCd = 0;
  private crateHandles: InstHandle[] = [];
  private ring!: InstHandle;
  private conductor: CharacterModel;
  private blip: Blip = { x: PAD_X, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private tmpV = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).trainCargoHop = this;
    this.group.name = 'train-cargo-hop';
    this.game.gfx.scene.add(this.group);
    this.buildTrack();
    this.buildTrain();
    this.ring = inst.add('ring', { x: PAD_X, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    for (let i = 0; i < 4; i++) {
      const h = inst.add('box', { x: CX, y: 2.2, z: CZ, sx: 2.2, sy: 1.6, sz: 1.8, color: [0x8a5a2b, 0x6a4a9e, 0xb03a2e, 0x2e6da8][i], owner: this.group });
      this.crateHandles.push(h);
    }
    this.conductor = new CharacterModel(MODELS.man);
    this.conductor.applyLook(randomLook('worker', false, () => 0.3));
    this.conductor.object.name = 'cargo-hop-conductor';
    this.conductor.whenReady.then(() => this.conductor.play('idle', 0)).catch(() => {});
    this.conductor.object.position.set(PAD_X, 0, CZ + 4);
    this.group.add(this.conductor.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.riding) this.endHop(false, 'Wiped out on the hop.'); });
  }

  private buildTrack() {
    const parts: THREE.BufferGeometry[] = [];
    // Bed and rails in pieces: within 9.5 m of a street line (x = multiple
    // of 82) the bed drops to 0.06 m and the rails to 0.07 m (level
    // crossing), with no sleepers, so street traffic rolls over flat.
    const start = X_MIN - 20, end = X_MAX + 20;
    const inStreet = (x: number) => Math.abs(x - Math.round(x / 82) * 82) < 9.5;
    const segs: { a: number; b: number; flat: boolean }[] = [];
    let cursor = start;
    for (let line = Math.ceil(start / 82) * 82; line <= end; line += 82) {
      const cs = Math.max(start, line - 9.5), ce = Math.min(end, line + 9.5);
      if (cs > cursor) segs.push({ a: cursor, b: cs, flat: false });
      if (ce > cs) segs.push({ a: cs, b: ce, flat: true });
      cursor = Math.max(cursor, ce);
    }
    if (end > cursor) segs.push({ a: cursor, b: end, flat: false });
    for (const s of segs) {
      const w = s.b - s.a, cx = (s.a + s.b) / 2;
      parts.push(box(w, s.flat ? 0.06 : 0.35, 5, cx, s.flat ? 0.03 : 0.17, CZ, 0x4a4238));
      for (const dz of [-0.75, 0.75]) parts.push(box(w, s.flat ? 0.07 : 0.12, 0.14, cx, s.flat ? 0.095 : 0.36, CZ + dz, 0x9aa4ad));
    }
    for (let x = start; x <= end; x += 4) if (!inStreet(x)) parts.push(box(1.8, 0.08, 2.6, x, 0.36, CZ, 0x4a3826));
    for (let x = X_MIN - 20; x <= X_MAX + 20; x += 82) {
      parts.push(box(0.12, 7, 0.12, x, 3.5, CZ - 3, 0x3a4046));
      parts.push(box(0.18, 0.18, 3.2, x, 6.9, CZ - 3, 0x3a4046));
    }
    parts.push(box(4, 0.3, 4, PAD_X, 0.15, CZ + 5.5, 0x5a646e)); // boarding pad
    parts.push(box(4.2, 0.08, 0.4, PAD_X, 0.32, CZ + 3.6, 0xffc93c));
    parts.push(box(0.16, 3.2, 0.16, PAD_X - 2, 1.6, CZ + 5.5, 0x2c333a));
    parts.push(box(0.16, 3.2, 0.16, PAD_X + 2, 1.6, CZ + 5.5, 0x2c333a));
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.1 }));
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.noBatch = true;
    this.group.add(mesh);
  }

  private buildTrain() {
    const parts: THREE.BufferGeometry[] = [];
    for (let u = 0; u < 5; u++) parts.push(...carParts(-u * SPACING, u));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.trainMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.35 }));
    this.trainMesh.name = 'cargo-hop-train';
    this.trainMesh.castShadow = false;
    this.trainMesh.position.set(this.headX, 0, CZ);
    this.group.add(this.trainMesh);
  }

  private carX(unit: number): number { return this.headX - this.dir * unit * SPACING; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 < 400 * 400;
    if (!this.group.visible) { this.setHud(''); return; }
    if (!this.riding && !this.open()) this.speed = Math.max(4, this.speed - 2 * dt);
    else if (!this.riding) this.speed = Math.min(12, this.speed + 2 * dt);
    if (this.riding) this.updateHop(dt);
    this.headX += this.dir * this.speed * dt;
    if (this.headX > X_MAX) { this.headX = X_MAX; this.dir = -1; }
    if (this.headX < X_MIN) { this.headX = X_MIN; this.dir = 1; }
    this.trainMesh.position.x = this.headX;
    this.trainMesh.rotation.y = this.dir > 0 ? 0 : Math.PI;
    this.placeCrates();
    this.placeConductor(dt);
    if (this.riding && !this.game.dead && !this.game.player.vehicle) {
      const cx = this.transit ? (this.carX(this.carIdx) + this.carX(this.transit.to)) / 2 : this.carX(this.carIdx);
      this.game.player.teleport(this.tmpV.set(cx, 1.0, CZ));
      this.game.player.facing = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      if (this.crates[this.target] === 'pending') this.game.frameBlips.push(this.blip);
      this.offerHop();
    } else if (!this.riding && this.open() && !this.game.dead && !this.game.player.vehicle) this.offerBoard();
    this.updateHud();
  }

  private placeCrates() {
    for (let i = 0; i < 4; i++) {
      const h = this.crateHandles[i];
      if (!h) continue;
      h.setVisible(this.crates[i] === 'pending' && this.group.visible);
      if (this.crates[i] === 'pending') h.setTRS(this.carX(i + 1), 2.15, CZ, 1, 1, 1);
    }
    const t = this.riding ? this.target : -1;
    const show = this.riding && t >= 0 && this.crates[t] === 'pending';
    this.ring.setVisible(show);
    if (show) { this.ring.set(this.carX(t + 1), 0.06, CZ, 3); this.blip.x = this.carX(t + 1); this.blip.z = CZ; }
  }

  private placeConductor(dt: number) {
    const o = this.conductor.object;
    if (this.riding) {
      o.position.set(this.carX(this.conductorUnit), 1.0, CZ);
      o.rotation.y = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    } else {
      o.position.set(PAD_X + 1.5, 0, CZ + 4.5);
      o.rotation.y = Math.PI;
    }
    if (camNear(this.game)) this.conductor.update(dt);
  }

  private offerBoard() {
    const p = this.game.player.position;
    let best = -1, bd = 1e9;
    for (let u = 0; u < 5; u++) { const d = Math.hypot(p.x - this.carX(u), p.z - CZ); if (d < bd) { bd = d; best = u; } }
    if (best < 0 || bd > 5.5) return;
    (this.game as any).interact?.offer({
      id: 'cargo-hop-board', x: this.carX(best), y: 1, z: CZ, r: 5.5, priority: 5, hold: 0.5,
      label: `Board the freight - hold - ${HOP_SECS}s hop, 4 crates, finish +${PAY.big} dollars`,
      act: () => this.startHop(best),
    });
  }

  private startHop(unit: number) {
    if (this.riding || !this.open()) return;
    this.riding = true; this.carIdx = unit;
    this.hopLeft = HOP_SECS; this.accelT = 30; this.speed = 12;
    this.crates = ['pending', 'pending', 'pending', 'pending'];
    this.target = 0; this.transit = null;
    this.conductorUnit = 1; this.conductorT = 60; this.conductorGrace = 5; this.catchCd = 0;
    this.game.player.frozen = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'train-cargo-hop', text: 'Strip 4 crate cars before the freight outruns you' });
    this.game.bus.emit('toast', { big: 'ALL ABOARD', small: 'Strip crate 1 of 4 - hold to work. Watch the conductor.' });
    this.game.bus.emit('bark', { text: 'Freight hop started - four crate cars, four minutes.', position: this.tmpV.set(CX, 2, CZ) });
  }

  private offerHop() {
    const interact = (this.game as any).interact; if (!interact) return;
    const here = this.carX(this.carIdx);
    if (!this.transit && this.carIdx === this.target + 1 && this.crates[this.target] === 'pending') {
      interact.offer({
        id: 'cargo-hop-strip', x: here, y: 1.2, z: CZ, r: 4, priority: 6, hold: STRIP_HOLD,
        label: `Strip crate ${this.target + 1}/4 - hold to work - +${PAY.petty} dollars`,
        act: () => this.strip(),
      });
      return;
    }
    if (!this.transit) {
      if (this.carIdx < 4) interact.offer({
        id: 'cargo-hop-step-fwd', x: here, y: 1.2, z: CZ, r: 4, priority: 4, hold: 0.5,
        label: `Step to next car - hold - costs ${STEP_SECS}s on the coupling`,
        act: () => this.startTransit(this.carIdx + 1),
      });
      if (this.carIdx > 0) interact.offer({
        id: 'cargo-hop-step-back', x: here, y: 1.2, z: CZ, r: 4, priority: 4, hold: 0.5,
        label: `Step to previous car - hold - costs ${STEP_SECS}s on the coupling`,
        act: () => this.startTransit(this.carIdx - 1),
      });
      interact.offer({
        id: 'cargo-hop-bail', x: here, y: 1.2, z: CZ, r: 4, priority: 2,
        label: 'Step off the train',
        act: () => this.endHop(false, 'You stepped off. The crates stay on the train.'),
      });
    }
  }

  private startTransit(to: number) {
    if (this.transit || this.riding !== true || Math.abs(to - this.carIdx) !== 1) return;
    this.transit = { to, left: STEP_SECS };
    this.game.bus.emit('toast', { big: 'ON THE COUPLING', small: `${STEP_SECS}s to the next car - hands off the crates.` });
  }

  private strip() {
    if (!this.riding || this.transit || this.crates[this.target] !== 'pending' || this.carIdx !== this.target + 1) return;
    this.crates[this.target] = 'stripped';
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'train crate stripped' });
    this.game.bus.emit('crime', { kind: 'train-cargo-theft', heat: 30, position: this.tmpV.set(this.carX(this.carIdx), 1, CZ) });
    try { this.game.wanted.addHeat(30); } catch { /* wanted optional */ }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.tmpV.set(this.carX(this.carIdx), 1, CZ) });
    this.game.bus.emit('toast', { big: `CRATE ${this.target + 1} STRIPPED`, small: `+${PAY.petty} dollars - ${this.target + 1}/4` });
    this.advanceTarget();
    if (this.allResolved()) this.finishHop();
  }

  private advanceTarget() {
    while (this.target < 4 && this.crates[this.target] !== 'pending') this.target++;
  }

  private allResolved(): boolean { return this.crates.every((c) => c !== 'pending'); }

  private updateHop(dt: number) {
    this.hopLeft -= dt;
    this.accelT -= dt;
    if (this.accelT <= 0) { this.accelT = 30; this.speed = Math.min(20, this.speed + 1); this.game.bus.emit('toast', { big: 'SPEEDING UP', small: `Freight at ${Math.round(this.speed)} m/s` }); }
    if (this.transit) {
      this.transit.left -= dt;
      if (this.transit.left <= 0) { this.carIdx = this.transit.to; this.transit = null; }
    }
    this.conductorT -= dt;
    if (this.conductorT <= 0) {
      this.conductorT = 60;
      this.conductorUnit = this.conductorUnit >= 4 ? 1 : this.conductorUnit + 1;
      this.conductorGrace = 5;
      this.game.bus.emit('toast', { big: 'CONDUCTOR MOVING', small: `Sweeping car ${this.conductorUnit} - get clear!` });
    }
    if (this.conductorGrace > 0) this.conductorGrace -= dt;
    if (this.catchCd > 0) this.catchCd -= dt;
    if (!this.transit && this.catchCd <= 0 && this.conductorGrace <= 0 && this.carIdx === this.conductorUnit) {
      const d = Math.hypot(this.game.player.position.x - this.conductor.object.position.x, this.game.player.position.z - this.conductor.object.position.z);
      if (d < 4) this.caught();
    }
    if (this.hopLeft <= 0) this.endHop(false, 'Out of time - the freight outran you.');
  }

  private caught() {
    this.catchCd = 6;
    const unit = this.conductorUnit;
    const ci = unit - 1;
    if (ci >= 0 && ci < 4 && this.crates[ci] === 'pending') {
      this.crates[ci] = 'lost';
      this.game.bus.emit('toast', { big: 'CONDUCTOR CAUGHT YOU', small: `Car ${unit} is confiscated - its crate is lost.` });
    } else {
      this.game.bus.emit('toast', { big: 'CONDUCTOR CAUGHT YOU', small: 'He shoves you clear - that car is lost to the run.' });
      if (unit > 0 && unit < 4 && this.crates[unit - 1] === 'pending') this.crates[unit - 1] = 'lost';
    }
    this.conductorUnit = this.conductorUnit >= 4 ? 1 : this.conductorUnit + 1;
    this.conductorT = 60; this.conductorGrace = 5;
    this.carIdx = this.carIdx > 0 ? this.carIdx - 1 : 1; // shoved to a neighbouring car
    try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
    this.advanceTarget();
    if (this.allResolved()) this.finishHop();
  }

  private finishHop() {
    const stripped = this.crates.filter((c) => c === 'stripped').length;
    if (stripped === 4) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'train cargo hop complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'train-cargo-hop' });
      this.game.bus.emit('toast', { big: 'CLEAN RUN', small: `All 4 crates - +${PAY.big} dollars` });
    } else {
      const pay = stripped > 0 ? PAY.job : 0;
      if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'train cargo hop partial' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'train-cargo-hop' });
      this.game.bus.emit('toast', { big: 'HOP OVER', small: `${stripped}/4 crates${pay ? ` - +${pay} dollars` : ''}` });
    }
    this.endHop(true, '');
  }

  private endHop(done: boolean, msg: string) {
    if (!this.riding) return;
    this.riding = false; this.transit = null;
    this.game.player.frozen = false;
    this.game.player.teleport(this.tmpV.set(this.carX(this.carIdx), 0.2, CZ + 3.5));
    if (!done && msg) this.game.bus.emit('toast', { big: 'HOP OVER', small: msg });
    this.crates = ['pending', 'pending', 'pending', 'pending'];
    this.target = 0; this.speed = 12;
    this.game.feature('FreightRailway'); // keep the Bayline line warm for streamers (no-op read)
  }

  private updateHud() {
    if (!this.riding) {
      this.setHud(this.open() ? `TRAIN CARGO HOP - board the freight at (-233, 41) - 4 crates, finish +${PAY.big} dollars` : `TRAIN CARGO HOP - closed (hours ${OPEN_H}:00-${CLOSE_H}:00)`);
      return;
    }
    const stripped = this.crates.filter((c) => c === 'stripped').length;
    const lost = this.crates.filter((c) => c === 'lost').length;
    const mm = Math.floor(Math.max(0, this.hopLeft) / 60), ss = Math.floor(Math.max(0, this.hopLeft) % 60);
    this.setHud(`HOP ${mm}:${String(ss).padStart(2, '0')} - ${Math.round(this.speed)} m/s - stripped ${stripped}/4, lost ${lost} - target crate ${this.target + 1} - conductor on car ${this.conductorUnit}${this.conductorGrace > 0 ? ' (arriving!)' : ''}${this.transit ? ` - coupling ${Math.ceil(this.transit.left)}s` : ''}`);
  }

  busy(): boolean { return this.riding; }

  debug() {
    return {
      active: this.riding || this.group.visible, visible: this.group.visible,
      riding: this.riding, car: this.carIdx, target: this.target,
      crates: this.crates.join(','), hopLeft: +this.hopLeft.toFixed(1),
      speed: +this.speed.toFixed(1), headX: +this.headX.toFixed(1), dir: this.dir,
      conductorUnit: this.conductorUnit, open: this.open(),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    if (this.riding) { this.riding = false; this.game.player.frozen = false; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const h of this.crateHandles) h.remove();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).trainCargoHop;
  }
}

function camNear(game: Game): boolean {
  const c = game.gfx.camera.position;
  return Math.abs(c.x - CX) < 150 && Math.abs(c.z - CZ) < 150;
}
