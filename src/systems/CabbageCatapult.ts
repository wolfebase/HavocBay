import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHintCap } from '../ui/KeyHint';

const CX = 956, CZ = -938;
const NEAR = 300;
const RUN_SECS = 240;
const GRAV = 9.8;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _e = new THREE.Euler();
const _s1 = new THREE.Vector3(1, 1, 1);

interface Barrel { x: number; y: number; z: number; hit: boolean }

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class CabbageCatapult implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 26.1;
  private barrels: Barrel[] = [];
  private barrelBatch!: InstBatch;
  private cabbage!: THREE.Mesh;
  private cabbageGeo!: THREE.BufferGeometry;
  private cabbageMat = mats.unique({ color: 0x4f9e3a, roughness: 0.55 });
  private splat!: THREE.Mesh;
  private splatMat = mats.uniqueBasic({ color: 0x6fc24a, transparent: true, opacity: 0.85, depthWrite: false });
  private splatT = 0;
  private arm!: THREE.Group;
  private armT = -1; // <0 resting, else seconds since launch
  private sock!: THREE.Group;
  private sockCone!: THREE.Mesh;
  private sockMat = mats.unique({ color: 0xff8c2a, roughness: 0.6, side: THREE.DoubleSide });
  private aimRing!: InstHandle;
  private frameRing!: InstHandle;
  private farmers: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#7ee06a', size: 8 };
  private geos: THREE.BufferGeometry[] = [];
  private running = false;
  private timeLeft = 0;
  private hits = 0;
  private paid6 = false;
  private paid8 = false;
  private aim = 0; // radians from +x, towards +z
  private charging = false;
  private chargeV = 0;
  private snapT = 0;
  private windX = 0;
  private windZ = 0;
  private fly = false;
  private fx = 0; private fy = 0; private fz = 0;
  private fvx = 0; private fvy = 0; private fvz = 0;
  private spin = 0;

  constructor(private game: Game) {
    (game as any).cabbageCatapult = this;
    this.group.name = 'cabbage-catapult';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#d8ffb0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    const gy = this.gy;
    // catapult frame: two A-frames, cross beams, base sill, counterweight housing (merged, vertex colours)
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const g = tint(geo, hex); g.translate(x, y, z); parts.push(g);
    };
    for (const dz of [-1.1, 1.1]) {
      add(new THREE.BoxGeometry(0.28, 3.2, 0.28), CX - 0.6, gy + 1.6, CZ + dz, 0x7a4f2c);
      add(new THREE.BoxGeometry(0.28, 3.2, 0.28), CX + 1.2, gy + 1.6, CZ + dz, 0x8a5a34);
      const brace = tint(new THREE.BoxGeometry(2.4, 0.22, 0.22), 0x6b4326);
      brace.rotateZ(0.55); brace.translate(CX + 0.3, gy + 1.15, CZ + dz); parts.push(brace);
    }
    add(new THREE.BoxGeometry(3.6, 0.3, 0.3), CX + 0.3, gy + 2.35, CZ - 1.1, 0x9a6a3e);
    add(new THREE.BoxGeometry(3.6, 0.3, 0.3), CX + 0.3, gy + 2.35, CZ + 1.1, 0x9a6a3e);
    add(new THREE.BoxGeometry(0.3, 0.3, 2.6), CX + 0.3, gy + 2.35, CZ, 0x7a4f2c);
    add(new THREE.BoxGeometry(4.2, 0.25, 2.8), CX + 0.3, gy + 0.12, CZ, 0x6b4326);
    add(new THREE.BoxGeometry(0.9, 0.9, 0.9), CX - 1.1, gy + 1.9, CZ, 0x5a3d22);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = true; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // swinging arm: long beam, counterweight, pouch
    this.arm = new THREE.Group();
    this.arm.position.set(CX + 0.3, gy + 2.45, CZ);
    const aparts: THREE.BufferGeometry[] = [];
    const ab = tint(new THREE.BoxGeometry(3.4, 0.24, 0.24), 0xa87848); aparts.push(ab);
    const cw = tint(new THREE.BoxGeometry(0.8, 0.8, 0.8), 0x4a4f57); cw.translate(-1.55, -0.35, 0); aparts.push(cw);
    const pouch = tint(new THREE.BoxGeometry(0.5, 0.3, 0.5), 0xc8322f); pouch.translate(1.75, -0.12, 0); aparts.push(pouch);
    const ageo = mergeGeometries(aparts, false);
    aparts.forEach((g) => g.dispose());
    if (ageo) {
      this.geos.push(ageo);
      const am = new THREE.Mesh(ageo, mats.std({ vertexColors: true, roughness: 0.8 }));
      am.castShadow = true;
      this.arm.add(am);
    }
    this.arm.rotation.z = -0.45;
    this.group.add(this.arm);
    // barrels on a 25 m field east of the frame (one inst batch)
    const spots: [number, number][] = [[18, -8], [18, -3], [18, 2], [18, 7], [26, -6], [26, 0], [26, 6], [26, 11]];
    for (const [dx, dz] of spots) this.barrels.push({ x: CX + dx, y: this.ground(CX + dx, CZ + dz), z: CZ + dz, hit: false });
    this.barrelBatch = inst.batch(prop('barrelUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.4, 1.05, 0.4) });
    this.layoutBarrels();
    // one pooled cabbage
    this.cabbageGeo = new THREE.SphereGeometry(0.36, 14, 10);
    this.geos.push(this.cabbageGeo);
    this.cabbage = new THREE.Mesh(this.cabbageGeo, this.cabbageMat);
    this.cabbage.castShadow = false;
    this.cabbage.visible = false;
    this.cabbage.position.set(CX + 1.9, gy + 2.2, CZ);
    this.group.add(this.cabbage);
    // windsock on a pole
    this.sock = new THREE.Group();
    this.sock.position.set(CX - 4, this.ground(CX - 4, CZ - 7), CZ - 7);
    const poleGeo = new THREE.CylinderGeometry(0.06, 0.08, 3.6, 8); poleGeo.translate(0, 1.8, 0);
    this.geos.push(poleGeo);
    this.sock.add(new THREE.Mesh(poleGeo, mats.std({ color: 0x9aa2ab, roughness: 0.5, metalness: 0.6 })));
    const coneGeo = new THREE.ConeGeometry(0.42, 1.6, 10); coneGeo.rotateZ(Math.PI / 2); coneGeo.translate(0.85, 0, 0);
    this.geos.push(coneGeo);
    this.sockCone = new THREE.Mesh(coneGeo, this.sockMat);
    this.sockCone.position.y = 3.4;
    this.sock.add(this.sockCone);
    this.group.add(this.sock);
    // splat decal
    const splatGeo = new THREE.CircleGeometry(0.7, 18).rotateX(-Math.PI / 2);
    this.geos.push(splatGeo);
    this.splat = new THREE.Mesh(splatGeo, this.splatMat);
    this.splat.visible = false;
    this.group.add(this.splat);
    this.aimRing = inst.add('ring', { x: CX + 20, y: gy + 0.1, z: CZ, scale: 1, color: 0x7ee06a, owner: this.group, visible: false });
    this.frameRing = inst.add('ring', { x: CX + 0.3, y: gy + 0.1, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    // dressing
    props.add(this.group, 'stall', { x: CX - 7, z: CZ + 6, rotY: 0.4, text: 'CABBAGE\nCATAPULT', color: 0x6fbf4a });
    props.add(this.group, 'barrels', { x: CX - 8, z: CZ - 3, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX - 6, z: CZ - 4, rotY: -0.2 });
    props.add(this.group, 'lamp', { x: CX - 9, z: CZ + 9 });
    props.add(this.group, 'floodlight', { x: CX + 14, z: CZ - 12, rotY: 0.8 });
    props.add(this.group, 'floodlight', { x: CX + 32, z: CZ + 14, rotY: -0.7 });
    // farmers
    const fspots: [number, number][] = [[CX - 3, CZ + 4], [CX + 8, CZ - 5], [CX + 22, CZ - 12], [CX + 30, CZ + 2]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(fspots[i][0], this.ground(fspots[i][0], fspots[i][1]), fspots[i][1]);
      m.object.rotation.y = i % 2 ? -Math.PI / 2 : Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.farmers.push(m);
    }
  }

  private layoutBarrels() {
    for (let i = 0; i < this.barrels.length; i++) {
      const b = this.barrels[i];
      if (b.hit) { _m.makeScale(0.001, 0.001, 0.001); _m.setPosition(b.x, b.y - 1, b.z); }
      else _m.makeTranslation(b.x, b.y, b.z);
      this.barrelBatch.setMatrixAt(i, _m);
      this.barrelBatch.setColorAt(i, i % 2 ? new THREE.Color(0x3a7d2e) : new THREE.Color(0xc8432a));
    }
  }

  private start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 10 || h >= 20) { this.game.hud.toast('CLOSED', 'Cabbage Catapult opens 10:00-20:00'); return; }
    if (!charge(this.game, PAY.petty, 'cabbage catapult entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true; this.timeLeft = RUN_SECS;
    this.hits = 0; this.paid6 = false; this.paid8 = false;
    this.aim = 0; this.charging = false; this.chargeV = 0; this.snapT = 0; this.fly = false;
    for (const b of this.barrels) b.hit = false;
    this.layoutBarrels();
    this.game.bus.emit('mission', { kind: 'start', id: 'cabbage-catapult', text: 'Cabbage Catapult' });
    this.game.hud.toast('CABBAGE CATAPULT', `${keyHintCap()} A/D to aim, hold E to stretch, release to launch`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: CX, y: 1, z: CZ } });
  }

  stop() { if (this.running) this.end(false); }

  private end(ok: boolean) {
    this.running = false; this.charging = false; this.chargeV = 0; this.fly = false; this.snapT = 0;
    this.cabbage.visible = false; this.aimRing.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'cabbage-catapult' });
    this.game.hud.toast('CABBAGE CATAPULT', `${this.hits}/8 barrels splatted`);
    this.setHud('');
  }

  private launch() {
    const power = Math.max(0.15, Math.min(1, this.chargeV));
    const dx = Math.cos(this.aim), dz = Math.sin(this.aim);
    this.fx = CX + 2.1; this.fy = this.gy + 3.1; this.fz = CZ;
    const horiz = 13 + power * 11;
    this.fvx = dx * horiz; this.fvz = dz * horiz;
    this.fvy = 8 + power * 7;
    this.spin = 8 + power * 6;
    this.fly = true;
    this.cabbage.visible = true;
    this.armT = 0;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', { volume: 0.5, position: { x: CX, y: 2, z: CZ } });
  }

  private resolve() {
    this.fly = false;
    this.cabbage.visible = false;
    const gyAt = this.ground(this.fx, this.fz);
    this.splat.position.set(this.fx, gyAt + 0.08, this.fz);
    this.splat.visible = true; this.splatT = 1.4;
    let best = -1, bestD = 1e9;
    for (let i = 0; i < this.barrels.length; i++) {
      const b = this.barrels[i];
      if (b.hit) continue;
      const d = Math.hypot(b.x - this.fx, b.z - this.fz);
      if (d < bestD) { bestD = d; best = i; }
    }
    let water = false;
    try { water = (this.game.city as any).isWater?.(this.fx, this.fz) === true; } catch { /* fallback below */ }
    if (!water && (Math.hypot(this.fx - CX, this.fz - CZ) > 36)) water = true;
    if (best >= 0 && bestD <= 1.5) {
      this.barrels[best].hit = true;
      this.layoutBarrels();
      this.hits++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'cabbage barrel splat' });
      this.game.hud.toast('SPLAT!', `Barrel ${this.hits}/8 - +${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.6, position: { x: this.fx, y: 1, z: this.fz } });
      if (this.hits >= 6 && !this.paid6) { this.paid6 = true; this.game.bus.emit('cash', { amount: PAY.job, reason: 'six cabbage splats' }); this.game.hud.toast('SIX SPLATS!', `+${PAY.job} dollars bonus`); }
      if (this.hits >= 8 && !this.paid8) { this.paid8 = true; this.game.bus.emit('cash', { amount: PAY.score, reason: 'all eight cabbage splats' }); this.game.hud.toast('ALL EIGHT!', `+${PAY.score} dollars`); }
      if (this.hits >= 8) this.end(true);
    } else if (water) {
      const lost = takeUpTo(this.game, PAY.petty, 'cabbage in the river');
      this.game.hud.toast('IN THE RIVER!', lost > 0 ? `${lost} dollars washed away` : 'The cabbage is gone');
    } else {
      this.game.hud.toast('MISSED', 'Lead the barrel - the wind drifts every shot');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.running; }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const t = this.game.time;
    this.windZ = 3.2 * Math.sin(t * 0.07) + 1.6 * Math.sin(t * 0.23 + 1.7);
    this.windX = 1.9 * Math.sin(t * 0.05 + 2.1);
    this.sock.rotation.y = Math.atan2(this.windX, this.windZ);
    this.sockCone.scale.x = 0.85 + Math.min(1, Math.hypot(this.windX, this.windZ) / 5) * 0.4 + Math.sin(t * 7) * 0.05;
    this.frameRing.setColor(this.running ? 0x7ee06a : 0xffd23f);
    const cd = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ);
    if (cd < 16900) for (const f of this.farmers) f.update(d);
    if (this.splatT > 0) { this.splatT -= d; if (this.splatT <= 0) this.splat.visible = false; }
    // arm animation: rest, pulled back while charging, snap on launch, settle
    if (this.armT >= 0) {
      this.armT += d;
      this.arm.rotation.z = this.armT < 0.12 ? 0.75 : 0.75 - Math.min(1, (this.armT - 0.12) * 2.2) * 1.2;
      if (this.armT > 0.7) { this.armT = -1; this.arm.rotation.z = -0.45; }
    } else if (this.charging) {
      this.arm.rotation.z = -0.45 - this.chargeV * 0.45;
    }
    this.arm.rotation.y = -this.aim;
    // flying cabbage: real arc with wind drift
    if (this.fly) {
      this.fvy -= GRAV * d;
      this.fvx += this.windX * 0.6 * d;
      this.fvz += this.windZ * 0.6 * d;
      this.fx += this.fvx * d; this.fy += this.fvy * d; this.fz += this.fvz * d;
      _e.set(this.spin * t, this.spin * 0.6 * t, 0);
      _q.setFromEuler(_e);
      _m.compose(_v.set(this.fx, this.fy, this.fz), _q, _s1);
      this.cabbage.matrixAutoUpdate = false;
      this.cabbage.matrix.copy(_m);
      this.cabbage.matrixWorldNeedsUpdate = true;
      if (this.fy <= this.ground(this.fx, this.fz) + 0.35) { this.cabbage.matrixAutoUpdate = true; this.resolve(); }
    }
    const h = this.game.gfx.timeOfDay;
    const open = h >= 10 && h < 20;
    const p = this.game.player.position;
    const atFrame = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && !this.game.player.vehicle && !this.game.dead;
    if (!this.running) {
      if (open && atFrame) (this.game as any).interact?.offer({
        id: 'cabbage-catapult-entry', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: `Cabbage Catapult - ${PAY.petty} dollars entry`,
        act: () => this.start(),
      });
      this.aimRing.setVisible(false);
      this.setHud('');
      if (open) this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(true); return; }
    this.game.frameBlips.push(this.blip);
    if (this.snapT > 0) {
      this.snapT -= d;
      this.setHud(`ROPE SNAPPED - ${Math.ceil(Math.max(0, this.snapT))}s  Splats ${this.hits}/8`);
      this.aimRing.setVisible(false);
      return;
    }
    if (atFrame && !this.fly) {
      this.aim += this.game.input.axis('KeyA', 'KeyD') * 0.55 * d;
      this.aim = Math.max(-0.45, Math.min(0.45, this.aim));
      if (this.game.input.down('KeyE')) {
        if (!this.charging) { this.charging = true; this.chargeV = 0; }
        this.chargeV = Math.min(1.15, this.chargeV + d / 1.15);
        if (this.chargeV >= 1.02) {
          this.charging = false; this.chargeV = 0; this.snapT = 5;
          this.game.hud.toast('ROPE SNAPPED!', 'Over-stretched - 5 seconds');
          (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.6, position: { x: CX, y: 2, z: CZ } });
        }
      } else if (this.charging) {
        this.charging = false;
        this.launch();
        this.chargeV = 0;
      }
      // phone: hold the prompt to stretch, release to launch (charge polled above)
      (this.game as any).interact?.offer({
        id: 'cabbage-catapult-stretch', x: CX, y: 1, z: CZ, r: 5, priority: 9, hold: 60,
        label: this.charging ? `Stretched ${Math.round(Math.min(1, this.chargeV) * 100)}% - release to launch` : 'Hold to stretch - A/D aim',
        act: () => { /* charge is polled from input.down('KeyE') */ },
      });
      // predicted landing ring (no wind, then drift approx)
      const power = Math.max(0.15, Math.min(1, this.charging ? this.chargeV : 0.5));
      const horiz = 13 + power * 11, vy0 = 8 + power * 7;
      const y0 = this.gy + 3.1;
      const disc = Math.max(0, vy0 * vy0 + 2 * GRAV * (y0 - (this.gy + 0.35)));
      const flight = (vy0 + Math.sqrt(disc)) / GRAV;
      const px = this.fx === 0 ? CX + 2.1 : this.fx;
      const lx = CX + 2.1 + Math.cos(this.aim) * horiz * flight + this.windX * 0.6 * flight * flight * 0.5;
      const lz = CZ + Math.sin(this.aim) * horiz * flight + this.windZ * 0.6 * flight * flight * 0.5;
      this.aimRing.setVisible(true);
      this.aimRing.set(lx, this.ground(lx, lz) + 0.12, lz, 1 + (this.charging ? power * 0.6 : 0.2));
      this.aimRing.setColor(this.charging && this.chargeV > 0.85 ? 0xff5040 : 0x7ee06a);
      void px;
    } else {
      if (this.charging) { this.charging = false; this.chargeV = 0; }
      this.aimRing.setVisible(false);
    }
    const secs = Math.ceil(this.timeLeft);
    const windTxt = this.windZ > 0.8 ? 'wind +z' : this.windZ < -0.8 ? 'wind -z' : 'calm';
    this.setHud(`Splats ${this.hits}/8  ${windTxt}  ${Math.floor(secs / 60)}:${secs % 60 < 10 ? '0' : ''}${secs % 60} left${this.charging ? `  stretch ${Math.round(Math.min(1, this.chargeV) * 100)}%` : ''}`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      hits: this.hits, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      windX: Math.round(this.windX * 10) / 10, windZ: Math.round(this.windZ * 10) / 10,
      charging: this.charging, charge: Math.round(this.chargeV * 100) / 100,
      aim: Math.round(this.aim * 100) / 100, flying: this.fly, snapT: Math.round(this.snapT * 10) / 10,
      barrelsHit: this.barrels.filter((b) => b.hit).length,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false; this.charging = false; this.fly = false;
    this.game.gfx.scene.remove(this.group);
    this.aimRing?.remove(); this.frameRing?.remove();
    this.barrelBatch?.dispose();
    for (const g of this.geos) g.dispose();
    this.cabbageMat.dispose(); this.splatMat.dispose(); this.sockMat.dispose();
    this.hud?.remove();
    delete (this.game as any).cabbageCatapult;
  }
}
