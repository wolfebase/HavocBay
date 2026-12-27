/**
 * S21 — Subway line. Two street-front station halls (Downtown and Sunset Shore):
 * descend the stairs (E) into an open-front hall, wait on the platform, and ride
 * the 3-car train (E at the doors) to the other end. The train runs a ~90 s
 * ping-pong cycle: away from the tunnel, approach, dwell with doors open,
 * travel, dwell. While it runs, a light streak follows it on the surface and
 * the player rides frozen inside the car along the tunnel polyline.
 * Static halls are one DressKit flush; the train is one merged mesh + live
 * door panels. Hidden when the camera is > 600 m from both halls (unless
 * riding / on the stairs). No per-frame allocations.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const PY = -3.6;            // platform / rail top height
const HALL_HALF_X = 17;     // hall half-length along x
const TRACK_Z = 3.0;        // track centre offset from hall centre (z)
const DWELL = 9;            // s at each station
const AWAY = 48;            // s hidden in the tunnel between cycles
const APPROACH_SPEED = 13;  // m/s into the hall
const TRAVEL_SPEED = 24;    // m/s along the tunnel
const STAIR_TIME = 1.1;     // s for the stair teleport descent / ascent

interface Station { name: string; cx: number; cz: number; }
const STATIONS: Station[] = [
  { name: 'DOWNTOWN', cx: -41, cz: -20 },
  { name: 'SUNSET SHORE', cx: 41, cz: 341 },
];

interface Commuter { m: CharacterModel; home: THREE.Vector3; door: THREE.Vector3; pos: THREE.Vector3; phase: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class Subway implements System {
  private group = new THREE.Group();
  private train = new THREE.Group();
  private doors: THREE.Mesh[] = [];
  private streak!: THREE.Mesh;
  private streakMat!: THREE.MeshBasicMaterial;
  private lightA = new THREE.PointLight(0xffe8c0, 0, 20, 1.6);
  private lightB = new THREE.PointLight(0xffe8c0, 0, 20, 1.6);
  private headLight = new THREE.PointLight(0xffd9a0, 0, 22, 1.5);
  private hint: HTMLDivElement;
  private visible = false;
  // train cycle
  private phase: 'away' | 'approach' | 'dwell' | 'travel' = 'away';
  private phaseT = 12;
  private p = 0;                 // metres along the tunnel polyline
  private target = 0;            // station index the train is heading for
  private atStation = -1;        // station index while dwelling
  private dwellCount = 0;        // dwells completed in the current ping-pong cycle
  private doorsOpen = 0;
  private rides = 0;
  private riding = false;
  private rideFrom = 0;
  private rideTo = 0;
  private commuters: Commuter[] = [];
  private stair: { active: boolean; t: number; from: THREE.Vector3; to: THREE.Vector3 } = { active: false, t: 0, from: new THREE.Vector3(), to: new THREE.Vector3() };
  private path: { x: number; z: number }[] = [];
  private cum: number[] = [];
  private totalLen = 0;
  private _v = new THREE.Vector3();
  private _m = new THREE.Matrix4();
  private _pos = { x: 0, z: 0 };
  private _hd = { v: 0 };
  private _lastHint = '\n';
  private _hintOn = false;
  private setHint(text: string) { if (text !== this._lastHint) { this._lastHint = text; this.hint.textContent = text; } const on = !!text; if (on !== this._hintOn) { this._hintOn = on; this.hint.style.opacity = on ? '1' : '0'; } }
  private disposed = false;
  private cols: RAPIER.Collider[] = [];
  private myTex: THREE.Texture[] = [];

  constructor(private game: Game) {
    (game as any).subway = this;
    this.hint = document.createElement('div');
    this.hint.id = 'subway-hint';
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#9fe8ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildPath();
    this.buildHall(STATIONS[0], 0);
    this.buildHall(STATIONS[1], 1);
    this.buildTrain();
    this.buildPeople();
    this.lightA.position.set(STATIONS[0].cx, PY + 3.6, STATIONS[0].cz + 1);
    this.lightB.position.set(STATIONS[1].cx, PY + 3.6, STATIONS[1].cz + 1);
    this.group.add(this.lightA, this.lightB);
    this.group.add(this.train);
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.visible || this.riding, visible: this.visible, phase: this.phase,
      trainP: +this.p.toFixed(1), totalLen: +this.totalLen.toFixed(1), target: this.target,
      atStation: this.atStation, doorsOpen: +this.doorsOpen.toFixed(2),
      riding: this.riding, rides: this.rides, nextArrival: this.phase === 'away' ? +this.phaseT.toFixed(1) : 0,
      commuters: this.commuters.length, stair: this.stair.active,
      playerDist: +Math.min(Math.hypot(p.x - STATIONS[0].cx, p.z - STATIONS[0].cz), Math.hypot(p.x - STATIONS[1].cx, p.z - STATIONS[1].cz)).toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private buildPath() {
    const A = STATIONS[0], B = STATIONS[1];
    this.path = [
      { x: A.cx - 26, z: A.cz + TRACK_Z }, { x: A.cx, z: A.cz + TRACK_Z },
      { x: B.cx - 26, z: B.cz + TRACK_Z }, { x: B.cx, z: B.cz + TRACK_Z },
    ];
    this.cum = [0];
    for (let i = 1; i < this.path.length; i++) {
      this.cum.push(this.cum[i - 1] + Math.hypot(this.path[i].x - this.path[i - 1].x, this.path[i].z - this.path[i - 1].z));
    }
    this.totalLen = this.cum[this.cum.length - 1];
  }

  private posAt(p: number, out: { x: number; z: number }, heading: { v: number }) {
    p = Math.max(0, Math.min(this.totalLen, p));
    let i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < p) i++;
    const a = this.path[i - 1], b = this.path[i];
    const seg = this.cum[i] - this.cum[i - 1] || 1;
    const k = (p - this.cum[i - 1]) / seg;
    out.x = a.x + (b.x - a.x) * k;
    out.z = a.z + (b.z - a.z) * k;
    heading.v = Math.atan2(b.x - a.x, b.z - a.z);
  }

  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9));
    this.cols.push(c); return c;
  }

  private walkDispose(o: THREE.Object3D, skip: Set<THREE.Object3D>, seenG: Set<THREE.BufferGeometry>, seenM: Set<THREE.Material>) {
    if (skip.has(o)) return;
    const anyO = o as any;
    if (anyO.geometry && !seenG.has(anyO.geometry)) { seenG.add(anyO.geometry); anyO.geometry.dispose(); }
    const mlist = Array.isArray(anyO.material) ? anyO.material : anyO.material ? [anyO.material] : [];
    for (const m of mlist as THREE.Material[]) {
      if (seenM.has(m) || (m.userData as any)?.sharedMat || m === sharedDressMaterial()) continue;
      seenM.add(m);
      for (const k in m) { const v = (m as any)[k]; if (v?.isTexture && v.isCanvasTexture) v.dispose(); }
      m.dispose();
    }
    if (anyO.isInstancedMesh) anyO.dispose();
    for (const child of [...o.children]) this.walkDispose(child, skip, seenG, seenM);
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.hint.remove();
    delete (this.game as any).subway;
    this.game.gfx.scene.remove(this.group);
    for (const t of this.myTex) t.dispose();
    const skip = new Set<THREE.Object3D>(this.commuters.map((c) => c.m.object));
    this.walkDispose(this.group, skip, new Set(), new Set());
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0; this.myTex.length = 0;
  }

  private sign(text: string, w: number): THREE.Mesh {
    const tex = canvasTex(640, 96, (g) => {
      g.fillStyle = '#0c2230'; g.fillRect(0, 0, 640, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#36d8ff'; g.shadowBlur = 14; g.fillStyle = '#dff6ff';
      g.fillText(text, 320, 50);
    });
    this.myTex.push(tex);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 0.15), new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }));
    return m;
  }

  private buildHall(s: Station, idx: number) {
    const k = new DressKit(256);
    const cx = s.cx, cz = s.cz;
    const CONC = 0x9aa4ac, DARK = 0x39434e, TEAL = 0x1f7a8a, YEL = 0xf2c230, FLOOR = 0x6a7076, WOOD = 0x6a4630;
    // pit: back wall, side walls (west split for the tunnel gap), front wall + lintel, roof over the back half
    k.box(cx, PY, cz - 2.5, HALL_HALF_X * 2 + 0.6, 6, 0.3, TEAL);
    k.box(cx - HALL_HALF_X, PY, cz - 0.75, 0.3, 6, 3.5, CONC);          // west, platform side
    k.box(cx - HALL_HALF_X, PY, cz + 5.25, 0.3, 6, 0.5, CONC);          // west, front stub
    k.box(cx + HALL_HALF_X, PY, cz + 1.5, 0.3, 6, 8.8, CONC);           // east, solid
    k.box(cx - 11.5, PY, cz + 5.5, 5.5, 6, 0.3, CONC);
    k.box(cx + 11.5, PY, cz + 5.5, 5.5, 6, 0.3, CONC);
    k.box(cx, PY + 2.4, cz + 5.5, 12, 3.6, 0.3, CONC);                  // lintel over the stair opening
    k.box(cx, PY + 6.1, cz - 1.2, HALL_HALF_X * 2 + 0.6, 0.25, 7.4, DARK); // roof over back half only
    for (let i = -2; i <= 2; i++) k.prism(cx + i * 8, PY, cz - 2.3, 0.22, 6, DARK, 8); // back-wall columns
    // platform + track bed, curb line, benches, lamps, timetable board
    k.box(cx, PY - 0.3, cz - 0.7, 31, 0.3, 3.0, FLOOR);
    k.box(cx, PY - 0.02, cz + 0.7, 31, 0.04, 0.5, YEL, 0, 1.2);          // platform edge line
    k.box(cx, PY - 0.55, cz + 3.1, 33, 0.3, 4.6, 0x24282c);
    for (let i = -15; i <= 15; i += 2) k.box(cx + i, PY - 0.25, cz + 3.1, 0.4, 0.02, 4.2, 0x3a3f45);
    for (const r of [2.3, 3.9]) k.box(cx, PY - 0.12, cz + r, 32, 0.14, 0.12, 0xb8c0c8, 0, 1.4); // rails
    for (const u of [-11, -3.5, 4, 11.5]) {
      k.box(cx + u, PY, cz - 1.4, 2.6, 0.42, 0.8, WOOD); k.box(cx + u, PY + 0.42, cz - 1.4, 2.7, 0.05, 0.85, DARK);
      k.prism(cx + u, PY, cz - 1.95, 0.03, 0.9, DARK, 6); k.prism(cx + u, PY + 0.9, cz - 1.95, 0.05, 0.05, YEL, 6);
    }
    for (let i = -2; i <= 2; i++) {
      k.prism(cx + i * 8, PY, cz - 1.2, 0.05, 6, DARK, 6);
      k.lump(cx + i * 8, PY + 5.6, cz - 1.2, 0.14, 0.14, 0.14, 0xfff0d0, 0, 1.6);
    }
    k.box(cx + 13.5, PY, cz - 1.9, 0.06, 1.6, 2.4, DARK); k.box(cx + 13.4, PY + 0.4, cz - 1.9, 0.03, 1.0, 2.2, 0x36d8ff, 0, 1.0);
    // stairs from the street (z +7.8) down to the platform (z +1.0)
    for (let i = 0; i < 11; i++) {
      k.box(cx, 0.18 - 0.36 * (i + 1) + 0.18, cz + 7.8 - i * 0.62, 4.2, 0.36, 0.68, 0x8a9096);
    }
    for (const sx of [-2.1, 2.1]) k.boxC(cx + sx, (0.18 + PY) / 2 + 0.9, cz + 4.4, 0.08, 0.08, 7.9, DARK, 0, 0.52);
    // street entrance kiosk: canopy, pillars, fare machines
    k.box(cx, 0.18, cz + 8.6, 8, 0.18, 2.2, DARK);
    for (const sx of [-3.6, 3.6]) { k.prism(cx + sx, 0.18, cz + 8.6, 0.12, 2.8, DARK, 8); }
    k.box(cx, 0.18, cz + 8.6, 8, 0.15, 2.2, TEAL);
    for (let i = 0; i < 3; i++) {
      k.box(cx - 2.4 + i * 2.4, 0.18, cz + 9.6, 0.8, 1.5, 0.5, 0x24344a);
      k.box(cx - 2.4 + i * 2.4, 0.18 + 0.9, cz + 9.35, 0.6, 0.7, 0.03, 0x36d8ff, 0, 1.2);
    }
    const frontSign = this.sign(`HAVOC BAY SUBWAY · ${s.name}`, 11);
    frontSign.position.set(cx, 1.7, cz + 5.85); this.group.add(frontSign);
    const hallSign = this.sign(s.name, 9);
    hallSign.position.set(cx, PY + 4.6, cz - 2.3); this.group.add(hallSign);
    k.flush(this.group, `subway-${idx}`, sharedDressMaterial(), 600, false);
    // colliders: platform, track bed, walls (no stair colliders: descent is an E teleport)
    this.solid(cx, PY - 0.3, cz - 0.7, 15.5, 0.3, 1.5);
    this.solid(cx, PY - 0.55, cz + 3.1, 16.5, 0.3, 2.3);
    this.solid(cx, PY, cz - 2.5, 17.5, 3, 0.15);
    this.solid(cx - HALL_HALF_X, PY, cz - 0.75, 0.15, 3, 1.75);
    this.solid(cx + HALL_HALF_X, PY, cz + 1.5, 0.15, 3, 4.4);
    this.solid(cx - 11.5, PY, cz + 5.5, 2.75, 3, 0.15);
    this.solid(cx + 11.5, PY, cz + 5.5, 2.75, 3, 0.15);
    this.solid(cx, PY + 2.4, cz + 5.5, 6, 1.8, 0.15);
  }

  private buildTrain() {
    const parts: THREE.BufferGeometry[] = [];
    const body = 0x2e7d8f, cream = 0xe8e2d2, dark = 0x23282e, glass = 0x9fd8e8;
    for (let c = -1; c <= 1; c++) {
      const z = c * 8.4;
      parts.push(tint(new THREE.BoxGeometry(2.9, 2.9, 8).translate(0, 1.65, z), body));
      parts.push(tint(new THREE.BoxGeometry(2.94, 0.7, 8.02).translate(0, 2.95, z), cream)); // skirt stripe
      parts.push(tint(new THREE.BoxGeometry(2.6, 0.5, 7.6).translate(0, 3.35, z), dark));     // roof
      parts.push(tint(new THREE.BoxGeometry(2.94, 0.9, 8.02).translate(0, 2.35, z), glass));   // window band
      parts.push(tint(new THREE.BoxGeometry(2.7, 0.5, 0.3).translate(0, 0.5, z + (c === -1 ? -4.1 : 4.1)), dark)); // ends
    }
    const merged = mergeGeometries(parts, false)!;
    for (const p of parts) p.dispose();
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.55 }));
    this.train.add(mesh);
    const doorMat = mats.std({ color: 0xdfe9ee, roughness: 0.25, metalness: 0.6, emissive: 0x36d8ff, emissiveIntensity: 0.25 });
    for (let c = -1; c <= 1; c++) for (const side of [-1, 1]) for (const off of [-2.2, 2.2]) {
      const d = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.0, 1.3), doorMat);
      d.position.set(side * 1.47, 1.35, c * 8.4 + off);
      this.train.add(d);
      this.doors.push(d);
    }
    for (const fz of [-12.6, 12.6]) { // head / tail lights
      const l = new THREE.Mesh(new THREE.SphereGeometry(0.14, 8, 8), mats.std({ color: 0xfff2cc, emissive: 0xffdd88, emissiveIntensity: 2 }));
      l.position.set(0, 1.5, fz); this.train.add(l);
    }
    this.headLight.position.set(0, 1.6, 12.9);
    this.train.add(this.headLight);
    this.streakMat = mats.uniqueBasic({ color: 0x66d8ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.streak = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 15).rotateX(-Math.PI / 2), this.streakMat);
    this.streak.renderOrder = 3;
    this.streak.visible = false;
    this.group.add(this.streak);
    this.train.visible = false;
  }

  private person(def: typeof MODELS.man, look: ReturnType<typeof randomLook>, x: number, y: number, z: number, yaw: number, clip: 'idle' | 'walk') {
    const m = new CharacterModel(def);
    m.applyLook(look);
    m.object.position.set(x, y, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    return m;
  }

  private buildPeople() {
    STATIONS.forEach((s, si) => {
      for (let i = 0; i < 4; i++) {
        const hx = s.cx - 11 + i * 6.5;
        const m = this.person(i % 2 ? MODELS.woman : MODELS.man, randomLook('casual', i % 2 === 1, () => 0.17 + si * 0.23 + i * 0.11), hx, PY, s.cz - 1.2, Math.PI / 2, i % 2 ? 'idle' : 'walk');
        this.commuters.push({ m, home: new THREE.Vector3(hx, PY, s.cz - 1.2), door: new THREE.Vector3(s.cx - 8 + i * 5, PY, s.cz - 1.2), pos: new THREE.Vector3(hx, PY, s.cz - 1.2), phase: 0 });
      }
    });
  }

  private setDoors(k: number) {
    for (const d of this.doors) d.position.x = (d.position.x < 0 ? -1 : 1) * (1.47 + k * 0.75);
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const nearCam = Math.hypot(cam.x - STATIONS[0].cx, cam.z - STATIONS[0].cz) < 600 || Math.hypot(cam.x - STATIONS[1].cx, cam.z - STATIONS[1].cz) < 600;
    if (!nearCam && !this.riding && !this.stair.active) {
      if (this.visible) { this.visible = false; this.group.visible = false; this.hint.style.opacity = '0'; }
      return;
    }
    if (!this.visible) { this.visible = true; this.group.visible = true; }
    for (const s of STATIONS) if (Math.hypot(p.x - s.cx, p.z - s.cz) < 150) this.game.frameBlips.push({ x: s.cx, z: s.cz + 9, color: '#36d8ff' });
    const night = this.game.gfx.night;
    this.lightA.intensity = 0.3 + night * 2.6;
    this.lightB.intensity = 0.3 + night * 2.6;

    // ---- train cycle ----
    const pos = this._pos, hd = this._hd;
    let moving = false;
    if (this.phase === 'away') {
      this.phaseT -= dt;
      this.train.visible = false;
      if (this.phaseT <= 0) { this.phase = 'approach'; this.p = this.target === 0 ? 0 : this.totalLen; this.train.visible = true; }
    } else if (this.phase === 'approach') {
      const goal = this.target === 0 ? this.cum[1] : this.cum[this.cum.length - 1];
      const step = APPROACH_SPEED * dt;
      if (Math.abs(goal - this.p) <= step) {
        this.p = goal; this.phase = 'dwell'; this.phaseT = DWELL; this.atStation = this.target; this.dwellCount++;
        this.game.bus.emit('toast', { big: `${STATIONS[this.target].name} STATION`, small: 'Doors open. E to board.' });
      } else this.p += Math.sign(goal - this.p) * step;
      moving = true;
    } else if (this.phase === 'dwell') {
      this.phaseT -= dt;
      if (this.phaseT <= 0) {
        this.atStation = -1;
        this.posAt(this.p, pos, hd);
        (this.game as any).fx?.emit?.('sparks', this._v.set(pos.x, PY + 1, pos.z), { count: 8, intensity: 0.6 });
        if (this.dwellCount >= 2) { this.phase = 'away'; this.phaseT = AWAY; this.target = this.target === 0 ? 1 : 0; this.dwellCount = 0; }
        else { this.phase = 'travel'; this.target = this.target === 0 ? 1 : 0; }
      }
    } else { // travel
      const goal = this.target === 0 ? this.cum[1] : this.cum[this.cum.length - 1];
      const step = TRAVEL_SPEED * dt;
      if (Math.abs(goal - this.p) <= step) {
        this.p = goal; this.phase = 'dwell'; this.phaseT = DWELL; this.atStation = this.target; this.dwellCount++;
        this.game.bus.emit('toast', { big: `ARRIVED: ${STATIONS[this.target].name}`, small: 'Doors open. E to board back.' });
        if (this.riding) this.finishRide();
      } else this.p += Math.sign(goal - this.p) * step;
      moving = true;
    }
    this.doorsOpen = THREE.MathUtils.clamp(this.doorsOpen + ((this.phase === 'dwell' ? 1 : -1)) * dt / 1.2, 0, 1);
    this.setDoors(this.doorsOpen);
    this.posAt(this.p, pos, hd);
    this.train.visible = this.phase !== 'away';
    this.train.position.set(pos.x, PY + 0.15, pos.z);
    this.train.rotation.y = hd.v;
    this.headLight.intensity = moving ? 2.2 : 0.4;
    // surface light streak under the train while it runs
    this.streak.visible = moving;
    if (moving) {
      this.streak.position.set(pos.x, 0.4, pos.z);
      this.streak.rotation.y = hd.v;
      this.streakMat.opacity = 0.35 + 0.2 * Math.sin(this.game.time * 9);
      this.streak.scale.set(1, 1, 1);
    }

    // ---- riding ----
    if (this.riding) {
      this._v.set(pos.x, PY + 0.55, pos.z);
      this.game.player.teleport(this._v);
      this.game.player.facing = hd.v;
    }

    // ---- stairs ----
    if (this.stair.active) {
      this.stair.t += dt / STAIR_TIME;
      const k = Math.min(1, this.stair.t);
      const s = k * k * (3 - 2 * k);
      this._v.set(
        this.stair.from.x + (this.stair.to.x - this.stair.from.x) * s,
        this.stair.from.y + (this.stair.to.y - this.stair.from.y) * s,
        this.stair.from.z + (this.stair.to.z - this.stair.from.z) * s,
      );
      this.game.player.teleport(this._v);
      if (k >= 1) { this.stair.active = false; this.game.player.frozen = false; }
    }

    // ---- commuters ----
    const dwellHere = this.phase === 'dwell' && this.atStation >= 0;
    for (const c of this.commuters) {
      const target = dwellHere && Math.abs(STATIONS[this.atStation].cz - c.home.z) < 1 ? c.door : c.home;
      const dx = target.x - c.pos.x, dz = target.z - c.pos.z, d = Math.hypot(dx, dz);
      if (d > 0.15) {
        const sp = Math.min((dwellHere ? 1.6 : 0.7) * dt, d);
        c.pos.x += (dx / d) * sp; c.pos.z += (dz / d) * sp;
        c.m.object.position.copy(c.pos); c.m.object.rotation.y = Math.atan2(dx, dz);
      } else if (c.pos.x !== target.x || c.pos.z !== target.z) {
        c.pos.copy(target); c.m.object.position.copy(c.pos);
      }
      c.m.object.visible = true;
      c.m.update(dt);
    }

    // ---- interactions ----
    const onFoot = !this.game.player.vehicle && !this.riding && !this.stair.active;
    let text = '';
    if (this.riding) text = `SUBWAY - RIDE IN PROGRESS · ${Math.round(this.totalLen - Math.abs(this.p - this.rideFrom))} m TO GO`;
    else if (!onFoot) text = '';
    else {
      let stairDown = 99, stairUp = 99, boardD = 99;
      for (const s of STATIONS) {
        stairDown = Math.min(stairDown, Math.hypot(p.x - s.cx, p.z - (s.cz + 8.6)));
        stairUp = Math.min(stairUp, Math.hypot(p.x - s.cx, p.z - (s.cz + 0.5)));
      }
      if (Math.abs(p.y - PY) < 1.2) stairDown = 99; // already below street: no descent
      if (Math.abs(p.y - 0.18) < 1.2) stairUp = 99;
      if (this.phase === 'dwell' && this.atStation >= 0) {
        this.posAt(this.p, pos, hd);
        boardD = Math.hypot(p.x - pos.x, p.z - pos.z);
        if (boardD > 4.5) boardD = 99;
      }
      if (boardD < 99) text = `E - Board the train to ${STATIONS[this.atStation === 0 ? 1 : 0].name} (free)`;
      else if (stairDown < 2.6) text = 'E - Descend to the subway';
      else if (stairUp < 2.6) text = 'E - Stairs up to the street';
      else if (this.phase === 'away' && Math.hypot(p.x - STATIONS[this.target].cx, p.z - STATIONS[this.target].cz) < 60) text = `NEXT TRAIN IN ${Math.ceil(this.phaseT)} s`;
    }
    this.setHint(text);
    if (!onFoot || !this.game.input.pressed('KeyE')) return;
    // board
    if (this.phase === 'dwell' && this.atStation >= 0) {
      this.posAt(this.p, pos, hd);
      if (Math.hypot(p.x - pos.x, p.z - pos.z) < 4.5 && Math.abs(p.y - PY) < 1.5) {
        this.riding = true; this.game.player.frozen = true;
        this.rideFrom = this.p; this.rideTo = this.atStation === 0 ? this.cum[this.cum.length - 1] : this.cum[1];
        this.rides++;
        this.game.bus.emit('toast', { big: 'ALL ABOARD', small: `Riding to ${STATIONS[this.target === 0 ? 1 : 0].name}. Hold on.` });
        return;
      }
    }
    for (const s of STATIONS) {
      if (Math.abs(p.y - 0.18) < 1.2 && Math.hypot(p.x - s.cx, p.z - (s.cz + 8.6)) < 2.6) {
        this.startStair(s.cx, 0.18, s.cz + 8.6, s.cx, PY, s.cz + 0.5);
        return;
      }
      if (Math.abs(p.y - PY) < 1.2 && Math.hypot(p.x - s.cx, p.z - (s.cz + 0.5)) < 2.6) {
        this.startStair(s.cx, PY, s.cz + 0.5, s.cx, 0.18, s.cz + 8.6);
        return;
      }
    }
  }

  private startStair(fx: number, fy: number, fz: number, tx: number, ty: number, tz: number) {
    this.stair.active = true; this.stair.t = 0;
    this.stair.from.set(fx, fy, fz); this.stair.to.set(tx, ty, tz);
    this.game.player.frozen = true;
  }

  private finishRide() {
    this.riding = false; this.game.player.frozen = false;
    const s = STATIONS[this.target];
    this.game.player.teleport(this._v.set(s.cx, PY, s.cz - 1.2));
    this.game.bus.emit('toast', { big: `ARRIVED: ${s.name}`, small: `${this.rides} ride${this.rides === 1 ? '' : 's'} and counting. Next train in about 90 s.` });
  }
}
