/**
 * S1711 - Roadblock Weaver: the cops build your maze.
 * Evenings (17:00-23:00) at (617, 415). Drive a 120 m lane north and thread
 * six shifting gaps: cops drop barriers ahead of you and slide them sideways
 * (1 Hz) as you pass, rebuilding the maze behind you. Threading a gap pays
 * PAY.job; clipping a barrier costs 10 s and adds 10 heat. Reach the finish
 * with all six gaps threaded and no clips for a clean PAY.gig. One striped
 * sacrificial barrier per run: hit it over 10 m/s to break it, skip the next
 * two gaps for 15 s, then the cops re-seal it (+15 heat). At most 6
 * barriers and 2 cop cars, one barrier batch, one blip.
 * Show spot: 617,2,426,19,617,2,415.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 617, START_Z = 415, FINISH_Z = 295; // 120 m lane, north (-z)
const NEAR = 300;
const DURATION = 240; // 4 minutes
const GAPS = 6;
const OPEN_H = 17, CLOSE_H = 23;
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

interface Gate { z: number; x: number; target: number; done: boolean; clipped: boolean; lastX: number; skipped: boolean; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class RoadblockWeaver implements System {
  static anchor = { x: CX, z: START_Z, r: 140 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private startRing!: InstHandle;
  private finishRing!: InstHandle;
  private barriers!: InstBatch;
  private cones!: InstBatch;
  private gates: Gate[] = [];
  private blip: Blip = { x: CX, z: START_Z, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private threaded = 0;
  private clips = 0;
  private runs = 0;
  private wins = 0;
  private cooldown = 0;
  private sacIdx = -1; private sacBroken = false; private smashed = false; private shortcutT = 0;
  private sacMesh: THREE.Mesh | null = null; private sacBeam!: InstHandle;
  private sacBlip: Blip = { x: CX, z: START_Z, color: '#ff2f6d', size: 12 };
  private slideAcc = 0; // 1 Hz slide / rebuild check
  private cars: Vehicle[] = [];
  private fallbackCars: THREE.Mesh[] = [];
  private fallbackGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).roadblockWeaver = this;
    this.group.name = 'roadblock-weaver';
    this.dynGroup.name = 'roadblock-weaver-dyn';
    this.dynGroup.visible = false;
    this.build();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: START_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.finishRing = inst.add('ring', { x: CX, y: 0.06, z: FINISH_Z, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), 20, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    this.placeCones();
    this.barriers = inst.batch('box', GAPS, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(3.2, 0.9, 0.5) });
    this.sacBeam = inst.add('beam', { x: CX, y: 0, z: START_Z, sx: 1.4, sy: 7, sz: 1.4, color: 0xff2f6d, owner: this.dynGroup, visible: false });
    this.buildSacMesh();
    for (let i = 0; i < GAPS; i++) this.gates.push({ z: START_Z - 18 - i * 18, x: 0, target: 0, done: false, clipped: false, lastX: 999, skipped: false });
    this.resetGates();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'roadblock-weaver', name: 'WEAVER', glyph: 'W', bg: '#8a2a12',
        rows: () => [
          { t: 'Roadblock Weaver', s: this.active ? `${this.threaded}/${GAPS} gaps - ${Math.ceil(Math.max(0, this.timeLeft))}s left - weave, do not brake` : `${OPEN_H}:00-${CLOSE_H}:00 - 6 shifting gaps, clean 120 m pays ${PAY.gig}`, c: '#ffd23f' },
          { t: 'Start a weave', s: this.active ? 'Weave live' : `Each gap +${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    // Start dressing faces south (+z) toward the show spot at z=426.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: START_Z, text: 'WEAVE', color: 0xff9a1f });
    props.add(this.group, 'barrier', { x: CX - 7, z: START_Z + 4.5, rotY: 0.12, color: 0xd8452f });
    props.add(this.group, 'barrier', { x: CX + 7, z: START_Z + 4.5, rotY: -0.1, color: 0xf2f2f2 });
    props.add(this.group, 'cones', { x: CX - 8, z: START_Z + 2, rotY: Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'cones', { x: CX + 8, z: START_Z + 2, rotY: -Math.PI / 2, color: 0xf0621c });
    props.add(this.group, 'barrels', { x: CX + 9, z: START_Z + 7, rotY: -0.25, color: 0xc8432a });
    props.add(this.group, 'crates', { x: CX - 9.5, z: START_Z + 7, rotY: 0.3 });
    props.add(this.group, 'lamp', { x: CX - 8, z: START_Z + 3 });
    props.add(this.group, 'gantry', { x: CX, z: FINISH_Z, text: 'WEAVE OUT', color: 0x3cdc5a });
    props.add(this.group, 'floodlight', { x: CX + 9, z: FINISH_Z + 3, rotY: -0.4 });
    props.add(this.group, 'tyres', { x: CX - 8.5, z: FINISH_Z + 4, color: 0xd8322a });
    // Merged start-frame: two posts + crossbar with a hot trim strip, one mesh.
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex)); };
    push(new THREE.BoxGeometry(0.35, 4.4, 0.35), 0x3a3f46, CX - 4.2, 2.2, START_Z + 3);
    push(new THREE.BoxGeometry(0.35, 4.4, 0.35), 0x3a3f46, CX + 4.2, 2.2, START_Z + 3);
    push(new THREE.BoxGeometry(8.8, 0.35, 0.35), 0x22262e, CX, 4.35, START_Z + 3);
    push(new THREE.BoxGeometry(8.8, 0.12, 0.12), 0xff9a1f, CX, 4.05, START_Z + 2.8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
      mesh.name = 'roadblock-start-frame'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildSacMesh() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex)); };
    for (let i = 0; i < 6; i++) push(new THREE.BoxGeometry(0.55, 0.9, 0.5), i % 2 ? 0xf2f2f2 : 0xff3030, -1.38 + i * 0.55, 0.55, 0);
    push(new THREE.BoxGeometry(3.2, 0.12, 0.7), 0x14171c, 0, 0.06, 0);
    push(new THREE.BoxGeometry(3.2, 0.12, 0.12), 0xff9a1f, 0, 1.05, 0);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }));
    mesh.name = 'roadblock-sacrificial'; mesh.castShadow = false; mesh.visible = false;
    this.dynGroup.add(mesh); this.sacMesh = mesh;
  }

  private placeCones() {
    let i = 0;
    for (let k = 0; k < 10 && i < 20; k++) {
      _m.makeTranslation(CX - 5.2, 0, START_Z - 4 - k * 12); this.cones.setMatrixAt(i, _m); this.cones.setColorAt(i, _col.setHex(0xf0621c)); i++;
      _m.makeTranslation(CX + 5.2, 0, START_Z - 10 - k * 12); this.cones.setMatrixAt(i, _m); this.cones.setColorAt(i, _col.setHex(0xf2f2f2)); i++;
    }
  }

  private resetGates() {
    for (const g of this.gates) { g.done = false; g.clipped = false; g.skipped = false; g.target = (Math.random() - 0.5) * 8; g.x = g.target; g.lastX = 999; }
  }

  private placeBarriers() {
    for (let i = 0; i < GAPS; i++) {
      const g = this.gates[i];
      _m.makeTranslation(CX + g.x, 0.55, g.z);
      this.barriers.setMatrixAt(i, _m);
      this.barriers.setColorAt(i, _col.setHex(i % 2 ? 0xe8e8e8 : 0xd8452f));
      this.barriers.handles[i]?.setVisible(i !== this.sacIdx);
      g.lastX = g.x;
    }
    if (this.sacMesh && this.sacIdx >= 0) { this.sacMesh.visible = !this.sacBroken; this.sacMesh.position.set(CX + this.gates[this.sacIdx].x, 0, this.gates[this.sacIdx].z); this.sacBeam.set(CX + this.gates[this.sacIdx].x, 0, this.gates[this.sacIdx].z); this.sacBeam.setVisible(!this.sacBroken); }
  }

  private carKind(): string { return 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports' in VEHICLE_SPECS ? 'sports' : 'van'; }

  private spawnCopCars() {
    this.clearCopCars();
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c: number) => Vehicle) | undefined;
    const spots: [number, number, number][] = [[CX - 8.5, START_Z - 34, Math.PI / 2], [CX + 8.5, START_Z - 78, -Math.PI / 2]];
    const spawnFn = typeof spawn === 'function' ? spawn : undefined;
    let ok = spawnFn !== undefined;
    if (spawnFn) {
      for (const [x, z, yaw] of spots) {
        try {
          const v = spawnFn.call(this.game, this.carKind(), new THREE.Vector3(x, 0.9, z), yaw, 0x1a4fb8);
          v.input.handbrake = true;
          this.cars.push(v);
        } catch { ok = false; break; }
      }
    }
    if (!ok || this.cars.length === 0) {
      if (!this.fallbackGeo) {
        const parts: THREE.BufferGeometry[] = [];
        const push = (g: THREE.BufferGeometry, hex: number, px: number, py: number, pz: number) => { g.translate(px, py, pz); parts.push(tint(g.toNonIndexed(), hex)); };
        push(new THREE.BoxGeometry(1.8, 0.55, 4.3), 0x1a4fb8, 0, 0.55, 0);
        push(new THREE.BoxGeometry(1.6, 0.5, 2.1), 0x181c22, 0, 1.05, -0.2);
        push(new THREE.BoxGeometry(1.9, 0.18, 4.5), 0x0d0f12, 0, 0.25, 0);
        push(new THREE.BoxGeometry(1.1, 0.14, 0.5), 0xff3030, 0, 1.36, -0.2);
        const geo = mergeGeometries(parts, false);
        parts.forEach((g) => g.dispose());
        if (geo) this.fallbackGeo = geo;
      }
      if (this.fallbackGeo) {
        for (const [x, z, yaw] of spots) {
          const mesh = new THREE.Mesh(this.fallbackGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
          mesh.position.set(x, 0, z); mesh.rotation.y = yaw; mesh.castShadow = false;
          this.dynGroup.add(mesh); this.fallbackCars.push(mesh);
        }
      }
    }
  }

  private clearCopCars() {
    for (const c of this.cars) {
      if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    }
    this.cars.length = 0;
    for (const m of this.fallbackCars) this.dynGroup.remove(m);
    this.fallbackCars.length = 0;
  }

  start() { this.startRun(true); }

  private startRun(force: boolean) {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('WEAVER CLOSED', `Roadblock Weaves run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!force) {
      const p = this.game.player.position;
      if (Math.hypot(p.x - CX, p.z - START_Z) > 8) { this.game.hud.toast('ROADBLOCK WEAVER', 'Go to the WEAVE neon at the blip first'); return; }
    }
    this.active = true;
    this.sacIdx = 1 + Math.floor(Math.random() * 3); this.sacBroken = false; this.smashed = false; this.shortcutT = 0;
    this.timeLeft = DURATION; this.threaded = 0; this.clips = 0; this.slideAcc = 0;
    this.resetGates();
    this.dynGroup.visible = true;
    this.placeBarriers();
    this.spawnCopCars();
    this.blip.x = CX; this.blip.z = this.gates[0].z; this.blip.color = '#ff9a1f'; this.blip.size = 10;
    this.game.bus.emit('mission', { kind: 'start', id: 'roadblock-weaver', text: `Weave ${GAPS} shifting gaps - clean 120 m pays ${PAY.gig}` });
    this.game.hud.toast('WEAVE!', `Striped barrier is sacrificial - smash over 10 m/s for a 15 s shortcut (+15 heat). Clean pays ${PAY.gig}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private nextUndoneBlip() { for (let i = 0; i < GAPS; i++) if (!this.gates[i].done) { this.blip.z = this.gates[i].z; return; } }

  private onThread(i: number) {
    const g = this.gates[i];
    g.done = true; this.threaded++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'roadblock gap threaded' });
    this.game.hud.toast(`GAP ${this.threaded}/${GAPS}!`, `+${PAY.job} dollars - the cops rebuild behind you`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.nextUndoneBlip();
  }

  private onSmash(i: number) {
    const g = this.gates[i]; g.done = true; this.sacBroken = true; this.smashed = true; this.shortcutT = 15;
    this.sacMesh && (this.sacMesh.visible = false); this.sacBeam.setVisible(false);
    let skipped = 0;
    for (let j = i + 1; j <= i + 2 && j < GAPS; j++) if (!this.gates[j].done) { this.gates[j].done = true; this.gates[j].skipped = true; this.barriers.handles[j]?.setVisible(false); skipped++; }
    try { this.game.wanted?.addHeat(15); } catch { /* heat optional */ }
    this.game.hud.toast('SACRIFICIAL SMASH!', `Barrier broken - next ${skipped} gaps skipped, 15 s straight, +15 heat`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    this.nextUndoneBlip();
  }

  private onClip(i: number) {
    const g = this.gates[i];
    g.done = true; g.clipped = true; this.clips++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
    this.game.hud.toast('BARRIER CLIP!', '-10 s and +10 heat - the gap was on the other side');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.timeLeft <= 0) this.finish(false);
  }

  private finish(clean: boolean) {
    this.runs++;
    if (clean && this.smashed) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'roadblock shortcut finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'roadblock-weaver', text: `Shortcut finish - ${this.threaded}/${GAPS} gaps threaded, no clean bonus` });
      this.game.hud.toast('SHORTCUT BANKED', `+${PAY.job} dollars - fast and hot, no clean ${PAY.gig} bonus`);
    } else if (clean && this.threaded === GAPS && this.clips === 0) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'roadblock weave clean 120 m' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'roadblock-weaver', text: `${GAPS} gaps clean - +${PAY.gig} dollars` });
      this.game.hud.toast('CLEAN 120 M!', `${GAPS} gaps, no clips - +${PAY.gig} dollars`);
    } else if (clean) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'roadblock-weaver', text: `Finished ${this.threaded}/${GAPS} gaps, ${this.clips} clips - no clean bonus` });
      this.game.hud.toast('WEAVE DONE', `${this.threaded}/${GAPS} gaps - clean needs 6 gaps and no clips`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'roadblock-weaver', text: `Out of time - ${this.threaded}/${GAPS} gaps` });
      this.game.hud.toast('WEAVE OVER', `${this.threaded}/${GAPS} gaps - out of time`);
    }
    this.stop();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.clearCopCars();
    this.dynGroup.visible = false;
    this.sacMesh && (this.sacMesh.visible = false); this.sacBeam.setVisible(false);
    for (let i = 0; i < GAPS; i++) this.barriers.handles[i]?.setVisible(false);
    this.setHud('');
    this.cooldown = 15;
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible || this.dynGroup.visible,
      open: this.open(), threaded: this.threaded, gaps: GAPS, clips: this.clips,
      timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      sacIdx: this.sacIdx, smashed: this.smashed, sacBroken: this.sacBroken, shortcutT: Math.max(0, Math.round(this.shortcutT * 10) / 10),
      runs: this.runs, wins: this.wins, hasCars: this.cars.length > 0, fallbackCars: this.fallbackCars.length > 0,
      x: CX, z: START_Z,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - START_Z) < NEAR;
    this.group.visible = camNear;
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (!this.active) {
      if (camNear) {
        this.startRing.set(CX, 0.06, START_Z, 3 + Math.sin(this.game.time * 3) * 0.3);
        this.startRing.setColor(this.open() ? 0xffd23f : 0x666666);
        this.startRing.setVisible(true);
        this.blip.x = CX; this.blip.z = START_Z; this.blip.color = this.open() ? '#ffd23f' : '#888888'; this.blip.size = 10;
        this.game.frameBlips.push(this.blip);
        if (!this.game.dead && this.game.player.vehicle && Math.hypot(p.x - CX, p.z - START_Z) < 8) {
          if (this.open() && this.cooldown <= 0) {
            (this.game as any).interact?.offer({
              id: 'roadblock-weaver-start', x: CX, y: 1, z: START_Z, r: 8, priority: 4, vehicleOk: true,
              label: `Start the weave - ${GAPS} gaps, clean 120 m pays ${PAY.gig} dollars`,
              act: () => this.startRun(false),
            });
          } else {
            this.setHud(this.open() ? `ROADBLOCK WEAVER - relighting (${Math.ceil(Math.max(0, this.cooldown))}s)` : `ROADBLOCK WEAVER - ${OPEN_H}:00-${CLOSE_H}:00 - the maze is folded`);
          }
        } else this.setHud(camNear ? `ROADBLOCK WEAVER - ${OPEN_H}:00-${CLOSE_H}:00 - ${this.wins} clean weave${this.wins === 1 ? '' : 's'} banked` : '');
      }
      return;
    }
    this.dynGroup.visible = true;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    // Slide barriers smoothly toward their 1 Hz targets.
    if (this.shortcutT > 0) {
      this.shortcutT -= dt;
      if (this.shortcutT <= 0) { this.shortcutT = 0; if (this.sacMesh && this.sacIdx >= 0) this.sacMesh.visible = true; this.game.hud.toast('COPS RE-SEALED', 'The sacrificial barrier is back - the shortcut is closed'); }
    }
    for (let i = 0; i < GAPS; i++) {
      const g = this.gates[i];
      if (g.skipped || (i === this.sacIdx && this.sacBroken)) continue;
      if (Math.abs(g.target - g.x) > 0.02) {
        g.x += (g.target - g.x) * Math.min(1, dt * 2.2);
        if (Math.abs(g.target - g.x) < 0.02) g.x = g.target;
        if (Math.abs(g.x - g.lastX) > 0.01) {
          if (i === this.sacIdx) { this.sacMesh && this.sacMesh.position.set(CX + g.x, 0, g.z); this.sacBeam.set(CX + g.x, 0, g.z); }
          else { _m.makeTranslation(CX + g.x, 0.55, g.z); this.barriers.setMatrixAt(i, _m); }
          g.lastX = g.x;
        }
      }
    }
    this.game.frameBlips.push(this.blip);
    if (this.sacIdx >= 0 && !this.sacBroken && !this.gates[this.sacIdx].done) { this.sacBlip.x = CX + this.gates[this.sacIdx].x; this.sacBlip.z = this.gates[this.sacIdx].z; this.game.frameBlips.push(this.sacBlip); }
    // Thread / clip: crossing a gate plane inside the lane.
    for (let i = 0; i < GAPS; i++) {
      const g = this.gates[i];
      if (g.done) continue;
      if (Math.abs(p.x - CX) > 6.5) continue; // wide of the lane: not a gap, not a clip
      if (p.z <= g.z + 1.2 && p.z > g.z - 1.2) {
        if (i === this.sacIdx && !this.sacBroken) {
          if (Math.abs(p.x - (CX + g.x)) < 2.6) {
            if (Math.abs(this.game.player.vehicle?.speed ?? 0) > 10) this.onSmash(i);
            else { this.sacMesh && (this.sacMesh.visible = false); this.sacBeam.setVisible(false); this.onClip(i); }
          } else { this.sacMesh && (this.sacMesh.visible = false); this.sacBeam.setVisible(false); this.onThread(i); }
        } else if (Math.abs(p.x - (CX + g.x)) < 2.6) this.onClip(i);
        else this.onThread(i);
        if (!this.active) return;
      }
    }
    if (!this.active) return;
    if (p.z <= FINISH_Z + 4 && p.z >= FINISH_Z - 10) { this.finish(true); return; }
    // 1 Hz: slide ahead barriers, rebuild the ones behind the player.
    this.slideAcc += dt;
    if (this.slideAcc >= 1) {
      this.slideAcc = 0;
      for (const g of this.gates) {
        if (g.skipped) continue;
        if (g.z < p.z + 4) g.target = Math.max(-4.5, Math.min(4.5, g.target + (Math.random() - 0.5) * 5));
        else if (g.z > p.z + 8) g.target = (Math.random() - 0.5) * 8;
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.shortcutT > 0 ? `SHORTCUT ${Math.ceil(this.shortcutT)}s - straight! ${this.threaded}/${GAPS} gaps` : `WEAVE ${this.threaded}/${GAPS} - ${mins}:${String(secs).padStart(2, '0')} left - ${this.clips} clip${this.clips === 1 ? '' : 's'} - striped barrier: smash over 10 m/s`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCopCars();
    try { this.startRing.remove(); this.finishRing.remove(); this.cones.dispose(); this.barriers.dispose(); this.sacBeam.remove(); } catch { /* already gone */ }
    if (this.sacMesh) { this.dynGroup.remove(this.sacMesh); this.sacMesh.geometry.dispose(); this.sacMesh = null; }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    if (this.fallbackGeo) { this.fallbackGeo.dispose(); this.fallbackGeo = null; }
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).roadblockWeaver;
  }
}
