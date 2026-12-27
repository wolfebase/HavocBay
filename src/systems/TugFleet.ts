/**
 * S246 - Harbour tugs and pilot boats. Three tugs tow flat barges around the
 * bay on a water-only polyline (pier roads -> open bay -> Puerto Fortuna roads and
 * back), two pilot boats shadow a slow cargo ship, and channel buoys + gates
 * mark the tow lane. Press E beside a tug for a 5-minute tow shift (steer
 * with W/S/A/D, push the barge through 4 gates, buoy strikes cost $25) or
 * beside a pilot boat for a 90-second escort (W/S set the following distance,
 * A/D the lateral offset, stay within 25 m of the ship). Daytime 07:00-19:00.
 * Procedural hulls from BoatModel (tug / fish / ferry styles); no GLBs.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { TUG_TURN } from '../world/FerryStops';
import { buildBoatModel, type BoatStyle } from '../entities/BoatModel';

const PIER: [number, number] = [300, 736]; // turning point in the pier roads, clear of the carnival deck and the moon pool
/** Water-only loop: pier, down the bay, round the Fortuna approach, back north. */
const ROUTE: [number, number][] = [
  PIER, [330, 740], [420, 880], [280, 1060], [40, 1280], [-240, 1480], [-400, 1600], TUG_TURN,
  [-560, 1430], [-320, 1180], [-60, 960], [120, 820], [262, 740],
];
const GATES: [number, number][] = [[262, 740], [330, 750], [300, 835], [385, 795]];
const TOW_COST = 10, ESCORT_COST = 15, TOW_TIME = 300, ESCORT_TIME = 90, MAX_DIST = 600;
const SEG_LEN: number[] = [];
let ROUTE_LEN = 1;
for (let i = 0; i < ROUTE.length; i++) {
  const a = ROUTE[i], b = ROUTE[(i + 1) % ROUTE.length];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  SEG_LEN.push(l); ROUTE_LEN += l;
}

interface Craft { group: THREE.Group; x: number; z: number; yaw: number; phase: number; }
interface Tug extends Craft { dist: number; speed: number; hull: number; barge: THREE.Group; bx: number; bz: number; byaw: number; }
interface Pilot extends Craft { follow: number; lateral: number; }

const _m = new THREE.Matrix4(); const _q = new THREE.Quaternion(); const _e = new THREE.Euler();
const _v = new THREE.Vector3(); const _tp = new THREE.Vector3(); const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

export class TugFleet implements System {
  private group = new THREE.Group();
  private tugs: Tug[] = [];
  private pilots: Pilot[] = [];
  private ship!: Craft;
  private shipAng = 0;
  private buoys!: THREE.InstancedMesh;
  private buoysPos: [number, number][] = [];
  private gateMesh!: THREE.Mesh;
  private gateRing!: THREE.Mesh;
  private cable!: THREE.LineSegments;
  private beacons!: THREE.InstancedMesh;
  private hint: HTMLDivElement; private panel: HTMLDivElement; private panelText = '';
  private towTug: Tug | null = null; private towSpeed = 0; private gate = 0; private towLeft = 0;
  private buoyHit: boolean[] = []; private buoyCd = 0;
  private escort: Pilot | null = null; private escortLeft = 0; private failT = 0;
  private visible = false; private lastHint = '';

  constructor(private game: Game) {
    (game as any).tugs = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9a0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:120px;transform:translateX(-50%);width:440px;padding:14px 18px;background:rgba(10,22,30,.85);border:1px solid #ffd45a;border-radius:10px;color:#fff4d6;font-family:Rajdhani,sans-serif;font-weight:700;letter-spacing:1px;display:none;z-index:31;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    try { this.build(); } catch (e) { console.warn('tug fleet failed', e); }
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.daytime() || !!this.towTug || !!this.escort, visible: this.visible,
      tugs: this.tugs.map((t) => ({ x: +t.x.toFixed(1), z: +t.z.toFixed(1), yaw: +t.yaw.toFixed(2), barge: [ +t.bx.toFixed(1), +t.bz.toFixed(1) ] })),
      pilots: this.pilots.length, towing: !!this.towTug, gate: this.gate, towLeft: Math.ceil(this.towLeft),
      escort: !!this.escort, escortLeft: Math.ceil(this.escortLeft), buoys: this.buoysPos.length, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private daytime() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 19; }

  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch {}
    return -0.6;
  }
  private isWater(x: number, z: number): boolean { try { return this.game.city.isWater(x, z); } catch { return true; } }

  /** Position + heading along ROUTE at arc length d (wraps). No allocation. */
  private pointAt(d: number, out: { x: number; z: number; yaw: number }) {
    let rem = ((d % ROUTE_LEN) + ROUTE_LEN) % ROUTE_LEN;
    for (let i = 0; i < ROUTE.length; i++) {
      if (rem <= SEG_LEN[i]) {
        const a = ROUTE[i], b = ROUTE[(i + 1) % ROUTE.length], t = SEG_LEN[i] ? rem / SEG_LEN[i] : 0;
        out.x = a[0] + (b[0] - a[0]) * t; out.z = a[1] + (b[1] - a[1]) * t;
        out.yaw = Math.atan2(b[0] - a[0], b[1] - a[1]); return;
      }
      rem -= SEG_LEN[i];
    }
    out.x = ROUTE[0][0]; out.z = ROUTE[0][1]; out.yaw = 0;
  }

  private makeCraft(style: BoatStyle, len: number, wid: number): THREE.Group {
    const g = buildBoatModel(style, len, wid).group;
    g.frustumCulled = false;
    // Hull + glass move together: when their geometries share one attribute set and
    // their materials are alike (vertex-coloured, no texture), merge into 1 mesh.
    // Hero (atlas) and ferry (textured superstructure) keep their own meshes.
    const kids: THREE.Mesh[] = [];
    for (const c of g.children) if ((c as THREE.Mesh).isMesh) kids.push(c as THREE.Mesh);
    if (kids.length > 1) {
      const keys = Object.keys(kids[0].geometry.attributes).sort().join(',');
      const alike = kids.every((m) => Object.keys(m.geometry.attributes).sort().join(',') === keys
        && !m.geometry.userData.shared
        && m.geometry.index === null
        && m.material instanceof THREE.MeshStandardMaterial
        && (m.material as THREE.MeshStandardMaterial).vertexColors
        && !(m.material as THREE.MeshStandardMaterial).map);
      if (alike) {
        const clones = kids.map((m) => m.geometry.clone());
        const merged = mergeGeometries(clones, false);
        clones.forEach((c) => c.dispose());
        if (merged) {
          const first = kids[0];
          for (const m of kids) g.remove(m);
          const mesh = new THREE.Mesh(merged, first.material);
          mesh.frustumCulled = false; mesh.castShadow = true; mesh.receiveShadow = true;
          mesh.name = 'tug-hull';
          g.add(mesh);
        }
      }
    }
    this.group.add(g);
    return g;
  }

  private build() {
    const hulls = [0xc8372b, 0x1a7a8a, 0xe07b26];
    for (let i = 0; i < 3; i++) {
      const g = this.makeCraft({ kind: 'tug', hull: hulls[i], stripe: 0x15181c, deck: 0x6a6f74, engines: 0 }, 9, 4.6);
      const barge = this.makeBarge(i);
      this.tugs.push({ group: g, x: PIER[0], z: PIER[1], yaw: 0, phase: i * 2.1, dist: (i * ROUTE_LEN) / 3 + 120, speed: 4.5 + i * 0.5, hull: hulls[i], barge, bx: PIER[0], bz: PIER[1] - 24, byaw: 0 });
    }
    for (let i = 0; i < 2; i++) {
      const g = this.makeCraft({ kind: 'fish', hull: 0xf2f4f6, stripe: i ? 0x1a7a8a : 0xd8262c, deck: 0x8a8f94, engines: 1 }, 7, 3);
      this.pilots.push({ group: g, x: 200, z: 1020, yaw: 0, phase: i * 3.3, follow: 19, lateral: i ? 14 : -14 });
    }
    this.ship = { group: this.makeCraft({ kind: 'ferry', hull: 0x3a4a5a, stripe: 0xffd45a, deck: 0xc9b48a, engines: 0 }, 34, 9), x: 260, z: 1050, yaw: 0, phase: 1.2 };
    this.buildBuoys();
    this.buildGates();
    // tow cables: one segment per tug
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(this.tugs.length * 6), 3));
    this.cable = new THREE.LineSegments(cg, new THREE.LineBasicMaterial({ color: 0x20242a }));
    this.cable.frustumCulled = false; this.cable.name = 'tug-cables';
    this.group.add(this.cable);
    const bg = new THREE.SphereGeometry(0.32, 8, 6);
    this.beacons = new THREE.InstancedMesh(bg, mats.basic({ color: 0xffc23a }), 3);
    this.beacons.frustumCulled = false; this.beacons.name = 'tug-beacons';
    this.group.add(this.beacons);
    for (let i = 0; i < 10; i++) this.buoyHit.push(false);
  }

  private makeBarge(i: number): THREE.Group {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
      const n = g.attributes.position.count; const a = new Float32Array(n * 3); const c = _col.setHex(hex);
      for (let k = 0; k < n; k++) a.set([c.r, c.g, c.b], k * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(g);
    };
    box(7, 1.1, 15, 0, 0.35, 0, 0x4a4e54); // hull
    box(7.2, 0.4, 15.2, 0, 1.05, 0, 0x22262c);
    const cols = [0xc8372b, 0x1a7a8a, 0xe07b26, 0x2f9e5a, 0x8a6fd8, 0xf2f4f6];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) box(2.6, 2.2, 4.2, c ? 1.65 : -1.65, 2.35, -4.6 + r * 4.6, cols[(i + r * 2 + c) % cols.length]);
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.frustumCulled = false; mesh.castShadow = true;
    const g = new THREE.Group(); g.add(mesh); this.group.add(g);
    return g;
  }

  private buildBuoys() {
    // pairs flanking each gate, offset perpendicular to the gate approach
    for (const [gx, gz] of GATES) {
      this.buoysPos.push([gx - 11, gz - 5], [gx + 11, gz + 5]);
    }
    this.buoysPos.push([228, 752], [390, 760]);
    this.buoys = new THREE.InstancedMesh(new THREE.ConeGeometry(0.45, 1.1, 8), mats.std({ color: 0xffffff, roughness: 0.5 }), this.buoysPos.length);
    this.buoys.frustumCulled = false; this.buoys.name = 'tug-buoys';
    this.buoysPos.forEach((_, i) => this.buoys!.setColorAt(i, _col.setHex(i % 2 ? 0xd8262c : 0x1f9a4a)));
    if (this.buoys.instanceColor) this.buoys.instanceColor.needsUpdate = true;
    this.group.add(this.buoys);
  }

  private buildGates() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
      const n = g.attributes.position.count; const a = new Float32Array(n * 3); const c = _col.setHex(hex);
      for (let k = 0; k < n; k++) a.set([c.r, c.g, c.b], k * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); parts.push(g);
    };
    for (const [gx, gz] of GATES) {
      box(0.5, 4.4, 0.5, gx - 11, 1.6, gz - 5, 0x2a2e34);
      box(0.5, 4.4, 0.5, gx + 11, 1.6, gz + 5, 0x2a2e34);
      box(23, 0.5, 0.5, gx, 3.9, gz, 0xffd45a);
      box(2.4, 1.1, 0.2, gx, 3.0, gz, 0x1a7a8a);
    }
    this.gateMesh = new THREE.Mesh(mergeGeometries(parts)!, mats.std({ vertexColors: true, roughness: 0.6 }));
    this.gateMesh.frustumCulled = false; this.gateMesh.name = 'tow-gates';
    this.group.add(this.gateMesh);
    this.gateRing = new THREE.Mesh(new THREE.RingGeometry(9.5, 11, 24).rotateX(-Math.PI / 2), mats.basic({ color: 0xffd45a, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false }));
    this.gateRing.frustumCulled = false; this.gateRing.name = 'tow-gate-ring';
    this.group.add(this.gateRing);
  }

  private pose(c: Craft, t: number) {
    c.group.position.set(c.x, this.waterY(c.x, c.z) + Math.sin(t * 0.9 + c.phase) * 0.13, c.z);
    c.group.rotation.set(Math.sin(t * 0.7 + c.phase * 1.7) * 0.018, c.yaw, Math.sin(t * 0.8 + c.phase) * 0.022);
  }

  private moveAlongRoute(t: Tug, dt: number) {
    t.dist += t.speed * dt;
    this.pointAt(t.dist, _pt);
    t.x = _pt.x; t.z = _pt.z; t.yaw = _pt.yaw;
    const bp = _pt2; this.pointAt(t.dist - 24, bp);
    t.bx = bp.x; t.bz = bp.z; t.byaw = bp.yaw;
  }

  private steerTow(dt: number) {
    const t = this.towTug!; const inp = this.game.input;
    this.towSpeed = THREE.MathUtils.clamp(this.towSpeed + inp.axis('KeyS', 'KeyW') * 4.5 * dt, -2.5, 6);
    this.towSpeed *= 1 - Math.min(1, 0.35 * dt);
    const steer = inp.axis('KeyA', 'KeyD');
    if (Math.abs(steer) > 0) t.yaw -= steer * (0.55 + Math.abs(this.towSpeed) * 0.06) * dt * (this.towSpeed < -0.2 ? -1 : 1);
    const nx = t.x + Math.sin(t.yaw) * this.towSpeed * dt, nz = t.z + Math.cos(t.yaw) * this.towSpeed * dt;
    if (this.isWater(nx, nz) && Math.abs(this.waterY(nx, nz) - this.waterY(t.x, t.z)) < 1.5) { t.x = nx; t.z = nz; }
    else this.towSpeed = 0;
    // barge trails 24 m astern on the tug heading, easing toward it
    const tx = t.x - Math.sin(t.yaw) * 24, tz = t.z - Math.cos(t.yaw) * 24;
    t.bx += (tx - t.bx) * Math.min(1, 3.5 * dt); t.bz += (tz - t.bz) * Math.min(1, 3.5 * dt);
    let dy = t.yaw - t.byaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    t.byaw += dy * Math.min(1, 2.5 * dt);
    t.speed = this.towSpeed;
  }

  private gluePlayer(c: Craft, fwd: number) {
    const wx = c.x + Math.sin(c.yaw) * fwd, wz = c.z + Math.cos(c.yaw) * fwd;
    _tp.set(wx, this.waterY(wx, wz) + 1.4, wz);
    this.game.player.teleport(_tp);
    this.game.player.facing = c.yaw;
  }

  private endShift(pay: number | null, msg: string, small: string) {
    this.towTug = null; this.escort = null; this.game.player.frozen = false;
    this.panel.style.display = 'none';
    this.game.shake = Math.max(this.game.shake, 0.02);
    if (pay !== null && pay > 0) this.game.bus.emit('cash', { amount: pay, reason: msg });
    this.game.bus.emit('toast', { big: msg, small });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, t = g.time, p = g.player.position, cam = g.gfx.camera.position;
    this.visible = this.daytime() || !!this.towTug || !!this.escort;
    this.group.visible = this.visible;
    if (!this.visible) { this.hint.style.opacity = '0'; return; }
    const active = this.daytime();
    // cargo ship: slow ellipse
    this.shipAng += (3.2 * dt) / 180;
    this.ship.x = 260 + Math.cos(this.shipAng) * 180; this.ship.z = 1050 + Math.sin(this.shipAng) * 110;
    this.ship.yaw = Math.atan2(-Math.sin(this.shipAng) * 180, Math.cos(this.shipAng) * 110);
    for (const tug of this.tugs) {
      if (tug === this.towTug) this.steerTow(dt);
      else if (active) this.moveAlongRoute(tug, dt);
      this.pose(tug, t);
      tug.barge.position.set(tug.bx, this.waterY(tug.bx, tug.bz) + Math.sin(t * 0.9 + tug.phase + 1) * 0.1, tug.bz);
      tug.barge.rotation.set(0, tug.byaw, Math.sin(t * 0.8 + tug.phase) * 0.015);
    }
    // tow cable from tug stern to barge bow
    const cp = this.cable.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < this.tugs.length; i++) {
      const tug = this.tugs[i];
      cp.setXYZ(i * 2, tug.x - Math.sin(tug.yaw) * 4.2, this.waterY(tug.x, tug.z) + 1.1, tug.z - Math.cos(tug.yaw) * 4.2);
      cp.setXYZ(i * 2 + 1, tug.bx + Math.sin(tug.byaw) * 7.2, this.waterY(tug.bx, tug.bz) + 1.0, tug.bz + Math.cos(tug.byaw) * 7.2);
    }
    cp.needsUpdate = true;
    // pilots shadow the ship
    for (const pl of this.pilots) {
      const sx = this.ship.x + Math.cos(this.ship.yaw) * pl.lateral - Math.sin(this.ship.yaw) * pl.follow;
      const sz = this.ship.z - Math.sin(this.ship.yaw) * pl.lateral - Math.cos(this.ship.yaw) * pl.follow;
      const dx = sx - pl.x, dz = sz - pl.z, dist = Math.hypot(dx, dz);
      if (active && dist > 4) {
        let dy = Math.atan2(dx, dz) - pl.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        pl.yaw += THREE.MathUtils.clamp(dy, -0.7 * dt, 0.7 * dt);
        const sp = Math.min(6, dist * 0.6);
        pl.x += Math.sin(pl.yaw) * sp * dt; pl.z += Math.cos(pl.yaw) * sp * dt;
      }
      this.pose(pl, t);
    }
    this.pose(this.ship, t);
    // the tow lane is marked during a tow only (the channel marks of the bay: IslandMarine)
    this.buoys.visible = this.gateMesh.visible = !!this.towTug; // lane buoys and gates stand in the bay only during a tow shift
    if (this.towTug) for (let i = 0; i < this.buoysPos.length; i++) {
      const [bx, bz] = this.buoysPos[i];
      _e.set(0, t * 0.8 + i, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(bx, this.waterY(bx, bz) + 0.35 + Math.sin(t * 1.3 + i * 1.7) * 0.1, bz), _q, _s.set(1, 1, 1));
      this.buoys.setMatrixAt(i, _m);
    }
    this.buoys.instanceMatrix.needsUpdate = true;
    // beacons at dusk (17:00-19:00)
    const dusk = g.gfx.timeOfDay >= 17 && g.gfx.timeOfDay < 19;
    this.beacons.visible = dusk;
    if (dusk) {
      for (let i = 0; i < this.tugs.length; i++) {
        const tug = this.tugs[i];
        const pulse = 1 + 0.4 * Math.sin(t * 5 + i * 2);
        _m.compose(_v.set(tug.x, this.waterY(tug.x, tug.z) + 3.4, tug.z), _q.identity(), _s.set(pulse, pulse, pulse));
        this.beacons.setMatrixAt(i, _m);
      }
      this.beacons.instanceMatrix.needsUpdate = true;
    }
    // --- shifts ---
    if (this.towTug) {
      this.towLeft -= dt; this.buoyCd = Math.max(0, this.buoyCd - dt);
      this.gluePlayer(this.towTug, 1.2);
      const tug = this.towTug;
      if (this.buoyCd <= 0) for (let i = 0; i < this.buoysPos.length; i++) {
        if (this.buoyHit[i]) continue;
        if (Math.hypot(tug.bx - this.buoysPos[i][0], tug.bz - this.buoysPos[i][1]) < 4) {
          this.buoyHit[i] = true; this.buoyCd = 3; g.shake += 0.06;
          g.bus.emit('cash', { amount: -25, reason: 'tug buoy strike' });
          g.bus.emit('toast', { big: 'BUOY STRUCK', small: '-25 dollars - steer clear of the channel buoys' });
          break;
        }
      }
      if (this.gate < GATES.length && Math.hypot(tug.bx - GATES[this.gate][0], tug.bz - GATES[this.gate][1]) < 12) {
        this.gate++; g.shake = Math.max(g.shake, 0.015);
        g.bus.emit('toast', { big: `GATE ${this.gate} / ${GATES.length} CLEARED`, small: this.gate < GATES.length ? 'Push the barge to the next ring' : 'Tow complete' });
        if (this.gate >= GATES.length) { const pay = 150 + Math.round(Math.min(200, this.towLeft * 0.66)); this.endShift(pay, 'TOW COMPLETE', `+${pay} dollars - barge through all 4 gates`); }
      }
      if (this.towTug && this.towLeft <= 0) this.endShift(null, 'TOW TIME UP', 'The shift ended before all 4 gates were cleared');
    }
    if (this.escort) {
      this.escortLeft -= dt;
      const inp = g.input;
      this.escort.follow = THREE.MathUtils.clamp(this.escort.follow - inp.axis('KeyS', 'KeyW') * 11 * dt, 12, 32);
      this.escort.lateral = THREE.MathUtils.clamp(this.escort.lateral + inp.axis('KeyA', 'KeyD') * 14 * dt, -28, 28);
      this.gluePlayer(this.escort, 1.2);
      const d = Math.hypot(this.escort.x - this.ship.x, this.escort.z - this.ship.z);
      this.failT = d > 25 ? this.failT + dt : Math.max(0, this.failT - dt * 1.5);
      if (this.failT > 4) this.endShift(null, 'ESCORT LOST', 'You drifted more than 25 m from the ship');
      else if (this.escort && this.escortLeft <= 0) { const pay = 100 + Math.round(150 * Math.max(0, 1 - this.failT / 4)); this.endShift(pay, 'ESCORT COMPLETE', `+${pay} dollars - ship safely shadowed`); }
    }
    // gate ring on the next gate while towing
    if (this.towTug && this.gate < GATES.length) {
      this.gateRing.visible = true;
      this.gateRing.position.set(GATES[this.gate][0], this.waterY(GATES[this.gate][0], GATES[this.gate][1]) + 0.35, GATES[this.gate][1]);
      const sc = 1 + 0.08 * Math.sin(t * 3); this.gateRing.scale.set(sc, 1, sc);
    } else this.gateRing.visible = false;
    // HUD
    let text = '';
    if (this.towTug) text = `TOW SHIFT  ${Math.ceil(this.towLeft)}s  GATE ${this.gate}/${GATES.length}  W/S throttle  A/D helm  E end`;
    else if (this.escort) text = `ESCORT  ${Math.ceil(this.escortLeft)}s  HOLD ${Math.round(Math.hypot(this.escort.x - this.ship.x, this.escort.z - this.ship.z))} m  W/S closer  A/D offset  E end`;
    else if (active && !g.player.vehicle && !(g as any).boating && !g.dead) {
      for (const tug of this.tugs) if (Math.hypot(p.x - tug.x, p.z - tug.z) < 16) { text = `E - tow shift (${TOW_COST} dollars, 5 min)`; break; }
      if (!text) for (const pl of this.pilots) if (Math.hypot(p.x - pl.x, p.z - pl.z) < 12) { text = `E - escort the ship (${ESCORT_COST} dollars)`; break; }
    }
    if (text !== this.lastHint) { this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
    this.panel.style.display = (this.towTug || this.escort) ? 'block' : 'none';
    if (this.towTug || this.escort) {
      const s = this.towTug ? `TOW SHIFT - push the barge through the gold rings\n${Math.ceil(this.towLeft)}s left  GATE ${this.gate} / ${GATES.length}` : `PILOT ESCORT - stay within 25 m of the cargo ship\n${Math.ceil(this.escortLeft)}s left`;
      if (s !== this.panelText) { this.panelText = s; this.panel.textContent = s; }
    }
    if (g.input.pressed('KeyE') && !g.player.vehicle) this.onInteract();
  }

  dispose() {
    this.game.gfx.scene.remove(this.group);
    this.hint.remove(); this.panel.remove();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || m.geometry.userData.shared) return;
      m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else if (mat) mat.dispose();
    });
    delete (this.game as any).tugs;
  }

  private onInteract() {
    const g = this.game;
    if (this.towTug || this.escort) { this.endShift(null, 'SHIFT ENDED', 'You called it early - no pay'); return; }
    if (!this.daytime()) { g.bus.emit('toast', { big: 'TUGS OFF DUTY', small: 'The fleet works 07:00-19:00' }); return; }
    const p = g.player.position;
    for (const tug of this.tugs) {
      if (Math.hypot(p.x - tug.x, p.z - tug.z) > 16) continue;
      if (g.player.cash < TOW_COST) { g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Tow shift costs ${TOW_COST} dollars` }); return; }
      g.bus.emit('cash', { amount: -TOW_COST, reason: 'tow shift' });
      this.towTug = tug; this.towSpeed = 0; this.gate = 0; this.towLeft = TOW_TIME; this.buoyCd = 0;
      for (let i = 0; i < this.buoyHit.length; i++) this.buoyHit[i] = false;
      g.player.frozen = true;
      g.bus.emit('toast', { big: 'TOW SHIFT STARTED', small: 'Steer the tug, push the barge through 4 gold rings' });
      return;
    }
    for (const pl of this.pilots) {
      if (Math.hypot(p.x - pl.x, p.z - pl.z) > 12) continue;
      if (g.player.cash < ESCORT_COST) { g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Escort costs ${ESCORT_COST} dollars` }); return; }
      g.bus.emit('cash', { amount: -ESCORT_COST, reason: 'pilot escort' });
      this.escort = pl; this.escortLeft = ESCORT_TIME; this.failT = 0;
      g.player.frozen = true;
      g.bus.emit('toast', { big: 'ESCORT STARTED', small: 'Shadow the cargo ship for 90 s, stay within 25 m' });
      return;
    }
  }
}
const _pt = { x: 0, z: 0, yaw: 0 }; const _pt2 = { x: 0, z: 0, yaw: 0 };
