/**
 * S241 - The Bayline Parks Crew. 6 green crew trucks (real `delivery` / `van`
 * vehicles driven by Traffic) loop 8 park / plaza sites, 07:00-19:00, with 2
 * instanced workers each who walk to the site, plant / mow and return. Press E
 * at the depot kiosk (-48, -52) for a 5-minute planting shift: 6 sapling pits in
 * order (water first with a tap, then hold E 2 s to plant), plus litter bins
 * worth 10 dollars each on the way. Driving a crew truck over 15 m/s scatters
 * its crew for 30 s. Procedural mower / watering-can props (GLB fallback
 * intentionally unused: no CC0 mower asset verified, procedural is the spec
 * fallback). Draws: 1 merged static mesh + 1 merged glow mesh + 1 sign + SharedInst
 * batches (saplings, mowers, bins, pit rings); materials: 3 (static vertex-colour,
 * glow, sign text). Group hidden beyond 120 m of the depot; pit rings only in a shift.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { canvasTex } from '../world/Materials';
import { tree } from '../world/TreeInst';

const STATIC_MAT = mats.std({ color: 0xffffff, vertexColors: true, roughness: 0.85 });
const GLOW_MAT = mats.basic({ color: 0xffffff, vertexColors: true });

const DEPOT = { x: -48, z: -52 };
const WIN_START = 7, WIN_END = 19;
const SHIFT_LEN = 300, HOLD_NEED = 2;
const SITES: { x: number; z: number; name: string }[] = [
  { x: -48, z: -52, name: 'Central Park' }, { x: 262, z: 640, name: 'Pier Gardens' },
  { x: 369, z: -123, name: 'Palm Flats' }, { x: -123, z: -41, name: 'Midline Square' },
  { x: 123, z: 123, name: 'Neon Strip Plaza' }, { x: -287, z: 41, name: 'Rust Docks Green' },
  { x: 205, z: 205, name: 'Sunset Grove' }, { x: 82, z: 164, name: 'East Lawn' },
];
const PITS: { x: number; z: number }[] = [
  { x: -62, z: -60 }, { x: -34, z: -60 }, { x: -48, z: -39 }, { x: -62, z: -45 }, { x: -34, z: -45 }, { x: -48, z: -64 },
];
const BINS: { x: number; z: number }[] = [
  { x: -59, z: -52 }, { x: -37, z: -52 }, { x: -48, z: -41 }, { x: -48, z: -63 },
];
const TRUCK_KINDS = ['delivery', 'van', 'delivery', 'van', 'delivery', 'van'];
const TRUCK_COLORS = [0x2e8b57, 0x3aa657, 0x2e8b57, 0x4caf6d, 0x2e8b57, 0x3aa657];

interface Crew { van: any; driver: any; site: number; respawnT: number; dwell: number; scatter: number; }
interface Worker { crew: number; x: number; z: number; yaw: number; toSite: boolean; atSite: boolean; phase: number; }

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function addBox(parts: THREE.BufferGeometry[], w: number, h: number, d: number, hex: number, x: number, y: number, z: number, yaw = 0) {
  const g = new THREE.BoxGeometry(w, h, d); if (yaw) g.rotateY(yaw); g.translate(x, y + h / 2, z); parts.push(tint(flat(g), hex));
}
function addPrism(parts: THREE.BufferGeometry[], r: number, h: number, hex: number, x: number, y: number, z: number, segs = 6) {
  const g = new THREE.CylinderGeometry(r, r, h, segs); g.translate(x, y + h / 2, z); parts.push(tint(flat(g), hex));
}
function mergeMesh(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string): THREE.Mesh | null {
  if (!parts.length) return null;
  const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat); mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix(); return mesh;
}
function saplingGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.07, 0.1, 0.8, 6); trunk.translate(0, 0.4, 0); parts.push(tint(flat(trunk), 0x6b4a2b));
  const crown = new THREE.IcosahedronGeometry(0.55, 0); crown.translate(0, 1.15, 0); parts.push(tint(flat(crown), 0x3fae5a));
  const crown2 = new THREE.IcosahedronGeometry(0.38, 0); crown2.translate(0.3, 0.9, 0.2); parts.push(tint(flat(crown2), 0x59c96e));
  return mergeGeometries(parts, false)!;
}
function mowerGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const deck = new THREE.BoxGeometry(0.7, 0.35, 1.1); deck.translate(0, 0.35, 0); parts.push(tint(flat(deck), 0xe04a3a));
  const engine = new THREE.BoxGeometry(0.4, 0.3, 0.45); engine.translate(0, 0.62, -0.25); parts.push(tint(flat(engine), 0x33363d));
  for (const [ox, oz] of [[-0.35, 0.4], [0.35, 0.4], [-0.35, -0.4], [0.35, -0.4]]) {
    const w = new THREE.CylinderGeometry(0.18, 0.18, 0.1, 10); w.rotateZ(Math.PI / 2); w.translate(ox, 0.18, oz); parts.push(tint(flat(w), 0x14161a));
  }
  const handle = new THREE.BoxGeometry(0.06, 0.55, 0.06); handle.translate(-0.3, 0.7, 0.6); parts.push(tint(flat(handle), 0x9aa2ac));
  return mergeGeometries(parts, false)!;
}
function binGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.BoxGeometry(0.6, 0.95, 0.55); body.translate(0, 0.48, 0); parts.push(tint(flat(body), 0x3a4a55));
  const lid = new THREE.BoxGeometry(0.66, 0.1, 0.6); lid.translate(0, 1.0, 0); parts.push(tint(flat(lid), 0xffc93c));
  return mergeGeometries(parts, false)!;
}
interface Shift { idx: number; watered: boolean; hold: number; left: number; binsDone: boolean[]; }

export class ParksCrew implements System {
  static anchor = { x: DEPOT.x, z: DEPOT.z, r: 120 };
  private group = new THREE.Group();
  private crews: Crew[] = [];
  private workers: Worker[] = [];
  private workerModels: CharacterModel[] = [];
  private vendors: CharacterModel[] = [];
  private saplingMesh!: InstBatch;
  private mowerMesh!: InstBatch;
  private binMesh!: InstBatch;
  private pitMesh!: InstBatch;
  private staticMesh: THREE.Mesh | null = null;
  private glowMesh: THREE.Mesh | null = null;
  private signMesh: THREE.Mesh | null = null;
  private signTex: THREE.Texture | null = null;
  private saplingScale: number[] = [];
  private hint: HTMLDivElement;
  private lastHint = '';
  private shift: Shift | null = null;
  private spawned = false;
  private visible = false;
  private disposed = false;
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion();
  private e = new THREE.Euler(); private p = new THREE.Vector3(); private s = new THREE.Vector3(1, 1, 1);
  private c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).parksCrew = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#a8e6b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.crews = Array.from({ length: 6 }, (_, i) => ({ van: null, driver: null, site: i % SITES.length, respawnT: i * 0.3, dwell: 0, scatter: 0 }));
    this.workers = Array.from({ length: 12 }, (_, i) => ({ crew: i >> 1, x: DEPOT.x, z: DEPOT.z, yaw: 0, toSite: true, atSite: false, phase: i * 0.7 }));
    this.saplingScale = Array.from({ length: 24 }, () => 0.3);
    this.buildKit();
    this.buildMeshes();
    this.buildWorkerModels();
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.inWindow() || !!this.shift, visible: this.visible,
      crews: this.crews.filter((cr) => cr.van && this.game.vehicles.includes(cr.van)).length,
      planted: this.saplingScale.filter((s) => s > 0.9).length, workers: this.workers.length,
      shift: this.shift ? { pit: this.shift.idx + 1, left: Math.ceil(this.shift.left) } : null,
    };
  }

  private inWindow() { const t = this.game.gfx.timeOfDay; return t >= WIN_START && t < WIN_END; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [], glow: THREE.BufferGeometry[] = [];
    // depot kiosk at Central Park (-48, -52)
    addBox(parts, 4.4, 1.05, 1.2, 0x2e8b57, DEPOT.x, 0.18, DEPOT.z);
    addBox(parts, 4.8, 0.18, 2.6, 0xffc93c, DEPOT.x, 0.18, DEPOT.z);
    addBox(parts, 4.2, 0.14, 2.4, 0x1f8a9e, DEPOT.x, 2.5, DEPOT.z);
    for (const ox of [-2.0, 2.0]) for (const oz of [-1.0, 1.0]) addPrism(parts, 0.08, 2.5, 0x2c333a, DEPOT.x + ox, 0.18, DEPOT.z + oz, 6);
    addBox(parts, 3.6, 0.55, 0.1, 0x123d28, DEPOT.x, 2.0, DEPOT.z - 1.2);
    addBox(parts, 4.4, 0.05, 0.06, 0xffc93c, DEPOT.x, 1.24, DEPOT.z - 0.6);
    for (let i = 0; i < 4; i++) { addBox(parts, 0.32, 0.22, 0.32, 0xb85a2a, DEPOT.x - 1.5 + i * 0.9, 1.23, DEPOT.z - 0.3); inst.add(tree('bush'), { x: DEPOT.x - 1.5 + i * 0.9, y: 1.45, z: DEPOT.z - 0.3, sx: 0.2, sy: 0.4, sz: 0.2, rotY: i * 1.7, owner: this.group }); }
    addBox(parts, 0.3, 0.28, 0.3, 0x4a7ab8, DEPOT.x + 1.7, 1.23, DEPOT.z - 0.3);
    for (const lx of [-2.0, 2.0]) addBox(glow, 0.14, 0.14, 0.14, 0xffd98a, DEPOT.x + lx, 2.62, DEPOT.z - 1.1);
    for (let i = 0; i < 6; i++) addBox(parts, 0.7, 0.42, 0.7, i % 2 ? 0x59c96e : 0xd9a866, DEPOT.x - 2 + i * 0.8, 0.18, DEPOT.z + 1.8);
    addBox(parts, 7, 0.04, 3, 0x3a4a55, DEPOT.x, 0.19, DEPOT.z - 4.5);
    for (const st of SITES) {
      addBox(parts, 10, 0.04, 3.4, 0x3fae5a, st.x, 0.19, st.z + 6);
      addBox(parts, 0.3, 1.4, 0.3, 0x9aa2ac, st.x + 5.4, 0.19, st.z);
      addBox(parts, 1.8, 0.5, 0.08, 0x2e8b57, st.x + 5.4, 1.35, st.z);
      inst.add(tree('bush'), { x: st.x - 6, y: 0.18, z: st.z - 4, sx: 1.2, sy: 1.27, sz: 1.0, rotY: 0.6, owner: this.group });
      inst.add(tree('bush'), { x: st.x + 6.5, y: 0.18, z: st.z + 4, sx: 1.0, sy: 1.09, sz: 0.9, rotY: 2.1, owner: this.group });
    }
    this.staticMesh = mergeMesh(parts, STATIC_MAT, 'parks-crew-static');
    if (this.staticMesh) this.group.add(this.staticMesh);
    this.glowMesh = mergeMesh(glow, GLOW_MAT, 'parks-crew-glow');
    if (this.glowMesh) this.group.add(this.glowMesh);
    const sign = this.boothSign(3.6, 0.55, 'PARKS CREW', 'PLANTING SHIFTS - SAPLINGS HERE', '#123d28', '#ffc93c', '#2e8b57');
    sign.position.set(DEPOT.x, 2.0, DEPOT.z - 1.27); this.group.add(sign);
    this.signMesh = sign;
    this.addVendor(DEPOT.x + 0.9, 0.18, DEPOT.z + 0.5, Math.PI, 0x2e8b57, false);
  }
  private boothSign(w: number, h: number, title: string, sub: string, bg: string, fg: string, accent: string): THREE.Mesh {
    const tex = canvasTex(512, 128, (g) => {
      g.fillStyle = bg; g.fillRect(0, 0, 512, 128);
      g.fillStyle = accent; g.fillRect(0, 0, 512, 10); g.fillRect(0, 118, 512, 10);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = fg; g.font = 'bold 44px Rajdhani, sans-serif'; g.fillText(title, 256, 50);
      g.fillStyle = '#f4f0e0'; g.font = 'bold 26px Rajdhani, sans-serif'; g.fillText(sub, 256, 94);
    });
    this.signTex = tex;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mats.basic({ map: tex, side: THREE.DoubleSide }));
    m.matrixAutoUpdate = false; m.updateMatrix();
    return m;
  }
  private addVendor(x: number, y: number, z: number, yaw: number, top: number, female: boolean) {
    let seed = 7919;
    const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    const look = randomLook('worker', female, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
    look.top = top; look.hat = 'cap'; look.hatColor = 0xffc93c; look.jacket = null;
    m.applyLook(look);
    m.object.position.set(x, y, z); m.object.rotation.y = yaw;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.vendors.push(m);
  }

  private buildMeshes() {
    if (!inst.hasKind('parks-sapling')) inst.defineKind('parks-sapling', saplingGeo(), STATIC_MAT);
    if (!inst.hasKind('parks-mower')) inst.defineKind('parks-mower', mowerGeo(), STATIC_MAT);
    if (!inst.hasKind('parks-bin')) inst.defineKind('parks-bin', binGeo(), STATIC_MAT);
    this.saplingMesh = inst.batch('parks-sapling', 24, { owner: this.group });
    this.mowerMesh = inst.batch('parks-mower', 6, { owner: this.group });
    this.binMesh = inst.batch('parks-bin', BINS.length, { owner: this.group });
    this.pitMesh = inst.batch('ring', PITS.length, { owner: this.group, color: 0xffd25a });
    for (let i = 0; i < 6; i++) this.mowerMesh.setMatrixAt(i, this.m.makeScale(0, 0, 0));
    // site saplings: 3 per site, placed on a small arc
    for (let si = 0; si < SITES.length; si++) for (let j = 0; j < 3; j++) {
      const st = SITES[si], x = st.x - 4 + j * 4, z = st.z - 4 + (j % 2) * 2;
      this.e.set(0, j * 1.1, 0); this.q.setFromEuler(this.e);
      this.m.compose(this.p.set(x, 0.18, z), this.q, this.s.set(0.3, 0.3, 0.3));
      this.saplingMesh.setMatrixAt(si * 3 + j, this.m);
    }
    for (let i = 0; i < PITS.length; i++) { this.e.set(0, 0, 0); this.q.setFromEuler(this.e); this.m.compose(this.p.set(PITS[i].x, 0.08, PITS[i].z), this.q, this.s.set(0.7, 0.7, 0.7)); this.pitMesh.setMatrixAt(i, this.m); }
    this.pitMesh.visible = false; // run-only: shown while a shift is active
    this.refreshBins();
  }

  private buildWorkerModels() {
    for (let i = 0; i < 12; i++) {
      let seed = (i + 1) * 7919;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      const look = randomLook('worker', i % 2 === 1, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
      look.top = 0x2e8b57; look.bottom = 0x3a3f47; look.hat = 'cap'; look.hatColor = 0xffc93c; look.jacket = null;
      m.applyLook(look);
      m.object.position.set(DEPOT.x, 0.18, DEPOT.z);
      this.group.add(m.object);
      this.workerModels.push(m);
    }
  }

  private refreshBins() {
    for (let i = 0; i < BINS.length; i++) {
      const done = this.shift?.binsDone[i];
      this.e.set(0, i * 0.5, 0); this.q.setFromEuler(this.e);
      this.m.compose(this.p.set(BINS[i].x, 0.18, BINS[i].z), this.q, this.s.set(done ? 0.7 : 1, done ? 0.6 : 1, done ? 0.7 : 1));
      this.binMesh.setMatrixAt(i, this.m);
    }
    this.binMesh.instanceMatrix.needsUpdate = true;
  }

  private spawnCrew(ci: number) {
    const kind = TRUCK_KINDS[ci] in VEHICLE_SPECS ? TRUCK_KINDS[ci] : 'van';
    const pos = new THREE.Vector3(DEPOT.x - 14 + ci * 5, 0.9, ci % 2 ? -2.2 : 2.2);
    let v: any = null;
    try { v = this.game.spawnVehicle(kind, pos, ci % 2 ? Math.PI / 2 : -Math.PI / 2, TRUCK_COLORS[ci % TRUCK_COLORS.length]); } catch { v = null; }
    if (!v) { this.crews[ci].respawnT = 12; return; }
    const cr = this.crews[ci]; cr.van = v; cr.respawnT = 0;
    try {
      cr.driver = this.game.traffic.adopt(v, 0);
      if (cr.driver) { cr.driver.civilian = false; cr.driver.cruise = 7; cr.driver.obeySignals = true; cr.driver.hold = false; }
    } catch { cr.driver = null; }
    this.aimCrew(ci);
  }

  private aimCrew(ci: number) {
    const cr = this.crews[ci];
    if (!cr.driver || !cr.van || this.game.player.vehicle === cr.van) return;
    const st = SITES[cr.site % SITES.length];
    cr.driver.goal = new THREE.Vector3(st.x, 0, st.z);
    cr.driver.hold = false;
  }

  private updateCrews(dt: number) {
    for (let ci = 0; ci < this.crews.length; ci++) {
      const cr = this.crews[ci];
      if (cr.respawnT > 0) { cr.respawnT -= dt; if (cr.respawnT <= 0 && this.inWindow()) this.spawnCrew(ci); continue; }
      const v = cr.van;
      if (!v || v.destroyed || v.health <= 0 || !this.game.vehicles.includes(v)) {
        if (v && this.game.vehicles.includes(v)) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
        cr.van = null; cr.driver = null; cr.respawnT = 12; continue;
      }
      if (this.game.player.vehicle === v) {
        if (Math.abs(v.speed) > 15) { cr.scatter = 30; cr.dwell = 0; }
        continue;
      }
      if (!cr.driver || v.driver !== 'ai') {
        try { cr.driver = this.game.traffic.adopt(v, 0); if (cr.driver) { cr.driver.cruise = 7; cr.driver.obeySignals = true; } this.aimCrew(ci); } catch { cr.driver = null; continue; }
      }
      const st = SITES[cr.site % SITES.length];
      const dSite = Math.hypot(v.position.x - st.x, v.position.z - st.z);
      if (dSite < 22) {
        cr.dwell += dt;
        if (cr.dwell > 6) { cr.dwell = 0; cr.site = (cr.site + 1) % SITES.length; this.aimCrew(ci); }
      } else cr.dwell = 0;
      if (cr.scatter > 0) cr.scatter -= dt;
    }
  }

  private updateWorkers(dt: number, t: number) {
    const near = this.workers.some((w) => Math.hypot(this.game.player.position.x - w.x, this.game.player.position.z - w.z) < 600);
    if (!near) return;
    for (let i = 0; i < this.workers.length; i++) {
      const w = this.workers[i], cr = this.crews[w.crew];
      const anchor = cr?.van && this.game.vehicles.includes(cr.van) ? cr.van.position : null;
      const st = SITES[(cr?.site ?? 0) % SITES.length];
      const scatter = (cr?.scatter ?? 0) > 0;
      let tx: number, tz: number;
      if (scatter) { tx = w.x + Math.cos(w.phase * 2) * 6; tz = w.z + Math.sin(w.phase * 2) * 6; }
      else if (w.atSite) { tx = st.x + (i % 2 ? 2.2 : -2.2) + Math.sin(t * 1.4 + w.phase) * 0.4; tz = st.z + (i % 2 ? 1.2 : -1.2); }
      else if (anchor && Math.hypot(anchor.x - st.x, anchor.z - st.z) < 26) { tx = st.x + (i % 2 ? 1.6 : -1.6); tz = st.z + (i % 2 ? 0.8 : -0.8); }
      else if (anchor) { tx = anchor.x + (i % 2 ? 1.8 : -1.8); tz = anchor.z + (i % 2 ? 1.2 : -1.2); }
      else { tx = DEPOT.x; tz = DEPOT.z; }
      const dx = tx - w.x, dz = tz - w.z, d = Math.hypot(dx, dz);
      if (d > 0.5) { const sp = scatter ? 4.2 : 2.2; w.x += (dx / d) * sp * dt; w.z += (dz / d) * sp * dt; w.yaw = Math.atan2(dx, dz); }
      else if (!scatter) w.atSite = Math.hypot(anchor ? anchor.x - st.x : 999, anchor ? anchor.z - st.z : 999) < 26;
      const model = this.workerModels[i];
      if (model) {
        model.object.position.set(w.x, 0.18, w.z);
        model.object.rotation.y = w.yaw;
        const cam = this.game.gfx.camera.position;
        if ((cam.x - w.x) ** 2 + (cam.z - w.z) ** 2 < 14400) {
          model.locomote(d > 0.5 ? (scatter ? 4.2 : 2.2) : 0);
          model.update(dt);
        }
      }
    }
    // mowers ride beside each truck, saplings grow when a crew works a site
    for (let ci = 0; ci < this.crews.length; ci++) {
      const cr = this.crews[ci], st = SITES[cr.site % SITES.length];
      const x = cr.van && this.game.vehicles.includes(cr.van) ? cr.van.position.x + 2 : st.x + 3;
      const z = cr.van && this.game.vehicles.includes(cr.van) ? cr.van.position.z + 2 : st.z + 3;
      this.e.set(0, ci * 0.8 + t * 0.02, 0); this.q.setFromEuler(this.e);
      this.m.compose(this.p.set(x, 0.18, z), this.q, this.s.set(1, 1, 1));
      this.mowerMesh.setMatrixAt(ci, this.m);
      if (cr.dwell > 0.5) for (let j = 0; j < 3; j++) {
        const idx = cr.site * 3 + j;
        if (this.saplingScale[idx] < 1) { this.saplingScale[idx] = Math.min(1, this.saplingScale[idx] + dt * 0.15); const sc = this.saplingScale[idx]; const sj = SITES[cr.site]; this.e.set(0, j * 1.1, 0); this.q.setFromEuler(this.e); this.m.compose(this.p.set(sj.x - 4 + j * 4, 0.18, sj.z - 4 + (j % 2) * 2), this.q, this.s.set(sc, sc, sc)); this.saplingMesh.setMatrixAt(idx, this.m); }
      }
    }
    this.mowerMesh.instanceMatrix.needsUpdate = true;
    this.saplingMesh.instanceMatrix.needsUpdate = true;
  }

  start() { this.startShift(); }
  stop() { this.endShift(false); }

  private startShift() {
    if (!this.inWindow() || this.shift) return;
    this.shift = { idx: 0, watered: false, hold: 0, left: SHIFT_LEN, binsDone: BINS.map(() => false) };
    this.pitMesh.visible = true;
    this.refreshBins();
    this.game.bus.emit('toast', { big: 'PLANTING SHIFT STARTED', small: '6 pits in order - tap E to water, hold E 2s to plant' });
  }

  private endShift(ok: boolean) {
    const sh = this.shift; if (!sh) return;
    this.shift = null;
    this.pitMesh.visible = false;
    if (ok) {
      const watered = PITS.length; // every planted pit was watered first
      const pay = 120 + Math.round(sh.left) * 0.4 + watered * 5;
      const amount = Math.max(120, Math.min(250, Math.round(pay)));
      this.game.bus.emit('cash', { amount, reason: 'parks planting shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `6 saplings planted and watered - +${amount} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: `Time up - ${sh.idx}/6 pits planted. No pay.` });
    }
  }

  private updateShift(dt: number) {
    const sh = this.shift; if (!sh) return;
    sh.left -= dt;
    if (sh.left <= 0) { this.endShift(false); return; }
    const p = this.game.player.position;
    const pit = PITS[sh.idx];
    const near = !this.game.player.vehicle && Math.hypot(p.x - pit.x, p.z - pit.z) < 4.5;
    if (!near) { sh.hold = 0; return; }
    if (!sh.watered) {
      if (this.game.input.pressed('KeyE')) { sh.watered = true; sh.hold = 0; this.game.bus.emit('toast', { big: `PIT ${sh.idx + 1} WATERED`, small: 'Now hold E to plant the sapling' }); }
      return;
    }
    if (this.game.input.down('KeyE')) {
      sh.hold += dt;
      if (sh.hold >= HOLD_NEED) {
        sh.hold = 0; sh.watered = false; sh.idx++;
        this.game.bus.emit('toast', { big: `SAPLING PLANTED ${sh.idx}/6`, small: pit.x < 0 ? 'Central Park' : 'Central Park' });
        if (sh.idx >= PITS.length) this.endShift(true);
      }
    } else sh.hold = 0;
  }

  private onInteract() {
    const p = this.game.player.position;
    if (this.game.player.vehicle) return;
    if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 5) { this.startShift(); return; }
    if (this.shift) {
      for (let i = 0; i < BINS.length; i++) {
        if (this.shift.binsDone[i]) continue;
        if (Math.hypot(p.x - BINS[i].x, p.z - BINS[i].z) < 3) {
          this.shift.binsDone[i] = true; this.refreshBins();
          this.game.bus.emit('cash', { amount: 10, reason: 'parks litter bin' });
          this.game.bus.emit('toast', { big: 'LITTER BIN EMPTIED', small: '+10 dollars' });
          return;
        }
      }
    }
  }

  update(dt: number) {
    const p = this.game.player.position, cam = this.game.gfx.camera.position;
    const nearDepot = (cam.x - DEPOT.x) ** 2 + (cam.z - DEPOT.z) ** 2 < 120 * 120;
    if (nearDepot !== this.visible) { this.visible = nearDepot; this.group.visible = nearDepot; }
    if (nearDepot) for (const v of this.vendors) v.update(dt);
    if (this.inWindow() && !this.spawned) { this.spawned = true; for (let i = 0; i < this.crews.length; i++) if (!this.crews[i].van) this.crews[i].respawnT = Math.min(this.crews[i].respawnT, i * 0.3); }
    if (!this.inWindow() && this.spawned) {
      this.spawned = false;
      for (const cr of this.crews) if (cr.van && this.game.vehicles.includes(cr.van) && this.game.player.vehicle !== cr.van) { try { this.game.removeVehicle(cr.van); } catch { /* gone */ } cr.van = null; cr.driver = null; cr.respawnT = 12; }
    }
    if (this.spawned) this.updateCrews(dt);
    this.updateWorkers(dt, this.game.time);
    if (this.shift) this.game.frameBlips.push({ x: PITS[this.shift.idx].x, z: PITS[this.shift.idx].z, color: '#59c96e', size: 10 });
    this.updateShift(dt);
    let text = '';
    if (this.shift) {
      const pit = PITS[this.shift.idx];
      text = `PLANTING ${this.shift.idx + 1}/6 - ${Math.ceil(this.shift.left)}s - ${Math.round(Math.hypot(p.x - pit.x, p.z - pit.z))}m\n${this.shift.watered ? `Hold E to plant (${Math.round(this.shift.hold)} / ${HOLD_NEED}s)` : 'Tap E to water, then hold E to plant'}`;
    } else if (nearDepot && !this.game.player.vehicle && this.inWindow() && Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 5) {
      text = 'E - Start a planting shift (6 pits, 5 min)';
    }
    if (text !== this.lastHint) { this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
    if (!this.game.player.vehicle && this.game.input.pressed('KeyE')) this.onInteract();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.shift = null;
    for (const cr of this.crews) if (cr.van && this.game.vehicles.includes(cr.van) && this.game.player.vehicle !== cr.van) { try { this.game.removeVehicle(cr.van); } catch { /* gone */ } cr.van = null; cr.driver = null; }
    this.saplingMesh?.dispose(); this.mowerMesh?.dispose(); this.binMesh?.dispose(); this.pitMesh?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.staticMesh?.geometry.dispose(); this.glowMesh?.geometry.dispose(); this.signMesh?.geometry.dispose(); this.signTex?.dispose();
    this.hint.remove();
    delete (this.game as any).parksCrew;
  }
}
