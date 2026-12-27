import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 94.5, CZ = 123; // pavement east of street x = 82, ground y 0
const REST_X = 94, REST_Z = 115; // at rest: only the BREAD sign + one ring here
const DROP_X = 92.4; // drop point on the pavement, west side of the van
const ROUTE_LEN = 120, NEED = 6, SLOW = 3.0, FAST_COST = 10, HEAL = 15;
const Z_MIN = 108, Z_MAX = 138, PHASE = 14; // van rolls between Z_MIN and Z_MAX
const NEAR = 300;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

function coloured(geo: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex), n = geo.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const g = coloured(geo, hex);
  if (rx || ry || rz) g.applyMatrix4(_m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s));
  else g.translate(x, y, z);
  return g;
}

export class BreadVanDrop implements System {
  static anchor = { x: REST_X, z: REST_Z, r: 45 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // counter, neon, props, driver: run only
  private glow = mats.unique({ color: 0x2a1600, emissive: 0xffa726, emissiveIntensity: 1.2, roughness: 0.5 });
  private glowMesh!: THREE.Mesh; // roll glow under the van
  private lampMesh!: THREE.Mesh; // drop lamp on the counter
  private loaves: InstBatch;
  private driver: CharacterModel;
  private van: import('../entities/Vehicle').Vehicle | null = null;
  private ring: ReturnType<typeof inst.add>;
  private runProps: THREE.Object3D[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastRingColor = -1;
  private disposed = false;
  private running = false;
  private elapsed = 0;
  private phase = 0; // seconds in the current slow/fast cycle
  private dir = 1;
  private dropped = 0;
  private blip = { x: CX, z: CZ, color: '#f4d35e', size: 9 };

  constructor(private game: Game) {
    (game as any).breadVanDrop = this;
    this.group.name = 'bread-van-drop';
    this.runGroup.name = 'bread-van-run-only'; this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);

    // At rest: one BREAD sign and one ring (diameter 2.8 m) on the pavement at (94, 115). Nothing else.
    props.add(this.group, 'sign', { x: REST_X, z: REST_Z, rotY: -Math.PI / 2, text: 'BREAD', color: 0xd9a441 });
    this.buildCounter();
    const neon = props.add(this.runGroup, 'neon', { x: 93, y: 3.7, z: CZ, rotY: -Math.PI / 2, text: 'LOAVES', color: 0xffa726 });
    neon.name = 'bread-van-neon';
    this.runProps.push(
      neon,
      props.add(this.runGroup, 'floodlight', { x: 93, z: 117, rotY: -Math.PI / 2, color: 0xffa726 }),
      props.add(this.runGroup, 'lamp', { x: 92.4, z: 131, rotY: 0 }),
      props.add(this.runGroup, 'stall', { x: 93, z: 128.5, rotY: -Math.PI / 2, text: 'FRESH BREAD', color: 0xd9a441 }),
      props.add(this.runGroup, 'sign', { x: 93, z: 117.5, rotY: -Math.PI / 2, text: 'BREAD', color: 0xd9a441 }),
      props.add(this.runGroup, 'cones', { x: 93, z: 129.5, rotY: Math.PI / 2, color: 0xd8322a }),
    );
    for (const p of this.runProps) p.visible = false;

    this.ring = inst.add('ring', { x: REST_X, y: 0.05, z: REST_Z, scale: 1.4, color: 0xffa726, owner: this.group });

    this.loaves = inst.batch('bread-loaf', NEED, { owner: this.group });
    this.loaves.visible = false;

    this.driver = new CharacterModel(MODELS.man);
    this.driver.applyLook(randomLook('worker', false, () => 0.35));
    this.driver.object.position.set(DROP_X - 0.6, 0, CZ + 1.5);
    this.driver.object.rotation.y = -Math.PI / 2;
    this.driver.whenReady.then(() => this.driver.play('idle', 0)).catch(() => {});
    this.runGroup.add(this.driver.object);

    // No van at rest: it is spawned in startRoute and removed in endRoute.

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildCounter() {
    const parts: THREE.BufferGeometry[] = [];
    // Warm front on the pavement, facing the street: counter, steel posts, tilted awning, glass, amber trim.
    parts.push(part(new THREE.BoxGeometry(0.9, 1.05, 3.4), 0xb57e3f, DROP_X, 0.52, CZ));
    parts.push(part(new THREE.BoxGeometry(1.1, 0.1, 3.8), 0x8a5a2b, DROP_X, 1.1, CZ));
    parts.push(part(new THREE.BoxGeometry(0.12, 2.6, 0.12), 0x5a5e64, DROP_X + 0.35, 1.3, CZ - 1.6));
    parts.push(part(new THREE.BoxGeometry(0.12, 2.6, 0.12), 0x5a5e64, DROP_X + 0.35, 1.3, CZ + 1.6));
    parts.push(part(new THREE.BoxGeometry(1.5, 0.12, 4.1), 0xd9a441, DROP_X + 0.1, 2.62, CZ, 0.18, 0, 0));
    parts.push(part(new THREE.BoxGeometry(0.08, 0.9, 3.0), 0x6aa0c8, DROP_X - 0.48, 1.55, CZ));
    parts.push(part(new THREE.BoxGeometry(0.06, 0.08, 3.4), 0xffa726, DROP_X - 0.46, 2.04, CZ));
    parts.push(part(new THREE.BoxGeometry(0.7, 0.16, 0.5), 0xd9a441, DROP_X - 0.55, 1.25, CZ - 0.8));
    parts.push(part(new THREE.BoxGeometry(0.7, 0.16, 0.5), 0xd9a441, DROP_X - 0.55, 1.25, CZ + 0.8));
    const geo = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // One moving thing, shared: the roll glow under the van and the drop lamp on the counter.
    this.glowMesh = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.06, 4.6), this.glow);
    this.glowMesh.position.set(CX, 0.04, CZ);
    this.glowMesh.castShadow = false;
    this.runGroup.add(this.glowMesh);
    this.lampMesh = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 0.24), this.glow);
    this.lampMesh.position.set(DROP_X - 0.5, 2.2, CZ);
    this.lampMesh.castShadow = false;
    this.runGroup.add(this.lampMesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.running; }

  start() { if (!this.running && !this.disposed) this.startRoute(); }
  stop() { if (this.running) this.endRoute(false, 'Route called off'); }

  private startRoute() {
    if (this.running || this.disposed) return;
    this.van = this.game.spawnVehicle('van', new THREE.Vector3(CX, 0.9, REST_Z), 0, 0xece3cc);
    this.running = true; this.elapsed = 0; this.phase = 0; this.dir = 1; this.dropped = 0;
    this.runGroup.visible = true;
    this.loaves.visible = true;
    for (const p of this.runProps) p.visible = true;
    this.van.input.handbrake = false;
    this.van.input.throttle = 0; this.van.input.steer = 0;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bread van route start' });
    this.game.bus.emit('mission', { kind: 'start', id: 'bread-van-drop', text: 'Drop loaves while the van rolls slow' });
    this.game.hud.toast('SLOW-ROLL ROUTE', `Drop ${NEED} loaves while the van rolls slow - ${PAY.petty} dollars`);
    this.snd('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', 0.6);
  }

  private endRoute(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    this.runGroup.visible = false;
    this.loaves.visible = false;
    for (const p of this.runProps) p.visible = false;
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    } else if (this.van && !this.van.destroyed) {
      this.van.input.handbrake = true; this.van.input.throttle = 0; this.van.input.steer = 0;
    }
    this.van = null;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'bread van route banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bread-van-drop' });
      this.game.hud.toast('ROUTE BANKED', `+${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bread-van-drop' });
      this.game.hud.toast('ROUTE OVER', why);
    }
    this.setHud('');
  }

  private dropLoaf() {
    if (!this.running || this.dropped >= NEED || !this.van || this.van.destroyed) return;
    const speed = Math.abs(this.van.speed);
    if (speed > SLOW) {
      this.elapsed += FAST_COST;
      this.game.hud.toast('TOO FAST', `Fast drop costs ${FAST_COST} seconds - wait for the roll`);
      this.snd('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
      return;
    }
    const vp = this.van.position;
    _e.set(0, -0.3, 0); _q.setFromEuler(_e); _p.set(vp.x - 2.4, 0.18, vp.z + (this.dropped % 3 - 1) * 1.1);
    this.loaves.setMatrixAt(this.dropped, _m.compose(_p, _q, _s));
    this.loaves.handles[this.dropped].setVisible(true);
    this.dropped++;
    this.game.player.health = Math.min(100, this.game.player.health + HEAL);
    this.game.hud.toast('LOAF DROPPED', `${this.dropped}/${NEED} - +${HEAL} HP`);
    this.snd('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.6);
    if (this.dropped >= NEED) this.endRoute(true, '');
  }

  private snd(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1.2, REST_Z) }); } catch { /* audio optional */ }
  }

  private driveVan(d: number) {
    const v = this.van; if (!v || v.destroyed) return;
    this.phase += d;
    const slow = this.phase % PHASE < PHASE / 2;
    const want = slow ? 2.2 : 9.0;
    const vp = v.position;
    if (vp.z > Z_MAX - 1.5 && this.dir > 0) this.dir = -1;
    if (vp.z < Z_MIN + 1.5 && this.dir < 0) this.dir = 1;
    const signed = v.speed; // forward +z is positive
    const wantSigned = this.dir * want;
    if (signed < wantSigned - 0.4) v.input.throttle = this.dir * (slow ? 0.5 : 1);
    else if (signed > wantSigned + 0.4) v.input.throttle = -this.dir * 0.45;
    else v.input.throttle = 0;
    // Gentle x correction toward the pavement line, flipped while backing up.
    v.input.steer = THREE.MathUtils.clamp((CX - vp.x) * 0.45 * this.dir, -0.55, 0.55);
  }

  private restVan() {
    const v = this.van; if (!v || v.destroyed) return;
    v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) return;

    const v = this.van;
    if (this.running) {
      this.elapsed += d;
      this.driveVan(d);
      if (this.elapsed >= ROUTE_LEN) this.endRoute(false, `Time ran out - ${this.dropped}/${NEED} loaves`);
    } else this.restVan();

    // One moving thing: roll glow + drop lamp breathe with the roll; quiet at rest.
    const t = this.game.time;
    const speed = v && !v.destroyed ? Math.abs(v.speed) : 0;
    this.glow.emissiveIntensity = this.running ? (speed <= SLOW ? 2.4 + Math.sin(t * 6) * 0.6 : 1.1 + Math.sin(t * 3) * 0.25) : 0.35 + Math.sin(t * 1.5) * 0.15;
    if (v && !v.destroyed) {
      this.glowMesh.position.set(v.position.x, 0.04, v.position.z);
      this.glowMesh.visible = this.running;
    }
    this.lampMesh.position.y = 2.2 + (this.running ? Math.sin(t * 6) * 0.03 : 0);

    // Ring: at rest a single 2.5 m ring on the drop point; while running it rides the van's west side.
    if (this.running && v && !v.destroyed) {
      const slow = speed <= SLOW;
      this.ring.set(v.position.x - 2.4, 0.05, v.position.z, slow ? 1.4 + Math.sin(t * 6) * 0.15 : 1.4);
      const col = slow ? 0x3cdc5a : 0xff5544;
      if (col !== this.lastRingColor) { this.lastRingColor = col; this.ring.setColor(col); }
    } else if (this.lastRingColor !== -1) {
      this.lastRingColor = -1; this.ring.set(REST_X, 0.05, REST_Z, 1.4); this.ring.setColor(0xffa726);
    }

    // Driver ped walks with the van, standing on its west side.
    if (v && !v.destroyed) {
      this.driver.object.position.set(v.position.x - 2.1, 0, v.position.z + 1.6);
      this.driver.object.rotation.y = -Math.PI / 2;
      if ((cam.x - v.position.x) ** 2 + (cam.z - v.position.z) ** 2 < 14400) this.driver.update(d);
    }

    if (this.running) {
      this.game.frameBlips.push(this.blip);
      this.setHud(`LOAVES ${this.dropped}/${NEED} - ${Math.max(0, Math.ceil(ROUTE_LEN - this.elapsed))}s left - drop while the van rolls slow`);
    } else this.setHud('');

    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!interact || this.game.player.vehicle || this.game.dead) return;
    if (!this.running) {
      if ((p.x - REST_X) ** 2 + (p.z - REST_Z) ** 2 < 49) {
        interact.offer({ id: 'bread-van-start', x: REST_X, y: 1, z: REST_Z, r: 7, priority: 3,
          label: `Start slow-roll route - ${PAY.petty} dollars`, act: () => this.startRoute() });
      }
    } else if (v && !v.destroyed) {
      const dx = v.position.x - 2.4, dz = v.position.z;
      if ((p.x - dx) ** 2 + (p.z - dz) ** 2 < 25) {
        const slow = Math.abs(v.speed) <= SLOW;
        interact.offer({ id: 'bread-van-drop-loaf', x: dx, y: 1, z: dz, r: 5, priority: 6, hold: 1,
          label: slow ? `Drop loaf - slow roll! ${this.dropped}/${NEED}` : `Drop loaf - too fast (-${FAST_COST}s)`, act: () => this.dropLoaf() });
      }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, dropped: this.dropped, elapsed: Math.round(this.elapsed), vanSpeed: this.van && !this.van.destroyed ? Math.abs(this.van.speed).toFixed(1) : 'none' };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) { try { this.game.removeVehicle(this.van); } catch { /* already gone */ } }
    this.van = null;
    this.loaves.dispose();
    this.ring.remove();
    this.hud?.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.group.remove(this.driver.object);
    this.game.gfx.scene.remove(this.group);
    this.glow.dispose();
    delete (this.game as any).breadVanDrop;
  }
}

// Loaf kind once (SharedInst keeps it for every later load).
if (!inst.hasKind('bread-loaf')) {
  const body = coloured(new THREE.BoxGeometry(0.55, 0.2, 0.28), 0xe8b96a).toNonIndexed();
  const crust = coloured(new THREE.BoxGeometry(0.57, 0.07, 0.3), 0xc47f33).toNonIndexed();
  crust.translate(0, 0.1, 0);
  const geo = mergeGeometries([body, crust], false);
  if (geo) inst.defineKind('bread-loaf', geo, mats.std({ vertexColors: true, roughness: 0.7 }));
}
