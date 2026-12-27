/**
 * S290 - The Tidewater Time Slip. A street clock at (205, -235) glows
 * 23:00-04:00. Use the prompt beside it to step through into a sepia 1910
 * pocket harbour: a floating 60 x 60 m diorama (cobble quay, gas lamps,
 * horse-cart, wooden pier, steamboat, warm fixed low-sun backdrop) held
 * 55 m above the street so the present day never leaks in. Hold the prompt
 * at 5 brass keys before the pocket bell rings after 4 real minutes, then
 * use the prompt at the pocket clock to return: 5 keys pay 300-450 dollars
 * (time bonus), 4 pay 180, 3 pay 100, under 3 is a mission fail.
 * Sprinting scares the dock cats. Procedural only.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { dress, type Herd } from '../render/AnimalKit';

const CX = 205, CZ = -235;
const POCKET_Y = 55, HALF = 30;
const BELL_TIME = 240, HOLD_TIME = 2, MAX_DIST = 600;
const START_H = 23, END_H = 4;

const COBBLE = 0x8a7a62, COBBLE2 = 0x7a6a52, WOOD = 0x8a6238, WOOD_D = 0x6b4a28,
  IRON = 0x3a3f46, BRASS = 0xd9a441, STEEL = 0x8b929c, WHITE = 0xe8e0cc,
  RED = 0x9c3527, TEAL = 0x2e5a58, CREAM = 0xd9c9a3, DARK = 0x22201c;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(g, hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0, ry = 0, rz = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, rz, hex);
}
const KEY_SLOTS: [number, number][] = [[-18, -18], [18, -16], [-20, 14], [16, 8], [0, -24]];

export class TimeSlip implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  private clockGroup = new THREE.Group();
  private pocket = new THREE.Group();
  private glowDisc!: THREE.Mesh;
  private glowMat!: THREE.MeshBasicMaterial;
  private hourHand!: THREE.Mesh;
  private minuteHand!: THREE.Mesh;
  private clockLight!: THREE.PointLight;
  private kit!: THREE.Mesh;
  private keys!: THREE.InstancedMesh;
  private lamps!: THREE.InstancedMesh;
  private cats!: THREE.InstancedMesh;
  private returnRing!: THREE.Mesh;
  private pocketLight!: THREE.PointLight;
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div');
  private pBody = document.createElement('div');
  private pFill = document.createElement('div');
  private dummy = new THREE.Object3D();
  private tmpC = new THREE.Color();
  private inside = false;
  private bellLeft = BELL_TIME;
  private collected = 0;
  private keyTaken: boolean[] = [];
  private clockBlip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };
  private keyBlip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 8, job: true };
  private returnBlip: Blip = { x: CX, z: CZ - 3, color: '#39e6ff', size: 8, job: true };
  private catHome: { x: number; z: number }[] = [];
  private catPos: { x: number; z: number }[] = [];
  private catFlee = 0;
  private catScareCd = 0;
  private clockVisible = false;
  private cols: RAPIER.Collider[] = [];
  private disposed = false;
  private wasWindow = false;

  constructor(private game: Game) {
    (game as any).timeSlip = this;
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd98a;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(34,24,10,.92);border:1px solid #d9a441;border-radius:10px;padding:10px 16px;color:#ffedc8;font-family:Rajdhani,sans-serif;z-index:35;display:none;text-align:center';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:3px;color:#ffd45a';
    this.pBody.style.cssText = 'font-size:16px;margin-top:4px;min-height:22px';
    this.pFill.style.cssText = 'height:8px;margin-top:8px;background:linear-gradient(90deg,#c98a1a,#ffe14a);width:0%';
    this.panel.append(this.pTitle, this.pBody, this.pFill);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.buildClock();
    this.buildPocket();
    this.game.gfx.scene.add(this.clockGroup, this.pocket);
    this.pocket.visible = false;
  }

  debug() {
    return {
      active: this.inside, visible: this.pocket.visible || this.clockVisible,
      keys: this.collected, inside: this.inside, bell: Math.ceil(this.bellLeft),
      clockVisible: this.clockVisible, tod: +this.game.gfx.timeOfDay.toFixed(2),
      playerDist: +Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ).toFixed(1),
    };
  }

  busy(): boolean { return this.inside; }
  stop() { if (this.inside) this.exit(false); }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.realHerd?.dispose();
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).timeSlip;
    this.game.gfx.scene.remove(this.clockGroup, this.pocket);
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0.18;
  }
  private inWindow(): boolean { const h = this.game.gfx.timeOfDay; return h >= START_H || h < END_H; }
  private setHint(s: string) { if (this.hint.textContent !== s) this.hint.textContent = s; this.hint.style.opacity = s ? '1' : '0'; }
  private showPanel(title: string, body: string, frac: number) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pFill.style.width = Math.round(THREE.MathUtils.clamp(frac, 0, 1) * 100) + '%';
    this.panel.style.display = 'block';
  }
  private hidePanel() { this.panel.style.display = 'none'; }

  private buildClock() {
    const gy = this.groundY(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    parts.push(cyl(0.55, 0.7, 1.0, CX, gy + 0.5, CZ, IRON));
    parts.push(box(0.5, 4.6, 0.5, CX, gy + 3.3, CZ, IRON));
    parts.push(cyl(1.7, 1.7, 0.35, CX, gy + 6.4, CZ, BRASS, 24, Math.PI / 2));
    parts.push(cyl(1.85, 1.85, 0.18, CX, gy + 6.4, CZ, IRON, 24, Math.PI / 2));
    parts.push(box(0.4, 0.5, 0.4, CX, gy + 8.3, CZ, BRASS));
    parts.push(cyl(0.35, 0.5, 0.5, CX, gy + 8.6, CZ, IRON, 12));
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.7 }));
    mesh.name = 'timeslip-clock';
    this.clockGroup.add(mesh);
    this.glowMat = mats.uniqueBasic({ color: 0xffc860, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    this.glowDisc = new THREE.Mesh(new THREE.CircleGeometry(1.5, 32), this.glowMat);
    this.glowDisc.position.set(CX, gy + 6.4, CZ - 0.2);
    this.glowDisc.renderOrder = 5;
    this.clockGroup.add(this.glowDisc);
    const handMat = mats.basic({ color: 0x1c1408, toneMapped: false });
    this.hourHand = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.9, 0.05), handMat);
    this.minuteHand = new THREE.Mesh(new THREE.BoxGeometry(0.09, 1.3, 0.05), handMat);
    for (const h of [this.hourHand, this.minuteHand]) { h.position.set(CX, gy + 6.4, CZ - 0.22); this.clockGroup.add(h); }
    this.clockLight = new THREE.PointLight(0xffc060, 0, 26, 1.8);
    this.clockLight.position.set(CX, gy + 6.4, CZ - 2);
    this.clockLight.name = 'timeslip-clock-light';
    this.clockGroup.add(this.clockLight);
    try { const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.6, 3.2, 0.6).setTranslation(CX, gy + 3.2, CZ)); if (c) this.cols.push(c); } catch { /* no collider */ }
  }

  private buildPocket() {
    this.pocket.position.set(CX, POCKET_Y, CZ);
    const parts: THREE.BufferGeometry[] = [];
    // floating platform: cobble quay (north) + timber edge + water channel (south)
    parts.push(box(64, 1.2, 44, 0, -0.6, -8, COBBLE));
    parts.push(box(64, 1.2, 20, 0, -0.6, 16, COBBLE2));
    parts.push(box(64, 0.16, 1.2, 0, 0.08, 26.4, WOOD_D));
    parts.push(box(0.16, 2.2, 44, -31.5, 1.1, -8, WOOD_D));
    parts.push(box(0.16, 2.2, 44, 31.5, 1.1, -8, WOOD_D));
    parts.push(box(64, 1.6, 1.0, 0, 0.8, -29.6, WOOD_D));
    for (let i = -3; i <= 3; i++) parts.push(box(4.6, 0.1, 44, i * 8.4, 0.06, -8, i % 2 ? 0x97866c : 0x857258));
    // water
    const water = new THREE.Mesh(new THREE.PlaneGeometry(64, 20), mats.std({ color: 0x2e4a44, roughness: 0.15, metalness: 0.5 }));
    water.rotation.x = -Math.PI / 2; water.position.set(0, -0.55, 16);
    this.pocket.add(water);
    // north warehouses with slanted roofs
    const wh: [number, number, number, number, number][] = [[-20, -24, 16, 10, 7], [-3, -24, 14, 9, 6], [15, -24, 18, 11, 8], [26, -24, 10, 7, 5]];
    for (const [x, z, w, d, h] of wh) {
      parts.push(box(w, h, d, x, h / 2, z, x % 2 ? 0x9a7a52 : 0x8a6f4d));
      parts.push(box(w + 0.6, 0.5, d / 2 + 0.3, x, h + 0.9, z - d / 4, WOOD_D));
      parts.push(box(w + 0.6, 0.5, d / 2 + 0.3, x, h + 0.9, z + d / 4, WOOD_D));
      parts.push(box(1.6, 2.6, 0.3, x, 1.3, z + d / 2 + 0.1, DARK));
      for (let wx = -1; wx <= 1; wx++) parts.push(box(1.4, 1.4, 0.2, x + wx * 3.2, 3.4, z + d / 2 + 0.1, 0xffd98a));
      parts.push(box(w + 0.4, 0.4, d + 0.4, x, 0.2, z, WOOD_D));
    }
    // pier (west, into the water)
    parts.push(box(4.5, 0.5, 20, -16, 0.25, 18, WOOD));
    for (let i = 0; i < 5; i++) {
      parts.push(cyl(0.28, 0.28, 2.4, -18, -1.2, 10 + i * 4.4, WOOD_D, 8));
      parts.push(cyl(0.28, 0.28, 2.4, -14, -1.2, 10 + i * 4.4, WOOD_D, 8));
    }
    parts.push(box(4.5, 0.12, 20, -16, 0.55, 18, WOOD_D));
    // steamboat silhouette east
    parts.push(box(14, 2.2, 4.4, 16, 0.4, 24, RED));
    parts.push(tint(new THREE.CylinderGeometry(2.2, 2.2, 4.4, 3).rotateZ(Math.PI / 2).translate(23.4, 0.4, 24), RED));
    parts.push(box(7, 2.6, 3.6, 13, 2.4, 24, CREAM));
    parts.push(cyl(0.5, 0.65, 3.6, 10, 3.8, 24, IRON, 12));
    parts.push(cyl(0.45, 0.6, 3.2, 12.4, 3.6, 24, IRON, 12));
    parts.push(box(3.2, 0.4, 3.4, 16, 3.9, 24, WOOD_D));
    parts.push(box(1.2, 1.6, 1.2, 8.4, 2.0, 24, WOOD_D));
    // horse-cart west quay
    parts.push(box(3.4, 0.9, 1.8, -12, 1.15, -6, WOOD_D));
    parts.push(box(2.2, 0.7, 1.6, -11.4, 1.75, -6, WOOD));
    parts.push(cyl(0.9, 0.9, 0.18, -13.2, 0.9, -7.0, IRON, 14, 0, 0, Math.PI / 2));
    parts.push(cyl(0.9, 0.9, 0.18, -13.2, 0.9, -5.0, IRON, 14, 0, 0, Math.PI / 2));
    parts.push(box(2.6, 1.2, 0.8, -9.2, 1.7, -6, 0x7a5636));
    parts.push(part(new THREE.BoxGeometry(0.7, 1.1, 0.5), -8.1, 2.6, -6, 0, 0.5, 0, 0x7a5636));
    for (const lx of [-9.8, -8.7]) for (const lz of [-6.3, -5.7]) parts.push(box(0.18, 1.1, 0.18, lx, 0.55, lz, 0x5a4028));
    // crates, barrels, lamp poles
    const spots: [number, number, number][] = [[-24, -12, 0], [-23, -10.5, 0.4], [8, -14, 0.2], [9, -12.6, -0.3], [-6, 4, 0.5], [24, -10, 0], [-27, 6, 0.3], [26, 6, -0.2]];
    for (const [x, z, ry] of spots) parts.push(box(1.3, 1.3, 1.3, x, 0.65, z, WOOD, ry));
    for (const [x, z] of [[-21, -4], [20, -4], [-7, -10], [7, -10], [27, -16], [-27, -16]] as [number, number][]) parts.push(cyl(0.55, 0.55, 1.15, x, 0.58, z, WOOD_D, 12));
    for (let i = 0; i < 8; i++) {
      const x = -28 + i * 8, z = i % 2 ? 8 : -12;
      parts.push(cyl(0.09, 0.12, 3.6, x, 1.8, z, IRON, 8));
      parts.push(box(0.7, 0.9, 0.7, x, 3.9, z, DARK));
    }
    // pocket clock (return point) facing south
    parts.push(cyl(0.5, 0.6, 0.9, 0, 0.45, -3, IRON));
    parts.push(box(0.45, 4.4, 0.45, 0, 3.1, -3, IRON));
    parts.push(cyl(1.5, 1.5, 0.3, 0, 6.2, -3, BRASS, 24, Math.PI / 2));
    parts.push(box(0.35, 0.45, 0.35, 0, 8.1, -3, BRASS));
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.25 }));
    this.kit.name = 'timeslip-harbour';
    this.pocket.add(this.kit);
    // sepia sky backdrop (fixed low sun, never tracks the real hour)
    const sky = new THREE.Mesh(new THREE.PlaneGeometry(72, 30), new THREE.ShaderMaterial({
      side: THREE.DoubleSide, fog: false, depthWrite: false,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec2 vUv;
        void main(){
          vec3 top = vec3(0.36, 0.26, 0.16); vec3 mid = vec3(0.78, 0.56, 0.32); vec3 hor = vec3(1.05, 0.72, 0.38);
          vec3 c = mix(hor, mid, smoothstep(0.02, 0.42, vUv.y)); c = mix(c, top, smoothstep(0.42, 1.0, vUv.y));
          float d = distance(vUv, vec2(0.68, 0.18));
          c += vec3(1.0, 0.85, 0.55) * (smoothstep(0.055, 0.03, d) * 1.6 + smoothstep(0.25, 0.02, d) * 0.45);
          gl_FragColor = vec4(c, 1.0);
        }`,
    }));
    sky.position.set(0, 14, -31.5); sky.renderOrder = -1;
    this.pocket.add(sky);
    // return ring
    this.returnRing = new THREE.Mesh(new THREE.TorusGeometry(1.3, 0.09, 10, 36), mats.basic({ color: 0xffc860, toneMapped: false }));
    this.returnRing.rotation.x = Math.PI / 2; this.returnRing.position.set(0, 0.12, -3);
    this.pocket.add(this.returnRing);
    // brass keys
    this.keys = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.42), mats.std({ color: BRASS, roughness: 0.25, metalness: 0.9, emissive: 0x6b4a10 }), 5);
    this.keys.frustumCulled = false; this.keys.name = 'timeslip-keys';
    this.pocket.add(this.keys);
    // gas-lamp glows
    this.lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.3, 10, 8), mats.basic({ color: 0xffd98a, toneMapped: false }), 8);
    this.lamps.frustumCulled = false;
    for (let i = 0; i < 8; i++) { this.dummy.position.set(-28 + i * 8, 4.35, i % 2 ? 8 : -12); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix(); this.lamps.setMatrixAt(i, this.dummy.matrix); }
    this.pocket.add(this.lamps);
    // dock cats (home spots near the pier)
    const catParts: THREE.BufferGeometry[] = [];
    catParts.push(box(0.85, 0.38, 0.34, 0, 0.42, 0, 0x3a3a3a));
    catParts.push(box(0.34, 0.34, 0.32, 0.55, 0.55, 0, 0x3a3a3a));
    catParts.push(box(0.12, 0.16, 0.1, 0.5, 0.82, -0.12, 0x3a3a3a));
    catParts.push(box(0.12, 0.16, 0.1, 0.5, 0.82, 0.12, 0x3a3a3a));
    catParts.push(part(new THREE.CylinderGeometry(0.07, 0.09, 0.8, 6).rotateZ(-0.9).translate(-0.55, 0.55, 0), 0, 0, 0, 0, 0, 0, 0x3a3a3a));
    this.cats = new THREE.InstancedMesh(mergeGeometries(catParts, false)!, mats.std({ vertexColors: true, roughness: 0.9 }), 3);
    this.cats.frustumCulled = false;
    this.catHome = [{ x: -13, z: 6 }, { x: -19, z: 12 }, { x: -11, z: 15 }];
    this.catPos = this.catHome.map((c) => ({ ...c }));
    this.pocket.add(this.cats);
    this.realHerd = dress(this.cats, 'cat', { trial: true, owner: this.pocket, yaw: Math.PI / 2, scale: 1.2 });
    this.pocketLight = new THREE.PointLight(0xffc070, 0, 46, 1.6);
    this.pocketLight.position.set(0, 9, 0);
    this.pocketLight.name = 'timeslip-pocket-light';
    this.pocket.add(this.pocketLight);
    try { const c = this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(32, 0.5, 32).setTranslation(CX, POCKET_Y - 0.5, CZ)); if (c) this.cols.push(c); } catch { /* no collider */ }
  }

  private resetKeys() {
    this.keyTaken = KEY_SLOTS.map(() => false);
    this.collected = 0;
  }

  private takeKey(idx: number) {
    if (!this.inside || idx < 0 || idx >= KEY_SLOTS.length || this.keyTaken[idx]) return;
    this.keyTaken[idx] = true; this.collected++;
    this.game.shake += 0.12;
    this.game.bus.emit('toast', { big: 'BRASS KEY ' + this.collected + '/5', small: this.collected >= 5 ? 'all keys - back to the pocket clock' : 'the harbour bell still tolls' });
  }

  private enter() {
    this.resetKeys();
    this.bellLeft = BELL_TIME;
    this.inside = true;
    this.pocket.visible = true;
    this.pocketLight.intensity = 2.4;
    this.game.shake += 0.4;
    this.game.player.teleport(new THREE.Vector3(CX, POCKET_Y, CZ + 6));
    this.game.player.facing = Math.PI;
    this.game.bus.emit('toast', { big: '1910 - TIDEWATER HARBOUR', small: 'collect 5 brass keys before the bell rings' });
    this.game.bus.emit('mission', { kind: 'start', id: 'timeslip', text: 'Time Slip: collect 5 brass keys, then go back to the pocket clock' });
  }

  private exit(viaClock: boolean) {
    if (!this.inside) return;
    const g = this.game;
    const keys = this.collected;
    this.inside = false; this.pocket.visible = false; this.pocketLight.intensity = 0;
    this.hidePanel(); this.setHint('');
    g.player.teleport(new THREE.Vector3(CX, this.groundY(CX, CZ) + 0.2, CZ - 4));
    g.player.facing = 0;
    g.shake += 0.3;
    if (viaClock && keys >= 3) {
      let amount = 0;
      if (keys >= 5) amount = 300 + Math.round((Math.max(0, this.bellLeft) / BELL_TIME) * 150);
      else if (keys === 4) amount = 180;
      else amount = 100;
      g.bus.emit('cash', { amount, reason: 'Time Slip keys' });
      g.bus.emit('mission', { kind: 'pass', id: 'timeslip', text: `${keys} keys banked` });
      g.bus.emit('toast', { big: 'BACK IN THE PRESENT', small: `${keys} keys banked +${amount} dollars` });
    } else {
      g.bus.emit('mission', { kind: 'fail', id: 'timeslip', text: viaClock ? `${keys} keys - under 3` : 'the pocket bell rang' });
      g.bus.emit('toast', viaClock
        ? { big: 'TOO FEW KEYS', small: `${keys} keys - under 3, no payout` }
        : { big: 'THE POCKET BELL RINGS', small: 'the 1910 harbour fades - keys lost' });
    }
    this.collected = 0;
    this.keyTaken = KEY_SLOTS.map(() => false);
  }

  update(dt: number) {
    const g = this.game;
    const p = g.player.position;
    const distClock = Math.hypot(p.x - CX, p.z - CZ);
    this.clockVisible = distClock <= MAX_DIST;
    this.clockGroup.visible = this.clockVisible;
    const win = this.inWindow();
    if (win !== this.wasWindow) { this.wasWindow = win; if (win && !this.inside) g.bus.emit('toast', { big: 'THE CLOCK GLOWS', small: '23:00-04:00 - step through the clock' }); }
    if (win && !this.inside && distClock <= 300) g.frameBlips.push(this.clockBlip);
    if (this.clockVisible) {
      const pulse = win ? 0.55 + 0.35 * Math.sin(g.time * 2.4) : 0;
      this.glowMat.opacity = pulse * 0.55;
      this.clockLight.intensity = win ? 12 + 4 * Math.sin(g.time * 2.4) : 0;
      const tod = g.gfx.timeOfDay;
      const mins = win ? (tod >= 23 ? tod - 23 : tod + 1) * 60 : 0;
      this.hourHand.rotation.z = -((mins / 720) * Math.PI * 2);
      this.minuteHand.rotation.z = -((mins % 60) / 60) * Math.PI * 2;
    }
    if (this.inside) this.updatePocket(dt, p);
    else if (win && !g.player.vehicle && !g.dead) {
      this.setHint('');
      (g as any).interact?.offer({ id: 'time-slip-enter', x: CX, y: 1, z: CZ, r: 2.6, priority: 4, label: 'Step through the clock', act: () => this.enter() });
    } else if (!this.inside && !g.player.vehicle && !g.dead && distClock <= 2.6) {
      this.setHint('THE CLOCK IS ORDINARY - IT GLOWS 23:00-04:00');
    } else if (!this.inside) this.setHint('');
  }

  private updatePocket(dt: number, p: THREE.Vector3) {
    const g = this.game;
    this.bellLeft -= dt;
    if (this.bellLeft <= 0) { this.exit(false); return; }
    if (p.y < POCKET_Y - 12) { this.exit(false); return; }
    const lp = p.x - CX, lz = p.z - CZ;
    // nearest untaken key
    let best = -1, bd = Infinity;
    for (let i = 0; i < KEY_SLOTS.length; i++) {
      if (this.keyTaken[i]) continue;
      const d = Math.hypot(lp - KEY_SLOTS[i][0], lz - KEY_SLOTS[i][1]);
      if (d < bd) { bd = d; best = i; }
    }
    if (best >= 0) {
      this.keyBlip.x = CX + KEY_SLOTS[best][0]; this.keyBlip.z = CZ + KEY_SLOTS[best][1];
      g.frameBlips.push(this.keyBlip);
      const idx = best;
      (g as any).interact?.offer({ id: 'time-slip-key', x: CX + KEY_SLOTS[idx][0], y: POCKET_Y + 1, z: CZ + KEY_SLOTS[idx][1], r: 2.2, priority: 4, hold: HOLD_TIME, label: `Take the brass key ${this.collected + 1}/5`, act: () => this.takeKey(idx) });
    }
    if (this.collected >= 5) g.frameBlips.push(this.returnBlip);
    (g as any).interact?.offer({ id: 'time-slip-return', x: CX, y: POCKET_Y + 1, z: CZ - 3, r: 2.6, priority: 3, label: `Go back with ${this.collected} keys`, act: () => this.exit(true) });
    this.showPanel('1910 HARBOUR', `keys ${this.collected}/5   bell in ${Math.ceil(this.bellLeft)}s${this.collected >= 5 ? '   - back to the pocket clock' : ''}`, this.collected / 5);
    // keys: spin + bob, hide taken
    for (let i = 0; i < KEY_SLOTS.length; i++) {
      if (this.keyTaken[i]) { this.dummy.scale.setScalar(0); this.dummy.position.set(0, -10, 0); }
      else {
        this.dummy.position.set(KEY_SLOTS[i][0], 1.6 + Math.sin(g.time * 2 + i * 1.3) * 0.25, KEY_SLOTS[i][1]);
        this.dummy.rotation.set(0, g.time * 2.2 + i, 0.4);
        this.dummy.scale.setScalar(1);
      }
      this.dummy.updateMatrix(); this.keys.setMatrixAt(i, this.dummy.matrix);
    }
    this.keys.instanceMatrix.needsUpdate = true;
    // return ring pulse
    const s = 1 + 0.08 * Math.sin(g.time * 3);
    this.returnRing.scale.set(s, 1, s);
    // cats flee a sprinting player
    this.catScareCd = Math.max(0, this.catScareCd - dt);
    const sprinting = g.player.moveSpeed > 6;
    for (let c = 0; c < 3; c++) {
      const d = Math.hypot(lp - this.catPos[c].x, lz - this.catPos[c].z);
      if ((sprinting && d < 5) || d < 2.2) {
        this.catFlee = 2.5;
        if (this.catScareCd <= 0) { g.shake += 0.15; this.catScareCd = 5; g.bus.emit('bark', { text: 'CATS SCATTER!', position: new THREE.Vector3(p.x, p.y + 1, p.z) }); }
      }
      if (this.catFlee > 0) {
        this.catFlee -= dt;
        const dx = this.catPos[c].x - lp, dz = this.catPos[c].z - lz;
        const len = Math.hypot(dx, dz) || 1;
        this.catPos[c].x = THREE.MathUtils.clamp(this.catPos[c].x + (dx / len) * 6 * dt, -29, 29);
        this.catPos[c].z = THREE.MathUtils.clamp(this.catPos[c].z + (dz / len) * 6 * dt, -28, 25);
      } else {
        this.catPos[c].x += (this.catHome[c].x - this.catPos[c].x) * Math.min(1, dt * 0.5);
        this.catPos[c].z += (this.catHome[c].z - this.catPos[c].z) * Math.min(1, dt * 0.5);
      }
      this.dummy.position.set(this.catPos[c].x, 0, this.catPos[c].z);
      this.dummy.rotation.set(0, Math.atan2(this.catPos[c].x - this.catHome[c].x, this.catPos[c].z - this.catHome[c].z), 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); this.cats.setMatrixAt(c, this.dummy.matrix);
    }
    this.cats.instanceMatrix.needsUpdate = true;
  }
}
