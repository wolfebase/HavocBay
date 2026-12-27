/**
 * S3643 - Wind Farm rebuild at (1100, -750), ground about 15.5 m.
 * The yaw is the gust: each hub slowly yaws toward the gust direction and
 * only pays while it is yawed into a live gust. Ride the yaw (3 s), not the
 * spin: a straight hub costs a 10 s wasted ride. Six yaw rides bank PAY.job.
 * One timber shed with rust roof and blade-rack porch, one parked car,
 * six turbines, 6 PropKit props, 3 materials.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';

const CX = 1100, CZ = -750, GY = 15.5, HUB_H = 32, NEAR = 600;
const OFFS: [number, number][] = [[-32, -20], [-14, 18], [14, 20], [32, -14], [-42, 10], [44, 12]];
const TIMBER = 0x8a6a42, DARK = 0x3a2f22, RUST = 0xa84f2c, CONC = 0xa8a39a, GRAVEL = 0x8d867c, STEEL = 0x6a7078, WHITE = 0xe8eaec, YELLOW = 0xf2b705, GREEN = 0x3cdc5a;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) { return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex); }
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0) { return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, 0, 0, hex); }
const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

interface Turb { x: number; z: number; gy: number; yaw: number; spin: number; }

export class WindFarm implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private turbs: Turb[] = [];
  private blades!: THREE.InstancedMesh;
  private nacelles!: THREE.InstancedMesh;
  private markers!: THREE.InstancedMesh;
  private lamps!: THREE.InstancedMesh;
  private glow = mats.unique({ color: 0x2a1a05, emissive: 0xffc23a, emissiveIntensity: 1, roughness: 0.4 });
  private myGeos: THREE.BufferGeometry[] = [];
  private cols: RAPIER.Collider[] = [];
  private car: any = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private dummy = new THREE.Object3D();
  private qYaw = new THREE.Quaternion();
  private qSpin = new THREE.Quaternion();
  private q = new THREE.Quaternion();
  private up = new THREE.Vector3(0, 1, 0);
  private fwd = new THREE.Vector3();
  private windSpeed = 8;
  private gustLeft = 6;
  private gustDir = -1.1;
  private nextGust = 7;
  private gusting = false;
  private rides = 0;
  private ride: { i: number; t: number; dur: number; straight: boolean; bx: number; by: number; bz: number } | null = null;

  constructor(private game: Game) {
    (game as any).windFarm = this;
    this.group.name = 'wind-farm';
    game.gfx.scene.add(this.group);
    for (const [ox, oz] of OFFS) this.turbs.push({ x: CX + ox, z: CZ + oz, gy: this.ground(CX + ox, CZ + oz), yaw: -1.1 + ox * 0.02, spin: Math.random() * 6 });
    this.buildStatic();
    this.buildMovers();
    this.buildProps();
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private ground(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ } return GY; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9)); if (c) this.cols.push(c); } catch { /* no collider */ }
  }
  private hubY(t: Turb) { return t.gy + HUB_H; }
  private hubPos(t: Turb, out: THREE.Vector3) { out.set(t.x + Math.sin(t.yaw) * 4.5, this.hubY(t) + 0.3, t.z + Math.cos(t.yaw) * 4.5); return out; }

  private buildStatic() {
    const gy = this.ground(CX, CZ), parts: THREE.BufferGeometry[] = [];
    // apron + shed: timber walls, rust roof, porch, blade rack
    parts.push(box(16, 0.3, 12, CX, gy + 0.15, CZ, GRAVEL));
    parts.push(box(12, 4, 6, CX, gy + 2, CZ, TIMBER));
    for (const px of [-5.6, 5.6]) for (const pz of [-2.7, 2.7]) parts.push(box(0.5, 4.3, 0.5, CX + px, gy + 2.15, CZ + pz, DARK));
    parts.push(box(7.2, 3.6, 0.15, CX, gy + 1.8, CZ - 3.05, 0x7a5c38)); // front boards
    parts.push(box(1.4, 2.6, 0.18, CX - 3, gy + 1.3, CZ - 3.1, DARK)); // door, north face
    parts.push(box(2.2, 1.1, 0.12, CX + 2.8, gy + 2, CZ - 3.12, 0xa8d8e8));
    parts.push(box(13.4, 0.25, 4.2, CX, gy + 4.55, CZ - 0.8, RUST, 0)); // roof slab
    parts.push(box(13.4, 0.18, 3.4, CX, gy + 4.6, CZ - 1.4, RUST));
    parts.push(box(0.3, 0.6, 7.4, CX, gy + 4.85, CZ, DARK)); // ridge
    // porch + blade rack on the north (-z) side, facing the show camera
    parts.push(box(9, 0.3, 3.2, CX, gy + 0.15, CZ - 4.6, CONC));
    for (const px of [-4.2, 4.2]) parts.push(box(0.35, 2.8, 0.35, CX + px, gy + 1.4, CZ - 6, DARK));
    parts.push(box(9.4, 0.25, 0.25, CX, gy + 2.9, CZ - 6, RUST));
    for (let i = 0; i < 3; i++) parts.push(box(0.5, 9, 0.12, CX - 3 + i * 3, gy + 4.5, CZ - 5.6, WHITE));
    // turbines: tapered towers + bases only; nacelles/blades/markers move with yaw
    for (const t of this.turbs) {
      parts.push(cyl(3.2, 3.6, 1, t.x, t.gy + 0.5, t.z, CONC, 12));
      parts.push(cyl(1.1, 2.2, HUB_H - 1, t.x, t.gy + 0.5 + (HUB_H - 1) / 2, t.z, WHITE, 12));
      parts.push(cyl(1.45, 1.45, 0.5, t.x, t.gy + HUB_H - 1.2, t.z, YELLOW, 10));
      this.solid(t.x, t.gy, t.z, 2.4, 1.2, 2.4);
    }
    this.solid(CX, gy, CZ, 6, 2, 3);
    const geo = mergeGeometries(parts)!; this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.2 }));
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'windfarm-static';
    this.group.add(mesh);
  }

  private buildMovers() {
    const bladeGeo = new THREE.BoxGeometry(0.55, 11, 0.16).translate(0, 5.5, 0); this.myGeos.push(bladeGeo);
    this.blades = new THREE.InstancedMesh(bladeGeo, mats.std({ color: 0xf4f6f8, roughness: 0.35, metalness: 0.1 }), this.turbs.length * 3);
    this.blades.name = 'windfarm-blades'; this.blades.frustumCulled = false; this.blades.visible = false;
    const nacGeo = new THREE.BoxGeometry(2.4, 2.2, 6.4); this.myGeos.push(nacGeo);
    this.nacelles = new THREE.InstancedMesh(nacGeo, this.blades.material as THREE.Material, this.turbs.length);
    this.nacelles.name = 'windfarm-nacelles'; this.nacelles.frustumCulled = false;
    const markGeo = new THREE.OctahedronGeometry(0.55); this.myGeos.push(markGeo);
    this.markers = new THREE.InstancedMesh(markGeo, this.glow, this.turbs.length);
    this.markers.name = 'windfarm-yaw-markers'; this.markers.frustumCulled = false;
    const lampGeo = new THREE.SphereGeometry(0.3, 8, 6); this.myGeos.push(lampGeo);
    this.lamps = new THREE.InstancedMesh(lampGeo, this.glow, 2);
    this.lamps.name = 'windfarm-shed-lamps'; this.lamps.frustumCulled = false;
    const gy = this.ground(CX, CZ);
    for (let i = 0; i < 2; i++) { this.dummy.position.set(CX - 5.6 + i * 11.2, gy + 3.1, CZ - 6); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix(); this.lamps.setMatrixAt(i, this.dummy.matrix); }
    this.group.add(this.blades, this.nacelles, this.markers, this.lamps);
  }

  private buildProps() {
    const gy = (x: number, z: number) => this.ground(x, z);
    props.add(this.group, 'sign', { x: CX, y: gy(CX, CZ - 6.8), z: CZ - 6.8, rotY: Math.PI, text: 'WIND FARM', color: 0xffc23a });
    props.add(this.group, 'lamp', { x: CX + 8.5, y: gy(CX + 8.5, CZ - 5), z: CZ - 5 });
    props.add(this.group, 'stall', { x: CX - 9, y: gy(CX - 9, CZ - 2), z: CZ - 2, rotY: Math.PI / 2, text: 'BLADES', color: 0xff8a2a });
    props.add(this.group, 'desk', { x: CX + 8, y: gy(CX + 8, CZ + 2), z: CZ + 2, rotY: -Math.PI / 2, text: 'YAW RIDE' });
    props.add(this.group, 'barrels', { x: CX - 7.5, y: gy(CX - 7.5, CZ + 4.5), z: CZ + 4.5, color: 0x2a6fd8 });
    props.add(this.group, 'cones', { x: CX + 4, y: gy(CX + 4, CZ - 7.2), z: CZ - 7.2, rotY: 0.4 });
  }

  private spawnCar() {
    try {
      const gy = this.ground(CX + 13, CZ - 2);
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 13, gy + 0.6, CZ - 2), Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true; this.car = v;
    } catch { /* no car this load */ }
  }

  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private aligned(t: Turb) { return this.gusting && Math.abs(angDiff(t.yaw, this.gustDir)) < 0.35; }

  private startRide(i: number) {
    const t = this.turbs[i], straight = !this.aligned(t);
    this.ride = { i, t: 0, dur: straight ? 10 : 3, straight, bx: t.x + 2.5, by: t.gy + 0.2, bz: t.z + 2.5 };
    this.game.player.frozen = true;
    this.game.bus.emit('toast', { big: straight ? 'STRAIGHT HUB' : 'YAW RIDE', small: straight ? 'Hub not yawed into the gust - 10 s wasted' : 'Riding the yaw into the gust' });
  }
  private endRide() {
    const r = this.ride!; this.ride = null;
    this.game.player.frozen = false;
    this.game.player.teleport(new THREE.Vector3(r.bx, r.by, r.bz));
    if (r.straight) { this.game.bus.emit('toast', { big: 'WASTED', small: 'Wait until the hub yaws into a gust' }); return; }
    this.rides++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    if (this.rides >= 6) {
      this.rides = 0;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wind farm yaw rides' });
      this.game.bus.emit('toast', { big: 'FARM BANKED', small: `6 yaw rides - +${PAY.job} dollars` });
    } else this.game.bus.emit('toast', { big: 'YAW RIDE', small: `${this.rides} of 6 - ${6 - this.rides} to bank` });
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const d = Math.min(dt, 0.05), t = this.game.time, p = this.game.player.position, cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ), playerDist = Math.hypot(p.x - CX, p.z - CZ);
    // gust cycle: gustDir is where the hub must face; weather wind nudges it
    if (this.gusting) { this.gustLeft -= d; this.windSpeed += (18 - this.windSpeed) * Math.min(1, d * 1.5); if (this.gustLeft <= 0) { this.gusting = false; this.nextGust = 5 + Math.random() * 4; } }
    else { this.nextGust -= d; this.windSpeed += (8 - this.windSpeed) * Math.min(1, d * 0.5); if (this.nextGust <= 0) { this.gusting = true; this.gustLeft = 6 + Math.random() * 3; this.gustDir += (Math.random() - 0.5) * 1.2; } }
    const wx = (this.game as any).weather; if (wx?.wind && wx.wind.lengthSq() > 9) this.gustDir += angDiff(Math.atan2(wx.wind.x, wx.wind.z), this.gustDir) * d * 0.05;
    this.glow.emissiveIntensity = (0.7 + (this.gusting ? 0.9 : 0.3) * (0.6 + 0.4 * Math.sin(t * 4))) * (1 + this.rides * 0.1);
    this.group.visible = camDist < NEAR || playerDist < NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    // hubs chase the gust; blades spin faster in a gust
    const hub = new THREE.Vector3();
    for (let i = 0; i < this.turbs.length; i++) {
      const tb = this.turbs[i];
      tb.yaw += angDiff(this.gustDir, tb.yaw) * Math.min(1, d * 0.7);
      tb.spin += d * (0.4 + this.windSpeed * 0.12);
      this.qYaw.setFromAxisAngle(this.up, tb.yaw);
      this.dummy.position.set(tb.x + Math.sin(tb.yaw) * 1.2, this.hubY(tb), tb.z + Math.cos(tb.yaw) * 1.2);
      this.dummy.quaternion.copy(this.qYaw); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
      this.nacelles.setMatrixAt(i, this.dummy.matrix);
      this.hubPos(tb, hub);
      for (let k = 0; k < 3; k++) {
        this.qSpin.setFromAxisAngle(this.fwd.set(0, 0, 1), tb.spin + k * Math.PI * 2 / 3);
        this.q.copy(this.qYaw).multiply(this.qSpin);
        this.dummy.position.copy(hub); this.dummy.quaternion.copy(this.q); this.dummy.updateMatrix();
        this.blades.setMatrixAt(i * 3 + k, this.dummy.matrix);
      }
      const s = this.aligned(tb) ? 1.6 : 0.8 + 0.25 * Math.sin(t * 4 + i);
      this.dummy.position.set(hub.x + Math.sin(tb.yaw) * 1.4, hub.y + 1.6, hub.z + Math.cos(tb.yaw) * 1.4);
      this.dummy.rotation.set(0, t * 2, 0); this.dummy.scale.set(s, s, s); this.dummy.updateMatrix();
      this.markers.setMatrixAt(i, this.dummy.matrix);
    }
    this.blades.instanceMatrix.needsUpdate = true; this.nacelles.instanceMatrix.needsUpdate = true; this.markers.instanceMatrix.needsUpdate = true;
    this.blades.visible = true;
    if (playerDist < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffc23a' });
    if (this.ride) {
      const r = this.ride; r.t += d;
      const tb = this.turbs[r.i];
      this.game.player.teleport(new THREE.Vector3(tb.x + Math.sin(tb.yaw) * 3.4, this.hubY(tb) + 0.4, tb.z + Math.cos(tb.yaw) * 3.4));
      this.setHud(r.straight ? `STRAIGHT HUB - ${Math.ceil(r.dur - r.t)} s wasted` : `YAW RIDE ${this.rides + 1}/6 - ${Math.max(0, r.dur - r.t).toFixed(1)} s`);
      if (r.t >= r.dur) this.endRide();
      return;
    }
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (onFoot && Math.hypot(p.x - (CX + 8), p.z - (CZ + 2)) < 4.5) {
      (this.game as any).interact?.offer({ id: 'windfarm-desk', x: CX + 8, y: 1, z: CZ + 2, r: 4.5, priority: 3,
        label: this.rides ? `Yaw rides ${this.rides}/6 - ride hubs on a gust` : 'Yaw rides: ride 6 hubs on a gust',
        act: () => this.game.bus.emit('toast', { big: 'YAW RIDES', small: this.gusting ? 'A gust is live - get to a yawed hub' : 'Wait for the next gust, then ride the yaw' }) });
    }
    let near = '';
    for (let i = 0; i < this.turbs.length; i++) {
      const tb = this.turbs[i];
      if (Math.hypot(p.x - tb.x, p.z - tb.z) > 6) continue;
      if (onFoot) (this.game as any).interact?.offer({ id: `windfarm-yaw-${i}`, x: tb.x, y: 1, z: tb.z, r: 6, priority: 3,
        label: this.aligned(tb) ? `Ride the yaw - ${this.rides + 1}/6` : 'Hub straight - wait for gust',
        act: () => this.startRide(i) });
      near = this.aligned(tb) ? 'HUB YAWED - RIDE IT' : this.gusting ? 'Hub turning into the gust' : 'Wind calm - next gust coming';
    }
    this.setHud(near || (playerDist < 60 && this.rides ? `YAW RIDES ${this.rides}/6` : ''));
  }

  debug() {
    const t = this.turbs[0];
    return { active: !!this.ride, visible: this.group.visible, rides: this.rides, gusting: this.gusting, wind: +this.windSpeed.toFixed(1),
      yawed: this.turbs.filter((x) => this.aligned(x)).length, yaw: t ? +t.yaw.toFixed(2) : 0, playerDist: +Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ).toFixed(1) };
  }
  busy() { return !!this.ride; }
  dispose() {
    this.disposed = true; this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    this.cols.length = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.glow.dispose(); this.hud?.remove();
    delete (this.game as any).windFarm;
  }
}
