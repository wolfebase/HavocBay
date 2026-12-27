/**
 * S94 - The Hovercraft Harbour Tour. Four hovercrafts skim the bay between
 * the carnival pier and Puerto Fortuna (stops: world/FerryStops) at
 * 18-22 m/s on a fixed waypoint route with a beach stop, leaving an
 * air-skirt fog trail. E boards a dwelled craft at a terminal for 20
 * dollars; E at a parked craft at the beach stop pilots a 6-minute shift
 * collecting 6 passengers along the route. Daytime 08:00-19:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { HOVER_BEACH as BEACH, HOVER_BEACH_LAND, HOVER_JETTY as JETTY, HOVER_LAND, HOVER_PIER as PIER, mustBack, nearLanding, sail } from '../world/FerryStops';

const ROUTE: [number, number][] = [
  PIER, BEACH, [262, 880], [60, 1120], [-260, 1330], [-520, 1440], [JETTY[0] + 2, 1640], [JETTY[0] - 7, 1684], JETTY,
];
const SPEED = 20, DWELL = 14, MAX_DIST = 600;
const FARE = 20, PILOT_TIME = 360, PICKUPS = 6;
const OPEN_H = 8, CLOSE_H = 19;
const PICKUP_POINTS: [number, number][] = [
  PIER, [-260, 1330], BEACH, [60, 1120], JETTY, [262, 880],
];
const TINTS = [0xffffff, 0xffe9b0, 0xbfe9ff, 0xffd0e0];

interface Craft {
  x: number; z: number; yaw: number; seg: number; dir: 1 | -1;
  state: 'dwell' | 'sail'; dwellT: number; phase: number; offset: number;
  pilot: boolean; speed: number; astern?: boolean;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return tint(n, hex);
}

export class Hovercraft implements System {
  private group = new THREE.Group();
  private crafts: THREE.InstancedMesh;
  private passengers: THREE.InstancedMesh;
  private skirt!: THREE.Points;
  private skirtPos!: Float32Array;
  private skirtFade!: Float32Array;
  private skirtLife!: Float32Array;
  private skirtVel!: Float32Array;
  private skirtHead = 0;
  private craftsState: Craft[] = [];
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private riding: Craft | null = null;
  private rideDeparted = false;
  private piloting: Craft | null = null;
  private pilotT = 0;
  private pilotIdx = 0;
  private liftBonus = 0;
  private wasVisible = false;
  private announced = false;

  constructor(private game: Game) {
    (game as any).hovercrafts = this;
    const hull = this.buildHullGeometry();
    this.crafts = new THREE.InstancedMesh(hull, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.25 }), 4);
    this.crafts.frustumCulled = false;
    this.crafts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.crafts.name = 'hovercraft-fleet';
    for (let i = 0; i < 4; i++) this.crafts.setColorAt(i, new THREE.Color(TINTS[i]));
    if (this.crafts.instanceColor) this.crafts.instanceColor.needsUpdate = true;
    this.group.add(this.crafts);
    this.passengers = new THREE.InstancedMesh(
      new THREE.CapsuleGeometry(0.3, 0.7, 4, 8),
      new THREE.MeshStandardMaterial({ roughness: 0.8 }),
      24,
    );
    this.passengers.frustumCulled = false;
    this.passengers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.passengers.name = 'hovercraft-passengers';
    const cols = [0xe8b88a, 0x6a4a2a, 0xf2d8b0, 0x8a5a3a, 0xd8a87a, 0xc0392b, 0x2980b9, 0x27ae60, 0x8e44ad, 0xf2b705];
    for (let i = 0; i < 24; i++) this.passengers.setColorAt(i, new THREE.Color(cols[i % cols.length]));
    if (this.passengers.instanceColor) this.passengers.instanceColor.needsUpdate = true;
    this.group.add(this.passengers);
    this.buildSkirt();
    this.group.add(new THREE.Mesh(this.buildDockKit(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide })));
    const starts: [number, 1 | -1][] = [[0, 1], [ROUTE.length - 1, -1], [2, 1], [4, -1]];
    starts.forEach(([seg, dir], i) => {
      const [x, z] = ROUTE[seg];
      const next = ROUTE[dir === 1 ? seg + 1 : seg - 1];
      this.craftsState.push({
        x, z, yaw: Math.atan2(next[0] - x, next[1] - z), seg, dir,
        state: 'dwell', dwellT: 6 + i * 5, phase: i * 1.7, offset: (i - 1.5) * 7, pilot: false, speed: 0,
      });
    });
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8f4ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:120px;transform:translateX(-50%);padding:10px 18px;background:rgba(4,24,32,.85);border:2px solid #2fb8c8;border-radius:10px;color:#eaf6ff;font-family:Rajdhani,sans-serif;font-weight:700;letter-spacing:1px;display:none;z-index:31;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
  }

  debug() {
    return {
      active: !!this.riding || !!this.piloting, visible: this.group.visible,
      hovercrafts: this.craftsState.map((c) => ({ x: +c.x.toFixed(1), z: +c.z.toFixed(1), state: c.state, seg: c.seg, speed: +c.speed.toFixed(1) })),
      riders: this.riding ? 1 : 0, piloting: !!this.piloting, pickups: this.pilotIdx,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private buildHullGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(4.2, 1.1, 8.4), 0, 1.0, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(3.2, 0.7, 2.2), 0, 1.0, 4.8, 0.42, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(3.6, 0.9, 2.4), 0, 1.75, -1.2, 0, 0, 0, 0x9ad6f2));
    parts.push(part(new THREE.BoxGeometry(4.0, 0.25, 8.2), 0, 0.45, 0, 0, 0, 0, 0x2a2f36));
    parts.push(part(new THREE.BoxGeometry(4.4, 0.55, 0.3), 0, 0.55, 4.2, 0, 0, 0, 0x2a2f36));
    parts.push(part(new THREE.BoxGeometry(4.4, 0.55, 0.3), 0, 0.55, -4.2, 0, 0, 0, 0x2a2f36));
    parts.push(part(new THREE.BoxGeometry(0.3, 0.55, 8.2), 2.15, 0.55, 0, 0, 0, 0, 0x2a2f36));
    parts.push(part(new THREE.BoxGeometry(0.3, 0.55, 8.2), -2.15, 0.55, 0, 0, 0, 0, 0x2a2f36));
    parts.push(part(new THREE.CylinderGeometry(0.7, 0.7, 1.6, 10), 0, 2.6, -3.4, 0, 0, 0, 0x555b66));
    parts.push(part(new THREE.CylinderGeometry(1.05, 1.05, 0.18, 12), 0, 3.5, -3.4, Math.PI / 2, 0, 0, 0x22262c));
    parts.push(part(new THREE.BoxGeometry(0.16, 1.6, 0.3), 0, 2.6, -3.4, 0, 0, 0, 0xffd45a));
    for (let r = 0; r < 2; r++) for (let s = -1; s <= 1; s += 2) {
      parts.push(part(new THREE.BoxGeometry(0.7, 0.5, 0.7), s * 1.1, 1.85, -0.4 + r * 1.5, 0, 0, 0, 0xe67e22));
    }
    for (const s of [-1, 1]) parts.push(part(new THREE.BoxGeometry(0.15, 1.0, 0.15), s * 2.0, 2.1, 2.6, 0, 0, 0, 0xffd45a));
    return mergeGeometries(parts, false)!;
  }

  private buildDockKit(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    for (const [bx, bz, yaw] of [[PIER[0], PIER[1], 0], [BEACH[0], BEACH[1], 0.4]] as const) {
      for (const s of [-1, 1]) {
        parts.push(part(new THREE.CylinderGeometry(0.22, 0.26, 2.6, 8), bx + s * 4.5, 0.8, bz - 6.5, 0, 0, 0, 0x3a3c40));
        parts.push(part(new THREE.SphereGeometry(0.24, 8, 6), bx + s * 4.5, 2.2, bz - 6.5, 0, 0, 0, 0xffd45a));
      }
      parts.push(part(new THREE.BoxGeometry(9.4, 0.3, 3.2), bx, 0.15, bz - 6.5, 0, 0, 0, 0x6a4630));
      parts.push(part(new THREE.BoxGeometry(3.2, 1.1, 0.25), bx, 1.6, bz - 8.2, 0, 0, 0, 0xd8262c));
      parts.push(part(new THREE.BoxGeometry(2.6, 0.5, 0.3), bx, 1.6, bz - 8.05, 0, 0, 0, 0xf2f4f6));
    }
    return mergeGeometries(parts, false)!;
  }

  private buildSkirt() {
    const N = 400;
    this.skirtPos = new Float32Array(N * 3);
    this.skirtFade = new Float32Array(N);
    this.skirtLife = new Float32Array(N);
    this.skirtVel = new Float32Array(N * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.skirtPos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aFade', new THREE.BufferAttribute(this.skirtFade, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      vertexShader: 'attribute float aFade; varying float vF; void main(){ vF=aFade; vec4 mv=modelViewMatrix*vec4(position,1.0); gl_PointSize=18.0*aFade/max(1.0,-mv.z*0.12); gl_Position=projectionMatrix*mv; }',
      fragmentShader: 'varying float vF; void main(){ vec2 d=gl_PointCoord-0.5; float a=smoothstep(0.5,0.08,length(d))*0.35*vF; gl_FragColor=vec4(0.85,0.92,0.96,a); }',
    });
    this.skirt = new THREE.Points(geo, mat);
    this.skirt.frustumCulled = false;
    this.skirt.name = 'hovercraft-skirt-fog';
    this.skirt.renderOrder = 2;
  }

  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return -0.6;
  }

  private poseCraft(c: Craft, i: number, t: number) {
    const y = this.waterY(c.x, c.z) + 1.15 + Math.sin(t * 1.4 + c.phase) * 0.12;
    _e.set(Math.sin(t * 0.9 + c.phase) * 0.015, c.yaw, Math.sin(t * 1.1 + c.phase * 2) * 0.02);
    _q.setFromEuler(_e);
    _m.compose(_v.set(c.x, y, c.z), _q, _s.set(1, 1, 1));
    this.crafts.setMatrixAt(i, _m);
    for (let s = 0; s < 6; s++) {
      const lx = (s % 2 ? 1.1 : -1.1), lz = -0.4 + Math.floor(s / 2) * 1.5;
      const wx = c.x + Math.sin(c.yaw) * lz + Math.cos(c.yaw) * lx;
      const wz = c.z + Math.cos(c.yaw) * lz - Math.sin(c.yaw) * lx;
      _e.set(0, c.yaw, 0); _q.setFromEuler(_e);
      _m.compose(_v.set(wx, y + 1.6 + Math.abs(Math.sin(t * 2 + c.phase + s)) * 0.05, wz), _q, _s.set(1, 1, 1));
      this.passengers.setMatrixAt(i * 6 + s, _m);
    }
  }

  private puff(x: number, z: number, strength: number, t: number) {
    const wy = this.waterY(x, z);
    for (let k = 0; k < 3; k++) {
      const idx = this.skirtHead; this.skirtHead = (this.skirtHead + 1) % 400;
      const a = Math.random() * Math.PI * 2, r = 1.6 + Math.random() * 1.2;
      this.skirtPos[idx * 3] = x + Math.cos(a) * r;
      this.skirtPos[idx * 3 + 1] = wy + 0.5;
      this.skirtPos[idx * 3 + 2] = z + Math.sin(a) * r;
      this.skirtVel[idx * 3] = Math.cos(a) * (1.2 + strength * 0.4);
      this.skirtVel[idx * 3 + 1] = 0.7 + Math.random() * 0.5;
      this.skirtVel[idx * 3 + 2] = Math.sin(a) * (1.2 + strength * 0.4);
      this.skirtLife[idx] = 1.4;
      this.skirtFade[idx] = 1;
      void t;
    }
  }

  private updateSkirt(dt: number) {
    for (let i = 0; i < 400; i++) {
      if (this.skirtLife[i] <= 0) { this.skirtFade[i] = 0; continue; }
      this.skirtLife[i] -= dt;
      this.skirtPos[i * 3] += this.skirtVel[i * 3] * dt;
      this.skirtPos[i * 3 + 1] += this.skirtVel[i * 3 + 1] * dt;
      this.skirtPos[i * 3 + 2] += this.skirtVel[i * 3 + 2] * dt;
      this.skirtFade[i] = Math.max(0, this.skirtLife[i] / 1.4);
    }
    (this.skirt.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.skirt.geometry.attributes.aFade as THREE.BufferAttribute).needsUpdate = true;
  }

  private updateAi(c: Craft, dt: number, t: number) {
    if (c.state === 'dwell') {
      c.dwellT -= dt; c.speed = 0;
      if (c.dwellT <= 0) { c.state = 'sail'; const n = ROUTE[c.seg + c.dir]; c.astern = !!n && (c.seg === 0 || c.seg === ROUTE.length - 1) && mustBack(c, n[0], n[1]); }
      return;
    }
    const target = ROUTE[c.seg + c.dir];
    if (!target) { c.state = 'dwell'; c.dwellT = DWELL; return; }
    const x0 = c.x, z0 = c.z, there = sail(c, target[0], target[1], SPEED, 0.6, dt, !!c.astern, target === PIER || target === JETTY);
    c.speed = Math.hypot(c.x - x0, c.z - z0) / Math.max(dt, 0.001);
    if (there) {
      c.seg = ROUTE.indexOf(target); c.astern = false;
      c.state = 'dwell';
      if (c.dir === 1 && c.seg === ROUTE.length - 1) c.dir = -1;
      else if (c.dir === -1 && c.seg === 0) c.dir = 1;
      c.dwellT = DWELL;
      if (c.seg === 1 || c.seg === 0 || c.seg === ROUTE.length - 1) c.dwellT = DWELL + 6;
    }
    void t;
  }

  private seatOn(c: Craft, lx: number, lz: number) {
    const wx = c.x + Math.sin(c.yaw) * lz + Math.cos(c.yaw) * lx;
    const wz = c.z + Math.cos(c.yaw) * lz - Math.sin(c.yaw) * lx;
    this.game.player.teleport(new THREE.Vector3(wx, this.waterY(wx, wz) + 2.4, wz));
    this.game.player.facing = c.yaw;
  }

  private alight(c: Craft) {
    const l = c.seg === 0 ? HOVER_LAND[0] : c.seg === ROUTE.length - 1 ? HOVER_LAND[1] : HOVER_BEACH_LAND;
    this.game.player.teleport(new THREE.Vector3(l.x, l.y, l.z));
    this.game.player.frozen = false;
  }

  private updatePilot(dt: number) {
    const c = this.piloting; if (!c) return;
    const g = this.game;
    this.pilotT -= dt;
    const steer = (g.input.down('KeyA') ? 1 : 0) - (g.input.down('KeyD') ? 1 : 0);
    if (g.input.down('KeyW')) c.speed = Math.min(22, c.speed + 6 * dt);
    else if (g.input.down('KeyS')) c.speed = Math.max(-6, c.speed - 8 * dt);
    else c.speed *= Math.max(0, 1 - 0.6 * dt);
    c.yaw += steer * 0.55 * dt * (c.speed >= 0 ? 1 : -1);
    c.x += Math.sin(c.yaw) * c.speed * dt;
    c.z += Math.cos(c.yaw) * c.speed * dt;
    if (c.speed > 15) this.liftBonus = Math.min(200, this.liftBonus + dt * 4);
    this.seatOn(c, 0, 2.6);
    if (this.pilotIdx < PICKUPS) {
      const [px, pz] = PICKUP_POINTS[this.pilotIdx];
      if (Math.hypot(c.x - px, c.z - pz) < 25) {
        this.pilotIdx++;
        g.bus.emit('toast', { big: `PASSENGER ${this.pilotIdx} / 6`, small: this.pilotIdx < PICKUPS ? 'Next pickup blipped on the map' : 'All aboard - return to the pier!' });
        g.frameBlips.push({ x: px, z: pz, color: '#2fb8c8', size: 1.6 });
      }
    }
    if (this.pilotIdx < PICKUPS) {
      const [px, pz] = PICKUP_POINTS[this.pilotIdx];
      g.frameBlips.push({ x: px, z: pz, color: '#2fb8c8', size: 1.6 });
    }
    this.panel.textContent = `PILOT SHIFT  ${Math.max(0, Math.ceil(this.pilotT))}s\nPASSENGERS ${this.pilotIdx} / 6   SPEED ${Math.round(Math.abs(c.speed))} m/s   SKIRT LIFT +${Math.round(this.liftBonus)} dollars\nW throttle  S brake  A/D steer`;
    if (this.pilotT <= 0 || this.pilotIdx >= PICKUPS) this.endPilot();
  }

  private endPilot() {
    const c = this.piloting; if (!c) return;
    const g = this.game;
    this.piloting = null;
    c.pilot = false; c.state = 'dwell'; c.dwellT = DWELL; c.speed = 0;
    this.panel.style.display = 'none';
    this.game.player.frozen = false;
    if (this.pilotIdx >= PICKUPS) {
      const pay = 200 + Math.round(this.liftBonus) + Math.round(Math.max(0, this.pilotT)) * 2;
      g.bus.emit('cash', { amount: pay, reason: 'hovercraft pilot shift' });
      g.bus.emit('toast', { big: 'SHIFT COMPLETE!', small: `6 passengers + skirt lift - +${pay} dollars` });
    } else {
      g.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${this.pilotIdx} of 6 passengers collected` });
    }
    this.pilotIdx = 0; this.liftBonus = 0; this.pilotT = 0;
  }

  /** beside the craft, or at the landing place on the deck of the stop it lies at */
  private inReach(c: Craft, p: THREE.Vector3): boolean {
    if (Math.hypot(p.x - c.x, p.z - c.z) < 20) return true;
    return c.seg === 0 ? nearLanding(p, HOVER_LAND[0]) : c.seg === 1 ? nearLanding(p, HOVER_BEACH_LAND) : c.seg === ROUTE.length - 1 && nearLanding(p, HOVER_LAND[1]);
  }

  private onInteract() {
    const g = this.game, p = g.player.position;
    if (this.piloting || this.riding) return;
    if (g.player.vehicle || g.dead) return;
    for (const c of this.craftsState) {
      if (c.state !== 'dwell') continue;
      if (!this.inReach(c, p)) continue;
      if (c.seg === 1) {
        c.pilot = true; this.piloting = c; this.pilotT = PILOT_TIME; this.pilotIdx = 0; this.liftBonus = 0;
        g.player.frozen = true; this.panel.style.display = 'block';
        g.bus.emit('toast', { big: 'PILOT SHIFT!', small: 'Collect 6 passengers in 6 minutes. W throttle, A/D steer.' });
        return;
      }
      if (g.player.cash < FARE) { g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Hovercraft fare is ${FARE} dollars` }); return; }
      g.bus.emit('cash', { amount: -FARE, reason: 'hovercraft fare' });
      this.riding = c; this.rideDeparted = false; g.player.frozen = true;
      g.bus.emit('toast', { big: 'ALL ABOARD!', small: c.dir === 1 ? 'Bound for the Fortuna jetty' : 'Bound for the pier' });
      return;
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, t = g.time, pp = g.player.position;
    const open = g.gfx.timeOfDay >= OPEN_H && g.gfx.timeOfDay < CLOSE_H;
    let nearAny = !!this.riding || !!this.piloting;
    if (!nearAny) for (const c of this.craftsState) if (Math.hypot(pp.x - c.x, pp.z - c.z) < MAX_DIST) { nearAny = true; break; }
    const vis = nearAny || (open && this.craftsState.some((c) => Math.hypot(pp.x - c.x, pp.z - c.z) < MAX_DIST));
    if (this.wasVisible !== vis) { this.wasVisible = vis; this.group.visible = vis; }
    if (this.riding) g.frameBlips.push({ x: this.riding.x, z: this.riding.z, color: '#2fb8c8', size: 1.5 });
    if (nearAny && !this.announced && open) {
      this.announced = true;
      g.bus.emit('toast', { big: 'HOVERCRAFT HARBOUR TOUR', small: 'E at a docked craft for a 20 dollar ride - E at the beach stop to pilot' });
    }
    for (let i = 0; i < this.craftsState.length; i++) {
      const c = this.craftsState[i];
      if (this.piloting === c) {
        this.updatePilot(dt);
      } else if (open) {
        this.updateAi(c, dt, t);
      } else {
        c.speed = 0;
      }
      if (c.speed > 6 && !c.pilot && open) this.puff(c.x, c.z, c.speed, t);
      if (c.pilot && Math.abs(c.speed) > 4) this.puff(c.x, c.z, Math.abs(c.speed), t);
      this.poseCraft(c, i, t);
    }
    this.updateSkirt(dt);
    this.crafts.instanceMatrix.needsUpdate = true;
    this.passengers.instanceMatrix.needsUpdate = true;
    if (this.riding) {
      const c = this.riding;
      this.seatOn(c, 1.1, 0.2);
      if (c.state === 'sail') this.rideDeparted = true;
      else if (this.rideDeparted) {
        const dest = c.seg === 0 ? 'the pier' : c.seg === ROUTE.length - 1 ? 'the Fortuna jetty' : 'the beach stop';
        g.bus.emit('toast', { big: 'ARRIVED', small: `Docked at ${dest} - you are ashore` });
        this.riding = null; this.rideDeparted = false;
        this.alight(c);
      }
    }
    let text = '';
    if (this.piloting) text = 'PILOTING - W throttle, A/D steer';
    else if (this.riding) text = 'HOVERCRAFT - riding';
    else if (!g.player.vehicle && !g.dead && open) {
      for (const c of this.craftsState) {
        if (c.state === 'dwell' && this.inReach(c, pp)) {
          text = c.seg === 1 ? 'E - Pilot shift (6 min, 6 passengers)' : `E - Board hovercraft (${FARE} dollars)`;
          break;
        }
      }
    }
    if (text !== this.hint.textContent) this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
    if (!this.piloting && !this.riding && g.input.pressed('KeyE')) this.onInteract();
  }
}
