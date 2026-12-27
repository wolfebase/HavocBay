import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -424, CZ = -452;
const NEAR = 300;
const OPEN = 9, CLOSE = 19;
const CYCLE = 4.2;          // seconds: strain, then slack
const STRAIN_LEN = 2.2;     // first part of the cycle the line is taut
const NEED = 6;             // clean slack pulls to finish the tow
const STEP = 0.9;           // metres the pair gains per clean pull
const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _qInv = new THREE.Quaternion();
const _mid = new THREE.Vector3();
const _s = new THREE.Vector3();
const _sag = new THREE.Vector3();

function addBox(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

function addCyl(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, r: number, h: number) {
  const g = new THREE.CylinderGeometry(r, r, h, 10).toNonIndexed();
  g.translate(x, y, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

export class DocksYardTugTow implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();      // at rest: TOW sign + one ring only
  private live = new THREE.Group();       // tug, barge, rope, crew, props, car mouth dressing
  private vessels = new THREE.Group();    // merged tug + barge, shifts west on clean pulls
  private ring: InstHandle;
  private rope: THREE.Mesh;
  private ropeGeo = new THREE.CylinderGeometry(0.05, 0.05, 1, 6, 8);
  private ropeBase: Float32Array | null = null;
  private ropeMat = mats.uniqueBasic({ color: 0x8f8f8f });
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc060, emissiveIntensity: 1 });
  private crew: CharacterModel[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private slack = false;
  private pulls = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private checkAcc = 0;
  private sag = 0.6;
  private bendPending = true;
  private nextAuto: number;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };

  constructor(private game: Game) {
    (game as any).docksYardTugTow = this;
    this.group.name = 'docks-yard-tug-tow';
    this.live.name = 'docks-yard-tug-tow-live';
    this.vessels.name = 'docks-yard-tug-tow-vessels';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.live);
    this.buildStatic();
    this.buildLive();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0x35e0ff, owner: this.group });
    this.ropeBase = Float32Array.from(this.ropeGeo.attributes.position.array);
    this.rope = new THREE.Mesh(this.ropeGeo, this.ropeMat);
    this.rope.castShadow = false;
    this.rope.frustumCulled = false;
    this.rope.visible = false;
    this.vessels.add(this.rope);
    this.myGeos.push(this.ropeGeo);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.nextAuto = this.game.time + 90;
    this.live.visible = false;
  }

  private buildStatic() {
    props.add(this.group, 'neon', { x: CX - 14, y: 3.4, z: CZ, rotY: Math.PI / 2, text: 'TOW', color: 0x35e0ff });
  }

  private buildLive() {
    // Tug + barge in ONE merged mesh (vertex colours, one draw call).
    const parts: THREE.BufferGeometry[] = [];
    addBox(parts, 0x8a3a28, -16, 0.85, 0, 8, 1.3, 4.6);      // tug hull, rust red
    addBox(parts, 0x2a8f8a, -17.2, 2.3, 0, 2.4, 1.9, 2.6);   // tug cabin, teal
    addBox(parts, 0x1c2a2e, -17.2, 2.55, 0, 2.5, 0.25, 2.7); // cabin roof
    addBox(parts, 0x3a3d42, -15.2, 3.1, 0, 0.7, 1.1, 0.7);   // stack
    addBox(parts, 0xffc060, -15.2, 3.75, 0, 0.5, 0.2, 0.5);  // stack cap
    addBox(parts, 0x6e5a40, -13.5, 1.6, 0, 2.6, 0.7, 3.2);   // tug deck gear
    addBox(parts, 0x3a3d42, 16, 0.8, 0, 9, 1.1, 5.2);        // barge hull, dark steel
    addBox(parts, 0x5a5e64, 16, 1.5, 0, 9.4, 0.3, 5.6);      // barge lip
    addBox(parts, 0x2a8f8a, 13.5, 2.3, -1.2, 2.2, 1.4, 2.2); // barge crates, teal
    addBox(parts, 0xd8a02a, 15.6, 2.3, 1.3, 2.2, 1.4, 2.2);  // barge crates, sodium
    addBox(parts, 0x8a6a40, 18.2, 2.3, 0, 2.2, 1.4, 2.2);    // barge crates, wood
    addBox(parts, 0x8a3a28, 11.2, 1.3, 0, 1.2, 0.8, 1.2);    // tow bollard
    addCyl(parts, 0x8a3a28, -12.2, 1.35, 0, 0.22, 0.8);      // tug fairlead
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.vessels.add(mesh);
    }
    // One tug lamp, one unique emissive material (glows hotter while the line is slack).
    const lampGeo = new THREE.BoxGeometry(0.5, 0.35, 0.5);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(-17.2, 3.9, 0);
    lamp.castShadow = false;
    this.vessels.add(lamp);
    this.vessels.position.set(CX, 0, CZ);
    this.live.add(this.vessels);
    // Two crew peds on the tug / barge decks (children of the moving pair).
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS[i ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i === 1, () => 0.2 + i * 0.11));
      m.object.position.set(i ? 16.5 : -17.2, 1.55, i ? 1.2 : 1.1);
      m.object.rotation.y = i ? -Math.PI / 2 : Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.vessels.add(m.object);
      this.crew.push(m);
    }
    // Dressing, only while a tow runs.
    props.add(this.live, 'lamp', { x: CX - 14, z: CZ - 8 });
    props.add(this.live, 'floodlight', { x: CX - 6, z: CZ - 8, rotY: -Math.PI / 2 });
    props.add(this.live, 'cones', { x: CX - 8, z: CZ + 8, rotY: 0.4, color: 0xff7722 });
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.pulls = 0;
    this.elapsed = 0;
    this.checkAcc = 0;
    this.slack = false;
    this.bendPending = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.vessels.position.x = CX;
    this.live.visible = true;
    this.rope.visible = true;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'pickup';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 6, 0.9, CZ + 14), 0.4, 0xd8a02a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-yard-tug-tow', text: 'Pull the tow line on the slack' });
    this.game.hud.toast('TUG TOW', 'Pull only while the line hangs slack');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.slack = false;
    this.live.visible = false;
    this.rope.visible = false;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.nextAuto = this.game.time + 360;
  }

  private pull() {
    if (!this.active) return;
    if (this.slack) {
      this.pulls++;
      this.vessels.position.x = CX - this.pulls * STEP;
      this.bendPending = true;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: this.game.player.position });
      if (this.pulls >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'tug tow' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'docks-yard-tug-tow' });
        this.game.hud.toast('TOW COMPLETE', `+${PAY.job} dollars`);
        this.stop();
      } else {
        this.game.hud.toast(`CLEAN PULL ${this.pulls}/${NEED}`, 'The barge bites on the slack');
      }
    } else {
      this.timeLeft -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.game.player.position });
      this.game.hud.toast('STRAINED PULL', '10 seconds lost - wait for the slack');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    // Auto-start every 6 real minutes inside 09:00-19:00 (first one 90 s after boot).
    if (!this.active && this.game.time >= this.nextAuto) {
      const h = this.game.gfx.timeOfDay;
      if (h >= OPEN && h < CLOSE) this.start();
      else this.nextAuto = this.game.time + 60;
    }
    const p = this.game.player?.position;
    if (!this.active) {
      if (p && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'docks-tug-join', x: CX, y: 1, z: CZ, r: 12, priority: 4,
          label: `Join the tug tow - ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.elapsed += d;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'docks-yard-tug-tow' });
      this.game.hud.toast('TOW TIMED OUT', `${this.pulls} of ${NEED} clean pulls`);
      this.stop();
      return;
    }
    this.game.frameBlips.push(this.blip);
    if (p && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
      (this.game as any).interact?.offer({
        id: 'docks-tug-pull', x: CX, y: 1, z: CZ, r: 12, priority: 5,
        label: this.slack ? `Pull the slack line - ${this.pulls}/${NEED}` : 'Pull the line (strained - wait for slack)',
        act: () => this.pull(),
      });
    }
    // Slack state and rope shape: 10 Hz only while live.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      this.slack = (this.elapsed % CYCLE) >= STRAIN_LEN;
      this.sag = this.slack ? 1.1 : 0.08;
      this.ropeMat.color.setHex(this.slack ? 0x35e0ff : 0xff7722);
      this.lampMat.emissiveIntensity = this.slack ? 2.2 : 0.7;
      this.ring.setColor(this.slack ? 0x35e0ff : 0xff7722);
      this.bendPending = true;
    }
    // Tug surges west while straining, eases back while slack; the pair gains ground on clean pulls.
    const ph = this.elapsed % CYCLE;
    const surge = ph < STRAIN_LEN ? (ph / STRAIN_LEN) * 1.2 : 1.2 * (1 - (ph - STRAIN_LEN) / (CYCLE - STRAIN_LEN));
    this.vessels.position.x = CX - this.pulls * STEP - surge;
    this.updateRope();
    for (const m of this.crew) m.update(d);
    this.setHud(`TUG TOW ${this.pulls}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s left - ${this.slack ? 'SLACK - pull!' : 'STRAINED - wait'}`);
  }

  private updateRope() {
    // Rope between tug fairlead (-12.2, 1.35) and barge bollard (11.2, 1.3), in vessel space.
    const ax = -12.2, bx = 11.2, y = 1.35;
    _dir.set(bx - ax, 0, 0);
    const len = _dir.length();
    if (this.bendPending && this.ropeBase) {
      this.bendPending = false;
      _q.setFromUnitVectors(_up, _dir.normalize());
      _qInv.copy(_q).invert();
      _sag.set(0, -1, 0).applyQuaternion(_qInv);
      const pos = this.ropeGeo.attributes.position as THREE.BufferAttribute;
      const arr = pos.array, base = this.ropeBase, sag = this.sag;
      for (let i = 0; i < arr.length; i += 3) {
        const t = base[i + 1] + 0.5, prof = 4 * t * (1 - t);
        arr[i] = base[i] + _sag.x * sag * prof;
        arr[i + 1] = base[i + 1] + _sag.y * sag * prof;
        arr[i + 2] = base[i + 2] + _sag.z * sag * prof;
      }
      pos.needsUpdate = true;
    }
    _mid.set((ax + bx) / 2, y - this.sag * 0.25, 0);
    _m.compose(_mid, _q.setFromUnitVectors(_up, _dir.normalize()), _s.set(1, len, 1));
    this.rope.matrixAutoUpdate = false;
    this.rope.matrix.copy(_m);
    this.rope.visible = true;
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      pulls: this.pulls, slack: this.slack, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      crew: this.crew.length, hasCar: !!this.car,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.ring?.remove();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.live);
    this.ropeMat.dispose();
    this.lampMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).docksYardTugTow;
  }
}
