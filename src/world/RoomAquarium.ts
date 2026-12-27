/**
 * S28 — Blue Grotto Aquarium: a 24 x 12 m walk-in aquarium at block centre (205, 369) on Sunset Shore,
 * south door on the wall at (205, 375) (approach point 205, 377) facing +z. Built on the Room / INTERIORS
 * pattern (id 'aquarium'), so InteriorLife opens the door and portal-culls the room. Inside: a 10 m curved
 * main tank with an animated water surface, 2 side tanks, a touch pool, reef rockwork, 3 divers on slow
 * loops, a kiosk clerk and 24 instanced fish in two schooling schools, plus a turtle and a ray. Real play:
 * press E at the touch pool to feed (5 dollars — 10 fish surge to the front for 8 s) and E at the kiosk for
 * a scuba rental (25 dollars, 10 min, 5 min air meter while swimming) that lets you reach a glowing treasure
 * chest on the seabed (250 dollars). Open 08:00-22:00. Fish are one InstancedMesh, tanks one merged room
 * mesh, updates run only while the room is drawn. debug() for the on-air test.
 * Perf: the tank kit (main tank, side tanks, touch pool, reef rockwork, kiosk) is ONE merged mesh on one
 * shared vertex-colour material; turtle, ray and divers are one merged mesh each on the same material.
 * Materials in this file: vertex-colour opaque, transparent glass/glow, water shader, sign map. The school
 * loop returns at once when the camera is over 200 m, and visibility / matrix / DOM writes only happen
 * when their value actually changes.
 */
import { mats } from '../render/Mats';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex, mergeGeos, tint, xf } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 205, CZ = 369;
const W = 24, D = 12, FY = 0.18, H = 4.2;
const TANK_Z = CZ - 4.2; // main-tank ellipse centre
const TOUCH = { x: CX - 8, z: CZ + 4 };
const KIOSK = { x: CX + 8, z: CZ + 4.5 };
const CHEST = { x: 268, z: 680 };

function fishGeometry(): THREE.BufferGeometry {
  const body = new THREE.SphereGeometry(0.5, 10, 8);
  body.applyMatrix4(new THREE.Matrix4().makeScale(0.24, 0.36, 1.05));
  const tail = new THREE.BoxGeometry(0.03, 0.26, 0.18);
  tail.translate(0, 0, -0.58);
  const fin = new THREE.BoxGeometry(0.02, 0.16, 0.2);
  fin.translate(0, 0.22, 0.05);
  const g = mergeGeometries([body, tail, fin])!;
  // white vertex colours: the shared vertex-colour material multiplies them, instance colour does the rest
  const n = g.attributes.position.count;
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
  g.computeBoundingSphere();
  return g;
}

export class RoomAquarium implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private airHud: HTMLDivElement;
  private fish!: THREE.InstancedMesh;
  private fishPos = new Float32Array(24 * 3);
  private fishPrev = new Float32Array(24 * 3);
  private fishWritten = new Float32Array(24 * 3);
  private dummy = new THREE.Object3D();
  private turtle!: THREE.Mesh;
  private ray!: THREE.Mesh;
  private divers: THREE.Mesh[] = [];
  private waterMat!: THREE.ShaderMaterial;
  private chest = new THREE.Group();
  private clerk: CharacterModel | null = null;
  private feedingUntil = 0;
  private rentalUntil = 0;
  private air = 300;
  private chestTaken = false;
  private loaded = 0;
  private visible = false;
  private vcMat: THREE.MeshStandardMaterial;
  private transMat: THREE.MeshStandardMaterial;
  private blip = { x: CX, z: CZ, color: '#36d8ff' };
  private lastWaterT = -1;
  private lastChestScale = -1;
  private lastHintText: string | null = null;
  private lastHintOp = '';
  private lastAirText: string | null = null;
  private lastAirOp = '';

  constructor(private game: Game) {
    (game as any).aquarium = this;
    this.vcMat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.15 });
    this.transMat = mats.std({ vertexColors: true, transparent: true, opacity: 0.22, roughness: 0.05, metalness: 0.5, side: THREE.DoubleSide, depthWrite: false });
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#cfeeff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.airHud = document.createElement('div');
    this.airHud.style.cssText = 'position:fixed;left:50%;bottom:128px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:16px;font-weight:700;letter-spacing:2px;color:#cfeeff;text-shadow:0 0 8px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.airHud);
    // No GLB for fish / turtle / ray: the procedural meshes built below are the only ones, so no 404.
    this.build();
    this.buildChest();
  }

  debug() {
    const h = this.game.gfx.timeOfDay;
    return {
      active: h >= 8 && h < 22, visible: this.visible, fish: 24, feeding: this.game.time < this.feedingUntil,
      divers: this.divers.length, scuba: this.game.time < this.rentalUntil,
      air: Math.max(0, Math.round(this.air)), chestTaken: this.chestTaken, loaded: this.loaded,
      x: CX, z: CZ, tod: +h.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  /** Append one tinted, transformed part to a merge list. */
  private part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number,
    yaw = 0, pitch = 0, roll = 0, sx = 1, sy = 1, sz = 1) {
    parts.push(tint(xf(geo, x, y, z, yaw, sx, sy, sz, pitch, roll), hex));
  }

  private merged(parts: THREE.BufferGeometry[], name: string): THREE.Mesh {
    const m = new THREE.Mesh(mergeGeos(parts, true), this.vcMat);
    m.name = name; m.castShadow = false; m.receiveShadow = true;
    m.matrixAutoUpdate = false; m.updateMatrix();
    return m;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'aquarium-root'; this.game.gfx.scene.add(root);
    const r = new Room('Aquarium', this.game.world, root, 0xbfe8ff);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // pale tile floor
    for (let i = 0; i < 40; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? 0xdfe9ec : 0xc9d8dc, 0, 0, 4);
    // north wall with glass windows, side walls, south wall with door gap at u=0
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.5), FY, this.Z(-HD), 9.0, 1.0, 0.15, 0x2e6a7a);
      k.box(this.X(s * 6.5), FY + 2.6, this.Z(-HD), 9.0, H - 2.6, 0.15, 0x2e6a7a);
      k.box(this.X(s * 6.5), FY + 1.0, this.Z(-HD - 0.05), 9.0, 0.05, 0.05, 0x7fe8ff, 0, 1.4);
      r.window(this.X(s * 6.5), FY + 1.8, this.Z(-HD), 0, -1, 4.4);
      pane(r.ext, this.X(s * 6.5), FY + 1.0, this.Z(-HD), 9.0, 1.6, 0.03, 'aquarium-glass');
      r.impostor(glowPanel(this.X(s * 6.5), FY + 1.0, this.Z(-HD - 0.25), 9.0, 1.6, 0.02, 0x2a9ac4, 'aquarium-impostor'));
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x1e4a58);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      r.solid(this.X(s * 6.5), FY, this.Z(-HD), 4.5, H / 2, 0.08);
    }
    k.box(CX, FY, this.Z(-HD), 4.0, H, 0.15, 0x2e6a7a);
    r.solid(CX, FY, this.Z(-HD), 2.0, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 7.25), FY, this.Z(HD), 9.5, H, 0.15, 0x1e4a58);
      r.solid(this.X(s * 7.25), FY, this.Z(HD), 4.75, H / 2, 0.08);
    }
    k.box(CX, FY + 2.6, this.Z(HD), 5.0, H - 2.6, 0.15, 0x1e4a58);
    r.solid(CX, FY + 2.6, this.Z(HD), 2.5, (H - 2.6) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xeef6f8, true);
    for (const u of [-9, -4.5, 0, 4.5, 9]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-9, 0], [9, 0], [-2, 2.5], [2, 2.5]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, 0x14404e, 3.2);
    // animated water surface material (created before the tank kit so side-tank planes share it)
    this.waterMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `uniform float uTime; varying vec2 vUv;
        void main(){ float w = sin(vUv.x*28.0 + uTime*1.6) * 0.5 + sin(vUv.y*22.0 - uTime*1.1) * 0.5;
          vec3 c = mix(vec3(0.05,0.45,0.62), vec3(0.25,0.85,0.95), 0.5 + 0.5*w);
          gl_FragColor = vec4(c, 0.55 + 0.15*w); }`,
    });
    // ---- tank kit: main tank, side tanks, touch pool, reef rockwork, kiosk — ONE merged mesh ----
    this.buildTankKit(r);
    // curved glass front over the main tank
    const arc = tint(new THREE.CylinderGeometry(2.9, 2.9, 2.05, 28, 1, true, -0.62, 1.24), 0xffffff);
    const glass = new THREE.Mesh(arc, this.transMat);
    glass.position.set(CX, FY + 1.28, CZ - 5.2); glass.name = 'aquarium-main-glass'; glass.renderOrder = 2;
    r.group.add(glass);
    r.solid(CX, FY, CZ - 3.6, 5.2, 1.2, 1.9); // keep players out of the tank, in front of the glass
    const surf = new THREE.Mesh(new THREE.PlaneGeometry(9.6, 2.3), this.waterMat);
    surf.rotation.x = -Math.PI / 2; surf.position.set(CX, FY + 2.18, TANK_Z); surf.name = 'aquarium-water'; surf.renderOrder = 1;
    r.group.add(surf);
    // ---- fish: one InstancedMesh, two schools ----
    this.fish = new THREE.InstancedMesh(fishGeometry(), this.vcMat, 24);
    const col = new THREE.Color();
    for (let i = 0; i < 24; i++) {
      const school = i < 12 ? 0 : 1;
      col.setHSL(school ? 0.52 : 0.08, 0.85, 0.55);
      this.fish.setColorAt(i, col);
      this.fishPos.set([CX + (i % 12 - 5.5) * 0.7, FY + 1.3, TANK_Z + (i % 3 - 1) * 0.5], i * 3);
      this.fishPrev[i * 3] = this.fishPos[i * 3]; this.fishPrev[i * 3 + 1] = this.fishPos[i * 3 + 1]; this.fishPrev[i * 3 + 2] = this.fishPos[i * 3 + 2];
      this.fishWritten.set(this.fishPos.subarray(i * 3, i * 3 + 3), i * 3);
      this.dummy.position.set(this.fishPos[i * 3], this.fishPos[i * 3 + 1], this.fishPos[i * 3 + 2]);
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.fish.setMatrixAt(i, this.dummy.matrix);
    }
    this.fish.instanceMatrix.needsUpdate = true;
    this.fish.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.fish.frustumCulled = false; this.fish.name = 'aquarium-fish';
    r.group.add(this.fish);
    this.buildTurtleRayDivers(r);
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.0, 2.5, doorMaterial(), 0x7fe8ff);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: KIOSK.x, y: FY, z: KIOSK.z - 0.9, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    // exterior shell + sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x1e4a58);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, 0x7fe8ff); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, 0x7fe8ff); }
    roomShell(r, ex, 0xa8a49a, false, 4);
    ex.flush(r.ext, 'aquarium-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#08222e'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#36d8ff'; g.shadowBlur = 16; g.fillStyle = '#d8f6ff'; g.fillText('BLUE GROTTO', 320, 42);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.12), mats.basic({ map: signTex }));
    sign.position.set(CX, FY + H + 0.62, this.Z(HD) + 0.12); sign.name = 'aquarium-sign'; r.ext.add(sign);
    // kiosk clerk
    const clerk = new CharacterModel(MODELS.woman);
    clerk.applyLook(randomLook('casual', true, () => 0.3));
    clerk.object.position.set(KIOSK.x, FY, KIOSK.z - 0.9); clerk.object.rotation.y = Math.PI;
    r.group.add(clerk.object);
    clerk.whenReady.then(() => clerk.play('idle', 0)).catch(() => {});
    this.clerk = clerk;
  }

  /** All standing tank geometry in one vertex-colour mesh (basin, back wall, reef, side tanks, touch pool, kiosk). */
  private buildTankKit(r: Room) {
    const parts: THREE.BufferGeometry[] = [];
    // main tank basin + back wall
    this.part(parts, new THREE.BoxGeometry(10.4, 0.25, 3.6), 0x8a9aa2, CX, FY + 0.125, TANK_Z);
    this.part(parts, new THREE.BoxGeometry(10.4, 2.0, 0.12), 0x244a56, CX, FY + 1.25, TANK_Z - 1.75);
    for (let i = 0; i < 9; i++) { // reef rockwork + coral
      const u = -4.4 + i * 1.1, v = -1.3 + ((i * 37) % 5) * 0.55;
      this.part(parts, new THREE.OctahedronGeometry(1), [0x6b7f86, 0x7d929b, 0x5a6f78][i % 3], this.X(u), FY + 0.25, TANK_Z + v, 0, 0, 0, 0.45 + (i % 3) * 0.12, 0.4, 0.4);
      this.part(parts, new THREE.SphereGeometry(1, 8, 6), [0xff7a4d, 0xffd76a, 0xff5aa8, 0x7fe8ff][i % 4], this.X(u + 0.3), FY + 0.55, TANK_Z + v + 0.3, 0, 0, 0, 0.22, 0.3, 0.22);
    }
    for (const s of [-1, 1]) { // rim rails over the arc ends
      this.part(parts, new THREE.BoxGeometry(0.12, 0.1, 0.12), 0xd8e4e8, this.X(s * 4.9), FY + 2.3, this.Z(-2.3), 0.8);
      this.part(parts, new THREE.BoxGeometry(0.12, 0.1, 0.12), 0xd8e4e8, this.X(s * 4.9), FY + 2.3, this.Z(-5.6), 0.8);
    }
    // side tanks
    for (const s of [-1, 1]) {
      const tx = this.X(s * 10.7);
      this.part(parts, new THREE.BoxGeometry(2.4, 0.25, 4.2), 0x8a9aa2, tx, FY + 0.125, CZ);
      this.part(parts, new THREE.BoxGeometry(2.3, 1.5, 4.1), 0x12333e, tx, FY + 1.0, CZ);
      this.part(parts, new THREE.BoxGeometry(2.5, 0.12, 0.12), 0xd8e4e8, tx, FY + 1.66, CZ);
      for (let i = 0; i < 4; i++)
        this.part(parts, new THREE.SphereGeometry(1, 8, 6), [0xff7a4d, 0x7fe8ff, 0xffd76a, 0xff5aa8][i], tx - 0.7 + i * 0.45, FY + 0.55, CZ - 1.4 + i * 0.9, 0, 0, 0, 0.28, 0.3, 0.28);
      const w = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 3.9), this.waterMat);
      w.rotation.x = -Math.PI / 2; w.position.set(tx, FY + 1.55, CZ); w.renderOrder = 1; r.group.add(w);
      r.solid(tx, FY, CZ, 1.2, 0.8, 2.1);
    }
    // touch pool
    this.part(parts, new THREE.BoxGeometry(3.4, 0.35, 2.4), 0x2e6a7a, TOUCH.x, FY + 0.175, TOUCH.z);
    this.part(parts, new THREE.BoxGeometry(3.1, 0.5, 2.1), 0x1a7a9a, TOUCH.x, FY + 0.6, TOUCH.z);
    this.part(parts, new THREE.SphereGeometry(1, 8, 6), 0xff9a4d, TOUCH.x - 0.9, FY + 0.53, TOUCH.z, 0, 0, 0, 0.3, 0.18, 0.3);
    this.part(parts, new THREE.SphereGeometry(1, 8, 6), 0x7fe8ff, TOUCH.x + 0.8, FY + 0.5, TOUCH.z + 0.4, 0, 0, 0, 0.24, 0.15, 0.24);
    this.part(parts, new THREE.BoxGeometry(0.5, 0.25, 0.5), 0xc9a227, TOUCH.x, FY + 1.025, TOUCH.z - 1.3); // food bowl on the rim
    r.look(TOUCH.x, FY, TOUCH.z + 1.6, Math.PI);
    // kiosk
    this.part(parts, new THREE.BoxGeometry(3.2, 1.05, 1.0), 0x14404e, KIOSK.x, FY + 0.525, KIOSK.z);
    this.part(parts, new THREE.BoxGeometry(3.4, 0.06, 1.15), 0xe8f4f8, KIOSK.x, FY + 1.08, KIOSK.z);
    this.part(parts, new THREE.BoxGeometry(2.8, 0.7, 0.05), 0x7fe8ff, KIOSK.x, FY + 1.47, KIOSK.z - 0.55);
    for (let i = -1; i <= 1; i++) this.part(parts, new THREE.CylinderGeometry(0.16, 0.16, 0.6, 6), 0xd8dde2, KIOSK.x + i * 0.9, FY + 1.4, KIOSK.z + 0.2);
    r.solid(KIOSK.x, FY, KIOSK.z, 1.6, 0.53, 0.5);
    r.look(KIOSK.x, FY, KIOSK.z + 1.6, Math.PI);
    r.group.add(this.merged(parts, 'aquarium-tank-kit'));
  }

  private buildTurtleRayDivers(r: Room) {
    const turtleParts: THREE.BufferGeometry[] = [];
    this.part(turtleParts, new THREE.SphereGeometry(0.42, 12, 8), 0x4a7a3a, 0, 0, 0, 0, 0, 0, 1.15, 0.55, 1.35);
    this.part(turtleParts, new THREE.SphereGeometry(0.13, 8, 8), 0x7aa85a, 0, 0.02, 0.68);
    for (const s of [-1, 1]) for (const f of [-1, 1])
      this.part(turtleParts, new THREE.BoxGeometry(0.32, 0.04, 0.18), 0x6b8f4e, s * 0.5, -0.05, f * 0.28, 0, 0, s * 0.4);
    this.turtle = this.merged(turtleParts, 'aquarium-turtle');
    r.group.add(this.turtle);
    const rayParts: THREE.BufferGeometry[] = [];
    this.part(rayParts, new THREE.SphereGeometry(0.55, 12, 8), 0x5a7a9a, 0, 0, 0, 0, 0, 0, 1.35, 0.22, 1.0);
    this.part(rayParts, new THREE.BoxGeometry(0.04, 0.03, 0.9), 0x8a9aa2, 0, 0, -0.85);
    this.ray = this.merged(rayParts, 'aquarium-ray');
    r.group.add(this.ray);
    for (let i = 0; i < 3; i++) {
      const dp: THREE.BufferGeometry[] = [];
      this.part(dp, new THREE.CapsuleGeometry(0.22, 0.7, 4, 8), 0x1a6a8a, 0, 0, 0, 0, Math.PI / 2, 0);
      this.part(dp, new THREE.SphereGeometry(0.14, 8, 8), 0xc89868, 0, 0.12, 0.55);
      this.part(dp, new THREE.CylinderGeometry(0.11, 0.11, 0.55, 8), 0xd8dde2, 0, 0.28, -0.1);
      for (const s of [-1, 1]) this.part(dp, new THREE.BoxGeometry(0.3, 0.03, 0.16), 0xffd76a, s * 0.28, -0.22, -0.4);
      const d = this.merged(dp, `aquarium-diver-${i}`);
      r.group.add(d); this.divers.push(d);
    }
  }

  private buildChest() {
    const parts: THREE.BufferGeometry[] = [];
    this.part(parts, new THREE.BoxGeometry(0.9, 0.55, 0.6), 0xc9a227, 0, 0.28, 0);
    this.part(parts, new THREE.BoxGeometry(0.9, 0.25, 0.6), 0xc9a227, 0, 0.68, 0);
    this.chest.add(this.merged(parts, 'aquarium-treasure-box'));
    const glow = new THREE.Mesh(tint(new THREE.SphereGeometry(0.7, 10, 8), 0xffd76a), this.transMat);
    glow.position.y = 0.5; glow.scale.y = 1.6; this.chest.add(glow);
    this.chest.position.set(CHEST.x, -1.0, CHEST.z);
    this.chest.name = 'aquarium-treasure';
    this.game.gfx.scene.add(this.chest);
  }

  /** Write a pose only when it actually moved. */
  private setPose(m: THREE.Mesh, x: number, y: number, z: number, yaw: number) {
    const p = m.position;
    if (Math.abs(p.x - x) < 1e-4 && Math.abs(p.y - y) < 1e-4 && Math.abs(p.z - z) < 1e-4 && Math.abs(m.rotation.y - yaw) < 1e-4) return;
    p.set(x, y, z); m.rotation.y = yaw;
  }

  private tickRoom(t: number, dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > 200 * 200) return; // far: no school work at all
    if (Math.abs(t - this.lastWaterT) > 1e-4) { this.lastWaterT = t; this.waterMat.uniforms.uTime.value = t; }
    const feeding = this.game.time < this.feedingUntil;
    const blend = 1 - Math.exp(-dt * 1.6);
    let anyWritten = false;
    for (let i = 0; i < 24; i++) {
      const school = i < 12 ? 0 : 1;
      const ph = t * (school ? 0.55 : 0.7) + school * 2.4;
      let dx: number, dy: number, dz: number;
      if (feeding && i < 10) {
        dx = CX + (i - 4.5) * 0.42; dy = FY + 1.55 + Math.sin(t * 2 + i) * 0.06; dz = CZ - 2.35;
      } else {
        const ring = ph + i * 2.399;
        dx = CX + Math.cos(ph * 0.9) * 3.4 + Math.cos(ring) * (0.5 + (i % 4) * 0.16);
        dz = TANK_Z + Math.sin(ph) * 1.15 + Math.sin(ring) * 0.35 + Math.sin(t * 3.1 + i * 1.7) * 0.07;
        dy = FY + 1.25 + Math.sin(t * 1.8 + i * 2.1) * 0.18 + (school ? 0.25 : -0.1);
      }
      const o = i * 3;
      this.fishPrev[o] = this.fishPos[o]; this.fishPrev[o + 1] = this.fishPos[o + 1]; this.fishPrev[o + 2] = this.fishPos[o + 2];
      this.fishPos[o] += (dx - this.fishPos[o]) * blend;
      this.fishPos[o + 1] += (dy - this.fishPos[o + 1]) * blend;
      this.fishPos[o + 2] += (dz - this.fishPos[o + 2]) * blend;
      if (Math.abs(this.fishPos[o] - this.fishWritten[o]) < 1e-3 && Math.abs(this.fishPos[o + 1] - this.fishWritten[o + 1]) < 1e-3 && Math.abs(this.fishPos[o + 2] - this.fishWritten[o + 2]) < 1e-3) continue;
      const vx = this.fishPos[o] - this.fishPrev[o], vz = this.fishPos[o + 2] - this.fishPrev[o + 2];
      this.dummy.position.set(this.fishPos[o], this.fishPos[o + 1], this.fishPos[o + 2]);
      this.dummy.rotation.set(0, Math.hypot(vx, vz) > 1e-5 ? Math.atan2(vx, vz) : 0, 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.fish.setMatrixAt(i, this.dummy.matrix);
      this.fishWritten[o] = this.fishPos[o]; this.fishWritten[o + 1] = this.fishPos[o + 1]; this.fishWritten[o + 2] = this.fishPos[o + 2];
      anyWritten = true;
    }
    if (anyWritten) this.fish.instanceMatrix.needsUpdate = true;
    // turtle: wide lazy ellipse, ray: higher counter-orbit, divers: small loops
    this.setPose(this.turtle, CX + Math.cos(t * 0.22) * 3.6, FY + 1.1 + Math.sin(t * 0.5) * 0.15, TANK_Z + Math.sin(t * 0.22) * 1.1, -t * 0.22 + Math.PI / 2);
    this.setPose(this.ray, CX + Math.cos(t * 0.16 + 2.1) * 3.9, FY + 1.9 + Math.sin(t * 0.4) * 0.12, TANK_Z + Math.sin(t * 0.16 + 2.1) * 1.2, -t * 0.16 + Math.PI / 2);
    for (let i = 0; i < this.divers.length; i++) {
      const ph = t * 0.3 + i * 2.09;
      this.setPose(this.divers[i], CX + Math.cos(ph) * 3.2, FY + 1.35 + Math.sin(t * 0.8 + i) * 0.18, TANK_Z + Math.sin(ph) * 1.05, -ph + Math.PI / 2);
    }
    if (this.clerk) {
      const yaw = Math.PI + Math.sin(t * 0.6) * 0.12;
      if (Math.abs(this.clerk.object.rotation.y - yaw) > 1e-4) this.clerk.object.rotation.y = yaw;
    }
  }

  private setHint(text: string, op: string) {
    if (text !== this.lastHintText) { this.lastHintText = text; this.hint.textContent = text; }
    if (op !== this.lastHintOp) { this.lastHintOp = op; this.hint.style.opacity = op; }
  }
  private setAir(text: string, op: string) {
    if (text !== this.lastAirText) { this.lastAirText = text; this.airHud.textContent = text; }
    if (op !== this.lastAirOp) { this.lastAirOp = op; this.airHud.style.opacity = op; }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    const wantChest = !this.chestTaken && this.game.time < this.rentalUntil;
    if (wantChest !== this.chest.visible) this.chest.visible = wantChest;
    if (wantChest) {
      const s = 1 + Math.sin(this.game.time * 2.4) * 0.06;
      if (Math.abs(s - this.lastChestScale) > 1e-4) { this.lastChestScale = s; this.chest.scale.setScalar(s); }
    }
    const dCenter = Math.hypot(p.x - CX, p.z - CZ);
    const onFoot = !this.game.player.vehicle;
    // scuba air: drains only while swimming, rental clock always runs
    const diving = this.game.time < this.rentalUntil;
    const swimming = !!(this.game as any).swimming?.swimming;
    if (diving && swimming) {
      this.air -= dt;
      if (this.air <= 0) { this.air = 0; this.rentalUntil = 0; this.game.bus.emit('toast', { big: 'OUT OF AIR', small: 'Scuba rental ended' }); }
    }
    this.setAir(diving && swimming ? `SCUBA AIR ${Math.max(0, Math.ceil(this.air))} s — swim to the glowing chest` : '', diving && swimming ? '1' : '0');
    if (!this.chestTaken && diving && onFoot && Math.hypot(p.x - CHEST.x, p.z - CHEST.z) < 2.5) {
      this.chestTaken = true;
      this.game.bus.emit('cash', { amount: 250, reason: 'aquarium treasure chest' });
      this.game.bus.emit('toast', { big: 'TREASURE!', small: 'You found the seabed chest: +250 dollars' });
    }
    if (dCenter > 600) { this.setHint(this.lastHintText ?? '', '0'); return; }
    if (!onFoot || !this.open()) {
      this.setHint(!this.open() ? 'BLUE GROTTO — CLOSED (08:00-22:00)' : '', dCenter < 60 && !this.open() ? '1' : '0');
      return;
    }
    const nearTouch = this.dist(TOUCH.x, TOUCH.z) < 2.3;
    const nearKiosk = this.dist(KIOSK.x, KIOSK.z) < 2.3;
    this.setHint(nearTouch ? 'E — Feed the fish (5 dollars)' : nearKiosk ? (diving ? 'SCUBA ACTIVE — air meter while swimming' : 'E — Scuba rental (25 dollars, 10 min)') : '', nearTouch || nearKiosk ? '1' : '0');
    if (!this.game.input.pressed('KeyE')) return;
    if (nearTouch) {
      if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'TOUCH POOL', small: 'Feeding costs 5 dollars' }); return; }
      this.game.bus.emit('cash', { amount: -5, reason: 'aquarium feeding' });
      this.feedingUntil = this.game.time + 8;
      this.game.bus.emit('toast', { big: 'FEEDING TIME', small: 'Ten fish surge to the glass for 8 seconds' });
    } else if (nearKiosk && !diving) {
      if (this.game.player.cash < 25) { this.game.bus.emit('toast', { big: 'SCUBA KIOSK', small: 'Rental costs 25 dollars' }); return; }
      this.game.bus.emit('cash', { amount: -25, reason: 'scuba rental' });
      this.rentalUntil = this.game.time + 600; this.air = 300; this.chestTaken = false;
      this.game.bus.emit('toast', { big: 'SCUBA READY', small: 'Dive 3 m deeper — 5 min air. Chest waits south in the bay' });
    }
  }
}
