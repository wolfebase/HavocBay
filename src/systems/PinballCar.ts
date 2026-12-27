import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -287, CZ = 205;          // table centre (block middle, 41 m east of road x=-328)
const SX = -317, SZ = 205;          // offer point: 11 m east of the road centre, on the sidewalk
const NEAR = 300;
const OPEN_H = 12, CLOSE_H = 20;
const RUN_S = 180, GOAL_BUMP = 12, GOAL_RAMP = 2;
const X0 = -307, X1 = -267, Z0 = 187, Z1 = 223; // table bounds
const START_X = -300, START_Z = 205;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const BUMPER_HEX = [0xff3344, 0xffd23f, 0x35e0ff, 0x3cdc5a, 0xb46bff, 0xff8833];

interface Bumper { x: number; z: number; hit: boolean; cd: number; }
interface Ramp { x: number; z: number; dir: number; hit: boolean; cd: number; }

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const r = ((hex >> 16) & 255) / 255, gg = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = r; arr[i * 3 + 1] = gg; arr[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class PinballCar implements System {
  static anchor = { x: -328, z: 205, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 10 };
  private bumpers: InstBatch | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private rampMeshes: THREE.Mesh[] = [];
  private rampMats: THREE.MeshStandardMaterial[] = [];
  private running = false;
  private bumpHit = 0;
  private rampHit = 0;
  private falls = 0;
  private timeLeft = 0;
  private checkAcc = 0;
  private grace = 0;
  private nudgeAcc = 0;
  private openPrev = false;
  private ownCar: Vehicle | null = null;
  private spots: Bumper[] = [];
  private ramps: Ramp[] = [];
  private lastHudKey = '';

  constructor(private game: Game) {
    (game as any).pinballCar = this;
    this.group.name = 'pinball-car';
    this.game.gfx.scene.add(this.group);
    this.spots = [
      { x: -302, z: 193, hit: false, cd: 0 }, { x: -292, z: 190, hit: false, cd: 0 },
      { x: -282, z: 191, hit: false, cd: 0 }, { x: -272, z: 193, hit: false, cd: 0 },
      { x: -304, z: 205, hit: false, cd: 0 }, { x: -294, z: 206, hit: false, cd: 0 },
      { x: -284, z: 204, hit: false, cd: 0 }, { x: -274, z: 205, hit: false, cd: 0 },
      { x: -302, z: 217, hit: false, cd: 0 }, { x: -292, z: 219, hit: false, cd: 0 },
      { x: -282, z: 218, hit: false, cd: 0 }, { x: -272, z: 217, hit: false, cd: 0 },
    ];
    this.ramps = [
      { x: -306, z: 198, dir: 1, hit: false, cd: 0 },
      { x: -270, z: 212, dir: -1, hit: false, cd: 0 },
    ];
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stopRun('wiped out'); });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  busy(): boolean { return this.running; }

  private build() {
    props.add(this.group, 'gantry', { x: -328, z: 205, rotY: Math.PI / 2, text: 'PINBALL', color: 0xffd23f });
    props.add(this.group, 'neon', { x: -316, y: 4.2, z: 205, rotY: -Math.PI / 2, text: 'PIN', color: 0xff3344 });
    props.add(this.group, 'cones', { x: -314, z: 197, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'lamp', { x: -315, z: 212 });
    props.add(this.group, 'crates', { x: -314, z: 199, rotY: 0.3, color: 0xc98a3a });
    props.add(this.group, 'barrels', { x: -314, z: 216, rotY: -0.2, color: 0x2fd8ff });
    // table frame: low border planks + lane dividers, one merged vertex-coloured mesh
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    add(X1 - X0, 0.45, 1.2, CX, 0.22, Z0, 0xff3344);
    add(X1 - X0, 0.45, 1.2, CX, 0.22, Z1, 0xff3344);
    add(1.2, 0.45, Z1 - Z0, X0, 0.22, CZ, 0xffd23f);
    add(1.2, 0.45, Z1 - Z0, X1, 0.22, CZ, 0xffd23f);
    add(1, 0.18, 30, -294, 0.09, CZ, 0x223044);
    add(1, 0.18, 30, -282, 0.09, CZ, 0x223044);
    add(28, 0.18, 1, CX, 0.09, 196, 0x2a4a66);
    add(28, 0.18, 1, CX, 0.09, 214, 0x2a4a66);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // two flip ramps: tilted wedges with their own flashing material
    for (const r of this.ramps) {
      const mat = mats.unique({ color: 0x35e0ff, roughness: 0.35, metalness: 0.5, emissive: 0x117788, emissiveIntensity: 0.8 });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(6, 0.5, 3), mat);
      mesh.position.set(r.x, 0.9, r.z);
      mesh.rotation.x = r.dir * 0.42;
      mesh.rotation.y = r.dir > 0 ? 0.35 : -0.35;
      mesh.castShadow = false;
      this.group.add(mesh);
      this.rampMeshes.push(mesh);
      this.rampMats.push(mat);
    }
    // one bumper batch: glowing orbs above the table
    this.bumpers = inst.batch('orb', this.spots.length, {
      owner: this.group, base: new THREE.Matrix4().makeScale(0.6, 0.6, 0.6),
    });
    for (let i = 0; i < this.spots.length; i++) {
      _m.makeTranslation(this.spots[i].x, 0.65, this.spots[i].z);
      this.bumpers.setMatrixAt(i, _m);
      this.bumpers.setColorAt(i, _c.setHex(BUMPER_HEX[i % BUMPER_HEX.length]));
    }
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 18, color: 0xffd23f, owner: this.group });
  }

  private startRun() {
    if (this.running || !this.open()) return;
    const pv = this.game.player?.vehicle;
    if (!pv && typeof (this.game as any).spawnVehicle === 'function') {
      try {
        const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(SX + 2, 0.9, SZ), Math.PI / 2, 0xffd23f);
        this.ownCar = v;
        try { this.game.player.enter(v); this.game.bus.emit('playerEnterVehicle', { vehicle: v }); } catch { /* get in by hand */ }
      } catch { this.ownCar = null; }
    }
    this.running = true;
    this.bumpHit = 0; this.rampHit = 0; this.falls = 0;
    this.timeLeft = RUN_S; this.checkAcc = 0; this.grace = 3; this.nudgeAcc = 0;
    for (const b of this.spots) { b.hit = false; b.cd = 0; }
    for (const r of this.ramps) { r.hit = false; r.cd = 0; }
    if (this.bumpers) for (let i = 0; i < this.spots.length; i++) this.bumpers.setColorAt(i, _c.setHex(BUMPER_HEX[i % BUMPER_HEX.length]));
    this.game.bus.emit('mission', { kind: 'start', id: 'pinball-car', text: `Hit ${GOAL_BUMP} bumpers and ${GOAL_RAMP} ramps in ${RUN_S / 60} minutes` });
    this.game.hud.toast('PINBALL CAR', 'Bumpers kick you - no brakes, stay on the table!');
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
  }

  private stopRun(reason: string) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'pinball-car' });
    if (reason) this.game.hud.toast('PINBALL OVER', reason);
    this.dropOwnCar();
  }

  private win() {
    this.running = false;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'pinball car' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'pinball-car' });
    this.game.hud.toast('TABLE CHAMP', `+${PAY.gig} dollars - 12 bumpers, 2 flips, no brakes`);
    this.audio('/assets/audio/kenney-impact-sounds/impactBell_heavy_001.ogg', 0.7);
    this.setHud('');
    this.dropOwnCar();
  }

  private dropOwnCar() {
    const v = this.ownCar;
    this.ownCar = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* gone */ }
    }
  }

  private audio(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: { x: SX, y: 1, z: SZ } }); } catch { /* optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private kickCar(v: Vehicle, nx: number, nz: number, power: number, up: number) {
    try {
      const lv = v.body.linvel();
      const sp = Math.hypot(lv.x, lv.z);
      const radial = lv.x * nx + lv.z * nz;
      const tx = lv.x - nx * radial, tz = lv.z - nz * radial;
      v.body.setLinvel({ x: tx + nx * power, y: up, z: tz + nz * power }, true);
      v.body.wakeUp();
      void sp;
    } catch { /* body busy */ }
  }

  private respawn(v: Vehicle) {
    try {
      v.body.setTranslation({ x: START_X, y: 0.9, z: START_Z }, true);
      v.body.setRotation({ x: 0, y: Math.cos(Math.PI / 4), z: 0, w: Math.sin(Math.PI / 4) }, true);
      v.body.setLinvel({ x: 8, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.body.wakeUp();
    } catch { /* body busy */ }
    this.grace = 2.5;
  }

  private checkHits(v: Vehicle) {
    const p = v.position;
    // bumpers: 10 Hz check, only in a car
    for (let i = 0; i < this.spots.length; i++) {
      const b = this.spots[i];
      if (b.cd > 0) continue;
      const dx = p.x - b.x, dz = p.z - b.z;
      if (dx * dx + dz * dz > 2.6 * 2.6) continue;
      b.cd = 1.2;
      const len = Math.max(0.001, Math.hypot(dx, dz));
      const speed = Math.hypot(v.body.linvel().x, v.body.linvel().z);
      this.kickCar(v, dx / len, dz / len, 8.5, 1.6);
      this.audio('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.6);
      if (!b.hit) {
        b.hit = true; this.bumpHit++;
        this.bumpers?.setColorAt(i, _c.setHex(0x3cdc5a));
        this.game.hud.toast('BUMP!', `${this.bumpHit}/${GOAL_BUMP} bumpers - kick!`);
      }
      if (speed > 10) {
        try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ }
        this.game.hud.toast('TOO FAST', 'Hard bumper hit - heat +10');
      }
    }
    // ramps: flip the car over
    for (let i = 0; i < this.ramps.length; i++) {
      const r = this.ramps[i];
      if (r.cd > 0) continue;
      const dx = p.x - r.x, dz = p.z - r.z;
      if (dx * dx + dz * dz > 3.2 * 3.2) continue;
      r.cd = 2;
      try {
        const mass = v.spec.mass;
        v.body.applyImpulse({ x: r.dir * mass * 1.2, y: mass * 6.5, z: -r.dir * mass * 0.8 }, true);
        v.body.setAngvel({ x: -r.dir * 7, y: 0, z: r.dir * 3 }, true);
        v.body.wakeUp();
      } catch { /* body busy */ }
      this.audio('/assets/audio/kenney-impact-sounds/impactMetal_heavy_001.ogg', 0.7);
      this.rampMats[i].emissiveIntensity = 3;
      if (!r.hit) {
        r.hit = true; this.rampHit++;
        this.game.hud.toast('FLIP!', `${this.rampHit}/${GOAL_RAMP} ramps - car over!`);
      }
    }
    // table edge: falling off costs 10 s and puts the car back at the start
    if (this.grace <= 0 && (p.x < X0 - 2 || p.x > X1 + 2 || p.z < Z0 - 2 || p.z > Z1 + 2 || p.y < -2)) {
      this.falls++;
      this.timeLeft -= 10;
      this.game.hud.toast('OFF THE TABLE', 'Fell off - 10 seconds lost');
      this.respawn(v);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const open = this.open();
    if (open !== this.openPrev) { this.openPrev = open; if (!open && this.running) this.stopRun('the table closed'); }

    // ramp flash decay
    for (let i = 0; i < this.rampMats.length; i++) {
      if (this.rampMats[i].emissiveIntensity > 0.8) this.rampMats[i].emissiveIntensity = Math.max(0.8, this.rampMats[i].emissiveIntensity - d * 4);
    }
    this.ring?.set(CX, 0.05, CZ, 18 + Math.sin(this.game.time * 1.5) * 0.4);

    if (this.running) {
      this.timeLeft -= d;
      this.grace = Math.max(0, this.grace - d);
      if (this.timeLeft <= 0) {
        this.running = false;
        this.game.bus.emit('mission', { kind: 'fail', id: 'pinball-car' });
        this.game.hud.toast('TIME UP', `${this.bumpHit}/${GOAL_BUMP} bumpers, ${this.rampHit}/${GOAL_RAMP} ramps`);
        this.setHud('');
        this.dropOwnCar();
      } else {
        const key = `${this.bumpHit}|${this.rampHit}|${Math.ceil(this.timeLeft)}`;
        if (key !== this.lastHudKey) {
          this.lastHudKey = key;
          this.setHud(`PINBALL ${this.bumpHit}/${GOAL_BUMP} bumpers ${this.rampHit}/${GOAL_RAMP} ramps - ${Math.ceil(this.timeLeft)}s`);
        }
      }
      const v = this.game.player?.vehicle;
      if (v && !v.destroyed) {
        // no brakes: the table keeps the car moving
        v.input.handbrake = false;
        this.nudgeAcc += d;
        if (this.nudgeAcc >= 0.5) {
          this.nudgeAcc = 0;
          const lv = v.body.linvel();
          if (Math.hypot(lv.x, lv.z) < 2) {
            try { const f = v.forward(); v.body.applyImpulse({ x: f.x * v.spec.mass * 0.35, y: 0, z: f.z * v.spec.mass * 0.35 }, true); } catch { /* busy */ }
          }
        }
        this.checkAcc += d;
        if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkHits(v); }
        if (this.bumpHit >= GOAL_BUMP && this.rampHit >= GOAL_RAMP) this.win();
      } else {
        this.checkAcc = 0;
        this.setHud(`PINBALL ${this.bumpHit}/${GOAL_BUMP} bumpers ${this.rampHit}/${GOAL_RAMP} ramps - ${Math.ceil(this.timeLeft)}s - GET IN A CAR`);
      }
    }

    const p = this.game.player?.position;
    if (!p || this.game.dead) return;
    const nearPlayer = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 49;
    if (open && nearPlayer) {
      if (!this.running) {
        (this.game as any).interact?.offer({
          id: 'pinball-car-start', x: SX, y: 1, z: SZ, r: 7, priority: 4, vehicleOk: true,
          label: `Play pinball car - ${GOAL_BUMP} bumpers, ${GOAL_RAMP} ramps, ${PAY.gig} dollars`,
          act: () => this.startRun(),
        });
        this.game.frameBlips.push(this.blip);
      }
    }
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      bumpers: this.bumpHit,
      ramps: this.rampHit,
      falls: this.falls,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.dropOwnCar();
    this.game.gfx.scene.remove(this.group);
    this.bumpers?.dispose();
    this.ring?.remove();
    for (const m of this.rampMats) m.dispose();
    this.game.bus.emit('mission', { kind: 'abandon', id: 'pinball-car' });
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.rampMeshes.includes(m)) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).pinballCar;
  }
}
