import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 410, CZ = -123; // chase road point (street x 410)
const KX = 424, KZ = -111; // doughnut kiosk at the park edge
const NEAR = 300;
const RUN_TIME = 240;
const NEED = 5;
const TAG_DIST = 3;
const TAG_SPEED = 20;
const OPEN_H = 12, CLOSE_H = 19;
const ROAD_X = 410;

interface CopState {
  car: Vehicle | null;
  mesh: THREE.Group | null;
  x: number; z: number; heading: number; speed: number;
}

export class TwoCopTag implements System {
  static anchor = { x: KX, z: KZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private cones: InstBatch | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private blip: Blip = { x: KX, z: KZ, color: '#ff5a3c', size: 9 };
  private parked: Vehicle[] = [];
  private sprinkles: InstBatch | null = null;
  private officers: CharacterModel[] = [];
  private active = false;
  private timeLeft = 0;
  private swaps = 0;
  private it = 0;
  private itTimer = 0;
  private tagCd = 0;
  private checkAcc = 0;
  private cops: CopState[] = [];
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();
  private s1 = new THREE.Vector3();
  private s2 = new THREE.Vector3();
  private va = new THREE.Vector3();
  private vb = new THREE.Vector3();
  private vc = new THREE.Vector3();
  private vd = new THREE.Vector3();
  private m4 = new THREE.Matrix4();

  constructor(private game: Game) {
    (game as any).twoCopTag = this;
    this.group.name = 'two-cop-tag';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb199;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    // Round cream kiosk: cylinder body, coral cone roof, brass trim, counter disc.
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const geo = g.toNonIndexed(); const col = new THREE.Color(hex);
      const arr = new Float32Array(geo.attributes.position.count * 3);
      for (let i = 0; i < geo.attributes.position.count; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3)); return geo;
    };
    const body = new THREE.CylinderGeometry(2.2, 2.35, 2.6, 20); body.translate(KX, 1.3, KZ);
    const trim = new THREE.CylinderGeometry(2.35, 2.35, 0.14, 20); trim.translate(KX, 2.62, KZ);
    const roof = new THREE.ConeGeometry(2.7, 1.3, 20); roof.translate(KX, 3.3, KZ);
    const counter = new THREE.CylinderGeometry(1.5, 1.5, 0.12, 16); counter.translate(KX, 1.05, KZ);
    const door = new THREE.BoxGeometry(0.9, 1.9, 0.08); door.translate(KX + 0.9, 0.95, KZ + 2.18);
    const geo = mergeGeometries([tint(body, 0xefe4cc), tint(trim, 0xb8924e), tint(roof, 0xef6a5a), tint(counter, 0x6b4a33), tint(door, 0x3f5a47)], false);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Big glazed doughnut (2.2 m) on the roof.
    const dough = new THREE.Mesh(new THREE.TorusGeometry(1.1, 0.45, 12, 28), mats.std({ color: 0xf2a0b5, roughness: 0.3 }));
    dough.position.set(KX, 4.35, KZ); dough.castShadow = false; this.group.add(dough);
    const sprinkleCols = [0xffd23f, 0x3cdc5a, 0x35e0ff, 0xff5a3c, 0xefe4cc];
    this.sprinkles = inst.batch('box', 24, { owner: this.group, base: new THREE.Matrix4().makeScale(0.2, 0.05, 0.05) });
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2, b = ((i * 37) % 10 - 5) * 0.22;
      this.m4.makeTranslation(KX + Math.cos(a) * 1.1 + Math.cos(b) * 0.45, 4.35 + Math.sin(b) * 0.45, KZ + Math.sin(a) * 1.1 + Math.sin(b) * 0.45);
      this.sprinkles.setMatrixAt(i, this.m4);
      this.sprinkles.setColorAt(i, new THREE.Color(sprinkleCols[i % sprinkleCols.length]));
    }
    props.add(this.group, 'lamp', { x: KX + 4, z: KZ + 3 });
    props.add(this.group, 'bench', { x: KX - 4, z: KZ + 3, rotY: Math.PI / 2 });
    this.cones = inst.batch(prop('coneUnit'), 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    for (let i = 0; i < 6; i++) {
      this.m4.makeTranslation(KX - 3.5 + i * 1.4, 0, KZ + 4.6);
      this.cones.setMatrixAt(i, this.m4);
      this.cones.setColorAt(i, new THREE.Color(i % 2 ? 0xff6a2a : 0xffd23f));
    }
    this.ring = inst.add('ring', { x: KX, y: 0.06, z: KZ + 4.5, scale: 2.5, color: 0xef6a5a, owner: this.group });
    // Two real police cars parked nose to nose, officers with paper cups.
    try {
      const a = this.game.spawnVehicle('police', new THREE.Vector3(KX - 3.2, 0.9, KZ), Math.PI / 2, 0x2244cc);
      const b = this.game.spawnVehicle('police', new THREE.Vector3(KX + 3.2, 0.9, KZ), -Math.PI / 2, 0xcc2222);
      for (const v of [a, b]) if (v) { v.input.handbrake = true; v.input.throttle = 0; this.parked.push(v); }
    } catch { /* parked cars optional */ }
    for (const [dx, dz] of [[-2.6, 1.8], [2.6, 1.8]] as const) {
      try {
        const m = new CharacterModel(MODELS.man);
        m.applyLook(randomLook('police', false, () => 0.5));
        m.object.position.set(KX + dx, 0, KZ + dz); m.object.rotation.y = Math.PI;
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object); this.officers.push(m);
        inst.add('pole', { x: KX + dx, y: 1.05, z: KZ + dz + 0.25, sx: 0.09, sy: 0.16, sz: 0.09, color: 0xfff6e0, owner: this.group });
      } catch { /* officers optional */ }
    }
  }

  busy() { return this.active; }

  private open() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start() {
    if (this.active || this.disposed) return;
    this.game.bus.emit('mission', { kind: 'start', id: 'two-cop-tag', text: 'Two-Cop Tag' });
    this.cops = [
      { car: null, mesh: null, x: ROAD_X - 2.2, z: CZ + 14, heading: Math.PI, speed: 0 },
      { car: null, mesh: null, x: ROAD_X + 2.2, z: CZ - 14, heading: 0, speed: 0 },
    ];
    this.spawnCop(0, 0x2244cc);
    this.spawnCop(1, 0xcc2222);
    this.active = true;
    this.timeLeft = RUN_TIME;
    this.swaps = 0;
    this.it = 0;
    this.itTimer = 0;
    this.tagCd = 0;
    this.checkAcc = 0;
    this.game.hud.toast('TWO-COP TAG', `Tag the trailing cop - ${NEED} swaps`);
  }

  private spawnCop(i: number, color: number) {
    const c = this.cops[i];
    try {
      if (typeof this.game.spawnVehicle === 'function') {
        const v = this.game.spawnVehicle('police', new THREE.Vector3(c.x, 0.9, c.z), c.heading, color);
        v.driver = 'ai'; v.siren = true; v.input.handbrake = false;
        c.car = v;
        return;
      }
    } catch { /* fall through to local mesh */ }
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.6, 4.2), mats.std({ color, roughness: 0.35, metalness: 0.4 }));
    body.position.y = 0.55; body.castShadow = false;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.55, 2), mats.std({ color: 0x11141c, roughness: 0.2, metalness: 0.5 }));
    cabin.position.set(0, 1.05, -0.2); cabin.castShadow = false;
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.18, 0.5), mats.basic({ color: 0xff3333 }));
    bar.position.set(0, 1.42, -0.2);
    g.add(body, cabin, bar);
    g.position.set(c.x, 0.2, c.z); g.rotation.y = c.heading;
    this.group.add(g);
    c.mesh = g;
  }

  private copPos(i: number, out: THREE.Vector3): THREE.Vector3 {
    const c = this.cops[i];
    if (c.car && !c.car.destroyed) return out.copy(c.car.position);
    return out.set(c.x, 0.9, c.z);
  }

  private steerCop(i: number, target: THREE.Vector3, dt: number) {
    const c = this.cops[i];
    if (!c) return;
    if (c.car && !c.car.destroyed) {
      const car = c.car;
      this.s1.copy(car.position).sub(target); this.s1.y = 0;
      const dist = this.s1.length();
      const f = car.forward(); f.y = 0;
      const to = this.s2.copy(target).sub(car.position); to.y = 0;
      const ang = Math.atan2(f.z * to.x - f.x * to.z, f.x * to.x + f.z * to.z);
      const sp = Math.abs(car.speed);
      car.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
      car.input.throttle = Math.abs(ang) > 1.9 && dist < 25 ? -0.7 : 1;
      if (Math.abs(ang) > 0.6 && sp > 16) car.input.throttle = 0.1;
      car.input.handbrake = false;
      if (sp < 0.8 && car.input.throttle > 0) car.input.throttle = 1;
      return;
    }
    if (c.mesh) {
      const dx = target.x - c.x, dz = target.z - c.z;
      const want = Math.atan2(dx, dz);
      let diff = want - c.heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      c.heading += THREE.MathUtils.clamp(diff * 3 * dt, -1.4 * dt, 1.4 * dt);
      c.speed = THREE.MathUtils.clamp(c.speed + dt * 10, 0, 13);
      c.x += Math.sin(c.heading) * c.speed * dt;
      c.z += Math.cos(c.heading) * c.speed * dt;
      c.mesh.position.set(c.x, 0.2, c.z);
      c.mesh.rotation.y = c.heading;
    }
  }

  private driveCops(dt: number) {
    if (this.cops.length < 2) return;
    const other = 1 - this.it;
    const itPos = this.copPos(this.it, this.va);
    const otherPos = this.copPos(other, this.vb);
    // IT hunts the trailing cop, drifting through the player when close.
    this.vc.copy(otherPos);
    const pp = this.game.player.position;
    if (pp.distanceToSquared(otherPos) < 3600) this.vc.lerp(this.vd.set(pp.x, 0.9, pp.z), 0.25);
    this.steerCop(this.it, this.vc, dt);
    // Trailing cop flees away from IT along the road.
    this.vd.set(otherPos.x - itPos.x, 0, otherPos.z - itPos.z);
    if (this.vd.lengthSq() < 0.01) this.vd.set(0, 0, 1);
    this.vd.normalize();
    this.vd.x = THREE.MathUtils.clamp(this.vd.x * 0.35, -0.35, 0.35);
    this.vc.set(otherPos.x + this.vd.x * 30, 0.9, otherPos.z + this.vd.z * 30);
    this.vc.x = THREE.MathUtils.clamp(this.vc.x, ROAD_X - 3.2, ROAD_X + 3.2);
    this.steerCop(other, this.vc, dt);
  }

  private checkTag() {
    if (!this.active || this.cops.length < 2 || this.tagCd > 0) return;
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed || pv.speedKmh <= TAG_SPEED) return;
    const other = 1 - this.it;
    const op = this.copPos(other, this.tmp);
    if (this.game.player.position.distanceTo(op) <= TAG_DIST) {
      this.swapTag();
    }
  }

  private swapTag() {
    this.it = 1 - this.it;
    this.swaps++;
    this.itTimer = 0;
    this.tagCd = 2;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'two-cop tag swap' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'two-cop-tag' });
    this.game.hud.toast('TAG SWAPPED', `${this.swaps}/${NEED} - +${PAY.job} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.swaps >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'two-cop tag gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'two-cop-tag' });
      this.game.hud.toast('GIG BANKED', `+${PAY.gig} dollars - all ${NEED} swaps`);
      this.stopRun();
      return;
    }
  }

  private stopRun() {
    this.active = false;
    this.setHud('');
    for (const c of this.cops) {
      if (c.car && !c.car.destroyed && this.game.player.vehicle !== c.car) {
        try { this.game.removeVehicle(c.car); } catch { /* already gone */ }
      }
      if (c.mesh) { this.group.remove(c.mesh); c.mesh.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); }
    }
    this.cops = [];
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = Math.min((cam.x - KX) ** 2 + (cam.z - KZ) ** 2, (cam.x - CX) ** 2 + (cam.z - CZ) ** 2) < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.tagCd > 0) this.tagCd -= d;
    if (!this.active) {
      this.setHud('');
      const p = this.game.player.position;
      const canStart = this.open() && !this.game.dead && p.distanceToSquared(this.tmp.set(KX, 0, KZ + 4.5)) < 36;
      if (canStart) {
        (this.game as any).interact?.offer({
          id: 'two-cop-tag-start', x: KX, y: 1, z: KZ + 4.5, r: 6, priority: 3,
          label: `Start Two-Cop Tag - ${PAY.gig} dollars`,
          act: () => this.start(), vehicleOk: true,
        });
      }
      for (const m of this.officers) if ((cam.x - m.object.position.x) ** 2 + (cam.z - m.object.position.z) ** 2 < 130 * 130) m.update(d);
      return;
    }
    this.timeLeft -= d;
    this.itTimer += d;
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkTag(); }
    if (this.itTimer >= 10) {
      this.itTimer = 0;
      this.timeLeft -= 10;
      this.game.hud.toast('IT TOO LONG', '-10s');
    }
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'two-cop-tag' });
      this.game.hud.toast('TIME UP', `${this.swaps}/${NEED} swaps`);
      this.stopRun();
      return;
    }
    this.driveCops(d);
    const other = 1 - this.it;
    this.copPos(other, this.tmp);
    this.blip.x = this.tmp.x; this.blip.z = this.tmp.z;
    this.game.frameBlips.push(this.blip);
    this.setHud(`TWO-COP TAG ${this.swaps}/${NEED} - ${Math.ceil(this.timeLeft)}s - IT ${this.it === 0 ? 'RED' : 'BLUE'}${this.itTimer >= 7 ? ' !' : ''}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      swaps: this.swaps, need: NEED, timeLeft: Math.round(this.timeLeft),
      it: this.it, itTimer: Math.round(this.itTimer),
      cops: this.cops.length, open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    if (this.active) this.stopRun();
    this.setHud('');
    for (const v of this.parked) if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    this.parked.length = 0;
    this.sprinkles?.dispose(); this.sprinkles = null;
    for (const m of this.officers) this.group.remove(m.object);
    this.officers.length = 0;
    this.cones?.dispose(); this.cones = null;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).twoCopTag;
  }
}
