import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Siren Jukebox (S1414): heat is the fuel, lights are the score. The fun is G3
// push your luck: weave the ring loop on the 246 / 164 / 328 roads for 3 minutes.
// Each ring banks PAY.petty and adds heat; ambient heat climbs hands-free, so the
// wanted level (and the number of cop cars in the light show) rises while you
// drive. Reach 3 stars and finish clean for PAY.big - but hold 5 stars for 5
// seconds and a cop stops the show: -10 s and the pot is gone.
const CX = 257, CZ = 205; // start pad: the jukebox booth on the east pavement, 11 m off the x=246 road
const NEAR = 320;
const SHOW_S = 180, OPEN_H = 18, CLOSE_H = 23, HIT_R = 4.5;
const MAX_COPS = 4, STOP_S = 5, STOP_COST = 10, STOP_GRACE = 15;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

// Perimeter loop on real roads (multiples of 82), about 20 m between rings.
function buildLoop(): { x: number; z: number }[] {
  const pts: { x: number; z: number }[] = [];
  for (let x = 246; x <= 328; x += 20) pts.push({ x, z: 243 });
  for (let z = 226; z >= 176; z -= 20) pts.push({ x: 325, z });
  for (let x = 308; x >= 246; x -= 20) pts.push({ x, z: 167 });
  for (let z = 186; z <= 226; z += 20) pts.push({ x: 249, z });
  return pts;
}

const LOOP = buildLoop();
const COP_SPOTS = [
  { x: 258, z: 184, yaw: 0 }, { x: 258, z: 204, yaw: Math.PI },
  { x: 258, z: 222, yaw: 0 }, { x: 258, z: 240, yaw: Math.PI },
];
const DISPLAY_SPOTS = [
  { x: 258, z: 176, yaw: 0 }, { x: 258, z: 196, yaw: Math.PI },
  { x: 258, z: 214, yaw: 0 }, { x: 258, z: 234, yaw: Math.PI },
];

interface DisplayCar { mesh: THREE.Mesh; red: InstHandle; blue: InstHandle; }

export class SirenJukebox implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private stage = new THREE.Group(); // jukebox booth: run only
  private restRing!: InstHandle;
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private pot = 0;
  private ringsHit = 0;
  private ringIdx = 0;
  private peakStars = 0;
  private stopT = 0;
  private graceT = 0;
  private stoppedOnce = false;
  private hzAcc = 0;
  private lastFlash = -1;
  private recordMesh: THREE.Mesh | null = null;
  private bubbles: InstBatch | null = null;
  private tubeMats: THREE.MeshStandardMaterial[] = [];
  private cars: Vehicle[] = [];
  private display: DisplayCar[] = [];
  private rings: InstBatch | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3355', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).sirenJukebox = this;
    this.group.name = 'siren-jukebox';
    game.gfx.scene.add(this.group);
    // At rest: only one SIREN sign + one ring (257, 205). Booth, display cars and cops are run only.
    this.stage.name = 'siren-jukebox-stage';
    this.stage.visible = false;
    this.group.add(this.stage);
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: -Math.PI / 2, text: 'SIREN', color: 0x33e0ff });
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x33e0ff, owner: this.group });
    this.rings = inst.batch('ring', 2, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 1, 3.4) });
    this.rings.visible = false;
    this.buildStage();
    this.buildDisplayCars();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endShow(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'jukebox', name: 'SIREN JUKEBOX', glyph: 'J', bg: '#8a1a2e',
        rows: () => [{
          t: 'Siren Jukebox', s: this.active ? `${this.ringsHit} rings - ${Math.ceil(this.timeLeft)}s - pot ${this.pot}` : (this.isOpen() ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - 3 min light show` : `Opens ${OPEN_H}:00`),
          act: () => this.startShow(false),
        }],
      });
    } catch { /* phone optional */ }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildStage() {
    // Garden-shed jukebox, back to the house at x 258.5, front facing the road (-x).
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(paint(g, hex));
    };
    box(1.1, 2.2, 2.0, 257.5, 1.1, 205, 0x6b4a33); // walnut body
    box(1.14, 0.08, 2.04, 257.5, 2.24, 205, 0x4a3620); // plinth under the arch
    const arch = paint(new THREE.CylinderGeometry(1.0, 1.0, 1.1, 18, 1, false, 0, Math.PI), 0x6b4a33);
    arch.rotateZ(Math.PI / 2); arch.translate(257.5, 2.28, 205); parts.push(arch);
    const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.stage.add(mesh);
    }
    // Record behind a curved pane, chrome ribs following the arch.
    const recGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.04, 24); recGeo.rotateZ(Math.PI / 2);
    this.recordMesh = new THREE.Mesh(recGeo, mats.std({ color: 0x1a1a1e, roughness: 0.25, metalness: 0.6 }));
    this.recordMesh.position.set(257.15, 1.85, 205); this.recordMesh.userData.noBatch = true;
    this.stage.add(this.recordMesh);
    const labelGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.05, 16); labelGeo.rotateZ(Math.PI / 2);
    const label = new THREE.Mesh(labelGeo, mats.std({ color: 0xd9705a, roughness: 0.5 }));
    label.position.set(257.15, 1.85, 205); this.stage.add(label);
    const pane = new THREE.Mesh(new THREE.CircleGeometry(0.78, 24), mats.unique({ color: 0xbfe0d8, transparent: true, opacity: 0.28, roughness: 0.1, side: THREE.DoubleSide }));
    pane.position.set(256.95, 1.85, 205); pane.rotation.y = -Math.PI / 2; pane.userData.noBatch = true;
    this.stage.add(pane);
    for (const [r, hex] of [[0.86, 0xdfe4e8], [0.96, 0xdfe4e8]] as const) {
      const rib = new THREE.Mesh(new THREE.TorusGeometry(r, 0.018, 8, 28, Math.PI), mats.std({ color: hex, metalness: 1, roughness: 0.2 }));
      rib.geometry.rotateY(Math.PI / 2); rib.position.set(256.92, 1.85, 205); rib.castShadow = false; this.stage.add(rib);
    }
    // Two bent glow tubes along the arch: amber and coral.
    for (const [x, hex] of [[256.85, 0xffc27a], [256.98, 0xd9705a]] as const) {
      const m = mats.unique({ color: 0x222222, emissive: hex, emissiveIntensity: 1.1, roughness: 0.3 });
      this.tubeMats.push(m);
      const tube = new THREE.Mesh(new THREE.TorusGeometry(1.02, 0.03, 8, 28, Math.PI), m);
      tube.geometry.rotateY(Math.PI / 2); tube.position.set(x, 2.28, 205); tube.castShadow = false; this.stage.add(tube);
    }
    // Ten cream keys and a coin slot at 1.1 m.
    const keys: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 10; i++) { const g = new THREE.BoxGeometry(0.06, 0.12, 0.14).toNonIndexed(); g.translate(256.93, 1.05, 204.2 + i * 0.16); keys.push(paint(g, 0xefe4cc)); }
    const kGeo = mergeGeometries(keys, false); keys.forEach((g) => g.dispose());
    if (kGeo) { const km = new THREE.Mesh(kGeo, mats.std({ vertexColors: true, roughness: 0.5 })); km.castShadow = false; this.stage.add(km); }
    const slot = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.2, 0.1), mats.std({ color: 0xdfe4e8, metalness: 1, roughness: 0.2 }));
    slot.position.set(256.93, 1.1, 203.92); this.stage.add(slot);
    const slotHole = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.1, 0.03), mats.std({ color: 0x111111 }));
    slotHole.position.set(256.89, 1.1, 203.92); this.stage.add(slotHole);
    // Bubbles rising inside the arch (one InstBatch, updated in update()).
    this.bubbles = inst.batch('orb', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.05, 0.05, 0.05) });
    const bubbleCols = [0xffc27a, 0xd9705a, 0x4f9a94];
    for (let i = 0; i < 12; i++) this.bubbles.setColorAt(i, _c.setHex(bubbleCols[i % 3]));
  }

  private buildDisplayCars() {
    for (const s of DISPLAY_SPOTS) {
      const parts: THREE.BufferGeometry[] = [];
      const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
        const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(paint(g, hex));
      };
      box(1.9, 0.6, 4.4, 0, 0.55, 0, 0xf2f2f2);
      box(1.7, 0.55, 2.2, 0, 1.12, -0.2, 0x1a3a6b);
      box(1.2, 0.16, 0.3, 0, 1.48, -0.2, 0x111111);
      for (const wx of [-0.9, 0.9]) for (const wz of [-1.5, 1.5]) box(0.32, 0.32, 0.32, wx, 0.28, wz, 0x101010);
      const geo = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
      parts.forEach((p) => p.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.3 }));
      mesh.position.set(s.x, 0, s.z); mesh.rotation.y = s.yaw;
      mesh.castShadow = false; mesh.userData.noBatch = true; mesh.visible = false; // run only
      this.group.add(mesh);
      const lx = Math.cos(s.yaw), lz = -Math.sin(s.yaw);
      const red = inst.add('orb', { x: s.x + lx * -0.35, y: 1.6, z: s.z + lz * -0.35, scale: 0.16, color: 0xff2244, owner: this.group, visible: false });
      const blue = inst.add('orb', { x: s.x + lx * 0.35, y: 1.6, z: s.z + lz * 0.35, scale: 0.16, color: 0x2266ff, owner: this.group, visible: false });
      this.display.push({ mesh, red, blue });
    }
  }

  start() { this.startShow(true); }

  private startShow(force: boolean) {
    if (this.active || this.disposed) return;
    if (!force && !this.isOpen()) { this.game.hud.toast('SIREN JUKEBOX CLOSED', `Opens ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true;
    this.stage.visible = true;
    this.restRing.setVisible(false);
    this.timeLeft = SHOW_S; this.pot = 0; this.ringsHit = 0;
    this.peakStars = this.game.wanted?.level ?? 0;
    this.stopT = 0; this.graceT = 0; this.stoppedOnce = false; this.hzAcc = 0;
    this.ringIdx = LOOP.findIndex((w) => (w.x - CX) ** 2 + (w.z - CZ) ** 2 < 100);
    if (this.ringIdx < 0) this.ringIdx = 0;
    if (this.rings) { this.rings.visible = true; this.rings.count = 2; }
    this.syncCops(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'siren-jukebox', text: 'Siren Jukebox: weave the light rings, keep heat under 5 stars' });
    this.game.hud.toast('SIREN JUKEBOX', `Weave the rings - 3 stars pays big, 5 stars stops the show`);
    this.playSfx();
  }

  private playSfx() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private syncCops(force: boolean) {
    let wanted: number | undefined;
    try { wanted = this.game.wanted?.level; } catch { wanted = undefined; }
    const want = Math.max(1, Math.min(MAX_COPS, wanted ?? 1));
    if (!force && want === this.cars.length) return;
    if (typeof this.game.spawnVehicle !== 'function' || !('police' in VEHICLE_SPECS)) return;
    while (this.cars.length < want) {
      const s = COP_SPOTS[this.cars.length];
      try {
        const v = this.game.spawnVehicle('police', new THREE.Vector3(s.x, 0.9, s.z), s.yaw, 0xffffff);
        v.input.handbrake = true; v.siren = true;
        this.cars.push(v);
      } catch { return; }
    }
    while (this.cars.length > want) {
      const v = this.cars.pop()!;
      if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    }
  }

  private doStop() {
    this.stoppedOnce = true;
    this.pot = 0; this.stopT = 0; this.graceT = STOP_GRACE;
    this.timeLeft = Math.max(0, this.timeLeft - STOP_COST);
    this.game.hud.toast('SHOW STOPPED', `Pot lost, -${STOP_COST} seconds`);
    this.playSfx();
  }

  private endShow(clean: boolean) {
    if (!this.active) return;
    this.active = false; this.stopT = 0;
    this.stage.visible = false;
    this.restRing.setVisible(true);
    if (this.rings) this.rings.visible = false;
    for (const v of this.cars) if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    this.cars.length = 0;
    const big = clean && this.peakStars >= 3 && !this.stoppedOnce;
    const payout = this.pot + (big ? PAY.big : 0);
    if (payout > 0) this.game.bus.emit('cash', { amount: payout, reason: 'siren jukebox' });
    this.game.bus.emit('mission', { kind: clean ? 'pass' : 'fail', id: 'siren-jukebox' });
    this.game.hud.toast(clean ? 'SHOW OVER' : 'SHOW CANCELLED',
      big ? `${PAY.big} big payout + ${this.pot} pot` : payout > 0 ? `+${payout} dollars` : 'No pot banked');
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) { this.setHud(''); return; }

    if (this.stage.visible && this.recordMesh) this.recordMesh.rotation.x += dt * 1.2;
    if (this.stage.visible && this.bubbles) {
      for (let i = 0; i < 12; i++) {
        const ph = (this.game.time * 0.25 + i * 0.37) % 1;
        _m.compose(_p.set(256.97, 1.3 + ph * 1.1, 204.3 + (i % 6) * 0.28), _q, _s.set(1, 1, 1));
        this.bubbles.setMatrixAt(i, _m);
      }
      this.bubbles.instanceMatrix.needsUpdate = true;
    }
    // Display cars are run only: hidden until a show starts, gone when it ends.
    for (const c of this.display) { c.mesh.visible = this.active; c.red.setVisible(this.active); c.blue.setVisible(this.active); }
    const flash = Math.floor(this.game.time * 6) % 2;
    if (this.active && flash !== this.lastFlash) {
      this.lastFlash = flash;
      const on = flash === 0;
      for (const c of this.display) { c.red.setColor(on ? 0xff2244 : 0x551111); c.blue.setColor(on ? 0x113366 : 0x2266ff); }
    }

    const h = this.game.gfx.timeOfDay;
    if (!this.active && !this.game.dead && this.isOpen()) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'siren-jukebox', x: CX, y: 1, z: CZ, r: 9, priority: 3, vehicleOk: true,
          label: `Start siren jukebox - 3 minutes, weave the lights`,
          act: () => this.startShow(false),
        });
      }
    }
    if (!this.active) { this.setHud(''); return; }
    if (this.game.dead) return;

    this.timeLeft -= dt;
    if (this.graceT > 0) this.graceT -= dt;
    if (this.timeLeft <= 0) { this.endShow(true); return; }
    this.game.frameBlips.push(this.blip);

    // Weave check: the player (on foot or in a car) through the active ring.
    const pos = this.game.player.vehicle?.position ?? this.game.player.position;
    const cur = LOOP[this.ringIdx];
    if ((pos.x - cur.x) ** 2 + (pos.z - cur.z) ** 2 < HIT_R * HIT_R) {
      this.ringsHit++;
      this.pot += PAY.petty;
      try { this.game.wanted?.addHeat(15); } catch { /* wanted optional */ }
      this.ringIdx = (this.ringIdx + 1) % LOOP.length;
      this.playSfx();
    }
    // 1 Hz: ambient heat (hands-free fuel), peak stars, cop count, stop rule.
    this.hzAcc += dt;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      const level = this.game.wanted?.level ?? 0;
      if (level > this.peakStars) this.peakStars = level;
      try { this.game.wanted?.addHeat(2); } catch { /* wanted optional */ }
      if (level >= 5 && this.graceT <= 0) {
        this.stopT++;
        if (this.stopT >= STOP_S) this.doStop();
      } else this.stopT = 0;
      this.syncCops(false);
    }
    // Active ring pulses, next ring previews dimly. Matrices only change here.
    if (this.rings) {
      const pulse = 1 + Math.sin(this.game.time * 5) * 0.08;
      _m.compose(_p.set(cur.x, 0.12, cur.z), _q, _s.set(pulse, pulse, pulse));
      this.rings.setMatrixAt(0, _m);
      const nxt = LOOP[(this.ringIdx + 1) % LOOP.length];
      _m.compose(_p.set(nxt.x, 0.12, nxt.z), _q, _s.set(1, 1, 1));
      this.rings.setMatrixAt(1, _m);
      const c0 = _c.setHex(flash === 0 ? 0xff3355 : 0x3355ff);
      this.rings.setColorAt(0, c0);
      this.rings.setColorAt(1, _c.setHex(0xffaa33));
      this.rings.instanceMatrix.needsUpdate = true;
    }
    const stars = '★'.repeat(this.game.wanted?.level ?? 0) || '-';
    this.setHud(`SIREN JUKEBOX ${Math.ceil(this.timeLeft)}s - rings ${this.ringsHit} - pot ${this.pot} - heat ${stars}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, pot: this.pot, rings: this.ringsHit,
      timeLeft: Math.round(this.timeLeft), stars: this.game.wanted?.level ?? 0, peakStars: this.peakStars,
      cops: this.cars.length, open: this.isOpen(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const v of this.cars) if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    this.cars.length = 0;
    this.rings?.dispose();
    this.restRing?.remove();
    for (const c of this.display) { c.red.remove(); c.blue.remove(); }
    this.display.length = 0;
    this.bubbles?.dispose();
    for (const m of this.tubeMats) m.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).sirenJukebox;
  }
}
