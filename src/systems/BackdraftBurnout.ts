/**
 * S1689 - Backdraft Burnout: run ahead of your own fire.
 * Afternoons (14:00-19:00) at (840, 400). Light a barrel line and the wind
 * drives the backdraft north behind you. Race the 120 m lane to the FIRE OUT
 * gantry, grab the 8 barrels ahead of the flame (6+ clears the lane and pays
 * PAY.gig; each barrel pays PAY.job). The flame is caught up with 1 Hz: it
 * costs 10 s and pushes the fire back. One burnout car, one barrel batch,
 * one flame mesh, one blip. Show spot: 840,2,411,16,840,2,400.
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

const CX = 840, START_Z = 400, FINISH_Z = 280; // 120 m lane, north (-z)
const NEAR = 300;
const DURATION = 240; // 4 minutes
const NEED = 6, TOTAL = 8;
const OPEN_H = 14, CLOSE_H = 19;
const _m = new THREE.Matrix4();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class BackdraftBurnout implements System {
  static anchor = { x: CX, z: START_Z, r: 140 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private startRing!: InstHandle;
  private flameRing!: InstHandle;
  private finishRing!: InstHandle;
  private barrels!: InstBatch;
  private cones!: InstBatch;
  private flameMat = mats.uniqueBasic({ color: 0xff6a1a, transparent: true, opacity: 0.78, depthWrite: false });
  private flameGeo = new THREE.ConeGeometry(3.4, 5.2, 12);
  private flame: THREE.Mesh;
  private blip: Blip = { x: CX, z: START_Z, color: '#ff5a2a', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private flameZ = START_Z;
  private caught = 0;
  private collected = 0;
  private runs = 0;
  private cooldown = 0;
  private acc = 0; // 1 Hz flame-catch accumulator
  private car: Vehicle | null = null;
  private fallbackCar: THREE.Mesh | null = null;
  private fallbackGeo: THREE.BufferGeometry | null = null;
  private barrelDone: boolean[] = [];

  constructor(private game: Game) {
    (game as any).backdraftBurnout = this;
    this.group.name = 'backdraft-burnout';
    this.dynGroup.name = 'backdraft-burnout-dyn';
    this.dynGroup.visible = false;
    this.flame = new THREE.Mesh(this.flameGeo, this.flameMat);
    this.flame.name = 'backdraft-flame';
    this.flame.castShadow = false;
    this.flame.position.set(CX, 2.6, START_Z);
    this.flame.visible = false;
    this.dynGroup.add(this.flame);
    this.build();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: START_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.finishRing = inst.add('ring', { x: CX, y: 0.06, z: FINISH_Z, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.flameRing = inst.add('ring', { x: CX, y: 0.06, z: START_Z, scale: 4.5, color: 0xff4400, owner: this.dynGroup, visible: false });
    this.cones = inst.batch(prop('coneUnit'), 20, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    this.placeCones();
    this.barrels = inst.batch('box', TOTAL, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(0.72, 0.95, 0.72), color: 0xc8432a });
    this.placeBarrels();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9ad;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'backdraft-burnout', name: 'BACKDRAFT', glyph: 'F', bg: '#8a2a12',
        rows: () => [
          { t: 'Backdraft Burnout', s: this.active ? `${this.collected}/${TOTAL} barrels - ${Math.ceil(Math.max(0, this.timeLeft))}s left - outrun the flame` : `${OPEN_H}:00-${CLOSE_H}:00 - 6 barrels clears the lane, +${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Light the line', s: this.active ? 'Burnout live' : `Each barrel +${PAY.job} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    // Start dressing faces south (+z) toward the show spot at z=411.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: START_Z, text: 'FIRE', color: 0xff5a2a });
    props.add(this.group, 'barrels', { x: CX + 8.5, z: START_Z + 6, rotY: -0.25, color: 0xc8432a });
    props.add(this.group, 'crates', { x: CX - 9, z: START_Z + 6, rotY: 0.3 });
    props.add(this.group, 'lamp', { x: CX - 8, z: START_Z + 4 });
    props.add(this.group, 'barrier', { x: CX - 5.5, z: START_Z + 4.5, rotY: 0.12, color: 0xd8452f });
    props.add(this.group, 'barrier', { x: CX + 5.5, z: START_Z + 4.5, rotY: -0.1, color: 0xf2f2f2 });
    props.add(this.group, 'gantry', { x: CX, z: FINISH_Z, text: 'FIRE OUT', color: 0x3cdc5a });
    props.add(this.group, 'floodlight', { x: CX + 9, z: FINISH_Z + 3, rotY: -0.4 });
    // Merged start-frame: two posts + crossbar with a hot trim strip, one mesh.
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex)); };
    push(new THREE.BoxGeometry(0.35, 4.4, 0.35), 0x3a3f46, CX - 3.2, 2.2, START_Z + 3);
    push(new THREE.BoxGeometry(0.35, 4.4, 0.35), 0x3a3f46, CX + 3.2, 2.2, START_Z + 3);
    push(new THREE.BoxGeometry(6.8, 0.35, 0.35), 0x22262e, CX, 4.35, START_Z + 3);
    push(new THREE.BoxGeometry(6.8, 0.12, 0.12), 0xff5a2a, CX, 4.05, START_Z + 2.8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
      mesh.name = 'backdraft-start-frame'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private placeCones() {
    let i = 0;
    for (let k = 0; k < 10 && i < 20; k++) {
      _m.makeTranslation(CX - 4.8, 0, START_Z - 4 - k * 12); this.cones.setMatrixAt(i, _m); this.cones.setColorAt(i, new THREE.Color(0xf0621c)); i++;
      _m.makeTranslation(CX + 4.8, 0, START_Z - 10 - k * 12); this.cones.setMatrixAt(i, _m); this.cones.setColorAt(i, new THREE.Color(0xf2f2f2)); i++;
    }
  }

  private barrelPos(i: number): [number, number] {
    return [CX + (i % 2 === 0 ? -3.5 : 3.5), START_Z - 14 - i * 14];
  }

  private placeBarrels() {
    for (let i = 0; i < TOTAL; i++) {
      const [x, z] = this.barrelPos(i);
      _m.makeTranslation(x, 0.55, z);
      this.barrels.setMatrixAt(i, _m);
      this.barrels.setColorAt(i, new THREE.Color(i % 2 ? 0x2f6f9f : 0xc8432a));
    }
  }

  private carKind(): string { return 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan'; }

  private spawnCar(): void {
    this.clearCar();
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c: number) => Vehicle) | undefined;
    if (typeof spawn === 'function') {
      try {
        const v = spawn.call(this.game, this.carKind(), new THREE.Vector3(CX, 0.9, START_Z + 4), Math.PI, 0xd83a1a);
        v.input.handbrake = true;
        this.car = v;
        return;
      } catch { /* fall through to the local burnout car */ }
    }
    if (!this.fallbackGeo) {
      const parts: THREE.BufferGeometry[] = [];
      const push = (g: THREE.BufferGeometry, hex: number, px: number, py: number, pz: number) => { g.translate(px, py, pz); parts.push(tint(g.toNonIndexed(), hex)); };
      push(new THREE.BoxGeometry(1.8, 0.55, 4.3), 0xd83a1a, 0, 0.55, 0);
      push(new THREE.BoxGeometry(1.6, 0.5, 2.1), 0x181c22, 0, 1.05, -0.2);
      push(new THREE.BoxGeometry(1.9, 0.18, 4.5), 0x0d0f12, 0, 0.25, 0);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.fallbackGeo = geo;
    }
    this.fallbackCar = new THREE.Mesh(this.fallbackGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    this.fallbackCar.position.set(CX, 0, START_Z + 4);
    this.fallbackCar.rotation.y = Math.PI;
    this.fallbackCar.castShadow = false;
    this.dynGroup.add(this.fallbackCar);
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.fallbackCar) { this.dynGroup.remove(this.fallbackCar); this.fallbackCar = null; }
  }

  start() { this.startRun(true); }

  private startRun(force: boolean) {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('BURNOUT CLOSED', `Backdraft Burnouts run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!force) {
      const p = this.game.player.position;
      if (Math.hypot(p.x - CX, p.z - START_Z) > 8) { this.game.hud.toast('BACKDRAFT BURNOUT', 'Go to the FIRE neon at the blip first'); return; }
    }
    this.active = true;
    this.timeLeft = DURATION; this.flameZ = START_Z; this.collected = 0; this.caught = 0; this.acc = 0;
    this.barrelDone = new Array(TOTAL).fill(false);
    this.dynGroup.visible = true;
    for (let i = 0; i < TOTAL; i++) this.barrels.handles[i]?.setVisible(true);
    this.spawnCar();
    this.flame.visible = true;
    this.flame.position.set(CX, 2.6, this.flameZ);
    this.flameRing.set(CX, 0.06, this.flameZ, 4.5);
    this.flameRing.setVisible(true);
    this.blip.x = CX; this.blip.z = FINISH_Z; this.blip.color = '#ff5a2a'; this.blip.size = 10;
    this.game.bus.emit('mission', { kind: 'start', id: 'backdraft-burnout', text: `Light the line - grab ${NEED} of ${TOTAL} barrels ahead of the backdraft` });
    this.game.bus.emit('explosion', { position: new THREE.Vector3(CX, 0.6, START_Z), radius: 4 });
    this.game.hud.toast('BACKDRAFT LIT!', `Race north - ${NEED} barrels pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/explosion_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, START_Z) }); } catch { /* optional */ }
  }

  private collect(i: number) {
    this.barrelDone[i] = true;
    this.collected++;
    this.barrels.handles[i]?.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'backdraft barrel' });
    try { this.game.wanted?.addHeat(8); } catch { /* heat optional */ }
    this.game.hud.toast('BARREL SECURED!', `${this.collected}/${TOTAL} - +${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private onCatch() {
    this.caught++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.flameZ = this.game.player.position.z + 22; // fire shoved back behind the player
    try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
    this.game.hud.toast('BACKDRAFT CAUGHT YOU!', '-10 s - the fire is shoved back behind you');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.timeLeft <= 0) this.finish(false);
  }

  private finish(ok: boolean) {
    this.runs++;
    if (ok && this.collected >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'backdraft burnout cleared' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'backdraft-burnout', text: `${this.collected}/${TOTAL} barrels - lane cleared, +${PAY.gig} dollars` });
      this.game.hud.toast('LANE CLEARED!', `${this.collected}/${TOTAL} barrels - +${PAY.gig} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'backdraft-burnout', text: ok ? `Only ${this.collected}/${TOTAL} barrels - ${NEED} clears the lane` : 'Out of time - the backdraft wins' });
      this.game.hud.toast('BURNOUT OVER', ok ? `${this.collected}/${TOTAL} barrels - needed ${NEED}` : `Out of time - ${this.collected}/${TOTAL} barrels`);
    }
    this.stop();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.clearCar();
    this.dynGroup.visible = false;
    this.flame.visible = false;
    this.flameRing.setVisible(false);
    this.setHud('');
    this.cooldown = 15;
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible || this.dynGroup.visible,
      open: this.open(), collected: this.collected, total: TOTAL, need: NEED,
      caught: this.caught, flameZ: Math.round(this.flameZ * 10) / 10,
      timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      runs: this.runs, hasCar: !!this.car, fallbackCar: !!this.fallbackCar, x: CX, z: START_Z,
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
        if (!this.game.dead && Math.hypot(p.x - CX, p.z - START_Z) < 8) {
          if (this.open() && this.cooldown <= 0) {
            (this.game as any).interact?.offer({
              id: 'backdraft-burnout-start', x: CX, y: 1, z: START_Z, r: 8, priority: 4, vehicleOk: true,
              label: `Light the line - ${NEED} barrels clears the lane, +${PAY.gig} dollars`,
              act: () => this.startRun(false),
            });
          } else {
            this.setHud(this.open() ? `BACKDRAFT BURNOUT - relighting (${Math.ceil(Math.max(0, this.cooldown))}s)` : `BACKDRAFT BURNOUT - ${OPEN_H}:00-${CLOSE_H}:00 - the line is cold`);
          }
        } else this.setHud(camNear ? `BACKDRAFT BURNOUT - ${OPEN_H}:00-${CLOSE_H}:00 - ${this.runs} run${this.runs === 1 ? '' : 's'} done` : '');
      }
      return;
    }
    this.dynGroup.visible = true;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    // Flame creeps north behind the player: faster when they are far ahead,
    // slower when close, so the gap is a live pressure rather than a wall.
    const gap = this.flameZ - p.z;
    const speed = gap > 40 ? 8.5 : gap > 12 ? 6.5 : 5;
    this.flameZ = Math.max(FINISH_Z + 3, this.flameZ - speed * Math.min(dt, 0.05));
    const pulse = 1 + Math.sin(this.game.time * 9) * 0.08;
    this.flame.position.set(CX, 2.6, this.flameZ);
    this.flame.scale.set(1.25 * pulse, pulse, 1.25 * pulse);
    this.flameMat.opacity = 0.68 + Math.sin(this.game.time * 11) * 0.1;
    this.flameRing.set(CX, 0.06, this.flameZ, 4.5 * pulse);
    this.flameRing.setColor(0xff4400);
    this.flameRing.setVisible(true);
    this.game.frameBlips.push(this.blip);
    // Barrels: grab them before the flame does.
    for (let i = 0; i < TOTAL; i++) {
      if (this.barrelDone[i]) continue;
      const [x, z] = this.barrelPos(i);
      const dx = p.x - x, dz = p.z - z;
      if (dx * dx + dz * dz < 16) this.collect(i);
    }
    if (!this.active) return;
    if (p.z <= FINISH_Z + 5) { this.finish(this.collected >= NEED); return; }
    // 1 Hz: backdraft catch check.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.flameZ - p.z < 4) this.onCatch();
    }
    if (!this.active) return;
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`BACKDRAFT ${this.collected}/${TOTAL} - ${mins}:${String(secs).padStart(2, '0')} left - flame ${Math.max(0, Math.round(gap))} m behind - ${NEED} clears the lane`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCar();
    try { this.startRing.remove(); this.finishRing.remove(); this.flameRing.remove(); this.cones.dispose(); this.barrels.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    this.flameGeo.dispose();
    this.flameMat.dispose();
    if (this.fallbackGeo) { this.fallbackGeo.dispose(); this.fallbackGeo = null; }
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).backdraftBurnout;
  }
}
