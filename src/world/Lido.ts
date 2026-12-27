/**
 * S108 — The Tidewater Lido. A 36 x 24 m pool deck north of the city at (33, -526):
 * a 6-lane 25 m pool with animated water, lane ropes and depth stripes, a
 * diving board, lifeguard tower, 4 changing cabins, a snack hut and sun
 * loungers. 16 instanced swimmers do lane loops, 8 sunbathers lounge.
 * DO: press E at a cabin for a 10 dollar lane rental (W swims, A/D changes
 * lane, 4 lengths in 5 min pays 100-250 dollars); press E at the tower for a
 * 5-minute rescue shift (hold E beside a distressed swimmer); press E at the
 * snack hut for an 8 dollar ice cream. Open 08:00-20:00, floodlit at dusk.
 * One merged kit + water shader + one InstancedMesh of people + marker.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { crowd, type Crowd } from '../render/PeopleKit';
import { mats } from '../render/Mats';
import { BeltGround } from './BeltGround';

const CX = 33, CZ = -526; // flat, free ground (the block at 41, -205 is full of buildings)
const PX0 = CX - 12.5, PX1 = CX + 12.5, PZ0 = CZ - 6, PZ1 = CZ + 6;
const BASE = 0, WATER_Y = BASE + 0.32;
const LANE_Z = (i: number) => CZ - 5 + i * 2;
const CABINS = [CX - 12, CX - 4, CX + 4, CX + 12];
const HUT = { x: CX + 14, z: CZ + 10 };
const TOWER = { x: CX + 15.5, z: CZ };
const SUITS = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xf2b705, 0x9b30ff, 0xff7a1a, 0x26c6d9, 0xf2e8d5];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function cuboid(g: Game, x: number, y: number, z: number, hx: number, hz: number, h: number) {
  const body = g.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, y, z));
  g.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, h / 2, hz), body);
}

export class Lido implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  static anchor = { x: 31.5, z: -524, r: 67 };
  static spot = [35, 2, -503.5, 32, 2, -524];
  private belt: BeltGround | null = null;
  private idea: THREE.Mesh | null = null;
  private group = new THREE.Group();
  private water!: THREE.Mesh;
  private waterU: { uTime: { value: number }; uNight: { value: number } };
  private people!: THREE.InstancedMesh;
  private marker!: THREE.Group;
  private flood!: THREE.PointLight;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false;
  private swimming = false; private sx = PX0 + 1; private sz = LANE_Z(0);
  private laneIdx = 0; private dir = 1; private lengths = 0; private swimT = 0;
  private shift = false; private shiftT = 0; private rescues = 0;
  private markerOn = false; private mx = 0; private mz = 0; private nextMarker = 2; private holdT = 0;
  private snackCd = 0;
  private swD = new Float32Array(16); private swLane = new Int8Array(16);
  private swDir = new Int8Array(16); private swSpd = new Float32Array(16); private swPh = new Float32Array(16);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).lido = this;
    this.waterU = { uTime: { value: 0 }, uNight: { value: 0 } };
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(8,20,28,.72);border:2px solid #2fd8ff;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    for (let i = 0; i < 16; i++) {
      this.swLane[i] = i % 6; this.swDir[i] = i % 2 ? 1 : -1;
      this.swSpd[i] = 0.8 + (i % 5) * 0.22; this.swPh[i] = i * 1.31; this.swD[i] = (i * 7.3) % 25;
    }
    this.buildKit();
    this.buildWater();
    this.buildPeople();
    this.buildMarker();
    this.flood = new THREE.PointLight(0xcfeeff, 0, 70, 1.6);
    this.flood.position.set(CX, 6.5, CZ);
    this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.buildTowels();
    this.belt = new BeltGround(game.gfx.scene, { name: 'LIDO', x0: 10, x1: 53, z0: -539, z1: -509, hole: [15, 51, -538, -514], gate: ['s', 31.5], path: [[31.5, -505.6]], floor: 'paving', edge: 'hedge', trees: [[6, -537], [57, -537], [6, -511], [6, -524]], tree: 'wide', people: [[30, -511, 3], [33, -511, -1.6], [24, -510, 2.6], [39, -510, -1.6]] });
  }

  /** Five towels in cream and coral over the hedge beside the entrance (z -509, west of the gate). One merged mesh. */
  private buildTowels() {
    let gy = BASE;
    try { const y = this.game.city.heightAt(31.5, -509); if (Number.isFinite(y)) gy = y; } catch { /* flat fallback */ }
    const y0 = gy, HT = 0.86; // just over the hedge
    const p: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const x = 24.8 + i * 0.85, hex = i % 2 ? 0xff7a6a : 0xefe4cc, hem = i % 2 ? 0xe86a58 : 0xdccfae; // the gate is open from x 29 to 34
      p.push(part(new THREE.BoxGeometry(0.7, 0.04, 0.8), x, y0 + HT, -509, 0, 0, 0, hex));
      for (const s of [-1, 1]) { p.push(part(new THREE.BoxGeometry(0.7, 0.5, 0.03), x, y0 + HT - 0.24, -509 + s * 0.4, 0, 0, 0, hex)); p.push(part(new THREE.BoxGeometry(0.71, 0.08, 0.04), x, y0 + HT - 0.42, -509 + s * 0.4, 0, 0, 0, hem)); }
    }
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose());
    if (!geo) return;
    this.idea = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95, side: THREE.DoubleSide }));
    this.idea.name = 'lido-towels'; this.idea.castShadow = false;
    this.game.gfx.scene.add(this.idea);
  }

  dispose() {
    this.folk?.dispose(); this.folk = null;
    this.belt?.dispose(); this.belt = null;
    this.idea?.removeFromParent(); this.idea?.geometry.dispose(); this.idea = null;
    if (this.swimming) { this.swimming = false; this.game.player.frozen = false; }
    this.shift = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.water) (this.water.material as THREE.Material).dispose();
    this.flood?.dispose();
    this.hint.remove(); this.hud.remove();
    delete (this.game as any).lido;
  }

  busy() { return this.swimming || !!this.shift; }
  debug() {
    return { active: this.swimming || this.shift, visible: this.group.visible, swimmers: 16,
      swimming: this.swimming, lengths: this.lengths, shift: this.shift, rescues: this.rescues,
      marker: this.markerOn, open: this.isOpen() };
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.BoxGeometry(36, 0.4, 24), CX, BASE - 0.2, CZ, 0, 0, 0, 0x9aa0a6));
    p.push(part(new THREE.BoxGeometry(36, 0.06, 24), CX, BASE + 0.02, CZ, 0, 0, 0, 0xbfc5ca));
    // pool basin: floor, inner walls, coping
    p.push(part(new THREE.BoxGeometry(25.4, 0.3, 12.4), (PX0 + PX1) / 2, BASE - 1.1, (PZ0 + PZ1) / 2, 0, 0, 0, 0x2f8fb8));
    p.push(part(new THREE.BoxGeometry(0.3, 1.3, 12.4), PX0 - 0.15, BASE - 0.55, (PZ0 + PZ1) / 2, 0, 0, 0, 0x7fc4de));
    p.push(part(new THREE.BoxGeometry(0.3, 1.3, 12.4), PX1 + 0.15, BASE - 0.55, (PZ0 + PZ1) / 2, 0, 0, 0, 0x7fc4de));
    p.push(part(new THREE.BoxGeometry(25.4, 1.3, 0.3), (PX0 + PX1) / 2, BASE - 0.55, PZ0 - 0.15, 0, 0, 0, 0x7fc4de));
    p.push(part(new THREE.BoxGeometry(25.4, 1.3, 0.3), (PX0 + PX1) / 2, BASE - 0.55, PZ1 + 0.15, 0, 0, 0, 0x7fc4de));
    p.push(part(new THREE.BoxGeometry(25.8, 0.4, 0.7), (PX0 + PX1) / 2, BASE + 0.2, PZ0 - 0.45, 0, 0, 0, 0xe8ecee));
    p.push(part(new THREE.BoxGeometry(25.8, 0.4, 0.7), (PX0 + PX1) / 2, BASE + 0.2, PZ1 + 0.45, 0, 0, 0, 0xe8ecee));
    p.push(part(new THREE.BoxGeometry(0.7, 0.4, 12.8), PX0 - 0.45, BASE + 0.2, (PZ0 + PZ1) / 2, 0, 0, 0, 0xe8ecee));
    p.push(part(new THREE.BoxGeometry(0.7, 0.4, 12.8), PX1 + 0.45, BASE + 0.2, (PZ0 + PZ1) / 2, 0, 0, 0, 0xe8ecee));
    // depth stripes on the basin floor
    for (let i = 0; i < 6; i++) {
      p.push(part(new THREE.BoxGeometry(0.5, 0.03, 1.6), PX1 - 1.2, BASE - 0.94, LANE_Z(i), 0, 0, 0, 0xffffff));
      p.push(part(new THREE.BoxGeometry(0.5, 0.03, 1.6), PX0 + 1.2, BASE - 0.94, LANE_Z(i), 0, 0, 0, 0xffe066));
    }
    // lane ropes: floats between lanes
    for (let l = 1; l < 6; l++) {
      const z = CZ - 5 + (l - 0.5) * 2;
      for (let x = PX0 + 1; x < PX1; x += 1.6)
        p.push(part(new THREE.SphereGeometry(0.14, 8, 6), x, WATER_Y + 0.06, z, 0, 0, 0, l % 2 ? 0xff4444 : 0xffffff));
    }
    // diving board, west end
    p.push(part(new THREE.BoxGeometry(1.6, 0.5, 1.6), PX0 - 1.4, BASE + 0.25, CZ, 0, 0, 0, 0x8a8f96));
    p.push(part(new THREE.BoxGeometry(1.5, 0.12, 0.8), PX0 - 1.4, BASE + 0.55, CZ, 0, 0, -0.12, 0xf2f2f2));
    p.push(part(new THREE.BoxGeometry(0.12, 1.1, 0.12), PX0 - 2.0, BASE + 0.55, CZ - 0.35, 0, 0, 0, 0x555c64));
    p.push(part(new THREE.BoxGeometry(0.12, 1.1, 0.12), PX0 - 2.0, BASE + 0.55, CZ + 0.35, 0, 0, 0, 0x555c64));
    // lifeguard tower
    for (const [dx, dz] of [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]])
      p.push(part(new THREE.BoxGeometry(0.22, 4.6, 0.22), TOWER.x + dx, BASE + 2.3, TOWER.z + dz, 0, 0, 0, 0x3d6e8f));
    p.push(part(new THREE.BoxGeometry(2.2, 1.5, 2.2), TOWER.x, BASE + 5.3, TOWER.z, 0, 0, 0, 0xffd23f));
    p.push(part(new THREE.BoxGeometry(2.5, 0.15, 2.5), TOWER.x, BASE + 6.15, TOWER.z, 0, 0, 0, 0xd63a2e));
    p.push(part(new THREE.ConeGeometry(0.22, 0.6, 8), TOWER.x, BASE + 6.6, TOWER.z, 0, 0, 0, 0xff4444));
    // changing cabins (south edge)
    for (const x of CABINS) {
      p.push(part(new THREE.BoxGeometry(3, 2.4, 0.18), x, BASE + 1.2, CZ + 10.8, 0, 0, 0, 0x4a9fd8));
      p.push(part(new THREE.BoxGeometry(0.18, 2.4, 1.6), x - 1.4, BASE + 1.2, CZ + 10.1, 0, 0, 0, 0x2f7ab0));
      p.push(part(new THREE.BoxGeometry(0.18, 2.4, 1.6), x + 1.4, BASE + 1.2, CZ + 10.1, 0, 0, 0, 0x2f7ab0));
      p.push(part(new THREE.BoxGeometry(3.3, 0.16, 2.1), x, BASE + 2.48, CZ + 10.3, 0, 0, 0, 0xffd23f));
      p.push(part(new THREE.BoxGeometry(1.1, 1.9, 0.1), x, BASE + 0.95, CZ + 11.1, 0, 0, 0, 0x8a5a2b));
    }
    // snack hut (north-east corner)
    p.push(part(new THREE.BoxGeometry(4.4, 2.6, 3.4), HUT.x, BASE + 1.3, HUT.z, 0, 0, 0, 0xf2f0e6));
    p.push(part(new THREE.BoxGeometry(4.9, 0.18, 3.9), HUT.x, BASE + 2.7, HUT.z, 0, 0, 0, 0xd63a2e));
    p.push(part(new THREE.BoxGeometry(4.4, 1.2, 0.15), HUT.x, BASE + 1.7, HUT.z - 1.75, 0, 0, 0, 0xffe9b0));
    p.push(part(new THREE.BoxGeometry(0.15, 1.1, 0.15), HUT.x - 1.9, BASE + 0.55, HUT.z - 2.3, 0, 0, 0, 0x6a4a2a));
    p.push(part(new THREE.BoxGeometry(1.7, 0.12, 1.1), HUT.x - 1.9, BASE + 1.15, HUT.z - 2.3, 0, 0, 0, 0xf2f2f2));
    // loungers + umbrellas (north deck)
    for (let i = 0; i < 8; i++) {
      const x = CX - 11 + i * 3.2;
      p.push(part(new THREE.BoxGeometry(0.8, 0.28, 2.1), x, BASE + 0.14, CZ - 8.6, 0, 0, 0, i % 2 ? 0xff7a1a : 0x26c6d9));
      p.push(part(new THREE.CylinderGeometry(0.05, 0.05, 2.2, 6), x + 1.2, BASE + 1.1, CZ - 8.6, 0, 0, 0, 0x888888));
      p.push(part(new THREE.ConeGeometry(1.15, 0.5, 10), x + 1.2, BASE + 2.25, CZ - 8.6, 0.12, 0, 0, i % 3 ? 0xffffff : 0xffd23f));
    }
    // fence with gate gap on the north edge, plus floodlight poles
    for (let x = CX - 18; x <= CX + 18; x += 2) {
      if (x > CX - 3 && x < CX + 3) continue;
      p.push(part(new THREE.BoxGeometry(0.09, 1.1, 0.09), x, BASE + 0.55, CZ - 11.8, 0, 0, 0, 0x3a4048));
    }
    p.push(part(new THREE.BoxGeometry(36, 0.1, 0.1), CX, BASE + 1.05, CZ - 11.8, 0, 0, 0, 0x3a4048));
    p.push(part(new THREE.BoxGeometry(36, 0.1, 0.1), CX, BASE + 0.6, CZ - 11.8, 0, 0, 0, 0x3a4048));
    for (const [px, pz] of [[CX - 16, CZ + 9.5], [CX + 16, CZ + 9.5], [CX - 16, CZ - 9.5], [CX + 16, CZ - 9.5]]) {
      p.push(part(new THREE.CylinderGeometry(0.09, 0.11, 5.5, 7), px, BASE + 2.75, pz, 0, 0, 0, 0x3a3f4a));
      p.push(part(new THREE.BoxGeometry(1.3, 0.3, 0.5), px, BASE + 5.55, pz, 0, Math.atan2(CX - px, CZ - pz), 0, 0xffe9b0));
    }
    const kit = new THREE.Mesh(mergeGeometries(p, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    kit.name = 'lido-kit'; this.group.add(kit);
    // sign over the gate
    const c = document.createElement('canvas'); c.width = 512; c.height = 96;
    const x2 = c.getContext('2d')!; x2.fillStyle = '#0e4d68'; x2.fillRect(0, 0, 512, 96);
    x2.fillStyle = '#7fe8ff'; x2.font = 'bold 52px Rajdhani, sans-serif'; x2.textAlign = 'center'; x2.textBaseline = 'middle';
    x2.fillText('TIDEWATER LIDO', 256, 50);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 1.05), mats.basic({ map: tex, side: THREE.DoubleSide }));
    sign.position.set(CX, BASE + 1.7, CZ - 11.8); this.group.add(sign);
    // colliders for the solid bits
    for (const x of CABINS) cuboid(this.game, x, BASE + 1.2, CZ + 10.3, 1.6, 1.1, 2.4);
    cuboid(this.game, HUT.x, BASE + 1.3, HUT.z, 2.3, 1.8, 2.6);
    cuboid(this.game, TOWER.x, BASE + 2.3, TOWER.z, 0.9, 0.9, 4.6);
  }

  private buildWater() {
    const geo = new THREE.PlaneGeometry(PX1 - PX0, PZ1 - PZ0, 32, 16);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, uniforms: this.waterU,
      vertexShader: `uniform float uTime; varying vec2 vUv; varying float vWave;
        void main(){ vUv = uv; vec3 p = position;
          p.y += sin(p.x * 1.7 + uTime * 2.1) * 0.05 + sin(p.z * 2.3 + uTime * 1.6) * 0.04;
          vWave = p.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0); }`,
      fragmentShader: `uniform float uTime; uniform float uNight; varying vec2 vUv; varying float vWave;
        void main(){
          float caustic = sin(vUv.x * 40.0 + uTime * 1.8) * sin(vUv.y * 34.0 - uTime * 1.4);
          vec3 shallow = vec3(0.25, 0.78, 0.92); vec3 deep = vec3(0.04, 0.42, 0.66);
          vec3 col = mix(shallow, deep, vUv.y * 0.5 + 0.25 + vWave * 1.4);
          col += vec3(0.9, 1.0, 1.0) * smoothstep(0.75, 1.0, caustic) * 0.35;
          col *= 1.0 - uNight * 0.55;
          gl_FragColor = vec4(col, 0.88); }`,
    });
    this.water = new THREE.Mesh(geo, mat);
    this.water.position.set((PX0 + PX1) / 2, WATER_Y, (PZ0 + PZ1) / 2);
    this.water.name = 'lido-water';
    this.group.add(this.water);
  }

  private personGeometry(): THREE.BufferGeometry {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.CapsuleGeometry(0.24, 0.55, 4, 8), 0, 0.95, 0, 0, 0, 0, 0xffffff));
    p.push(part(new THREE.SphereGeometry(0.16, 10, 8), 0, 1.58, 0, 0, 0, 0, 0xc98f6b));
    p.push(part(new THREE.BoxGeometry(0.09, 0.5, 0.09), -0.34, 1.0, 0, 0.3, 0, 0, 0xffffff));
    p.push(part(new THREE.BoxGeometry(0.09, 0.5, 0.09), 0.34, 1.0, 0, -0.3, 0, 0, 0xffffff));
    p.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.35, 0, 0, 0, 0, 0x2b3a55));
    p.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.35, 0, 0, 0, 0, 0x2b3a55));
    return mergeGeometries(p, false)!;
  }

  private buildPeople() {
    this.people = new THREE.InstancedMesh(this.personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 24);
    this.people.name = 'lido-people'; this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 24; i++) { this.tmp.setHex(SUITS[i % SUITS.length]); this.people.setColorAt(i, this.tmp); }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
    // 16 swim their lanes, 8 lie in the sun
    this.folk = crowd('beach', 24, { owner: this.group, still: () => true, act: (i) => (i < 16 ? 'swim' : 'lie'), look: () => ({ dress: false, skirt: undefined, legs: 'shorts', sleeves: 'none', jacket: null, hat: null, shades: false, shoes: null }) });
  }

  private buildMarker() {
    this.marker = new THREE.Group();
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.1, 0.09, 8, 20), mats.basic({ color: 0xff4444 }));
    ring.rotation.x = Math.PI / 2; this.marker.add(ring);
    const flag = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.8, 8), mats.basic({ color: 0xff4444 }));
    flag.position.y = 1.2; this.marker.add(flag);
    this.marker.visible = false;
    this.group.add(this.marker);
  }

  private setHint(t: string) {
    if (t === this.lastHint) return; this.lastHint = t;
    this.hint.textContent = t; this.hint.style.opacity = t ? '1' : '0';
  }
  private setHud(t: string) {
    if (t === this.lastHud) return; this.lastHud = t;
    this.hud.textContent = t; this.hud.style.opacity = t ? '1' : '0';
  }

  private near(x: number, z: number, r: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z) < r; }

  private startSwim() {
    const g = this.game, p = g.player;
    if (!this.isOpen() || p.cash < 10 || p.vehicle) return;
    g.bus.emit('cash', { amount: -10, reason: 'Lido lane rental' });
    this.swimming = true; this.sx = PX0 + 1; this.sz = LANE_Z(0); this.laneIdx = 0; this.dir = 1;
    this.lengths = 0; this.swimT = 0;
    p.frozen = true; p.teleport(new THREE.Vector3(this.sx, WATER_Y + 0.35, this.sz)); p.facing = Math.PI / 2;
    g.bus.emit('toast', { big: 'IN THE WATER', small: 'W swim · A/D change lane · 4 lengths in 5 min · E to exit' });
  }
  private endSwim(pay: number, reason: string) {
    const g = this.game, p = g.player;
    this.swimming = false; this.hud.style.opacity = '0';
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(this.sx, BASE + 0.3, this.sz)); p.facing = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Lido swim' });
    g.bus.emit('toast', { big: 'OUT OF THE WATER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }
  private startShift() {
    const g = this.game;
    if (!this.isOpen() || this.swimming || this.shift || g.player.vehicle) return;
    this.shift = true; this.shiftT = 300; this.rescues = 0; this.nextMarker = 2; this.holdT = 0;
    g.bus.emit('toast', { big: 'LIFEGUARD SHIFT', small: 'Watch for the red distress ring — hold E beside it to rescue' });
  }
  private endShift(reason: string) {
    this.shift = false; this.markerOn = false; this.marker.visible = false; this.hud.style.opacity = '0';
    this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${reason} · ${this.rescues} rescue${this.rescues === 1 ? '' : 's'}` });
  }

  private updatePeople(dt: number, t: number, open: boolean) {
    const g = this.game;
    for (let i = 0; i < 16; i++) {
      this.swD[i] += this.swSpd[i] * this.swDir[i] * dt;
      if (this.swD[i] > 24) { this.swD[i] = 24; this.swDir[i] = -1; }
      if (this.swD[i] < 1) { this.swD[i] = 1; this.swDir[i] = 1; }
      const x = PX0 + this.swD[i], z = LANE_Z(this.swLane[i]);
      const bob = Math.sin(t * 4 + this.swPh[i]) * 0.07;
      const yaw = this.swDir[i] > 0 ? Math.PI / 2 : -Math.PI / 2;
      const s = open ? 1 : 0;
      this.euler.set(0.35 + Math.sin(t * 3 + this.swPh[i]) * 0.12, yaw, 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(x, WATER_Y + bob - 0.35, z); this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
      this.folk?.setAt(i, x, WATER_Y + bob * 0.4, z, yaw); this.folk?.setVisible(i, open);
    }
    for (let i = 0; i < 8; i++) {
      const x = CX - 11 + i * 3.2;
      const s = open ? 1 : 0;
      this.euler.set(-Math.PI / 2 + Math.sin(t * 0.6 + i) * 0.04, 0, 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(x, BASE + 0.45, CZ - 8.6); this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(16 + i, this.mat);
      this.folk?.setAt(16 + i, x, BASE + 0.28, CZ - 8.6, 0); this.folk?.setVisible(16 + i, open);
    }
    this.people.instanceMatrix.needsUpdate = true; this.people.visible = !this.folk?.ready;
    void g;
  }

  private updateSwim(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endSwim(0, 'Session over'); return; }
    this.swimT += dt;
    if (this.swimT >= 600) { this.endSwim(0, 'Rental time is up'); return; }
    if (inp.pressed('KeyE')) { this.endSwim(0, 'You climbed out'); return; }
    const want = inp.down('KeyW') ? 2.4 : inp.down('KeyS') ? -0.9 : 0;
    this.sx += want * dt;
    if (inp.pressed('KeyA')) this.laneIdx = Math.max(0, this.laneIdx - 1);
    if (inp.pressed('KeyD')) this.laneIdx = Math.min(5, this.laneIdx + 1);
    this.sz += (LANE_Z(this.laneIdx) - this.sz) * Math.min(1, 3 * dt);
    if (this.dir > 0 && this.sx >= PX1 - 0.8) {
      this.sx = PX1 - 0.8; this.dir = -1; this.lengths++;
      g.bus.emit('toast', { big: `LENGTH ${this.lengths}/4`, small: this.lengths >= 4 ? 'Finished!' : 'Turn around and swim back' });
      if (this.lengths >= 4) {
        const left = Math.max(0, 300 - this.swimT);
        const pay = left > 0 ? 100 + Math.round((left / 300) * 150) : 100;
        this.endSwim(Math.min(250, Math.max(100, pay)), 'Four lengths done'); return;
      }
    } else if (this.dir < 0 && this.sx <= PX0 + 0.8) {
      this.sx = PX0 + 0.8; this.dir = 1; this.lengths++;
      g.bus.emit('toast', { big: `LENGTH ${this.lengths}/4`, small: 'Turn around and swim back' });
      if (this.lengths >= 4) { this.endSwim(100, 'Four lengths done'); return; }
    }
    p.teleport(new THREE.Vector3(this.sx, WATER_Y + 0.35 + Math.sin(g.time * 4) * 0.05, this.sz));
    p.facing = this.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(600 - this.swimT));
      this.setHud(`LENGTHS ${this.lengths}/4  ·  LANE ${this.laneIdx + 1}/6  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left\nW swim · A/D lane · E exit`);
      this.hud.style.opacity = '1';
    }
  }

  private updateShift(dt: number) {
    const g = this.game, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endShift('Session over'); return; }
    this.shiftT -= dt;
    if (this.shiftT <= 0) { this.endShift('Shift finished'); return; }
    if (!this.markerOn) {
      this.nextMarker -= dt;
      if (this.nextMarker <= 0) {
        this.markerOn = true; this.holdT = 0;
        this.mx = PX0 + 3 + Math.random() * 19; this.mz = LANE_Z(Math.floor(Math.random() * 6));
        g.bus.emit('toast', { big: 'SWIMMER IN TROUBLE!', small: 'Reach the red ring in the pool and hold E' });
      }
    } else {
      const d = Math.hypot(p.position.x - this.mx, p.position.z - this.mz);
      this.marker.position.set(this.mx, WATER_Y + 0.1 + Math.sin(g.time * 4) * 0.06, this.mz);
      this.marker.scale.setScalar(1 + Math.sin(g.time * 6) * 0.12);
      this.marker.visible = true;
      g.frameBlips.push({ x: this.mx, z: this.mz, color: '#ff4444', size: 1.6 });
      if (d < 3.2 && g.input.down('KeyE')) {
        this.holdT += dt;
        if (this.holdT >= 2) {
          const pay = 100 + Math.floor(Math.random() * 151);
          this.rescues++; this.markerOn = false; this.marker.visible = false; this.holdT = 0;
          this.nextMarker = 40 + Math.random() * 30;
          g.bus.emit('cash', { amount: pay, reason: 'Lifeguard rescue' });
          g.bus.emit('toast', { big: 'RESCUED!', small: `Swimmer saved. +${pay} dollars` });
        }
      } else this.holdT = Math.max(0, this.holdT - dt * 2);
    }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(this.shiftT));
      this.setHud(`RESCUES ${this.rescues}  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${this.markerOn && this.holdT > 0 ? `\nRESCUING ${Math.round(this.holdT / 2 * 100)}%` : ''}`);
      this.hud.style.opacity = '1';
    }
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (dt <= 0) return;
    const g = this.game, p = g.player;
    const near = Math.hypot(p.position.x - CX, p.position.z - CZ) <= 600;
    if (this.wasVisible !== near) {
      this.wasVisible = near; this.group.visible = near;
      if (!near) { this.setHint(''); if (this.swimming) this.endSwim(0, 'You left the lido'); if (this.shift) this.endShift('You left the lido'); }
    }
    if (!near) return;
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'TIDEWATER LIDO', small: 'Rent a lane, work a lifeguard shift, grab an ice cream' }); }
    const open = this.isOpen();
    this.waterU.uTime.value += dt;
    this.waterU.uNight.value = g.gfx.night;
    this.flood.intensity = g.gfx.night * 90;
    g.frameBlips.push({ x: CABINS[1], z: CZ + 11.5, color: '#ffd23f', size: 1.4 });
    if (this.swimming) { this.updateSwim(dt); return; }
    if (this.shift) { this.updateShift(dt); return; }
    this.updatePeople(dt, g.time, open);
    this.snackCd = Math.max(0, this.snackCd - dt);
    if (p.vehicle || g.dead) { this.setHint(''); return; }
    let hint = '';
    if (this.near(CABINS[0], CZ + 11, 4.5) || this.near(CABINS[1], CZ + 11, 4.5) || this.near(CABINS[2], CZ + 11, 4.5) || this.near(CABINS[3], CZ + 11, 4.5))
      hint = open ? 'E — Rent a lane (10 dollars, 10 min)' : 'LIDO CLOSED — 08:00 to 20:00';
    else if (this.near(TOWER.x, TOWER.z, 3.6)) hint = open ? 'E — Lifeguard shift (5 min)' : 'LIDO CLOSED — 08:00 to 20:00';
    else if (this.near(HUT.x, HUT.z, 4)) hint = this.snackCd > 0 ? 'ICE CREAM — cooling down' : 'E — Ice cream (8 dollars, +20 HP)';
    this.setHint(hint);
    if (!g.input.pressed('KeyE') || hint === '') return;
    if (hint.startsWith('E — Rent')) this.startSwim();
    else if (hint.startsWith('E — Lifeguard')) this.startShift();
    else if (hint.startsWith('E — Ice cream')) {
      if (p.cash >= 8 && this.snackCd <= 0) {
        g.bus.emit('cash', { amount: -8, reason: 'Lido ice cream' });
        p.health = Math.min(100, p.health + 20); this.snackCd = 30;
        g.bus.emit('toast', { big: 'ICE CREAM!', small: 'Cold, sweet, +20 HP' });
      }
    }
  }
}
