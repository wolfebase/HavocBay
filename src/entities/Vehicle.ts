import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { globalUniforms } from '../render/Gfx';
import { Assets } from '../render/Assets';
import { MODEL_FIT, USE_NEW_MODELS, type ModelFit } from './VehicleModels';
import { REALISTIC_PHYS } from './VehicleModelsNew';
import { newModelFor, fitNew, NamedMats, mergeNode, VehicleFx, LOD_DIST, pinVisible } from './VehicleNew';
import { VEHICLE_DETAIL, buildDetail, makeWheelMaterial, mergeWheels, configurePaint, wearFor } from './VehicleDetail';
import type { NewModel } from './VehicleModelsNew';
import { heroScene } from './HeroCars';
import { DriveFeel, FEEL } from '../physics/DriveFeel';
import { LEAD } from '../physics/FrameLead';
import { makePaintMaterial, pickPaint, setPaintState, getWheelMaterial, makeBlob, makePlate, makeBeam, makeTailGlow, setTailGlow, lampSpot, barSpot } from './VehicleVisuals';

export interface VehicleSpec {
  name: string;
  /** Kenney GLB key (see VehicleModels.ts) */
  model: string;
  /** half extents of the chassis collider */
  hx: number; hy: number; hz: number;
  /** chassis collider centre offset (body frame) */
  cy: number; cz: number;
  mass: number;
  enginePower: number; // N at the wheels, total
  topSpeed: number; // m/s
  grip: number;
  wheelRadius: number; wheelRadiusR: number;
  /** wheel centre x (front / rear), z of front axle (+) and rear axle (distance behind origin) */
  wheelX: number; wheelXR: number; wheelZf: number; wheelZr: number;
  drive: 'rwd' | 'fwd' | 'awd';
  /** keep the model's original colours (police, taxi, ...) instead of random paint */
  fixedPaint?: boolean;
  color?: number;
  lightbar?: boolean;
  fit: ModelFit;
}

type Stats = { mass: number; power: number; top: number; grip: number; drive: VehicleSpec['drive']; fixed?: boolean; bar?: boolean };
function mk(name: string, model: string, st: Stats): VehicleSpec {
  const f = MODEL_FIT[model];
  return {
    name, model, hx: f.hx, hy: f.hy, hz: f.hz, cy: f.cy, cz: f.cz, mass: st.mass, enginePower: st.power, topSpeed: st.top, grip: st.grip,
    wheelRadius: f.wheelRadius, wheelRadiusR: f.wheelRadiusR, wheelX: f.wheelX, wheelXR: f.wheelXR, wheelZf: f.wheelZf, wheelZr: f.wheelZr,
    drive: st.drive, fixedPaint: st.fixed, lightbar: st.bar, fit: f,
  };
}

export const VEHICLE_SPECS: Record<string, VehicleSpec> = {
  // --- civilian cars ---
  sedan: mk('Vesper', 'sedan', { mass: 1350, power: 9500, top: 48, grip: 2.1, drive: 'fwd' }),
  sports: mk('Banshee GT', 'sedan-sports', { mass: 1250, power: 17500, top: 76, grip: 2.7, drive: 'rwd' }),
  muscle: mk('Brawler 440', 'hatchback-sports', { mass: 1600, power: 16500, top: 64, grip: 2.0, drive: 'rwd' }),
  suv: mk('Granite', 'suv', { mass: 2100, power: 13000, top: 50, grip: 2.2, drive: 'awd' }),
  van: mk('Hauler', 'van', { mass: 2400, power: 11000, top: 40, grip: 2.0, drive: 'rwd' }),
  taxi: mk('Cabbie', 'taxi', { mass: 1400, power: 9500, top: 46, grip: 2.1, drive: 'rwd', fixed: true }),
  police: mk('Interceptor', 'police', { mass: 1500, power: 16000, top: 66, grip: 2.5, drive: 'awd', fixed: true, bar: true }),
  'sedan-sports': mk('Corvid', 'sedan-sports', { mass: 1300, power: 13000, top: 60, grip: 2.4, drive: 'rwd' }),
  'hatchback-sports': mk('Pixie RS', 'hatchback-sports', { mass: 1100, power: 11500, top: 56, grip: 2.5, drive: 'fwd' }),
  'suv-luxury': mk('Aurelian', 'suv-luxury', { mass: 2300, power: 15500, top: 56, grip: 2.3, drive: 'awd' }),
  // --- race cars ---
  race: mk('Meteor R1', 'race', { mass: 850, power: 30000, top: 98, grip: 3.6, drive: 'rwd' }),
  'race-future': mk('Photon X', 'race-future', { mass: 900, power: 34000, top: 105, grip: 3.9, drive: 'awd' }),
  // --- commercial / heavy ---
  delivery: mk('Parcelo', 'delivery', { mass: 3800, power: 12500, top: 36, grip: 1.9, drive: 'rwd' }),
  'delivery-flat': mk('Parcelo Flatbed', 'delivery-flat', { mass: 3400, power: 12500, top: 38, grip: 1.9, drive: 'rwd' }),
  truck: mk('Bulwark', 'truck', { mass: 5500, power: 15000, top: 32, grip: 1.8, drive: 'rwd' }),
  'truck-flat': mk('Bulwark Flatbed', 'truck-flat', { mass: 5000, power: 15000, top: 34, grip: 1.8, drive: 'rwd' }),
  'garbage-truck': mk('Scavenger', 'garbage-truck', { mass: 9000, power: 17000, top: 24, grip: 1.6, drive: 'rwd', fixed: true }),
  // --- emergency ---
  firetruck: mk('Cinder 9', 'firetruck', { mass: 9500, power: 34000, top: 34, grip: 1.7, drive: 'rwd', fixed: true, bar: true }),
  bus: mk('Metroliner', 'garbage-truck', { mass: 11000, power: 30000, top: 28, grip: 1.6, drive: 'rwd', fixed: true }),
  ambulance: mk('Lifeline', 'ambulance', { mass: 3200, power: 12500, top: 44, grip: 2.0, drive: 'rwd', fixed: true, bar: true }),
  // --- farm / site ---
  tractor: mk('Furrow', 'tractor', { mass: 3200, power: 9000, top: 17, grip: 2.4, drive: 'awd' }),
  'tractor-police': mk('Tillerguard', 'tractor-police', { mass: 3300, power: 9500, top: 19, grip: 2.4, drive: 'awd', fixed: true, bar: true }),
  'tractor-shovel': mk('Digger', 'tractor-shovel', { mass: 5200, power: 11000, top: 14, grip: 2.2, drive: 'awd', fixed: true }),
};

// Big vehicles use their true model size (the old toy-sized boxes squeezed the 9 m fire engine to ~5 m).
if (USE_NEW_MODELS) for (const kind of ['firetruck', 'ambulance', 'bus']) {
  const sp = VEHICLE_SPECS[kind], r = REALISTIC_PHYS[kind];
  if (sp && r) { Object.assign(sp, r); sp.fit = { ...sp.fit, ...r }; }
}

const SLEEK = new Set(['sedan', 'sedan-sports', 'hatchback-sports', 'suv', 'suv-luxury', 'taxi', 'police']);
const PAINTS_UNUSED = [0xc21f1f, 0x1f4fc2, 0xe8e8e8, 0x16181b, 0x2e8b57, 0xd97a12, 0x7d2fc2, 0xbfc5cc, 0x0f6d7a, 0xe6c619, 0x8c1c3a, 0x3a3f47];
const wheelGeo = new THREE.CylinderGeometry(1, 1, 0.26, 16).rotateZ(Math.PI / 2);
const tyreMat = new THREE.MeshStandardMaterial({ color: 0x101010, roughness: 0.9 });
const lightGeo = new THREE.BoxGeometry(0.22, 0.09, 0.05);
const tailGeo = new THREE.BoxGeometry(0.26, 0.08, 0.05);
const barGeo = new THREE.BoxGeometry(0.3, 0.09, 0.16);

/** the replay of the stream show (dev/Replay.ts) draws cars where they were some seconds ago: while `on` is set, a car with a `pose` answers with that. Set only inside one function call, so physics and AI never see it. */
export const POSE = { on: false };

export interface DriveInput { throttle: number; steer: number; handbrake: boolean; }

const _yawF = new THREE.Vector3(), _upV = new THREE.Vector3(), _vel = new THREE.Vector3(), _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _yawQ = new THREE.Quaternion(), _yAxis = new THREE.Vector3(0, 1, 0); // scratch
/** A physically simulated car using Rapier's raycast vehicle controller. Local +Z is forward. */
export class Vehicle {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  ctrl: RAPIER.DynamicRayCastVehicleController;
  mesh = new THREE.Group();
  wheels: THREE.Object3D[] = [];
  spec: VehicleSpec;
  input: DriveInput = { throttle: 0, steer: 0, handbrake: false };
  /** m/s along forward axis (signed). */
  speed = 0;
  health = 100;
  /** who is driving: 'player' | 'ai' | null */
  driver: 'player' | 'ai' | 'remote' | null = null; // 'remote' = a net proxy of another player's car (docs/MULTIPLAYER.md 5.3)
  steerSmoothed = 0;
  /** turn intent from the AI Driver: -1 left, +1 right, 0 none (drives the indicator lamps) */
  indicator = 0;
  /** hazard flashers (both indicators) and open doors: set by bus-stop logic in Driver, shown by VehicleFx */
  hazards = false;
  doorsOpen = false;
  headlightsOn = false;
  destroyed = false;
  /** 0..1 how much the rear wheels are sliding sideways (for smoke/skid/audio). */
  slip = 0;
  /** speed lost in the last physics step (for crash detection). */
  impact = 0;
  private lastVel = new THREE.Vector3();
  private brakeMat: THREE.MeshStandardMaterial;
  private headMat: THREE.MeshStandardMaterial;
  /** Paint material shared by the GLB body meshes (cloned per vehicle). */
  bodyMat: THREE.MeshPhysicalMaterial;
  private disposed = false;
  private placeholder: THREE.Object3D[] = [];
  private spots: { visible: boolean; dispose(): void }[] = [];
  private tmpQ = new THREE.Quaternion();

  constructor(private world: RAPIER.World, scene: THREE.Scene, public kind: string, pos: THREE.Vector3, yaw = 0, color?: number) {
    const s = (this.spec = VEHICLE_SPECS[kind] ?? VEHICLE_SPECS.sedan);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y, pos.z).setRotation(q).setCanSleep(false).setLinearDamping(0.02).setAngularDamping(0.35).setCcdEnabled(true),
    );
    // Explicit mass props with a low centre of mass so the car resists rolling over.
    const ix = (s.mass / 3) * (s.hy * s.hy + s.hz * s.hz) * 1.6;
    const iy = (s.mass / 3) * (s.hx * s.hx + s.hz * s.hz) * 1.1;
    const iz = (s.mass / 3) * (s.hx * s.hx + s.hy * s.hy) * 2.6;
    this.collider = world.createCollider(
      RAPIER.ColliderDesc.cuboid(s.hx, s.hy, s.hz)
        .setTranslation(0, s.cy, s.cz)
        .setMassProperties(s.mass, { x: 0, y: -0.2 - s.cy, z: -s.cz }, { x: ix, y: iy, z: iz }, { x: 0, y: 0, z: 0, w: 1 })
        .setFriction(0.35)
        .setRestitution(0.15)
        .setActiveEvents(RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS)
        .setContactForceEventThreshold(s.mass * 30),
      this.body,
    );
    this.ctrl = world.createVehicleController(this.body);
    this.ctrl.indexUpAxis = 1;
    this.ctrl.setIndexForwardAxis = 2;
    const rest = 0.32;
    const rF = s.wheelRadius;
    // Connection height follows the wheel radius so every wheel touches the ground at the same body height (tractors etc).
    const conn: [number, number, number, number][] = [
      [s.wheelX, s.wheelZf, s.wheelRadius, 0], [-s.wheelX, s.wheelZf, s.wheelRadius, 0],
      [s.wheelXR, -s.wheelZr, s.wheelRadiusR, 1], [-s.wheelXR, -s.wheelZr, s.wheelRadiusR, 1],
    ];
    conn.forEach(([x, z, r], i) => {
      this.ctrl.addWheel({ x, y: -0.08 + (r - rF), z }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, rest, r);
      this.ctrl.setWheelSuspensionStiffness(i, 26);
      this.ctrl.setWheelSuspensionCompression(i, 2.4);
      this.ctrl.setWheelSuspensionRelaxation(i, 3.4);
      this.ctrl.setWheelMaxSuspensionTravel(i, 0.28);
      this.ctrl.setWheelMaxSuspensionForce(i, s.mass * 40);
      this.ctrl.setWheelFrictionSlip(i, s.grip * (i < 2 ? 1.0 : 1.06));
      this.ctrl.setWheelSideFrictionStiffness(i, 1.0);
    });

    // ---------- Visuals: cheap placeholder now, Kenney GLB swapped in when it loads ----------
    const paint = color ?? (s.fixedPaint ? undefined : pickPaint());
    this.bodyMat = makePaintMaterial(paint, s.model);
    this.headMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2cc, emissiveIntensity: 0.2 });
    this.brakeMat = new THREE.MeshStandardMaterial({ color: 0x550000, emissive: 0xff1100, emissiveIntensity: 0.6 });
    const hull = new THREE.Mesh(new THREE.BoxGeometry(s.hx * 2, s.hy * 2, s.hz * 2), new THREE.MeshStandardMaterial({ color: paint ?? s.color ?? 0xbbbbbb, roughness: 0.5 }));
    hull.position.set(0, s.cy, s.cz);
    this.placeholder.push(hull);
    this.mesh.add(hull);
    for (let i = 0; i < 4; i++) {
      const w = new THREE.Group();
      const tyre = new THREE.Mesh(wheelGeo, tyreMat);
      tyre.scale.set(1, conn[i][2], conn[i][2]);
      w.add(tyre);
      this.wheels.push(w);
      this.mesh.add(w);
    }
    this.mesh.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.mesh.name = 'vehicle:' + kind; this.mesh.userData.dynamic = true; // never scenery: a parked car used to be adopted by FeatureCull / frozen by SceneDiet and stayed behind (or hidden) when driven off
    scene.add(this.mesh);
    this.syncMesh();
    void this.loadModel();
  }

  private async loadModel() {
    if (USE_NEW_MODELS) { const nm = newModelFor(this.kind); if (nm && await this.loadNew(nm)) return; }
    const s = this.spec, f = s.fit;
    let scene: THREE.Object3D;
    try { scene = (await Assets.clone(f.url)).scene; } catch (e) { console.warn('vehicle model failed', f.url, e); return; }
    if (this.disposed) return;
    const names = ['wheel-front-left', 'wheel-front-right', 'wheel-back-left', 'wheel-back-right'];
    const nodes = names.map((n) => scene.getObjectByName(n));
    // Original (shared) material: body meshes get our paint material with the same atlas; wheels keep the shared one.
    let atlas: THREE.Texture | null = null;
    scene.traverse((o) => { const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined; if (m && m.map && !atlas) atlas = m.map; });
    for (const n of nodes) n?.removeFromParent();
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.material = this.bodyMat;
      m.castShadow = m.receiveShadow = true;
    });
    this.bodyMat.map = atlas;
    this.bodyMat.side = THREE.DoubleSide;
    this.bodyMat.needsUpdate = true;
    const root = new THREE.Group();
    // Realism pass: slightly lower roofline / longer body on passenger cars (wheels untouched).
    const sleek = SLEEK.has(s.model);
    root.scale.set(f.k, f.k * (sleek ? 0.94 : 1), f.k * (sleek ? 1.03 : 1));
    root.position.y = -f.rideH;
    root.add(scene);
    // Wheels: wrapper groups (driven by syncMesh) sit at the physics wheel centre; the GLB node is offset so the mesh centre is on it.
    nodes.forEach((n, i) => {
      const w = this.wheels[i];
      w.clear();
      if (!n) return;
      const side = i % 2 === 0 ? 1 : -1;
      n.scale.setScalar(f.k);
      n.position.set(-side * (i < 2 ? f.wheelOffF : f.wheelOffR), 0, 0);
      n.rotation.set(0, 0, 0);
      const wm = getWheelMaterial(atlas);
      n.traverse((o) => { if ((o as THREE.Mesh).isMesh) { (o as THREE.Mesh).material = wm; o.castShadow = o.receiveShadow = true; } });
      w.add(n);
    });
    // Emissive lights (positions in model units, inside the scaled root)
    for (const sx of [-1, 1]) {
      const hl = new THREE.Mesh(lightGeo, this.headMat);
      hl.position.set(sx * f.head[0], f.head[1], f.head[2] - 0.012);
      const tl = new THREE.Mesh(tailGeo, this.brakeMat);
      tl.position.set(sx * f.tail[0], f.tail[1], f.tail[2] + 0.012);
      root.add(hl, tl);
    }
    if (s.lightbar) this.addLightbar(root, f.roof[0] + 0.04, f.roof[1]);
    // Grounding blob, licence plate, night beams / tail glow (all shared materials, hidden by day).
    this.mesh.add(makeBlob(s.hx, s.hz, s.cz, f.rideH));
    root.add(makePlate(f.tail[2] - 0.02, Math.max(0.24, f.tail[1] - 0.2), true));
    this.beam = makeBeam((f.head[2] + 0.1) * f.k, -f.rideH + 0.06, f.head[0] * f.k * 2.6);
    this.mesh.add(this.beam);
    for (const sx of [-1, 1]) {
      const g = makeTailGlow(sx * f.tail[0] * f.k, f.tail[1] * f.k - f.rideH, (f.tail[2] - 0.03) * f.k);
      this.glows.push(g); this.mesh.add(g);
    }
    for (const p of this.placeholder) { this.mesh.remove(p); (p as THREE.Mesh).geometry?.dispose(); }
    this.placeholder.length = 0;
    this.mesh.add(root);
  }

  /** Named-material CC0 model path (VehicleNew.ts). Returns false (-> Kenney fallback) if the GLB is missing/invalid. */
  private async loadNew(nm: NewModel): Promise<boolean> {
    const s = this.spec, f = s.fit;
    let scene: THREE.Object3D;
    try { scene = nm.hero ? heroScene(this.kind) : (await Assets.clone(nm.url)).scene; } catch (e) { console.warn('vehicle model failed', nm.url, e); return false; }
    if (this.disposed) return true;
    const names = ['wheel-front-left', 'wheel-front-right', 'wheel-back-left', 'wheel-back-right'];
    const nodes = names.map((n) => scene.getObjectByName(n));
    const bodyNode = scene.getObjectByName('body');
    if (!bodyNode || nodes.some((n) => !n)) { console.warn('vehicle model missing nodes', nm.url); return false; }
    const fit = fitNew(s, nm);
    const fixed = !nm.paintable || (s.fixedPaint ?? false);
    const tailMat = VehicleFx.makeTail();
    const mats = new NamedMats(s.model, fixed ? undefined : this.bodyMat.color.getHex(), this.headMat, tailMat);
    mats.wheelMat = makeWheelMaterial();
    mats.hero = !!nm.hero; // cars built in code: merged geometry is shared by all cars of a kind (3 variants of seats and plates)
    const hk = nm.hero ? this.kind + (fixed ? '!' : '') : '', K = (k: string) => (hk ? hk + k : '');
    const body = mergeNode(bodyNode, mats, 'body', () => buildDetail(nm), K(':' + Math.floor(Math.random() * 3))); // interior, wipers, exhaust, plates are baked into the body's shared 'detail' draw
    if (!body) return false;
    const root = new THREE.Group();
    root.scale.setScalar(fit.s);
    root.position.set(0, -f.rideH + fit.lift, s.cz);
    // LOD0 = body (+ one merged wheel mesh); LOD1 = decimated body with static wheels; LOD2 = <=300 tri single-material impostor
    const lod = new THREE.LOD();
    const g0 = new THREE.Group(); g0.add(body); lod.addLevel(g0, 0);
    const l1n = scene.getObjectByName('lod1'), l2n = scene.getObjectByName('lod2');
    const lod1 = l1n ? mergeNode(l1n, mats, 'lod1', [], K(':l1')) : null, lod2 = l2n ? mergeNode(l2n, mats, 'single', [], K(':l2')) : null;
    if (lod1) { const g = new THREE.Group(); g.add(lod1); pinVisible(lod1); lod.addLevel(g, LOD_DIST[1], 0.05); }
    if (lod2) { const g = new THREE.Group(); g.add(lod2); pinVisible(lod2); lod2.castShadow = false; lod.addLevel(g, LOD_DIST[2], 0.05); }
    root.add(lod);
    // wheels: ONE mesh for all four; the wrapper groups still follow the physics hub, the shader moves/rotates each wheel about its live hub
    const pos = [[s.wheelX, s.wheelZf], [-s.wheelX, s.wheelZf], [s.wheelXR, -s.wheelZr], [-s.wheelXR, -s.wheelZr]];
    const mw = [nm.wheel.fl, nm.wheel.fr, nm.wheel.bl, nm.wheel.br];
    const parts: THREE.BufferGeometry[] = [], rest: THREE.Vector3[] = [], offs: THREE.Vector3[] = [], scl: [number, number, number][] = [];
    nodes.forEach((n, i) => {
      this.wheels[i].clear();
      const m = mergeNode(n!, mats, 'wheel', [], K(':w' + i));
      if (!m) return;
      const R = i < 2 ? s.wheelRadius : s.wheelRadiusR, rw = i < 2 ? fit.rwF : fit.rwR;
      const rad = i < 2 ? fit.sw : Math.max(0.85, Math.min(1.5, rw / (nm.wrr * fit.s)));
      const off = new THREE.Vector3(mw[i][0] * fit.s - pos[i][0], rw - R, mw[i][2] * fit.s + s.cz - pos[i][1]);
      parts.push(m.geometry); offs.push(off); scl.push([fit.s * fit.swx, fit.s * rad, fit.s * rad]);
      rest.push(new THREE.Vector3(pos[i][0] + off.x, -f.rideH + R + off.y, pos[i][1] + off.z));
    });
    const wheelMesh = parts.length === 4 && VEHICLE_DETAIL.mergedWheels ? mergeWheels(parts, rest, scl, nm, mats.wheelMat, hk) : null;
    if (parts.length === 4 && !wheelMesh) { // kill-switch fallback: four plain wheel meshes in the physics wrappers (read at spawn)
      const wm = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
      parts.forEach((g, i) => { const m = new THREE.Mesh(g, wm); m.position.copy(offs[i]); m.scale.set(...scl[i]); m.castShadow = true; this.wheels[i].add(m); });
    }
    // lights / anchors in the body frame (metres)
    const A = (p: [number, number, number]): [number, number, number] => [p[0] * fit.s, p[1] * fit.s + fit.lift - f.rideH, p[2] * fit.s + s.cz];
    const head = A(nm.head), tail = A(nm.tail);
    this.headW = head;
    if (!mats.red && !mats.blue && s.lightbar) this.addLightbar(this.mesh, A([0, nm.roof[0], nm.roof[1]])[1] + 0.04, A([0, 0, nm.roof[1]])[2]);
    // the paint / livery materials take over from the atlas material
    this.bodyMat.dispose();
    const prim = fixed ? mats.primary() : mats.paint;
    if (prim) this.bodyMat = prim;
    this.paintMats = mats.paintMats;
    const wear = wearFor(this.kind);
    for (const m of this.paintMats) { configurePaint(m, nm, wear); if (fixed) m.userData.orig ??= m.color.clone(); }
    this.mesh.add(makeBlob(s.hx, s.hz, s.cz, f.rideH));
    this.beam = makeBeam(head[2] + 0.15, -f.rideH + 0.06, head[0] * 2.6);
    this.mesh.add(this.beam);
    const bg = body.geometry, spot = (bg.userData.tailSpot ??= lampSpot(bg, 1, nm.tail[1]) ?? 0) as [number, number, number, number] | 0; // once per kind: the geometry is shared
    if (mats.red && Array.isArray(body.material)) { const b = (bg.userData.barSpot ??= barSpot(bg, body.material.indexOf(mats.red)) ?? 0) as [number, number, number] | 0; if (b) this.userData.bar = A(b); } // the siren glow (fx/ChaseLights.ts) sits here
    if (!this.userData.bar) { const e = nm.wind?.hi ?? [0, nm.roof[0], nm.roof[1]]; this.userData.roofLamp = A([-0.3, e[1] + 0.07, e[2] - 0.12]); } // unmarked cars: a stick-on lamp at the front edge of the roof
    const fx = new VehicleFx(this, lod, mats, tailMat, tail, spot ? [...A([spot[0], spot[1], spot[2]]), spot[3] * fit.s] : null);
    this.fx = fx;
    this.mesh.add(fx.ex);
    if (nm.len > 8 && nm.url.includes('bus')) { // bus: kerb-side (right = -X) front door opening, shown while Driver sets doorsOpen (placed from the model's front-axle position; eyeball it)
      const door = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.95).rotateY(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x2b2216 }));
      door.position.set(...A([nm.hero ? -nm.wid / 2 - 0.03 : -1.135, 1.5, nm.wheel.fl[2] + (nm.hero ? 1.25 : 1.35)])); door.visible = false; fx.ex.add(door); fx.door = door;
    }
    const tick = (r: THREE.WebGLRenderer, _s: unknown, c: THREE.Camera) => fx.tick(r.info.render.frame, c);
    for (const m of [body, lod1, lod2, wheelMesh]) if (m) m.onBeforeRender = tick;
    // shadow culler element size (m): whole cars stay in the far cascade, the far impostor does not (see render/Shadows.ts)
    const elem = Math.sqrt(4 * s.hx * s.hz);
    for (const m of [body, lod1, wheelMesh]) if (m) m.userData.hbElem = elem;
    if (lod2) lod2.userData.hbElem = 1;
    if (wheelMesh) { fx.wheelMesh = wheelMesh; fx.wheelOff = offs; this.mesh.add(wheelMesh); }
    this.userData.engineSmokeLocal = this.mesh.userData.engineSmokeLocal = [0, head[1] + 0.15, head[2] * 0.7]; // bonnet point for smoke / fire FX (body frame, metres)
    for (const p of this.placeholder) { this.mesh.remove(p); (p as THREE.Mesh).geometry?.dispose(); }
    this.placeholder.length = 0;
    this.mesh.add(root);
    return true;
  }
  private headW: [number, number, number] | null = null;
  private fx: VehicleFx | null = null;
  /** free-form data for FX systems, e.g. engineSmokeLocal = [x,y,z] bonnet point in body frame */
  userData: Record<string, any> = {};
  private paintMats: THREE.MeshPhysicalMaterial[] = [];

  siren = false;
  private beam: THREE.Mesh | null = null;
  private glows: THREE.Sprite[] = [];
  private lightbar: THREE.MeshStandardMaterial[] = [];
  private addLightbar(parent: THREE.Object3D, y: number, z: number) {
    for (const sx of [-1, 1]) {
      const mat = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: sx < 0 ? 0xff1020 : 0x1040ff, emissiveIntensity: 0 });
      const lb = new THREE.Mesh(barGeo, mat);
      lb.position.set(sx * 0.17, y, z);
      lb.castShadow = true;
      this.lightbar.push(mat);
      parent.add(lb);
    }
  }

  /** Reading a body that was already removed from the world panics the physics engine for good, so a stale vehicle
   *  (still referenced by traffic AI after a despawn) returns its last known position instead. */
  pose: { p: THREE.Vector3; q: THREE.Quaternion } | null = null;
  get position(): THREE.Vector3 { if (POSE.on && this.pose) return this._pos.copy(this.pose.p); if (!this.body.isValid()) return this._pos; const t = this.body.translation(), l = LEAD.t, w = this.lastVel; return l === 0 ? this._pos.set(t.x, t.y, t.z) : this._pos.set(t.x + w.x * l, t.y + w.y * l, t.z + w.z * l); }
  private _pos = new THREE.Vector3();
  get quaternion(): THREE.Quaternion { if (POSE.on && this.pose) return this.tmpQ.copy(this.pose.q); const r = this.body.rotation(); return this.tmpQ.set(r.x, r.y, r.z, r.w); }
  forward(out = new THREE.Vector3()): THREE.Vector3 { return out.set(0, 0, 1).applyQuaternion(this.quaternion); }
  // scratch (not returned): these getters run per vehicle per physics step; a fresh Vector3 each time was steady garbage
  get yaw(): number { const f = this.forward(_yawF); return Math.atan2(f.x, f.z); }
  get upright(): number { return _upV.set(0, 1, 0).applyQuaternion(this.quaternion).y; }
  get speedKmh(): number { return Math.abs(this.speed) * 3.6; }

  /**
   * perf: a parked car (nobody driving, no input) that has come to rest goes to sleep - no suspension raycasts, no
   * drag force (addForce(wake) kept every car awake forever) and no solver work. Rapier wakes it on any contact /
   * impulse; a driver or input wakes it here. Returns true while it sleeps.
   */
  private restT = 0;
  private parkedSleep(dt: number): boolean {
    try {
      const b = this.body, inp = this.input;
      const idle = this.driver === null && !this.destroyed && inp.throttle === 0 && inp.steer === 0 && !(this as any)._noSleep;
      if (b.isSleeping()) {
        if (!idle) { b.wakeUp(); this.restT = 0; return false; }
        this.speed = 0; this.impact = 0; this.lastVel.set(0, 0, 0);
        return true;
      }
      if (!idle || this.grounded < 4) { this.restT = 0; return false; }
      const lv = b.linvel(), av = b.angvel();
      if (lv.x * lv.x + lv.y * lv.y + lv.z * lv.z > 0.01 || av.x * av.x + av.y * av.y + av.z * av.z > 0.01) { this.restT = 0; return false; }
      this.restT += dt;
      if (this.restT < 1.5) return false;
      b.resetForces(false);
      b.setLinvel({ x: 0, y: 0, z: 0 }, false); b.setAngvel({ x: 0, y: 0, z: 0 }, false);
      b.sleep();
      this.speed = 0; this.impact = 0; this.lastVel.set(0, 0, 0);
      return true;
    } catch { return false; }
  }

  /** Called at the fixed physics rate, before world.step(). */
  fixedUpdate(dt: number) {
    if (this.parkedSleep(dt)) return;
    const s = this.spec;
    const lv = this.body.linvel();
    const v = _vel.set(lv.x, lv.y, lv.z);
    this.impact = Math.max(0, this.lastVel.length() - v.length());
    this.lastVel.copy(v);
    const fwd = this.forward(_fwd);
    this.speed = v.dot(fwd);
    const right = _right.set(1, 0, 0).applyQuaternion(this.quaternion);
    const lateral = Math.abs(v.dot(right));

    let { throttle, steer, handbrake } = this.input;
    if (this.destroyed || this.health <= 0) { throttle = 0; handbrake = true; }

    // Speed-sensitive steering with smoothing.
    const sp = Math.abs(this.speed);
    const feel = this.feelNow();
    if (feel) this.steerSmoothed += (feel.steerFor(steer, this.speed, s) - this.steerSmoothed) * Math.min(1, feel.p.quick * (steer === 0 ? 1.4 : 1) * dt);
    else {
      const maxSteer = 0.58 / (1 + sp * 0.11);
      const rate = steer === 0 ? 6 : 4.2;
      this.steerSmoothed += (steer * maxSteer - this.steerSmoothed) * Math.min(1, rate * dt);
    }

    // Engine: power fades toward top speed; brake when throttle opposes motion.
    let engine = 0, brake = 0;
    if (throttle !== 0) {
      const opposing = Math.sign(throttle) !== Math.sign(this.speed) && sp > 1.5;
      if (opposing) brake = s.mass * 0.085 * (feel ? feel.p.brake : 1);
      else {
        const lim = throttle > 0 ? s.topSpeed : s.topSpeed * 0.3;
        const fade = Math.max(0, 1 - Math.pow(sp / lim, 2.2));
        engine = throttle * s.enginePower * (0.35 + 0.65 * fade) * (sp < lim ? 1 : 0) * ((this as any).powerScale ?? 1);
      }
    } else brake = s.mass * 0.003; // engine braking / rolling resistance
    // parked (no driver) and slow: hold with the full wheel brake. Before this a parked car only had rolling resistance (mass*0.003), so any tiny push / suspension settle crept it away.
    const parkedHold = this.driver === null && throttle === 0 && sp < 2.5;
    if (parkedHold) brake = Math.max(brake, s.mass * 0.07);
    const drive = s.drive === 'awd' ? [0.25, 0.25, 0.25, 0.25] : s.drive === 'fwd' ? [0.5, 0.5, 0, 0] : [0, 0, 0.5, 0.5];
    for (let i = 0; i < 4; i++) {
      this.ctrl.setWheelEngineForce(i, engine * drive[i]);
      this.ctrl.setWheelSteering(i, i < 2 ? -this.steerSmoothed : 0); // rapier: +angle = left
      const hb = handbrake && i >= 2;
      this.ctrl.setWheelBrake(i, hb ? s.mass * (feel && sp > 7 ? 0.028 : 0.07) : brake);
      // Handbrake kills rear grip -> drift.
      if (!feel) this.ctrl.setWheelFrictionSlip(i, s.grip * (i < 2 ? 1.0 : hb ? 0.42 : 1.06));
    }
    if (feel) feel.step(dt, this.body, this.ctrl, s, fwd.x, fwd.z, v.x, v.z, steer, throttle, handbrake, this.grounded);
    this.ctrl.updateVehicle(dt);

    // Aero drag + downforce.
    const dragK = 0.42;
    this.body.resetForces(false); // rapier forces persist across steps
    this.body.addForce({ x: -v.x * sp * dragK, y: -sp * sp * 0.9, z: -v.z * sp * dragK }, true);

    let grounded = 0;
    for (let i = 0; i < 4; i++) if (this.ctrl.wheelIsInContact(i)) grounded++;
    this.grounded = grounded;
    const slipT = grounded >= 2 ? Math.min(1, Math.max(0, (lateral - 2.5) / 7)) : 0;
    const burnout = grounded >= 2 && Math.abs(throttle) > 0.5 && sp < 6 && s.drive !== 'fwd' && s.enginePower > 15000 ? 0.7 : 0;
    this.slip = Math.max(slipT, burnout, handbrake && sp > 6 && grounded >= 2 ? 0.8 : 0);

    // In-air control + self-righting assist when flipped and nearly stopped.
    if (grounded === 0 && this.driver === 'player') {
      this.body.applyTorqueImpulse({ x: right.x * throttle * 60, y: steer * -40, z: right.z * throttle * 60 }, true);
    }
    if (this.upright < 0.2 && v.length() < 2.5) {
      this.flipTimer += dt;
      if (this.flipTimer > 1.6 && this.driver) this.unflip();
    } else this.flipTimer = 0;

    this.braking = (brake > s.mass * 0.05 && !parkedHold) || handbrake; // parked hold must not light the brake lamps
  }
  grounded = 0;
  braking = false;
  /** how hard (m/s) and which way (unit vector, flat) the last physics step pushed the car: tells which side was hit */
  pushed(out: THREE.Vector3): number {
    const a = this.body.linvel(), b = this.lastVel;
    out.set(a.x - b.x, 0, a.z - b.z);
    const n = out.length(); if (n > 1e-4) out.multiplyScalar(1 / n);
    return n;
  }
  /** the player's handling (src/physics/DriveFeel.ts); null while anybody else drives */
  feel: DriveFeel | null = null;
  private feelNow(): DriveFeel | null {
    if (this.driver === 'player' && FEEL.on && !this.destroyed) return (this.feel ??= new DriveFeel(this.kind, this.spec.mass));
    if (this.feel) { this.feel = null; for (let i = 0; i < 4; i++) this.ctrl.setWheelSideFrictionStiffness(i, 1); }
    return null;
  }
  private flipTimer = 0;

  unflip() {
    const t = this.body.translation();
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw);
    this.body.setTranslation({ x: t.x, y: t.y + 1.2, z: t.z }, true);
    this.body.setRotation(q, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.flipTimer = 0;
  }

  /** Per-frame visual sync. */
  syncMesh() {
    this.mesh.position.copy(this.position); // where it is in this picture (physics/FrameLead.ts)
    this.mesh.quaternion.copy(this.quaternion);
    if (this.feel && LEAD.t > 0) this.mesh.quaternion.premultiply(_yawQ.setFromAxisAngle(_yAxis, this.feel.yawRate * LEAD.t));
    const s = this.spec;
    for (let i = 0; i < 4; i++) {
      const c = this.ctrl.wheelChassisConnectionPointCs(i);
      const len = this.ctrl.wheelSuspensionLength(i) ?? 0.3;
      const w = this.wheels[i];
      if (!c) continue;
      w.position.set(c.x, c.y - len, c.z);
      w.rotation.set(0, 0, 0);
      w.rotateY(this.ctrl.wheelSteering(i) ?? 0);
      w.rotateX(this.ctrl.wheelRotation(i) ?? 0);
    }
    const night = globalUniforms.uNight.value;
    this.headlightsOn = night > 0.3 && this.driver !== null;
    if (!this.fx?.headOut) this.headMat.emissiveIntensity = this.headlightsOn ? 8 : 0.15; // fx.headOut = knocked-out front lamps (VehicleFx sets 0)
    const wantSpots = this.driver === 'player' && this.headlightsOn && !this.destroyed;
    if (wantSpots && !this.spots.length) this.makeSpots();
    for (const sp of this.spots) sp.visible = wantSpots;
    this.brakeMat.emissiveIntensity = this.braking ? 7 : this.headlightsOn ? 1.6 : 0.4;
    if (this.paintMats.length) this.syncLiveries();
    else setPaintState(this.bodyMat, this.health, this.headlightsOn ? 3 : 0.1, this.braking ? 1.6 : this.headlightsOn ? 0.6 : 0.25);
    if (this.beam) {
      const aiOn = this.headlightsOn && this.driver !== 'player' && !this.destroyed;
      this.beam.visible = aiOn;
      const tailOn = !this.destroyed && (this.headlightsOn || this.braking);
      for (const g of this.glows) setTailGlow(g, this.mesh.position, this.mesh.quaternion, 0.14, !tailOn ? 0 : this.braking ? 2 : 1, night);
    }
    if (this.lightbar.length) {
      const ph = Math.floor(globalUniforms.uTime.value * 6) % 2;
      this.lightbar[0].emissiveIntensity = this.siren && ph === 0 ? 14 : 0;
      this.lightbar[1].emissiveIntensity = this.siren && ph === 1 ? 14 : 0;
    }
    void s;
  }

  /** Named-model paints: shared damage uniforms; other liveries follow the primary one's wreck darkening (Damage.ts only touches bodyMat). */
  private syncLiveries() {
    const b = this.bodyMat, bo = b.userData.orig as THREE.Color | undefined;
    const k = bo && bo.r + bo.g + bo.b > 0.01 ? (b.color.r + b.color.g + b.color.b) / (bo.r + bo.g + bo.b) : 1;
    for (const m of this.paintMats) {
      setPaintState(m, this.health, this.headlightsOn ? 3 : 0.1, this.braking ? 1.6 : this.headlightsOn ? 0.6 : 0.25);
      if (m === b || !bo) continue;
      const o = m.userData.orig as THREE.Color | undefined;
      if (o) m.color.copy(o).multiplyScalar(k);
      m.roughness = b.roughness; m.clearcoat = b.clearcoat; m.envMapIntensity = b.envMapIntensity;
    }
  }

  /** On / off switches only: the real beam is one permanent light owned by NightLights (render/DynLight.ts), which swaps these out. */
  private makeSpots() {
    for (let i = 0; i < 2; i++) this.spots.push({ visible: false, dispose() {} });
  }

  dispose(scene: THREE.Scene) {
    this.disposed = true;
    scene.remove(this.mesh);
    // perf fix: traffic despawns / respawns cars all the time and every car builds its own geometry: free the GPU buffers
    // (a geometry still shared with another car is simply re-uploaded by three the next time that car draws)
    try { this.mesh.traverse((o) => { if (!(o as THREE.Sprite).isSprite && !(o as THREE.Mesh).geometry?.userData?.shared) (o as THREE.Mesh).geometry?.dispose?.(); }); } catch { /* never block removal */ } // sprites share three's one quad
    for (const sp of this.spots) sp.dispose();
    this.bodyMat.dispose(); this.headMat.dispose(); this.brakeMat.dispose();
    for (const m of this.paintMats) m.dispose();
    this.fx?.dispose();
    for (const m of this.lightbar) m.dispose();
    this.world.removeVehicleController(this.ctrl);
    this.world.removeRigidBody(this.body);
  }
}
