// Idle view: a FLATBED HOOK sign, one lamp and a parked flatbed at (69, -287); frames, cones, rings and car shells show only during a heist.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 69, CZ = -287, NEAR = 400;
const CLAIM_X = CX, CLAIM_Z = CZ; // west pavement of the x=82 road, 13 m off the centre line
const HEIST_TIME = 240, HOLD = 1.5, RESET_EVERY = 30, RESET_WINDOW = 5, RESET_COST = 10, SPOT_COST = 10;
const ROPE = 6, SNAP = 18, CALM_DEG = 15, WILD_DEG = 30, DROP_SPEED = 3;
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _to = new THREE.Vector3(), _pull = { x: 0, y: 0, z: 0 }, _rPull = { x: 0, y: 0, z: 0 };
const SPOTS: { x: number; z: number }[] = [
  { x: CX, z: -282 }, { x: CX, z: -273 }, { x: CX, z: -264 }, { x: CX, z: -255 },
]; // all on the west pavement, 13 m from the x=82 centre line
const CAR_KINDS = ['sedan', 'suv', 'van', 'sports'];
const FLATBED_KINDS = ['truck-flat', 'delivery-flat'];
const SHELL_COLORS = [0xd8121f, 0x2a6fd8, 0xe8e8e8, 0x2e8b57];
const BED_SLOTS = [-2.4, -0.8, 0.8, 2.4];

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  parts.push(g);
  return g;
}

export class FlatbedHookHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private parked: Vehicle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle | null = null;
  private spotRings: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffb13f', size: 9 };
  private watcher: CharacterModel | null = null;
  private watcherPos = new THREE.Vector3(CX - 4, 0, CZ + 4);
  private watcherDir = 1;
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private resetIn = RESET_EVERY;
  private resetLeft = 0;
  private spotCd = 0;
  private hooked = 0;
  private flatbed: Vehicle | null = null;
  private claimed: Vehicle | null = null;
  private targets: Vehicle[] = [];
  private shells: THREE.Group[] = [];
  private towing = false;
  private load: Vehicle | null = null;
  private swing = 0;
  private swingSmooth = 0;
  private wildDrops = 0;
  private ropeGeo: THREE.BufferGeometry | null = null;
  private ropeMat: THREE.LineBasicMaterial | null = null;
  private rope: THREE.Line | null = null;

  constructor(private game: Game) {
    (game as any).flatbedHookHeist = this;
    this.group.name = 'flatbed-hook-heist';
    this.dyn.name = 'flatbed-hook-heist-dyn';
    this.dyn.visible = false;
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.build();
    this.spawnParkedFlatbed();
    this.ropeGeo = new THREE.BufferGeometry();
    this.ropeGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.ropeMat = new THREE.LineBasicMaterial({ color: 0xffb13f });
    this.rope = new THREE.Line(this.ropeGeo, this.ropeMat);
    this.rope.frustumCulled = false;
    this.rope.visible = false;
    this.group.add(this.rope);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffb13f, owner: this.dyn, visible: false });
    for (const s of SPOTS) this.spotRings.push(inst.add('ringThin', { x: s.x, y: 0.06, z: s.z, scale: 3, color: 0x777777, owner: this.dyn, visible: false }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      this.watcher = new CharacterModel(MODELS.man);
      this.watcher.applyLook(randomLook('worker', false, () => 0.41));
      this.watcher.object.position.copy(this.watcherPos);
      this.watcher.whenReady.then(() => this.watcher?.play('walk', 0)).catch(() => {});
      this.group.add(this.watcher.object);
    } catch { this.watcher = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'flatbed', name: 'FLATBED', glyph: 'F', bg: '#7a5a12',
          rows: () => [
            { t: 'Flatbed Hook Heist', s: this.active ? `Car ${this.idx + 1} of 4 - ${Math.ceil(this.timeLeft)}s left` : `Open 18:00-02:00 - finish ${PAY.heist} dollars`, c: '#ffd98a' },
            { t: 'Drive a flatbed', s: 'Hook 4 blipped cars onto the bed', act: () => { /* blip marks the row */ } },
          ],
        });
      } catch {}
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 || h < 2;
  }

  private isFlatbed(v: Vehicle | null): boolean {
    return !!v && !v.destroyed && FLATBED_KINDS.includes(v.kind) && v.kind in VEHICLE_SPECS;
  }

  private flatbedKind(): string {
    for (const k of FLATBED_KINDS) if (k in VEHICLE_SPECS) return k;
    return 'truck' in VEHICLE_SPECS ? 'truck' : 'van';
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    for (const s of SPOTS) {
      box(parts, 5.4, 0.12, 0.3, s.x - 1.6, 0.06, s.z - 2.6);
      box(parts, 5.4, 0.12, 0.3, s.x - 1.6, 0.06, s.z + 2.6);
      box(parts, 0.3, 0.12, 5.4, s.x - 4.3, 0.06, s.z);
      box(parts, 0.3, 0.12, 5.4, s.x + 1.1, 0.06, s.z);
      box(parts, 0.4, 1.1, 0.4, s.x - 4.3, 0.55, s.z - 2.6);
      box(parts, 0.4, 1.1, 0.4, s.x + 1.1, 0.55, s.z + 2.6);
    }
    box(parts, 0.4, 1.3, 0.4, CX - 4.3, 0.65, CZ - 4.5);
    box(parts, 0.4, 1.3, 0.4, CX + 1.1, 0.65, CZ - 4.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd9a13a, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.dyn.add(mesh);
    }
    const cones: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const c = new THREE.ConeGeometry(0.35, 0.9, 10).toNonIndexed();
      c.translate(CX - 5.4, 0.45, CZ + 2 + i * 6);
      cones.push(c);
    }
    const cGeo = mergeGeometries(cones, false);
    cones.forEach((g) => g.dispose());
    if (cGeo) {
      this.geos.push(cGeo);
      const cm = new THREE.Mesh(cGeo, mats.std({ color: 0xff6a1a, roughness: 0.6 }));
      cm.castShadow = false;
      cm.matrixAutoUpdate = false; cm.updateMatrix();
      this.dyn.add(cm);
    }
    props.add(this.group, 'sign', { x: CX, z: CZ - 5, text: 'FLATBED\nHOOK', color: 0xffb13f });
    props.add(this.group, 'lamp', { x: CX - 5, z: CZ - 3 });
  }

  private spawnParkedFlatbed() {
    try {
      const v = this.game.spawnVehicle(this.flatbedKind(), new THREE.Vector3(CLAIM_X, 0.9, CLAIM_Z), 0, 0xcc7a30);
      v.input.handbrake = true;
      this.parked = v;
    } catch { /* no flatbed kind: claim spawns one on demand */ }
  }

  private claimFlatbed() {
    for (const v of this.game.vehicles) {
      if (this.isFlatbed(v) && (v.position.x - CX) ** 2 + (v.position.z - CZ) ** 2 < 400) {
        this.game.hud.toast('FLATBED READY', 'Get in it and start the heist');
        return;
      }
    }
    try {
      const v = this.game.spawnVehicle(this.flatbedKind(), new THREE.Vector3(CLAIM_X, 0.9, CLAIM_Z), 0, 0xff8a1e);
      v.input.handbrake = true;
      this.claimed = v;
      this.game.hud.toast('FLATBED CLAIMED', 'Drive it to the blipped row - start the heist');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    } catch { this.game.hud.toast('NO FLATBED', 'No flatbed kind available right now'); }
  }

  private start(flatbed: Vehicle) {
    if (this.active || !this.open() || !this.isFlatbed(flatbed)) return;
    this.flatbed = flatbed;
    if (this.parked === flatbed) this.parked = null;
    this.dyn.visible = true;
    this.active = true; this.idx = 0; this.hooked = 0; this.wildDrops = 0;
    this.towing = false; this.load = null; this.swing = 0; this.swingSmooth = 0;
    this.timeLeft = HEIST_TIME; this.resetIn = RESET_EVERY; this.resetLeft = 0; this.spotCd = 0;
    this.targets.length = 0;
    for (let i = 0; i < SPOTS.length; i++) {
      const kind = CAR_KINDS[i] in VEHICLE_SPECS ? CAR_KINDS[i] : 'sedan';
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(SPOTS[i].x, 0.9, SPOTS[i].z), Math.PI / 2, SHELL_COLORS[i]);
        v.input.handbrake = true;
        this.targets.push(v);
      } catch { /* fewer targets still playable via count guard */ }
    }
    if (!this.targets.length) { this.active = false; this.flatbed = null; this.dyn.visible = false; return; }
    for (let i = 0; i < this.spotRings.length; i++) this.spotRings[i].setVisible(i === 0);
    this.game.bus.emit('mission', { kind: 'start', id: 'flatbed-hook-heist', text: 'Hook 4 cars onto the flatbed in 4 minutes' });
    this.game.bus.emit('crime', { kind: 'flatbed-hook-heist', heat: 50, position: this.game.player.position.clone() });
    this.game.hud.toast('HOOK HEIST', 'Hook a car, tow it back calmly - swing under 15 degrees pays best');
  }

  private makeShell(color: number): THREE.Group {
    const g = new THREE.Group();
    const bodyGeo = new THREE.BoxGeometry(1.8, 0.55, 4.2);
    const cabGeo = new THREE.BoxGeometry(1.6, 0.5, 2.1);
    const body = new THREE.Mesh(bodyGeo, mats.std({ color, roughness: 0.4, metalness: 0.5 }));
    body.position.y = 0.55; body.castShadow = false;
    const cab = new THREE.Mesh(cabGeo, mats.std({ color: 0x16222e, roughness: 0.25, metalness: 0.6 }));
    cab.position.set(0, 1.05, -0.3); cab.castShadow = false;
    g.add(body, cab);
    return g;
  }

  private hook() {
    if (!this.active || this.towing || this.idx >= this.targets.length) return;
    const v = this.targets[this.idx];
    const spot = SPOTS[this.idx];
    if (!v || v.destroyed || !this.game.vehicles.includes(v)) { this.idx++; this.syncSpotRings(); return; }
    this.towing = true;
    this.load = v;
    this.swing = 0; this.swingSmooth = 0;
    try { v.body.wakeUp(); } catch {}
    if (this.rope) this.rope.visible = true;
    if (this.resetLeft > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - RESET_COST);
      this.game.hud.toast('LOCK RESET', `-${RESET_COST} seconds - hooked mid-reset`);
    } else {
      this.game.hud.toast('HOOKED ON ROPE', `Car ${this.idx + 1} of 4 - tow it back to the ring, keep the swing under ${CALM_DEG} degrees`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_light_003.ogg', { volume: 0.45, position: new THREE.Vector3(spot.x, 1, spot.z) });
  }

  private drop() {
    if (!this.active || !this.towing || !this.load || this.idx >= this.targets.length) return;
    const v = this.load;
    const deg = Math.round(this.swingSmooth);
    const flat = this.flatbed;
    this.towing = false;
    this.load = null;
    if (this.rope) this.rope.visible = false;
    try { if (!v.destroyed && this.game.vehicles.includes(v)) this.game.removeVehicle(v); } catch {}
    if (flat && !flat.destroyed && this.game.vehicles.includes(flat)) {
      const shell = this.makeShell(SHELL_COLORS[this.idx % SHELL_COLORS.length]);
      shell.position.set(0, 1.5, BED_SLOTS[this.idx % BED_SLOTS.length]);
      flat.mesh.add(shell);
      this.shells.push(shell);
    }
    this.hooked++;
    this.idx++;
    this.syncSpotRings();
    if (deg < CALM_DEG) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'calm flatbed drop' });
      this.game.wanted.addHeat(20);
      this.game.hud.toast('CALM DROP', `Swing ${deg} degrees - +${PAY.job} dollars`);
    } else if (deg <= WILD_DEG) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wobbly flatbed drop' });
      this.game.wanted.addHeat(20);
      this.game.hud.toast('WOBBLY DROP', `Swing ${deg} degrees - only +${PAY.petty} dollars`);
    } else {
      this.wildDrops++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('SWING OVER 30', `Swing ${deg} degrees - +25 heat, -10 seconds`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_light_003.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.idx >= this.targets.length) this.finish(true);
  }

  fixedUpdate(dt: number) {
    const fb = this.flatbed, load = this.load;
    if (!this.active || !this.towing || !fb || !load || fb.destroyed || load.destroyed || !this.game.vehicles.includes(fb) || !this.game.vehicles.includes(load)) {
      if (this.towing) { this.towing = false; this.load = null; if (this.rope) this.rope.visible = false; }
      return;
    }
    const a = fb.position, b = load.position;
    const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
    const len = Math.hypot(dx, dy, dz);
    if (len > SNAP) {
      this.towing = false; this.load = null;
      if (this.rope) this.rope.visible = false;
      try { load.body.wakeUp(); } catch {}
      this.game.hud.toast('ROPE SNAPPED', 'Hook the car again - do not outrun the rope');
      return;
    }
    fb.forward(_fwd);
    _right.set(1, 0, 0).applyQuaternion(fb.quaternion);
    _to.set(dx, 0, dz);
    const lat = Math.abs(_to.dot(_right));
    const back = -_to.dot(_fwd);
    this.swing = back > 0.5 ? Math.min(60, Math.atan2(lat, back) * 180 / Math.PI) : Math.min(60, 45 + lat * 4);
    const still = Math.abs(fb.speed) < 0.8; // a truck that stands lets its load hang quiet again
    if (still) this.swing = 0;
    this.swingSmooth += (this.swing - this.swingSmooth) * Math.min(1, dt * (still ? 1.2 : 6));
    if (len <= ROPE) return;
    const lb = load.body, fbBody = fb.body;
    try { lb.wakeUp(); } catch { return; }
    const cv = lb.linvel(), vv = fbBody.linvel();
    const apart = ((vv.x - cv.x) * dx + (vv.y - cv.y) * dy + (vv.z - cv.z) * dz) / len;
    const mass = Math.max(300, load.spec.mass);
    const jMag = Math.min(mass * 12 * dt, ((len - ROPE) * 3 + Math.max(0, apart) * 0.6) * mass * dt);
    _pull.x = dx / len * jMag; _pull.y = dy / len * jMag; _pull.z = dz / len * jMag;
    lb.applyImpulse(_pull, true);
    const backRatio = mass / Math.max(300, fb.spec.mass);
    _rPull.x = -dx / len * jMag * backRatio; _rPull.y = 0; _rPull.z = -dz / len * jMag * backRatio;
    fbBody.applyImpulse(_rPull, true);
  }

  private syncSpotRings() {
    for (let i = 0; i < this.spotRings.length; i++) this.spotRings[i].setVisible(i === this.idx);
  }

  private clearTargets() {
    this.towing = false; this.load = null; this.swing = 0; this.swingSmooth = 0;
    if (this.rope) this.rope.visible = false;
    for (const v of this.targets) {
      try { if (!v.destroyed && this.game.player.vehicle !== v && this.game.vehicles.includes(v)) this.game.removeVehicle(v); } catch {}
    }
    this.targets.length = 0;
    for (const s of this.shells) {
      s.parent?.remove(s);
      s.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    }
    this.shells.length = 0;
    this.flatbed = null;
    this.dyn.visible = false;
    if (this.ring) this.ring.setVisible(false);
    for (const r of this.spotRings) r.setVisible(false);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'flatbed-hook-heist' });
      if (this.wildDrops === 0) {
        this.game.bus.emit('cash', { amount: PAY.heist, reason: 'flatbed hook heist' });
        this.game.hud.toast('HEIST BANKED', `All 4 cars delivered, none over ${WILD_DEG} degrees - +${PAY.heist} dollars`);
      } else {
        this.game.hud.toast('HEIST DONE', `All 4 delivered - no heist bonus (${this.wildDrops} wild drop${this.wildDrops === 1 ? '' : 's'})`);
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'flatbed-hook-heist' });
      this.game.hud.toast('HEIST FAILED', 'The row goes quiet - try again at night');
    }
    this.clearTargets();
    this.setHud('');
  }

  busy() { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!this.active) {
      if (!this.open()) {
        if (near) this.setHud('FLATBED HOOK HEIST - open 18:00 to 02:00');
        else this.setHud('');
        return;
      }
      if (near) this.setHud(`FLATBED HOOK HEIST - finish pays ${PAY.heist} dollars`);
      const inFlatbed = this.isFlatbed(this.game.player.vehicle);
      if (this.ring) this.ring.set(inFlatbed ? CX : CLAIM_X, 0.06, inFlatbed ? CZ : CLAIM_Z, 4);
      if (near && !this.game.dead && inFlatbed && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        interact?.offer({
          id: 'flatbed-hook-start', x: CX, y: 1, z: CZ, r: 12, priority: 5, vehicleOk: true,
          label: `Start hook heist - 4 cars, ${PAY.heist} dollars`,
          act: () => this.start(this.game.player.vehicle!),
        });
      } else if (near && !this.game.dead && !this.game.player.vehicle && (p.x - CLAIM_X) ** 2 + (p.z - CLAIM_Z) ** 2 < 144) {
        interact?.offer({
          id: 'flatbed-claim', x: CLAIM_X, y: 1, z: CLAIM_Z, r: 12, priority: 4,
          label: 'Take the flatbed - hook 4 cars',
          act: () => this.claimFlatbed(),
        });
      }
      if (this.watcher && near) this.patrolWatcher(dt);
      return;
    }
    if (!this.flatbed || this.flatbed.destroyed || !this.game.vehicles.includes(this.flatbed)) { this.finish(false); return; }
    this.timeLeft -= dt;
    if (this.resetLeft > 0) {
      this.resetLeft -= dt;
      if (this.resetLeft <= 0) { this.resetLeft = 0; this.resetIn = RESET_EVERY; }
    } else {
      this.resetIn -= dt;
      if (this.resetIn <= 0) { this.resetLeft = RESET_WINDOW; this.resetIn = RESET_EVERY; this.game.hud.toast('HOOK LOCK RESETTING', `${RESET_WINDOW}s - a hook now costs ${RESET_COST}s`); }
    }
    const cur = SPOTS[this.idx];
    if (this.towing && this.flatbed && this.load && near) {
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      if (this.ring) this.ring.set(CX, 0.06, CZ, 4);
      this.updateRope();
      const deg = Math.round(this.swingSmooth);
      if (this.game.player.vehicle === this.flatbed && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81 && Math.abs(this.flatbed.speed) < DROP_SPEED) {
        interact?.offer({
          id: 'flatbed-drop', x: CX, y: 1, z: CZ, r: 9, priority: 7, hold: 1, vehicleOk: true,
          label: `Drop car - swing ${deg} degrees${deg < CALM_DEG ? `, ${PAY.job} dollars` : deg <= WILD_DEG ? `, ${PAY.petty} dollars` : ' - over 30, +25 heat!'} - hold to unload`,
          act: () => this.drop(),
        });
      }
    } else if (cur && near) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.game.frameBlips.push(this.blip);
      if (this.ring) this.ring.set(cur.x, 0.06, cur.z, 3);
      if (this.game.player.vehicle === this.flatbed && !this.game.dead && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 36) {
        interact?.offer({
          id: `flatbed-hook-${this.idx}`, x: cur.x, y: 1, z: cur.z, r: 6, priority: 6, hold: HOLD, vehicleOk: true,
          label: `Hook car ${this.idx + 1} of 4 - hold to work${this.resetLeft > 0 ? ' (lock resetting!)' : ''}`,
          act: () => this.hook(),
        });
      }
    }
    if (this.watcher && near) {
      this.patrolWatcher(dt);
      this.spotCd = Math.max(0, this.spotCd - dt);
      if (this.spotCd <= 0 && (p.x - this.watcherPos.x) ** 2 + (p.z - this.watcherPos.z) ** 2 < 9) {
        this.spotCd = 5;
        this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
        this.game.wanted.addHeat(30);
        this.game.hud.toast('TOW WATCHER SPOTTED YOU', `-${SPOT_COST} seconds - break line of sight`);
      }
    }
    this.setHud(this.towing
      ? `TOWING - swing ${Math.round(this.swingSmooth)} degrees - ${Math.ceil(this.timeLeft)}s - stop in the ring, let it hang quiet, then drop`
      : `FLATBED HOOK HEIST - car ${Math.min(4, this.idx + 1)}/4 delivered ${this.hooked} - ${Math.ceil(this.timeLeft)}s${this.resetLeft > 0 ? '  LOCK RESETTING' : ''}`);
    if (this.timeLeft <= 0) this.finish(false);
  }

  private updateRope() {
    if (!this.ropeGeo || !this.flatbed || !this.load) return;
    this.flatbed.forward(_fwd);
    const attr = this.ropeGeo.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    arr[0] = this.flatbed.position.x - _fwd.x * 4.5; arr[1] = this.flatbed.position.y + 1.1; arr[2] = this.flatbed.position.z - _fwd.z * 4.5;
    arr[3] = this.load.position.x; arr[4] = this.load.position.y + 0.8; arr[5] = this.load.position.z;
    attr.needsUpdate = true;
  }

  private patrolWatcher(dt: number) {
    if (!this.watcher) return;
    this.watcherPos.z += this.watcherDir * dt * 2.6;
    if (this.watcherPos.z > CZ + 34) this.watcherDir = -1;
    if (this.watcherPos.z < CZ + 2) this.watcherDir = 1;
    this.watcher.object.position.set(this.watcherPos.x, 0, this.watcherPos.z);
    this.watcher.object.rotation.y = this.watcherDir > 0 ? Math.PI : 0;
    const cam = this.game.gfx.camera.position;
    if (Math.abs(cam.x - this.watcherPos.x) < 130 && Math.abs(cam.z - this.watcherPos.z) < 130) this.watcher.update(dt);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, hooked: this.hooked, towing: this.towing, swing: Math.round(this.swingSmooth), timeLeft: Math.ceil(this.timeLeft), targets: this.targets.length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearTargets();
    if (this.claimed && !this.claimed.destroyed && this.game.player.vehicle !== this.claimed && this.game.vehicles.includes(this.claimed)) {
      try { this.game.removeVehicle(this.claimed); } catch {}
    }
    this.claimed = null;
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked && this.game.vehicles.includes(this.parked)) {
      try { this.game.removeVehicle(this.parked); } catch {}
    }
    this.parked = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.ropeGeo?.dispose();
    this.ropeMat?.dispose();
    this.ropeGeo = null; this.ropeMat = null; this.rope = null;
    this.ring?.remove();
    for (const r of this.spotRings) r.remove();
    this.hud?.remove();
    delete (this.game as any).flatbedHookHeist;
  }
}
