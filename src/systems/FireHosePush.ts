import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const HX = 430, HZ = -70;          // hose on the sidewalk, 12 m off the z=-82 road, 20 m off the x=410 road
const DX = 478, DZ = -69;           // drain at the far end of the sidewalk strip
const STRIP_Z0 = -71, STRIP_Z1 = -64.5;
const NEAR = 300;
const NEED = 6, TIME_LIMIT = 180, RANGE = 18;
const POOL = 220;

interface Barrel { x: number; z: number; vx: number; vz: number; roll: number; homeX: number; homeZ: number; scored: boolean; respawn: number; farFlag: boolean; moved: boolean }
interface ConeP { x: number; z: number; vx: number; vz: number; h: InstHandle; moved: boolean }
interface Ped { m: CharacterModel; x: number; z: number; yaw: number; tx: number; tz: number; vx: number; vz: number; soak: number; heated: boolean; flee: number; moved: boolean }
interface Drop { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number }

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1), _axis = new THREE.Vector3();
const _c = new THREE.Color();

export class FireHosePush implements System {
  static anchor = { x: HX, z: HZ, r: 140 };
  private group = new THREE.Group();
  private hoseG = new THREE.Group();
  private barrels: Barrel[] = [];
  private cones: ConeP[] = [];
  private peds: Ped[] = [];
  private drops: Drop[] = [];
  private barrelBatch!: InstBatch;
  private drainRing!: InstHandle;
  private drainDisc!: InstHandle;
  private hoseMat: THREE.MeshStandardMaterial;
  private nozzle!: THREE.Mesh;
  private pts!: THREE.Points;
  private ptsGeo!: THREE.BufferGeometry;
  private ptsPos!: Float32Array;
  private blip: Blip = { x: DX, z: DZ, color: '#39d7ff', size: 9 };
  private car: Vehicle | null = null;
  private ownedGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private score = 0;
  private left = 0;
  private sprayUntil = -1;
  private sprayAcc = 0;
  private spawnAcc = 0;
  private disposed = false;
  private visible = false;

  constructor(private game: Game) {
    (game as any).fireHosePush = this;
    this.group.name = 'fire-hose-push';
    this.game.gfx.scene.add(this.group);
    this.hoseMat = mats.unique({ color: 0xc22e2e, roughness: 0.45, metalness: 0.55 });
    this.buildSet();
    this.buildHose();
    this.buildSpray();
    this.buildBarrels();
    this.buildCones();
    this.buildPeds();
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private buildSet() {
    props.add(this.group, 'stall', { x: 424, z: HZ, rotY: Math.PI / 2, text: 'JET WASH', color: 0x1e9fd8 });
    props.add(this.group, 'crates', { x: 438, z: -71.7, rotY: 0.3, color: 0xb07840 });
    props.add(this.group, 'crates', { x: 472, z: -71.7, rotY: -0.2, color: 0xb07840 });
    props.add(this.group, 'lamp', { x: 450, z: -71.3 });
    props.add(this.group, 'lamp', { x: 470, z: -71.3 });
    props.add(this.group, 'neon', { x: HX, y: 4.2, z: -68.1, rotY: Math.PI, text: 'JET', color: 0x39d7ff });
    props.add(this.group, 'barrels', { x: 425.5, z: -71.3, color: 0x2e7d46 });
    this.drainRing = inst.add('ring', { x: DX, y: 0.06, z: DZ, scale: 2.3, color: 0x39d7ff, owner: this.group });
    this.drainDisc = inst.add('disc', { x: DX, y: 0.04, z: DZ, scale: 2.1, color: 0x0c3542, owner: this.group });
    // wet patch under the hose, always on so the place reads from the show spot
    inst.add('shadow', { x: HX + 2, y: 0.03, z: HZ, scale: 2.6, color: 0x123a4a, owner: this.group });
  }

  private buildHose() {
    const parts: THREE.BufferGeometry[] = [];
    const pipe = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, w = 0.16, h = 1, d = 0.16) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); parts.push(g.toNonIndexed());
    };
    pipe(-0.7, 0.45, 0, 0, 0, Math.PI / 2, 0.14, 1.5);                 // horizontal feed pipe
    pipe(0, 0.55, 0);                                                 // riser
    pipe(0.55, 1.15, 0, 0, 0, Math.PI / 2 - 0.55, 0.14, 1.3);           // angled nozzle arm
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.ownedGeos.push(geo);
    const mesh = new THREE.Mesh(geo, this.hoseMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.hoseG.add(mesh);
    const nozzleGeo = new THREE.CylinderGeometry(0.09, 0.12, 0.34, 10);
    this.ownedGeos.push(nozzleGeo);
    this.nozzle = new THREE.Mesh(nozzleGeo, mats.std({ color: 0x22262c, roughness: 0.35, metalness: 0.8 }));
    this.nozzle.position.set(1.05, 1.28, 0); this.nozzle.rotation.z = -0.55;
    this.nozzle.castShadow = false;
    this.hoseG.add(this.nozzle);
    this.hoseG.position.set(HX, 0, HZ);
    this.hoseG.rotation.y = 0; // nozzle points +x, down the strip
    this.group.add(this.hoseG);
  }

  private buildSpray() {
    this.ptsPos = new Float32Array(POOL * 3);
    this.ptsGeo = new THREE.BufferGeometry();
    this.ptsGeo.setAttribute('position', new THREE.BufferAttribute(this.ptsPos, 3));
    this.pts = new THREE.Points(this.ptsGeo, mats.uniqueBasic({ color: 0xbfefff, transparent: true, opacity: 0.85, depthWrite: false }));
    this.pts.frustumCulled = false;
    this.pts.renderOrder = 5;
    for (let i = 0; i < POOL; i++) this.drops.push({ x: 0, y: -10, z: 0, vx: 0, vy: 0, vz: 0, life: 0 });
    this.group.add(this.pts);
  }

  private buildBarrels() {
    this.barrelBatch = inst.batch('pole', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.46, 0.92, 0.46), color: 0xd8482e });
    const homes: [number, number][] = [[440, -69.5], [446, -67.9], [453, -70.1], [460, -67.7], [466, -69.9], [472, -68.1], [443, -70.5], [467, -70.3]];
    for (const [x, z] of homes) this.barrels.push({ x, z, vx: 0, vz: 0, roll: 0, homeX: x, homeZ: z, scored: false, respawn: 0, farFlag: false, moved: true });
    this.barrelBatch.setColorAt(1, _c.setHex(0x2e9e57));
    this.barrelBatch.setColorAt(3, _c.setHex(0x2e9e57));
    this.barrelBatch.setColorAt(5, _c.setHex(0x2e9e57));
  }

  private buildCones() {
    for (let i = 0; i < 6; i++) {
      const x = 441 + i * 6, z = -70.1 + (i % 2 ? 1.6 : -0.4);
      const h = inst.add(prop('cone'), { x, y: 0, z, owner: this.group });
      this.cones.push({ x, z, vx: 0, vz: 0, h, moved: false });
    }
  }

  private buildPeds() {
    for (let i = 0; i < 8; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('worker', i % 2 === 1, () => 0.13 + i * 0.11));
        const x = 440 + i * 4.5, z = -69.5 + (i % 2 ? 1.2 : -1.2);
        m.object.position.set(x, 0, z);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.peds.push({ m, x, z, yaw: Math.PI / 2, tx: x, tz: z, vx: 0, vz: 0, soak: 0, heated: false, flee: 0, moved: true });
      } catch { /* a missing GLB must not kill the place */ }
    }
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(452, 0.9, -72.75), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  busy() { return this.running; }

  start() {
    if (this.running || this.disposed) return;
    this.running = true; this.score = 0; this.left = TIME_LIMIT; this.sprayUntil = -1;
    for (const b of this.barrels) { b.x = b.homeX; b.z = b.homeZ; b.vx = 0; b.vz = 0; b.scored = false; b.respawn = 0; b.farFlag = false; b.moved = true; }
    for (const c of this.cones) { c.vx = 0; c.vz = 0; c.moved = true; }
    for (const p of this.peds) { p.vx = 0; p.vz = 0; p.soak = 0; p.heated = false; p.flee = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'fire-hose-push', text: 'Push 6 barrels into the drain' });
    this.game.hud.toast('JET WASH', `Push ${NEED} barrels into the drain - ${TIME_LIMIT}s`);
  }

  stop(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.sprayUntil = -1;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'fire hose gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'fire-hose-push' });
      this.game.hud.toast('GIG BANKED', `+${PAY.gig} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/laser1.ogg', { volume: 0.4, position: new THREE.Vector3(HX, 1.5, HZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'fire-hose-push' });
    }
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 20; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private aimDir(): { dx: number; dz: number } {
    const p = this.game.player;
    if (!p.vehicle && Math.hypot(p.position.x - HX, p.position.z - HZ) < 7) {
      return { dx: Math.sin(p.facing), dz: Math.cos(p.facing) };
    }
    return { dx: 1, dz: 0 };
  }

  private sprayOn() { return this.running && this.game.time < this.sprayUntil; }

  private jetHit(x: number, z: number, dx: number, dz: number): number {
    const along = (x - HX) * dx + (z - HZ) * dz;
    if (along < 0.8 || along > RANGE) return 0;
    const perp = Math.abs((x - HX) * dz - (z - HZ) * dx);
    return perp < 1.1 + along * 0.14 ? 1 - along / (RANGE + 4) : 0;
  }

  private stepSpray(dt: number) {
    if (!this.sprayOn()) return;
    const { dx, dz } = this.aimDir();
    this.hoseG.rotation.y = Math.atan2(-dz, dx); // nozzle arm (local +x) tracks the aim
    this.spawnAcc += dt;
    while (this.spawnAcc > 0.008) {
      this.spawnAcc -= 0.008;
      const d = this.drops.find((q) => q.life <= 0); if (!d) break;
      d.x = HX + dx * 1.1; d.y = 1.3; d.z = HZ + dz * 1.1;
      d.vx = dx * (13 + Math.random() * 2); d.vy = 3.1 + Math.random() * 0.8; d.vz = dz * (13 + Math.random() * 2);
      d.life = 0.85;
    }
    this.sprayAcc += dt;
    if (this.sprayAcc < 0.1) return; // push check 10 Hz only
    this.sprayAcc = 0;
    for (const b of this.barrels) {
      if (b.scored) continue;
      const k = this.jetHit(b.x, b.z, dx, dz); if (!k) continue;
      b.vx += dx * 8.5 * k; b.vz += dz * 8.5 * k; b.moved = true;
    }
    for (const c of this.cones) {
      const k = this.jetHit(c.x, c.z, dx, dz); if (!k) continue;
      c.vx += dx * 11 * k; c.vz += dz * 11 * k; c.moved = true;
    }
    for (const p of this.peds) {
      const k = this.jetHit(p.x, p.z, dx, dz); if (!k) continue;
      p.vx += dx * 7 * k; p.vz += dz * 7 * k; p.soak += 0.5; p.flee = 4; p.moved = true;
      if (p.soak > 6 && !p.heated) {
        p.heated = true;
        this.game.wanted.addHeat(10);
        this.game.hud.toast('PED SOAKED', 'Heat +10 - keep the jet on the barrels');
      }
    }
  }

  private stepPhysics(dt: number) {
    for (const b of this.barrels) {
      if (b.scored) {
        b.respawn -= dt;
        if (b.respawn <= 0) { b.scored = false; b.x = b.homeX; b.z = b.homeZ; b.vx = 0; b.vz = 0; b.farFlag = false; b.moved = true; }
        continue;
      }
      const sp = Math.hypot(b.vx, b.vz);
      if (sp > 0.05) {
        b.x += b.vx * dt; b.z += b.vz * dt;
        const decay = Math.exp(-1.1 * dt); b.vx *= decay; b.vz *= decay;
        b.roll += sp * dt / 0.46; b.moved = true;
      }
      if (b.x < HX + 2) b.x = HX + 2; if (b.x > DX + 4) b.x = DX + 4;
      if (b.z < STRIP_Z0) { b.z = STRIP_Z0; b.vz = Math.abs(b.vz) * 0.4; }
      if (b.z > STRIP_Z1) { b.z = STRIP_Z1; b.vz = -Math.abs(b.vz) * 0.4; }
      const homeD2 = (b.x - b.homeX) ** 2 + (b.z - b.homeZ) ** 2;
      if (!b.farFlag && homeD2 > 100) { b.farFlag = true; this.left = Math.max(0, this.left - 10); this.game.hud.toast('BARREL WANDERED', '-10 seconds'); }
      if (b.farFlag && homeD2 < 64) b.farFlag = false;
      if ((b.x - DX) ** 2 + (b.z - DZ) ** 2 < 5.3) {
        b.scored = true; b.respawn = 1.6; b.moved = true; this.score++;
        this.game.hud.toast('IN THE DRAIN', `${this.score}/${NEED}`);
        (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/laser1.ogg', { volume: 0.35, position: new THREE.Vector3(b.x, 1, b.z) });
        if (this.score >= NEED) { this.stop(true); return; }
      }
    }
    for (let i = 0; i < this.barrels.length; i++) for (let j = i + 1; j < this.barrels.length; j++) {
      const a = this.barrels[i], c = this.barrels[j];
      if (a.scored || c.scored) continue;
      const dx = c.x - a.x, dz = c.z - a.z, d2 = dx * dx + dz * dz;
      if (d2 > 0.81 || d2 < 1e-6) continue;
      const d = Math.sqrt(d2), push = (0.9 - d) * 0.5;
      a.x -= dx / d * push; a.z -= dz / d * push; c.x += dx / d * push; c.z += dz / d * push;
      a.moved = c.moved = true;
    }
    for (const c of this.cones) {
      if (Math.hypot(c.vx, c.vz) > 0.05) {
        c.x += c.vx * dt; c.z += c.vz * dt;
        const decay = Math.exp(-1.4 * dt); c.vx *= decay; c.vz *= decay; c.moved = true;
      }
      c.x = Math.max(HX + 1, Math.min(DX + 3, c.x));
      c.z = Math.max(STRIP_Z0, Math.min(STRIP_Z1, c.z));
    }
  }

  private stepPeds(dt: number) {
    for (const p of this.peds) {
      p.flee = Math.max(0, p.flee - dt);
      if (Math.hypot(p.tx - p.x, p.tz - p.z) < 1 || Math.random() < 0.002) {
        p.tx = HX + 10 + Math.random() * 44; p.tz = STRIP_Z0 + 1 + Math.random() * (STRIP_Z1 - STRIP_Z0 - 2);
      }
      const wx = p.tx - p.x, wz = p.tz - p.z, wl = Math.hypot(wx, wz) || 1;
      const walk = p.flee > 0 ? 3.4 : 1.3;
      p.x += (wx / wl * walk + p.vx) * dt; p.z += (wz / wl * walk + p.vz) * dt;
      const decay = Math.exp(-2 * dt); p.vx *= decay; p.vz *= decay;
      p.x = Math.max(HX + 4, Math.min(DX + 3, p.x));
      p.z = Math.max(STRIP_Z0, Math.min(STRIP_Z1, p.z));
      p.yaw = Math.atan2(wx + p.vx, wz + p.vz);
      p.m.object.position.set(p.x, 0, p.z);
      p.m.object.rotation.y = p.yaw;
      p.m.locomote(p.flee > 0 ? 3.4 : 1.3);
      p.m.update(dt);
    }
  }

  private flush() {
    let dirty = false;
    for (let i = 0; i < this.barrels.length; i++) {
      const b = this.barrels[i]; if (!b.moved && !b.scored) continue; b.moved = false;
      if (b.scored && b.respawn > 1.55) continue;
      if (b.scored) { this.barrelBatch.setMatrixAt(i, _m.makeTranslation(-50, -10, -50)); continue; }
      const sp = Math.hypot(b.vx, b.vz);
      if (sp > 0.3) { _axis.set(-b.vz / sp, 0, b.vx / sp); _q.setFromAxisAngle(_axis, b.roll); }
      else _q.identity();
      _v.set(b.x, 0, b.z);
      _m.compose(_v, _q, _s);
      this.barrelBatch.setMatrixAt(i, _m);
      dirty = true;
    }
    for (const c of this.cones) {
      if (!c.moved) continue; c.moved = false;
      c.h.set(c.x, 0, c.z, 1, c.vx * 0.08);
    }
    if (dirty) this.barrelBatch.instanceMatrix.needsUpdate = true;
  }

  private stepDrops(dt: number) {
    let any = false;
    for (let i = 0; i < this.drops.length; i++) {
      const d = this.drops[i];
      if (d.life > 0) {
        d.life -= dt; any = true;
        d.vy -= 13.5 * dt; d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
        if (d.y < 0.05) { d.y = 0.05; d.vy = 0; d.vx *= 0.85; d.vz *= 0.85; }
      }
      this.ptsPos[i * 3] = d.x; this.ptsPos[i * 3 + 1] = d.y; this.ptsPos[i * 3 + 2] = d.z;
    }
    if (any) this.ptsGeo.attributes.position.needsUpdate = true;
    this.pts.visible = any || this.sprayOn();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - HX) ** 2 + (cam.z - HZ) ** 2 > NEAR * NEAR;
    this.visible = !far;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player;
    const onFoot = !p.vehicle && !this.game.dead;
    const nearHose = onFoot && (p.position.x - HX) ** 2 + (p.position.z - HZ) ** 2 < 16;
    if (this.running) {
      this.left -= d;
      if (this.left <= 0) { this.stop(false); this.game.hud.toast('TIME UP', `${this.score}/${NEED} barrels in`); }
      else this.setHud(`JET ${this.score}/${NEED} - ${Math.ceil(this.left)}s`);
      if (nearHose) {
        (this.game as any).interact?.offer({
          id: 'firehose-spray', x: HX, y: 1.2, z: HZ, r: 3.6, priority: 5, hold: 0.3,
          label: 'Hold to spray the jet',
          act: () => { this.sprayUntil = this.game.time + 0.7; },
        });
      }
      this.stepSpray(d);
      this.stepPhysics(d);
      this.stepPeds(d);
      this.stepDrops(d);
      this.game.frameBlips.push(this.blip);
      const pulse = 2.3 + Math.sin(this.game.time * 5) * 0.15;
      this.drainRing.set(DX, 0.06, DZ, pulse);
    } else {
      this.setHud('');
      this.stepDrops(d);
      this.stepPeds(d);
      if (nearHose) {
        (this.game as any).interact?.offer({
          id: 'firehose-start', x: HX, y: 1.2, z: HZ, r: 4, priority: 4,
          label: this.open() ? `Start the JET wash - ${NEED} barrels pay ${PAY.gig} dollars` : 'JET WASH closed - 11:00-20:00',
          act: () => { if (this.open()) this.start(); },
        });
      }
      if (this.game.time >= this.sprayUntil) this.stepPhysics(d);
    }
    this.flush();
  }

  debug() {
    return { active: this.running, visible: this.group.visible, score: this.score, left: Math.ceil(this.left), barrels: this.barrels.length, peds: this.peds.length, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.barrelBatch?.dispose();
    for (const c of this.cones) c.h.remove();
    this.drainRing?.remove(); this.drainDisc?.remove();
    this.ptsGeo.dispose();
    this.hoseMat.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownedGeos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).fireHosePush;
  }
}
