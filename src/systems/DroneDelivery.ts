/**
 * S232 - The Bayline delivery-drone network. A depot kiosk at the pier head
 * (436, 618) and 8 signed drop towers on hero / block rooftops read at runtime
 * from city.baseJumpRoofs (fallback: the nearest building at 8 fixed corners).
 * Ten instanced quadcopters carry parcel boxes between towers on 60-90 s loops.
 * Press E at the depot for a 10 dollar, 5-minute drone shift: fly with A/D to
 * steer and W/S for altitude, thread 6 drop rings in order and hold E for 1 s
 * to release each parcel. Hitting a tower resets the current ring. Press E at
 * any tower for a 3 dollar parcel (+10 HP, 30 s cooldown). Open 08:00-21:00.
 * Procedural only - 3 draws (tower kit, drones, parcels) + beacons + rings.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';

const DEPOT = { x: 436, z: 618 }; // own berth: (262, 640) is the ferry's
const SHIFT_FEE = 10, PARCEL_FEE = 3, SHIFT_LEN = 300, RINGS = 6, HOLD_T = 1;
const FALLBACK_CORNERS: [number, number][] = [
  [-41, -41], [41, -41], [-123, 41], [123, 41], [205, -123], [-205, 123], [41, 369], [287, -41],
];
interface Tower { x: number; z: number; y: number; name: string; }
interface Drone { from: number; to: number; t: number; speed: number; cruise: number; phase: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
const clamp = THREE.MathUtils.clamp, lerp = THREE.MathUtils.lerp;

export class DroneDelivery implements System {
  private group = new THREE.Group();
  private drones!: THREE.InstancedMesh;
  private parcels!: THREE.InstancedMesh;
  private beacons!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private ringMat = mats.basic({color: 0xffd23f, transparent: true, opacity: 0.9, side: THREE.DoubleSide });
  private hint = document.createElement('div');
  private hud = document.createElement('div');
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private towers: Tower[] = [];
  private ringPos: { x: number; y: number; z: number }[] = [];
  private fleet: Drone[] = [];
  position = new THREE.Vector3(DEPOT.x, 18, DEPOT.z);
  private active = false; private shiftLeft = 0; private ring = 0; private hold = 0;
  private deliveries = 0; private parcelCool = 0;
  private pd = new THREE.Vector3(DEPOT.x, 18, DEPOT.z); private pyaw = Math.PI;
  private wasVisible = false; private announced = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).droneDelivery = this;
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #26c6d9;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.towers = this.buildTowers();
    this.buildRingPositions();
    this.buildKit();
    this.buildFleetMeshes();
    for (let i = 0; i < 10; i++) {
      const a = i % this.towers.length, b = (a + 2 + ((i * 3) % Math.max(1, this.towers.length - 2))) % this.towers.length;
      this.fleet.push({ from: a, to: b === a ? (a + 1) % this.towers.length : b, t: Math.random(), speed: 9 + Math.random() * 4, cruise: 8 + Math.random() * 5, phase: i * 1.7 });
    }
    game.gfx.scene.add(this.group);
    this.group.visible = false;
  }

  debug() {
    return { active: this.active, visible: this.group.visible, drones: this.fleet.length, deliveries: this.deliveries,
      ring: this.ring, towers: this.towers.length, shiftLeft: +this.shiftLeft.toFixed(1), open: this.open() };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 21; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private nearestTowerDist() {
    let m = Math.hypot(this.game.player.position.x - DEPOT.x, this.game.player.position.z - DEPOT.z);
    for (const t of this.towers) m = Math.min(m, Math.hypot(this.game.player.position.x - t.x, this.game.player.position.z - t.z));
    return m;
  }

  private buildTowers(): Tower[] {
    const roofs = this.game.city.baseJumpRoofs ?? [];
    if (roofs.length) return roofs.slice(0, 8).map((r) => ({ x: r.x, z: r.z, y: r.roofY, name: r.name }));
    const out: Tower[] = [];
    for (const [cx, cz] of FALLBACK_CORNERS) {
      let best: { x: number; z: number; h: number } | null = null, bd = Infinity;
      for (const b of this.game.city.buildings) {
        const d = Math.hypot(b.x - cx, b.z - cz);
        if (d < bd) { bd = d; best = b; }
      }
      out.push({ x: best?.x ?? cx, z: best?.z ?? cz, y: best?.h ?? 28, name: `Tower ${out.length + 1}` });
    }
    return out;
  }

  private buildRingPositions() {
    const seq: Tower[] = [{ x: DEPOT.x, z: DEPOT.z, y: 0, name: 'depot' }, ...this.towers];
    for (let i = 0; i < RINGS; i++) {
      const a = seq[i], b = seq[i + 1] ?? seq[0];
      this.ringPos.push({ x: lerp(a.x, b.x, 0.5), y: Math.max(a.y, b.y) + 9, z: lerp(a.z, b.z, 0.5) });
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // depot kiosk at the pier head
    parts.push(part(new THREE.BoxGeometry(5, 0.3, 4), DEPOT.x, 0.15, DEPOT.z, 0, 0, 0, 0x8a5a34));
    parts.push(part(new THREE.BoxGeometry(5, 2.6, 0.2), DEPOT.x, 1.3, DEPOT.z - 1.9, 0, 0, 0, 0x2b3038));
    parts.push(part(new THREE.BoxGeometry(5, 2.6, 0.2), DEPOT.x, 1.3, DEPOT.z + 1.9, 0, 0, 0, 0x2b3038));
    parts.push(part(new THREE.BoxGeometry(0.2, 2.6, 4), DEPOT.x - 2.4, 1.3, DEPOT.z, 0, 0, 0, 0x2b3038));
    parts.push(part(new THREE.BoxGeometry(0.2, 2.6, 4), DEPOT.x + 2.4, 1.3, DEPOT.z, 0, 0, 0, 0x2b3038));
    parts.push(part(new THREE.BoxGeometry(5.6, 0.25, 4.6), DEPOT.x, 2.75, DEPOT.z, 0, 0, 0, 0x26c6d9));
    parts.push(part(new THREE.BoxGeometry(2.2, 1.1, 0.15), DEPOT.x, 1.4, DEPOT.z + 2.0, 0, 0, 0, 0xffe9a0));
    parts.push(part(new THREE.BoxGeometry(3.2, 0.7, 0.1), DEPOT.x, 3.3, DEPOT.z, 0, 0, 0, 0xffd23f));
    // each drop tower: mast + platform + sign + beacon pole
    for (const t of this.towers) {
      parts.push(part(new THREE.CylinderGeometry(0.22, 0.3, 9, 8), t.x, t.y + 4.5, t.z, 0, 0, 0, 0x3a4048));
      parts.push(part(new THREE.BoxGeometry(3.4, 0.3, 3.4), t.x, t.y + 0.15, t.z, 0, 0, 0, 0xd8b13a));
      parts.push(part(new THREE.BoxGeometry(3.6, 0.5, 0.2), t.x, t.y + 8.6, t.z, 0, 0, 0, 0x26c6d9));
      parts.push(part(new THREE.BoxGeometry(1.2, 1.2, 1.2), t.x, t.y + 9.8, t.z, 0, 0, 0, 0xffd23f));
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    kit.name = 'drone-delivery-kit';
    this.group.add(kit);
    // beacon spheres (one instanced draw for towers + depot)
    this.beacons = new THREE.InstancedMesh(new THREE.SphereGeometry(0.45, 10, 8), mats.basic({transparent: true, opacity: 0.95 }), this.towers.length + 11);
    this.beacons.name = 'drone-beacons'; this.beacons.frustumCulled = false;
    this.group.add(this.beacons);
    // drop rings
    // shared hoops (one draw for every hoop in the city): radius 4 = 1 m kind x 4
    this.rings = inst.batch('hoop', RINGS, { owner: this.group, base: new THREE.Matrix4().makeScale(4, 4, 4), color: 0xffd23f });
    this.rings.name = 'drone-rings';
  }

  private buildFleetMeshes() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.9, 0.25, 0.9), 0, 0, 0, 0, 0, 0, 0xf2f0e8));
    parts.push(part(new THREE.BoxGeometry(0.3, 0.3, 0.3), 0, 0.2, 0, 0, 0, 0, 0x26c6d9));
    for (const [ax, az] of [[-0.55, -0.55], [0.55, -0.55], [-0.55, 0.55], [0.55, 0.55]] as const) {
      parts.push(part(new THREE.CylinderGeometry(0.03, 0.03, 0.85, 6), ax, 0.1, az, 0, 0, Math.PI / 4, 0x3a3a3a));
      parts.push(part(new THREE.CylinderGeometry(0.34, 0.34, 0.04, 12), ax, 0.28, az, 0, 0, 0, 0x22262c));
    }
    parts.push(part(new THREE.BoxGeometry(0.08, 0.35, 0.08), -0.35, -0.25, 0, 0, 0, 0, 0x22262c));
    parts.push(part(new THREE.BoxGeometry(0.08, 0.35, 0.08), 0.35, -0.25, 0, 0, 0, 0, 0x22262c));
    this.drones = new THREE.InstancedMesh(mergeGeometries(parts, false)!, mats.std({vertexColors: true, roughness: 0.7, metalness: 0.3 }), 11);
    this.drones.name = 'delivery-drones'; this.drones.frustumCulled = false;
    this.drones.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.drones);
    this.parcels = new THREE.InstancedMesh(new THREE.BoxGeometry(0.55, 0.4, 0.55), mats.std({color: 0xc98f3a, roughness: 0.9 }), 11);
    this.parcels.name = 'delivery-parcels'; this.parcels.frustumCulled = false;
    this.parcels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.parcels);
  }

  private setDrone(idx: number, x: number, y: number, z: number, yaw: number, scale = 1) {
    this.euler.set(0, yaw, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(x, y, z); this.scl.set(scale, scale, scale);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.drones.setMatrixAt(idx, this.mat);
  }
  private setParcel(idx: number, x: number, y: number, z: number, visible: boolean) {
    this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
    this.pos.set(x, y - 0.55, z); this.scl.setScalar(visible ? 1 : 0.001);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.parcels.setMatrixAt(idx, this.mat);
  }

  private startShift() {
    const g = this.game;
    if (g.player.cash < SHIFT_FEE) { g.bus.emit('toast', { big: 'DRONE SHIFT', small: `Entry is ${SHIFT_FEE} dollars` }); return; }
    g.bus.emit('cash', { amount: -SHIFT_FEE, reason: 'drone shift' });
    this.active = true; this.shiftLeft = SHIFT_LEN; this.ring = 0; this.hold = 0; this.deliveries = 0;
    this.pd.set(DEPOT.x, 18, DEPOT.z - 6); this.pyaw = Math.PI;
    g.bus.emit('toast', { big: 'DRONE SHIFT!', small: `A/D steer, W/S altitude, hold E in a ring - ${RINGS} parcels, 5 minutes` });
  }

  private endShift(pay: number, reason: string) {
    const g = this.game;
    this.active = false; this.shiftLeft = 0; this.hud.style.opacity = '0'; this.lastHud = '';
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'drone shift' });
    g.bus.emit('toast', { big: pay > 0 ? 'SHIFT COMPLETE!' : 'DRONE SHIFT OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateFleet(dt: number) {
    const t = this.game.time;
    for (let i = 0; i < this.fleet.length; i++) {
      const d = this.fleet[i], a = this.towers[d.from], b = this.towers[d.to];
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      d.t += (d.speed * dt) / len;
      if (d.t >= 1) { const f = d.from; d.from = d.to; d.to = f; d.t = 0; d.speed = 9 + Math.random() * 4; }
      const x = lerp(a.x, b.x, d.t), z = lerp(a.z, b.z, d.t);
      const y = lerp(a.y + d.cruise, b.y + d.cruise, d.t) + Math.sin(t * 1.4 + d.phase) * 0.6;
      const yaw = Math.atan2(b.x - a.x, b.z - a.z);
      this.setDrone(i, x, y, z, yaw);
      this.setParcel(i, x, y, z, true);
      // nav light at drone position: blink red/green with the clock
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(x + Math.cos(yaw) * 0.5, y, z - Math.sin(yaw) * 0.5); this.scl.setScalar(0.7);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.beacons.setMatrixAt(this.towers.length + 1 + i, this.mat);
      this.tmp.setHex(i % 2 ? 0x26ff88 : 0xff3030);
      if (Math.sin(t * 5 + i * 2.1) < 0.3) this.tmp.multiplyScalar(0.25);
      this.beacons.setColorAt(this.towers.length + 1 + i, this.tmp);
    }
    if (this.beacons.instanceColor) this.beacons.instanceColor.needsUpdate = true;
    this.drones.instanceMatrix.needsUpdate = true;
    this.parcels.instanceMatrix.needsUpdate = true;
  }

  private updateRingsAndBeacons() {
    const t = this.game.time, night = this.game.gfx.night;
    for (let i = 0; i < this.towers.length; i++) {
      const tw = this.towers[i];
      const pulse = 1 + 0.25 * Math.sin(t * 3 + i) * night;
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(tw.x, tw.y + 10.4, tw.z); this.scl.setScalar(pulse);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.beacons.setMatrixAt(i, this.mat);
      this.tmp.setHex(0xff7a1a);
      this.beacons.setColorAt(i, this.tmp);
    }
    this.pos.set(DEPOT.x, 3.4, DEPOT.z); this.scl.setScalar(1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.beacons.setMatrixAt(this.towers.length, this.mat);
    this.beacons.setColorAt(this.towers.length, this.tmp.setHex(0x26c6d9));
    if (this.beacons.instanceColor) this.beacons.instanceColor.needsUpdate = true;
    this.beacons.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < RINGS; i++) {
      const r = this.ringPos[i];
      const cur = this.active && i === this.ring;
      this.euler.set(Math.PI / 2, 0, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(r.x, r.y, r.z); this.scl.setScalar(cur ? 1 + 0.08 * Math.sin(t * 4) : 0.85);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.rings.setMatrixAt(i, this.mat);
      this.rings.setColorAt(i, this.tmp.setHex(cur ? 0xffd23f : 0x3a4a55));
    }
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = this.nearestTowerDist() <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near && !this.active) this.setHint(''); }
    this.parcelCool = Math.max(0, this.parcelCool - dt);
    if (!near) { if (this.active) this.endShift(0, 'You left the network'); return; }
    if (!this.announced && this.open()) { this.announced = true; g.bus.emit('toast', { big: 'BAYLINE DRONES', small: 'Depot at the pier head - 10 dollars for a 5-minute drone shift' }); }
    const isOpen = this.open();
    if (!isOpen && this.active) { this.endShift(0, 'The network closes at 21:00'); return; }
    if (isOpen) { this.drones.visible = true; this.parcels.visible = true; this.rings.visible = true; this.beacons.visible = true; this.updateFleet(dt); this.updateRingsAndBeacons(); }
    else { this.rings.visible = false; this.beacons.visible = false; this.drones.visible = false; this.parcels.visible = false; }

    if (this.active) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.endShift(0, `Time - ${this.deliveries}/${RINGS} parcels`); return; }
      const inp = g.input;
      if (inp.down('KeyA')) this.pyaw += 1.7 * dt;
      if (inp.down('KeyD')) this.pyaw -= 1.7 * dt;
      if (inp.down('KeyW')) this.pd.y += 14 * dt;
      if (inp.down('KeyS')) this.pd.y -= 14 * dt;
      this.pd.y = clamp(this.pd.y, 6, 260);
      const spd = 17;
      this.pd.x += Math.sin(this.pyaw) * spd * dt;
      this.pd.z += Math.cos(this.pyaw) * spd * dt;
      // tower hit resets the current ring's hold
      for (const t of this.towers) {
        if (Math.hypot(this.pd.x - t.x, this.pd.z - t.z) < 2.4 && this.pd.y < t.y + 10) {
          this.hold = 0; g.shake += 0.1;
          const away = Math.atan2(this.pd.x - t.x, this.pd.z - t.z);
          this.pd.x = t.x + Math.sin(away) * 8; this.pd.z = t.z + Math.cos(away) * 8;
          g.bus.emit('toast', { big: 'TOWER HIT!', small: 'Ring hold reset - steer clear of the masts' });
          break;
        }
      }
      const r = this.ringPos[this.ring];
      if (r) {
        const d = Math.hypot(this.pd.x - r.x, this.pd.y - r.y, this.pd.z - r.z);
        if (d < 4.5 && inp.down('KeyE')) {
          this.hold += dt;
          if (this.hold >= HOLD_T) {
            this.hold = 0; this.ring++; this.deliveries++;
            g.bus.emit('toast', { big: `PARCEL ${this.deliveries}/${RINGS} DROPPED!`, small: this.ring < RINGS ? 'Next ring lit up' : 'All parcels delivered' });
            if (this.ring >= RINGS) {
              const pay = Math.round(150 + (this.shiftLeft / SHIFT_LEN) * 150);
              this.endShift(pay, `All ${RINGS} parcels dropped with ${Math.ceil(this.shiftLeft)} s to spare`);
              return;
            }
          }
        } else this.hold = 0;
      }
      this.position.copy(this.pd);
      this.setDrone(10, this.pd.x, this.pd.y, this.pd.z, this.pyaw);
      this.setParcel(10, this.pd.x, this.pd.y, this.pd.z, true);
      this.drones.instanceMatrix.needsUpdate = true;
      this.parcels.instanceMatrix.needsUpdate = true;
      if (r) g.frameBlips.push({ x: r.x, z: r.z, color: '#ffd23f', size: 1.6 });
      this.hudT -= dt;
      if (this.hudT <= 0) {
        this.hudT = 0.1;
        const line = `PARCELS ${this.deliveries}/${RINGS}  ·  HOLD E IN THE RING\n${Math.floor(this.shiftLeft / 60)}:${String(Math.floor(this.shiftLeft % 60)).padStart(2, '0')} LEFT  ·  ALT ${Math.round(this.pd.y)} m`;
        if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
        this.hud.style.opacity = '1';
      }
      return;
    }
    // idle drone slot hidden
    this.setDrone(10, 0, -50, 0, 0, 0.001); this.setParcel(10, 0, -50, 0, false);
    this.drones.instanceMatrix.needsUpdate = true; this.parcels.instanceMatrix.needsUpdate = true;
    if (g.player.vehicle || g.dead || !isOpen) { this.setHint(!isOpen && this.dist(DEPOT.x, DEPOT.z) < 60 ? 'DRONES - CLOSED (08:00-21:00)' : ''); return; }
    const atDepot = this.dist(DEPOT.x, DEPOT.z) < 3.6;
    const tower = this.towers.find((t) => this.dist(t.x, t.z) < 3.6);
    this.setHint(atDepot ? `E - Drone shift, ${SHIFT_FEE} dollars, 5 minutes` : tower ? `E - Parcel, ${PARCEL_FEE} dollars, +10 HP` : '');
    if (!g.input.pressed('KeyE')) return;
    if (atDepot) this.startShift();
    else if (tower) {
      if (this.parcelCool > 0) { g.bus.emit('toast', { big: 'DRONE PARCEL', small: 'Parcel cooldown - 30 s' }); return; }
      if (g.player.cash < PARCEL_FEE) { g.bus.emit('toast', { big: 'DRONE PARCEL', small: `Parcel is ${PARCEL_FEE} dollars` }); return; }
      g.bus.emit('cash', { amount: -PARCEL_FEE, reason: 'drone parcel' });
      g.player.health = Math.min(100, g.player.health + 10);
      this.parcelCool = 30;
      g.bus.emit('toast', { big: 'PARCEL DELIVERED!', small: '+10 HP - fresh from the drone' });
    }
  }
}
