import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 224, CZ = 470, NEAR = 300; // alley north of the 492 street, west of the 246 street; Show spot 232,2,480 looking at 224,2,470
const DURATION = 240, REPAINT_S = 60, HOLD_R = 12, OPEN_H = 16, CLOSE_H = 22;
const COL = [0x8a8f96, 0x14c8a8, 0xff5a1f]; // 0 neutral, 1 Teal Tides (A), 2 Ember (B)
const CREW_NAME = ['', 'Teal Tides', 'Ember'];
const _m = new THREE.Matrix4();

interface Wall {
  x: number; z: number; fx: number; fz: number; // facing (toward the road)
  owner: number; paintedByPlayer: boolean; repaintT: number;
  mat: THREE.MeshStandardMaterial; ring: InstHandle; geo: THREE.BufferGeometry;
}
interface Ped {
  model: CharacterModel; crew: number; homeX: number; homeZ: number; phase: number; speed: number;
}

export class TurfWall implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#14c8a8', size: 9 };
  private walls: Wall[] = [];
  private peds: Ped[] = [];
  private homeRing: InstHandle | null = null;
  private cans: InstBatch | null = null;
  private baseGeo: THREE.BufferGeometry | null = null;
  private car: Vehicle | null = null;
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private crew = 0; // 0 unpicked, 1 A, 2 B
  private gigPaid = false;
  private acc = 0;
  private picking = false;

  constructor(private game: Game) {
    (game as any).turfWall = this;
    this.group.name = 'turf-wall';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.makePeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ffe9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
  }

  private build() {
    // Four walls on the four corners of the block corner, facing the plaza.
    const defs: [number, number, number, number][] = [
      [CX - 8, CZ - 11, 1, 0], [CX + 8, CZ - 11, -1, 0], [CX - 8, CZ + 11, 1, 0], [CX + 8, CZ + 11, -1, 0],
    ];
    const parts: THREE.BufferGeometry[] = [];
    defs.forEach(([x, z, fx, fz], i) => {
      const slab = new THREE.BoxGeometry(6, 2.4, 0.35).toNonIndexed();
      if (fx !== 0) slab.rotateY(Math.PI / 2); // length along z on the x-side walls
      slab.translate(x, 1.2, z);
      parts.push(slab);
      const cap = new THREE.BoxGeometry(6.3, 0.18, 0.5).toNonIndexed();
      if (fx !== 0) cap.rotateY(Math.PI / 2);
      cap.translate(x, 2.49, z);
      parts.push(cap);
      const foot = new THREE.BoxGeometry(6.4, 0.25, 0.9).toNonIndexed();
      if (fx !== 0) foot.rotateY(Math.PI / 2);
      foot.translate(x, 0.12, z);
      parts.push(foot);
      void i;
    });
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.baseGeo = merged;
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x9aa0a8, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    defs.forEach(([x, z, fx, fz], i) => {
      const mat = mats.unique({ color: COL[this.wallOwners[i]], roughness: 0.65, emissive: COL[this.wallOwners[i]], emissiveIntensity: 0.12 });
      const geo = new THREE.BoxGeometry(5.6, 2.0, 0.08).toNonIndexed();
      const paint = new THREE.Mesh(geo, mat);
      paint.position.set(x + fx * 0.22, 1.2, z + fz * 0.22);
      if (fx !== 0) paint.rotation.y = Math.PI / 2;
      paint.castShadow = false; paint.userData.noBatch = true;
      this.group.add(paint);
      const ring = inst.add('ring', { x: x + fx * 1.4, y: 0.05, z: z + fz * 1.4, scale: 3.4, color: COL[this.wallOwners[i]], owner: this.group });
      this.walls.push({ x, z, fx, fz, owner: this.wallOwners[i], paintedByPlayer: false, repaintT: 0, mat, ring, geo });
    });
    // Spray cans waiting at each wall.
    this.cans = inst.batch('box', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.18, 0.36, 0.18) });
    defs.forEach(([x, z, fx, fz], i) => {
      for (let k = 0; k < 2; k++) {
        _m.makeTranslation(x + fx * 0.7, 0.18, z + (fx !== 0 ? -1.6 + k * 3.2 : -1.6 + k * 3.2));
        this.cans!.setMatrixAt(i * 2 + k, _m);
      }
    });
    this.homeRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 14, rotY: Math.PI, text: 'TURF WALL', color: 0x14c8a8 });
    props.add(this.group, 'barrier', { x: CX - 10, z: CZ - 11, rotY: 0.2, color: 0x14c8a8 });
    props.add(this.group, 'barrier', { x: CX + 10, z: CZ - 11, rotY: -0.2, color: 0xff5a1f });
    props.add(this.group, 'barrier', { x: CX - 10, z: CZ + 11, rotY: -0.2, color: 0xff5a1f });
    props.add(this.group, 'barrier', { x: CX + 10, z: CZ + 11, rotY: 0.2, color: 0x14c8a8 });
    props.add(this.group, 'cones', { x: CX - 4, z: CZ + 8, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX - 13.5, z: CZ + 5, rotY: 0.4, color: 0x14c8a8 });
    props.add(this.group, 'crates', { x: CX + 13.5, z: CZ - 5, rotY: -0.3, color: 0xff5a1f });
    props.add(this.group, 'lamp', { x: CX, z: CZ - 6 });
    props.add(this.group, 'floodlight', { x: CX - 5, z: CZ + 6, rotY: -0.8 });
    props.add(this.group, 'floodlight', { x: CX + 5, z: CZ - 6, rotY: 2.6 });
    // A real parked crew car on the pavement south of the walls, 10 m off the 492 street.
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX, 0.9, CZ + 12), 0, 0x14c8a8);
      v.input.handbrake = true;
      this.car = v;
    } catch { /* no cars: walls still play */ }
  }

  private makePeds() {
    // Prefer the city pedestrian system when it exists; either way the corner
    // needs its own crew peds (at most 6), so spawn local ones regardless.
    void (this.game as any).pedestrians?.peds;
    const homes: [number, number, number][] = [
      [1, CX - 9, CZ - 8], [1, CX - 9, CZ + 8], [1, CX + 7, CZ - 6],
      [2, CX + 9, CZ - 8], [2, CX + 9, CZ + 8], [2, CX + 7, CZ + 6],
    ];
    homes.forEach(([crew, x, z], i) => {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.15 + i * 0.13));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      m.object.position.set(x, 0, z);
      this.group.add(m.object);
      this.peds.push({ model: m, crew, homeX: x, homeZ: z, phase: i * 1.05, speed: 0.9 + (i % 3) * 0.25 });
    });
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-turf-wall') ?? '{}');
      if (s.crew === 1 || s.crew === 2) this.crew = s.crew;
      if (Array.isArray(s.owners)) s.owners.forEach((o: unknown, i: number) => {
        if (i < 4 && (o === 0 || o === 1 || o === 2)) this.wallOwners[i] = o;
      });
    } catch { /* first run */ }
  }
  private wallOwners: number[] = [1, 2, 1, 2];

  private save() {
    try { localStorage.setItem('havocbay-turf-wall', JSON.stringify({ crew: this.crew, owners: this.wallOwners })); } catch { /* private mode */ }
  }

  private openHours() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  async pickAndStart() {
    if (this.active || this.picking || this.disposed) return;
    if (this.crew === 0) {
      this.picking = true;
      const pick = await (this.game as any).dialogue?.play([
        { who: 'Vex', text: 'Two crews, four walls on this corner. Paint it for us, or for them?' },
        { who: 'player', text: 'Pick your crew', choice: [{ label: 'Teal Tides', value: '1' }, { label: 'Ember', value: '2' }] },
      ]).catch(() => undefined);
      this.picking = false;
      if (this.disposed || this.active) return;
      this.crew = pick === '2' ? 2 : 1;
      this.save();
      this.game.hud.toast('YOUR CREW', `${CREW_NAME[this.crew]} - paint all four walls`);
    }
    this.start();
  }

  start() {
    if (this.active || this.disposed) return;
    if (this.crew === 0) { this.crew = 1; this.save(); } // synchronous fallback (on-air test / no dialogue)
    this.active = true;
    this.timeLeft = DURATION;
    this.gigPaid = false;
    this.acc = 0;
    for (const w of this.walls) { w.paintedByPlayer = false; w.repaintT = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'turf-wall', text: 'Paint all 4 walls for your crew' });
    this.game.hud.toast('TURF WALL', `Paint all 4 walls - ${DURATION}s, hold the corners`);
  }

  stop() {
    if (!this.active) { this.setHud(''); return; }
    this.active = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'turf-wall' });
  }

  private endRun(win: boolean) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (win) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'turf-wall' });
      this.game.hud.toast('STREET IS YOURS', `All 4 walls held - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'turf-wall' });
      this.game.hud.toast('RUN OVER', 'The street keeps what it has - try again');
    }
  }

  private paint(w: Wall) {
    if (this.game.player.vehicle || this.game.dead || this.crew === 0) return;
    const mine = w.owner === this.crew;
    if (mine) {
      w.repaintT = REPAINT_S; // re-spray refreshes the rival timer, no pay
      this.game.hud.toast('STILL YOURS', 'Re-sprayed - the rival clock resets');
      return;
    }
    const wasRival = w.owner !== 0;
    w.owner = this.crew;
    w.paintedByPlayer = true;
    w.repaintT = REPAINT_S;
    this.wallOwners[this.walls.indexOf(w)] = w.owner;
    this.save();
    this.applyWall(w);
    if (wasRival) try { this.game.wanted?.addHeat(15); } catch { /* wanted optional */ }
    if (this.active) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'turf wall painted' });
      this.game.hud.toast('WALL PAINTED', `+${PAY.job} dollars - hold it or they take it back`);
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'turf-wall', text: `${this.heldCount()}/4 walls yours` });
    } else {
      this.game.hud.toast('WALL PAINTED', `Now ${CREW_NAME[w.owner]} - the street remembers`);
    }
    this.checkGig();
  }

  private heldCount(): number {
    let n = 0;
    for (const w of this.walls) if (w.owner === this.crew) n++;
    return n;
  }

  private checkGig() {
    if (this.active && !this.gigPaid && this.heldCount() === 4) {
      this.gigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'turf wall gig - all four held' });
      this.endRun(true);
    }
  }

  private applyWall(w: Wall) {
    w.mat.color.setHex(COL[w.owner]);
    w.mat.emissive.setHex(COL[w.owner]);
    w.ring.setColor(COL[w.owner]);
  }

  private repaintCheck() {
    const p = this.game.player.position;
    for (const w of this.walls) {
      if (!w.paintedByPlayer || w.repaintT <= 0 || w.owner !== this.crew) continue;
      const dx = p.x - w.x, dz = p.z - w.z;
      if (dx * dx + dz * dz < HOLD_R * HOLD_R) continue; // holding the corner: rival waits
      w.repaintT -= 1;
      if (w.repaintT > 0) continue;
      w.paintedByPlayer = false;
      w.owner = this.crew === 1 ? 2 : 1;
      this.wallOwners[this.walls.indexOf(w)] = w.owner;
      this.save();
      this.applyWall(w);
      if (this.active) {
        this.timeLeft -= 10;
        this.game.hud.toast('REPAINTED!', `${CREW_NAME[w.owner]} took it back -10s. Hold the corner!`);
      } else {
        this.game.hud.toast('REPAINTED', `The rival crew took that wall back`);
      }
    }
  }

  private offerStart() {
    if (this.active || this.picking || this.game.dead) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && !this.game.player.vehicle) {
      (this.game as any).interact?.offer({
        id: 'turf-wall-start', x: CX, y: 1, z: CZ, r: 5, priority: 3,
        label: this.openHours() ? `Start Turf Wall run - 4 walls, ${DURATION}s` : 'Turf Wall run (opens 16:00-22:00)',
        act: () => { if (this.openHours()) void this.pickAndStart(); else this.game.hud.toast('WALLS CLOSED', 'The crews paint 16:00-22:00'); },
      });
    }
  }

  private offerPaint(w: Wall) {
    if (this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    const dx = p.x - w.x, dz = p.z - w.z;
    if (dx * dx + dz * dz > 16) return; // 4 m
    const mine = w.owner === this.crew;
    (this.game as any).interact?.offer({
      id: `turf-wall-${this.walls.indexOf(w)}`, x: w.x, y: 1, z: w.z, r: 4, priority: 3, hold: 1.2,
      label: mine ? 'Re-spray your wall' : this.active ? `Paint for ${CREW_NAME[this.crew]} - ${PAY.job} dollars` : `Paint for ${CREW_NAME[this.crew]}`,
      act: () => this.paint(w),
    });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.offerStart();
    for (const w of this.walls) this.offerPaint(w);
    if (this.active) {
      this.timeLeft -= dt;
      if (this.game.dead) { this.stop(); return; }
      if (this.timeLeft <= 0) { this.endRun(false); return; }
      // One blip: the next wall that is not yours, else home.
      let target: Wall | null = null;
      for (const w of this.walls) if (w.owner !== this.crew) { target = w; break; }
      if (target) { this.blip.x = target.x + target.fx * 1.4; this.blip.z = target.z + target.fz * 1.4; this.blip.color = this.crew === 1 ? '#14c8a8' : '#ff5a1f'; }
      else { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; }
      this.game.frameBlips.push(this.blip);
      this.setHud(`TURF WALL ${this.heldCount()}/4 yours - ${Math.ceil(this.timeLeft)}s left - hold the corners`);
      this.acc += dt;
      if (this.acc >= 1) { this.acc = 0; this.repaintCheck(); }
    } else {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64 && !this.game.player.vehicle && !this.game.dead) {
        this.setHud(this.openHours() ? 'TURF WALL - paint a wall for your crew' : 'TURF WALL - crews paint 16:00-22:00');
      } else this.setHud('');
    }
    // Crew peds: small patrols around their homes, only when the camera is close.
    if (dx * dx + dz * dz < 120 * 120) {
      const t = this.game.time;
      for (const ped of this.peds) {
        const r = 3.2, sp = this.active && ped.crew !== this.crew ? ped.speed * 1.6 : ped.speed;
        const a = ped.phase + t * sp * 0.35;
        const nx = ped.homeX + Math.sin(a) * r, nz = ped.homeZ + Math.cos(a) * r;
        ped.model.object.position.set(nx, 0, nz);
        ped.model.object.rotation.y = a + Math.PI / 2;
        ped.model.locomote(sp, 0.2);
        ped.model.update(dt);
      }
    }
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      crew: this.crew, held: this.crew ? this.heldCount() : 0,
      owners: this.wallOwners, timeLeft: Math.ceil(this.timeLeft),
      peds: this.peds.length, busy: this.active,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.setHud(''); }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    for (const w of this.walls) { w.ring.remove(); w.mat.dispose(); w.geo.dispose(); }
    this.walls.length = 0;
    this.homeRing?.remove(); this.homeRing = null;
    this.cans?.dispose(); this.cans = null;
    if (this.baseGeo) this.baseGeo.dispose();
    this.baseGeo = null;
    for (const ped of this.peds) this.group.remove(ped.model.object);
    this.peds.length = 0;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).turfWall;
  }
}
