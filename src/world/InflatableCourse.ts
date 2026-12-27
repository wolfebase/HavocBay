/**
 * S3621 - Inflatable Course, Sunset Shore splash rebuild at (262, 640).
 * Painted forecourt front (coral slide, pump house, SPLASH sign, parked
 * car) always visible; run-only merged vertex-coloured course, 8
 * instanced kids, 3 SharedInst hoops. 14:00-18:00, 90 s run, PAY.job
 * entry. Wet Chute: a ring only counts while the pump has wetted the
 * chute; a dry ring costs 10 s, 3 wet rings pay PAY.job, finish arch
 * still pays PAY.gig..PAY.score by time left. Work skipped > 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { props } from '../render/PropKit';

const CX = 262, CZ = 640, OPEN = 14, CLOSE = 18, RUN_TIME = 90, MAX_DIST = 300;
const WET_TIME = 28, PUMP_X = 254, PUMP_Z = 631;
const PAD_Z = 636, SLIDE_Z0 = 643.5, SLIDE_Z1 = 656, LAND_Z = 657, FINISH_Z = 666;
const RING_X = [-2, 0, 2], RING_Z = 661;
const CORAL = 0xd9705a, CORAL_D = 0xb8553f, WHITE = 0xf2ece0, SEA = 0x5f9a94, SEA_D = 0x4a7f79, DARK = 0x232a33;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class InflatableCourse implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private restRing!: InstHandle;
  private kids!: THREE.InstancedMesh;
  private fan!: THREE.Mesh;
  private tex: THREE.Texture[] = [];
  private hoops: InstHandle[] = [];
  private finishRing!: InstHandle;
  private base = 0;
  private running = false;
  private phase = 0; // 0 bounce pad, 1 slide, 2 rings, 3 finish
  private left = 0;
  private ringsHit = 0;
  private ringDone = [false, false, false];
  private dryPenalized = [false, false, false];
  private wetT = 0;
  private wetShown = false;
  private fellWarned = false;
  private wetMat = mats.unique({ color: 0x2fd8ff, emissive: 0x2fd8ff, emissiveIntensity: 0.2, roughness: 0.15, transparent: true, opacity: 0.9 });
  private water: THREE.Mesh | null = null;
  private lamps: THREE.Mesh[] = [];
  private frontMesh: THREE.Mesh | null = null;
  private car: ReturnType<Game['spawnVehicle']> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private kidPhase = new Float32Array(8);
  private kidX = new Float32Array(8);
  private kidZ = new Float32Array(8);
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3(1, 1, 1);
  private up = new THREE.Vector3(0, 1, 0);

  constructor(private game: Game) {
    (game as any).inflatable = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat */ }
    this.group.name = 'inflatable-course';
    this.group.visible = false;
    this.runGroup.name = 'inflatable-course-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    const kidSpots: [number, number][] = [[260.6, 635], [263.4, 635], [260.6, 637], [263.4, 637], [259, 648], [265, 648], [259.5, 659], [264.5, 659]];
    for (let i = 0; i < 8; i++) { this.kidX[i] = kidSpots[i][0]; this.kidZ[i] = kidSpots[i][1]; this.kidPhase[i] = i * 0.9; }
    this.buildFront();
    this.buildCourse();
    this.buildKids();
    this.buildHoops();
    this.restRing = inst.add('ring', { x: CX, y: this.base + 0.08, z: CZ, scale: 2.5, color: 0xd9705a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      this.car = game.spawnVehicle('sedan', new THREE.Vector3(271, this.base + 0.9, 632), -Math.PI / 2, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  dispose() {
    this.runGroup.traverse((o) => { const mesh = o as THREE.Mesh; if (mesh.geometry) mesh.geometry.dispose(); });
    this.frontMesh?.geometry.dispose();
    if (this.car && !(this.car as any).destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.hud?.remove(); this.hud = null;
    this.wetMat.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const tx of this.tex) tx.dispose(); this.tex.length = 0;
    for (const h of this.hoops) h.remove();
    this.restRing?.remove();
    this.finishRing?.remove();
    delete (this.game as any).inflatable;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  // Painted forecourt front, always visible: two front boards with a gap
  // for the entrance, turquoise/coral curb, and a pump house at the west.
  private buildFront() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    for (const bx of [256, 268]) {
      part(parts, new THREE.BoxGeometry(4.6, 2.2, 0.5), WHITE, bx, b + 1.1, 629.5);
      part(parts, new THREE.BoxGeometry(4.6, 0.45, 0.56), CORAL, bx, b + 2.0, 629.5);
      part(parts, new THREE.BoxGeometry(4.6, 0.28, 0.56), SEA, bx, b + 0.35, 629.5);
      part(parts, new THREE.BoxGeometry(0.5, 2.2, 0.5), CORAL, bx - 2.1, b + 1.1, 629.5);
      part(parts, new THREE.BoxGeometry(0.5, 2.2, 0.5), CORAL, bx + 2.1, b + 1.1, 629.5);
    }
    part(parts, new THREE.BoxGeometry(15, 0.14, 0.7), SEA, CX, b + 0.07, 627.8);
    part(parts, new THREE.BoxGeometry(15, 0.14, 0.7), CORAL, CX, b + 0.07, 631.2);
    // Pump house: dark shed, coral roof slab, white pipe, turquoise tank.
    part(parts, new THREE.BoxGeometry(3.4, 2.3, 2.6), DARK, PUMP_X, b + 1.15, PUMP_Z);
    part(parts, new THREE.BoxGeometry(3.9, 0.3, 3.1), CORAL, PUMP_X, b + 2.45, PUMP_Z);
    part(parts, new THREE.BoxGeometry(3.4, 0.35, 0.2), SEA, PUMP_X, b + 1.9, PUMP_Z - 1.35);
    part(parts, new THREE.CylinderGeometry(0.28, 0.28, 2.4, 10), WHITE, PUMP_X + 1.2, b + 1.2, PUMP_Z - 1.5, Math.PI / 2);
    part(parts, new THREE.CylinderGeometry(0.55, 0.55, 1.1, 12), SEA, PUMP_X - 1.0, b + 0.55, PUMP_Z + 1.6);
    part(parts, new THREE.CapsuleGeometry(0.18, 1.4, 4, 8), CORAL, PUMP_X - 1.0, b + 1.35, PUMP_Z + 1.6, 0, 0, Math.PI / 2);
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55 }));
    mesh.name = 'inflatable-front';
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false;
    this.frontMesh = mesh;
    this.group.add(mesh);
    props.add(this.group, 'sign', { x: 268, y: b, z: 628.6, rotY: Math.PI, text: 'SPLASH', color: 0xd9705a });
    props.add(this.group, 'lamp', { x: 270, z: 627.5 });
    props.add(this.group, 'stall', { x: 255, z: 634.5, rotY: Math.PI, text: 'SPLASH KIDS', color: 0x2f8f9a });
    props.add(this.group, 'desk', { x: 268, z: 634.5, rotY: Math.PI, text: 'PUMP' });
    props.add(this.group, 'barrels', { x: 253.2, z: 634.5 });
    props.add(this.group, 'cones', { x: 258, z: 627.2, rotY: Math.PI / 2 });
  }

  debug() {
    return { active: this.inWindow(), visible: this.group.visible, kids: 8, running: this.running, wet: this.wetT > 0, rings: this.ringsHit };
  }

  private inWindow() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }

  private buildCourse() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    // Under-mat: white rounded slab with coral edge capsules.
    part(parts, new THREE.BoxGeometry(11, 0.16, 42), WHITE, CX, b + 0.08, CZ + 8);
    for (const dz of [-21, 21]) part(parts, new THREE.CapsuleGeometry(0.28, 10.4, 4, 10), CORAL, CX, b + 0.14, CZ + 8 + dz, Math.PI / 2, 0, Math.PI / 2);
    for (const dx of [-5.5, 5.5]) part(parts, new THREE.CapsuleGeometry(0.28, 41.4, 4, 10), CORAL, CX + dx, b + 0.14, CZ + 8, Math.PI / 2);
    // Entrance: fat coral tube arch (two legs + top) with white seam rings.
    for (const dx of [-3.2, 3.2]) part(parts, new THREE.CapsuleGeometry(0.34, 2.6, 6, 12), CORAL, CX + dx, b + 1.6, 630.5);
    part(parts, new THREE.CapsuleGeometry(0.34, 6.4, 6, 12), CORAL, CX, b + 3.35, 630.5, Math.PI / 2, 0, Math.PI / 2);
    for (const dx of [-3.2, 3.2]) part(parts, new THREE.TorusGeometry(0.36, 0.06, 8, 16), CORAL_D, CX + dx, b + 2.6, 630.5);
    part(parts, new THREE.TorusGeometry(0.36, 0.06, 8, 16), CORAL_D, CX, b + 3.35, 630.5, 0, Math.PI / 2, 0);
    // Bounce pad: white cushion, coral capsule rim, darker seam lines.
    part(parts, new THREE.BoxGeometry(4, 0.55, 4), WHITE, CX, b + 0.45, PAD_Z);
    for (const dz of [-2.05, 2.05]) part(parts, new THREE.CapsuleGeometry(0.26, 3.5, 4, 10), CORAL, CX, b + 0.5, PAD_Z + dz, Math.PI / 2, 0, Math.PI / 2);
    for (const dx of [-2.05, 2.05]) part(parts, new THREE.CapsuleGeometry(0.26, 3.5, 4, 10), CORAL, CX + dx, b + 0.5, PAD_Z, Math.PI / 2);
    part(parts, new THREE.BoxGeometry(3.4, 0.05, 0.12), CORAL_D, CX, b + 0.74, PAD_Z);
    part(parts, new THREE.BoxGeometry(0.12, 0.05, 3.4), CORAL_D, CX, b + 0.74, PAD_Z);
    for (const dx of [-1.7, 1.7]) for (const dz of [-1.7, 1.7])
      part(parts, new THREE.SphereGeometry(0.3, 10, 8), CORAL, CX + dx, b + 0.85, PAD_Z + dz);
    // Slide platform + steps: rounded white blocks, coral rails.
    part(parts, new THREE.BoxGeometry(5, 2.4, 3.2), WHITE, CX, b + 1.2, 642.2);
    part(parts, new THREE.CapsuleGeometry(0.28, 4.4, 4, 10), CORAL, CX, b + 2.55, 642.2, Math.PI / 2, 0, Math.PI / 2);
    part(parts, new THREE.CapsuleGeometry(0.24, 2.7, 4, 10), CORAL, CX - 1.4, b + 2.4, 641.5, Math.PI / 2);
    for (let i = 0; i < 3; i++) part(parts, new THREE.CapsuleGeometry(0.3, 1.1, 4, 10), i % 2 ? CORAL : WHITE, CX - 1.4, b + 0.45 + i * 0.55, 639.6 - i * 0.4, Math.PI / 2, 0, Math.PI / 2);
    // Chute: white sloped deck with coral capsule side rails and seam lines.
    const slope = Math.atan2(2.3, 12);
    part(parts, new THREE.BoxGeometry(2.6, 0.28, 13.2), WHITE, CX, b + 1.28, 649.6, slope);
    for (const dx of [-1.45, 1.45]) part(parts, new THREE.CapsuleGeometry(0.24, 12.6, 4, 10), CORAL, CX + dx, b + 1.6, 649.6, slope);
    for (let i = 0; i < 4; i++) part(parts, new THREE.BoxGeometry(2.2, 0.04, 0.12), CORAL_D, CX, b + 1.42 - i * 0.55, 645.2 + i * 2.9, slope);
    part(parts, new THREE.CapsuleGeometry(0.3, 1.9, 4, 10), SEA, CX, b + 2.6, 643.4, Math.PI / 2, 0, Math.PI / 2);
    // Landing pad: sea-green cushion with white capsule rim.
    part(parts, new THREE.BoxGeometry(6, 0.3, 4.2), SEA, CX, b + 0.28, LAND_Z);
    for (const dz of [-2.1, 2.1]) part(parts, new THREE.CapsuleGeometry(0.22, 5.6, 4, 10), WHITE, CX, b + 0.34, LAND_Z + dz, Math.PI / 2, 0, Math.PI / 2);
    part(parts, new THREE.BoxGeometry(5.6, 0.05, 0.12), SEA_D, CX, b + 0.44, LAND_Z);
    // Ring wall: white with coral capsule top rail and seam.
    part(parts, new THREE.BoxGeometry(8.4, 3.2, 0.6), WHITE, CX, b + 1.6, RING_Z);
    part(parts, new THREE.CapsuleGeometry(0.3, 8.0, 4, 10), CORAL, CX, b + 3.35, RING_Z, Math.PI / 2, 0, Math.PI / 2);
    part(parts, new THREE.BoxGeometry(8.4, 0.08, 0.65), CORAL_D, CX, b + 2.2, RING_Z);
    for (const dx of [-3.9, 3.9]) part(parts, new THREE.CapsuleGeometry(0.2, 3.2, 4, 8), CORAL, CX + dx, b + 1.7, RING_Z);
    // Finish arch: one fat coral tube (legs + top) with white seam rings.
    for (const dx of [-3, 3]) part(parts, new THREE.CapsuleGeometry(0.32, 3.0, 6, 12), CORAL, CX + dx, b + 1.7, FINISH_Z);
    part(parts, new THREE.CapsuleGeometry(0.32, 5.6, 6, 12), CORAL, CX, b + 3.45, FINISH_Z, Math.PI / 2, 0, Math.PI / 2);
    for (const dx of [-3, 3]) part(parts, new THREE.TorusGeometry(0.34, 0.05, 8, 16), WHITE, CX + dx, b + 2.7, FINISH_Z);
    // Blower box with rounded top.
    part(parts, new THREE.BoxGeometry(2.4, 1.5, 2), DARK, CX - 6.2, b + 0.75, 646);
    part(parts, new THREE.CapsuleGeometry(0.6, 1.2, 4, 10), CORAL, CX - 6.2, b + 1.55, 646, 0, 0, Math.PI / 2);
    part(parts, new THREE.CylinderGeometry(0.7, 0.7, 0.25, 12), WHITE, CX - 6.2, b + 0.9, 647.05, Math.PI / 2);
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55 }));
    mesh.name = 'inflatable-course-kit';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    this.runGroup.add(mesh);
    const fanGeo = new THREE.CylinderGeometry(0.55, 0.55, 0.08, 14);
    fanGeo.rotateX(Math.PI / 2);
    this.fan = new THREE.Mesh(fanGeo, mats.std({ color: 0x222831, roughness: 0.4, metalness: 0.6 }));
    this.fan.position.set(CX - 6.2, b + 0.9, 647.2);
    this.fan.castShadow = false;
    this.fan.matrixAutoUpdate = false;
    this.runGroup.add(this.fan);
    // Chute water sheet + ring lamps share one unique emissive material.
    const waterGeo = new THREE.BoxGeometry(2.0, 0.04, 12.6);
    this.water = new THREE.Mesh(waterGeo, this.wetMat);
    this.water.position.set(CX, b + 1.52, 649.6);
    this.water.rotation.x = slope;
    this.water.visible = false;
    this.water.castShadow = false;
    this.runGroup.add(this.water);
    for (let i = 0; i < 3; i++) {
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), this.wetMat);
      lamp.position.set(CX + RING_X[i], b + 2.95, RING_Z - 0.45);
      lamp.castShadow = false;
      this.lamps.push(lamp);
      this.runGroup.add(lamp);
    }
    this.buildSigns(b);
  }

  private signTex(word: string, bg: string, fg: string): THREE.CanvasTexture {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 96;
    const g = cv.getContext('2d')!; g.fillStyle = bg; g.fillRect(0, 0, 512, 96);
    g.fillStyle = fg; g.font = '900 62px Arial,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(word, 256, 52);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; this.tex.push(t); return t;
  }
  private buildSigns(b: number) {
    // FINISH on the finish arch (run-only; the rest sign is SPLASH at 262, 640).
    for (const [word, z] of [['FINISH', FINISH_Z]] as const) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 0.86), mats.uniqueBasic({ map: this.signTex(word, '#d9705a', '#f2ece0') }));
      m.position.set(CX, b + 3.35, z - 0.38); m.rotation.y = Math.PI; m.castShadow = false; this.runGroup.add(m);
    }
  }

  private buildKids() {
    // merged body capsule + head sphere, vertex-coloured; one InstancedMesh
    const body = new THREE.CapsuleGeometry(0.26, 0.55, 4, 8); body.translate(0, 0.55, 0);
    const head = new THREE.SphereGeometry(0.24, 10, 8); head.translate(0, 1.32, 0);
    const hat = new THREE.ConeGeometry(0.28, 0.28, 8); hat.translate(0, 1.58, 0);
    const merged = mergeGeometries([tint(flat(body), CORAL), tint(flat(head), 0xffd9b0), tint(flat(hat), SEA)], false);
    if (!merged) return;
    this.kids = new THREE.InstancedMesh(merged, mats.std({ vertexColors: true, roughness: 0.8 }), 8);
    this.kids.name = 'inflatable-kids';
    this.kids.castShadow = false;
    this.kids.frustumCulled = false;
    this.kids.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.runGroup.add(this.kids);
  }

  private buildHoops() {
    for (let i = 0; i < 3; i++) {
      const h = inst.add('hoop', { x: CX + RING_X[i], y: this.base + 1.7, z: RING_Z - 0.45, scale: 1.1, rotY: 0, color: CORAL, owner: this.runGroup, visible: false });
      this.hoops.push(h);
    }
    this.finishRing = inst.add('ring', { x: CX, y: this.base + 0.08, z: FINISH_Z, scale: 3, color: CORAL, owner: this.runGroup, visible: false });
  }

  private setKid(i: number, x: number, y: number, z: number, squash: number) {
    this.v.set(x, y, z);
    this.q.setFromAxisAngle(this.up, Math.sin(this.game.time * 0.7 + this.kidPhase[i]) * 0.4);
    this.m.compose(this.v, this.q, this.s.set(1, squash, 1));
    this.kids.setMatrixAt(i, this.m);
  }

  private startRun() {
    const g = this.game;
    if (g.player.cash < PAY.job) { g.hud.toast('NOT ENOUGH CASH', `Entry is ${PAY.job} dollars`); return; }
    g.bus.emit('cash', { amount: -PAY.job, reason: 'inflatable course entry' });
    this.running = true; this.phase = 0; this.left = RUN_TIME; this.ringsHit = 0; this.fellWarned = false;
    this.ringDone = [false, false, false]; this.dryPenalized = [false, false, false];
    this.wetT = 0; this.wetShown = false;
    if (this.water) this.water.visible = false;
    this.wetMat.emissiveIntensity = 0.2;
    for (const h of this.hoops) { h.setVisible(false); h.setColor(CORAL); }
    this.finishRing.setVisible(true);
    const p = g.player;
    p.position.set(CX, this.base + 0.1, 631);
    p.velocity.set(0, 0, 0);
    p.facing = 0;
    g.hud.toast('BOUNCE, PUMP, SLIDE', `90 seconds - bounce, pump the chute wet, then slide and thread 3 wet rings`);
  }

  private endRun(pay: number, big: string, small: string) {
    this.running = false;
    this.wetT = 0; this.wetShown = false;
    if (this.water) this.water.visible = false;
    this.runGroup.visible = false;
    this.finishRing.setVisible(false);
    for (const h of this.hoops) h.setVisible(false);
    this.setHud('');
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'inflatable obstacle course' });
    this.game.hud.toast(big, small);
  }

  private pump() {
    if (!this.running) return;
    this.wetT = WET_TIME;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/splash_001.ogg', { volume: 0.5, position: new THREE.Vector3(PUMP_X, this.base + 1, PUMP_Z) });
    this.game.hud.toast('CHUTE WET!', `Rings count for ${WET_TIME} seconds - slide and thread them`);
  }

  private failFall() {
    const g = this.game;
    const p = g.player;
    p.position.set(CX, this.base + 0.1, 631);
    p.velocity.set(0, 0, 0);
    this.endRun(0, 'OFF THE SLIDE!', 'Entry lost - back to the pad. Run again when ready.');
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    const open = this.inWindow();
    const cam = g.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < MAX_DIST;
    this.group.visible = near;
    this.runGroup.visible = this.running;
    if (!open && this.running) this.endRun(0, 'COURSE CLOSED', 'The inflatables pack away at 18:00.');
    if (!near) return;
    const p = g.player, onFoot = !p.vehicle && !g.dead;

    if (open && onFoot && !this.running) {
      const dx = p.position.x - CX, dz = p.position.z - 631;
      if (dx * dx + dz * dz < 20.25) {
        const inter = (g as any).interact;
        if (inter && typeof inter.offer === 'function')
          inter.offer({ id: 'inflatable-course', x: CX, y: this.base + 1.2, z: 631, r: 4.5, priority: 4, label: `Run the inflatable course - ${PAY.job} dollars`, act: () => this.startRun() });
      }
    }

    if (!this.running) { this.setHud(''); return; }
    // Pump offer anywhere in the run: the pump is the chute.
    if (onFoot) {
      const pdx = p.position.x - PUMP_X, pdz = p.position.z - PUMP_Z;
      if (pdx * pdx + pdz * pdz < 20.25) {
        const inter = (g as any).interact;
        if (inter && typeof inter.offer === 'function')
          inter.offer({ id: 'inflatable-pump', x: PUMP_X, y: this.base + 1.2, z: PUMP_Z, r: 4.5, priority: 4, hold: 1, label: 'Pump the chute wet', act: () => this.pump() });
      }
    }
    if (this.wetT > 0) this.wetT -= dt;
    const wet = this.wetT > 0;
    if (wet !== this.wetShown) { this.wetShown = wet; if (this.water) this.water.visible = wet; }
    this.wetMat.emissiveIntensity = wet ? 1.2 + Math.sin(this.game.time * 6) * 0.5 : 0.2;
    // kids bounce (cheap sine, no allocation)
    if (!this.kids) return;
    for (let i = 0; i < 8; i++) {
      const ph = this.game.time * 3.1 + this.kidPhase[i];
      const hop = Math.abs(Math.sin(ph));
      const wx = this.kidX[i] + Math.sin(this.game.time * 0.5 + this.kidPhase[i] * 2) * 0.5;
      const wz = this.kidZ[i] + Math.cos(this.game.time * 0.4 + this.kidPhase[i]) * 0.4;
      this.setKid(i, wx, this.base + hop * 0.55, wz, 1 - hop * 0.18);
    }
    if (this.kids) this.kids.instanceMatrix.needsUpdate = true;
    this.fan.rotation.z += dt * 9;
    if (!onFoot) { this.endRun(0, 'RUN CANCELLED', 'You hopped in a car - the course waits.'); return; }
    this.left -= dt;
    if (this.left <= 0) { this.endRun(0, 'TIME UP!', '90 seconds gone - bounce faster next run.'); return; }
    if (Math.hypot(p.position.x - CX, p.position.z - CZ) > 42) { this.endRun(0, 'WANDERED OFF', 'Too far from the course - run over.'); return; }
    const px = p.position.x, pz = p.position.z, dx = px - CX;

    if (this.phase === 0) {
      if (pz >= PAD_Z - 2.2 && pz <= PAD_Z + 2.2 && Math.abs(dx) <= 2.2) {
        this.phase = 1;
        g.hud.toast('BOUNCED!', `Now pump the chute wet, then slide down`);
      }
    } else if (this.phase === 1) {
      if (pz >= SLIDE_Z0 && pz <= SLIDE_Z1 && Math.abs(dx) > 2.1 && !this.fellWarned) {
        this.fellWarned = true;
        this.failFall();
        return;
      }
      if (pz >= LAND_Z - 0.5 && pz <= LAND_Z + 2.2 && Math.abs(dx) <= 2.6) {
        this.phase = 2;
        g.hud.toast(wet ? 'SLID WET!' : 'SLID DRY!', wet ? `Thread all 3 rings while wet, then finish` : `Dry chute - rings cost 10 s, pump it first`);
      }
    } else if (this.phase === 2) {
      for (let i = 0; i < 3; i++) {
        if (!this.ringDone[i] && Math.abs(dx - RING_X[i]) < 0.95 && Math.abs(pz - (RING_Z - 0.45)) < 0.95) {
          if (!wet) {
            if (!this.dryPenalized[i]) {
              this.dryPenalized[i] = true;
              this.left -= 10;
              (g as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX + RING_X[i], this.base + 1.5, RING_Z) });
              g.hud.toast('DRY CHUTE!', `That ring cost 10 s - pump the chute wet`);
              if (this.left <= 0) { this.endRun(0, 'TIME UP!', '90 seconds gone - bounce faster next run.'); return; }
            }
            break;
          }
          this.ringDone[i] = true;
          this.hoops[i].setVisible(true);
          this.hoops[i].setColor(0x3cdc5a);
          this.ringsHit++;
          if (this.ringsHit >= 3) {
            g.bus.emit('cash', { amount: PAY.job, reason: '3 wet rings' });
            g.hud.toast('3 WET RINGS!', `+${PAY.job} dollars - sprint the finish arch`);
            this.phase = 3;
          } else {
            g.hud.toast('WET RING THREADED!', `${this.ringsHit}/3 wet rings`);
          }
          break;
        }
      }
    } else if (this.phase === 3) {
      if (pz >= FINISH_Z - 0.6 && Math.abs(dx) <= 3) {
        const pay = PAY.gig + Math.round((PAY.score - PAY.gig) * (this.left / RUN_TIME));
        this.endRun(pay, 'COURSE CLEARED!', `+${pay} dollars with ${Math.ceil(this.left)} s to spare`);
        return;
      }
    }
    this.setHud(wet ? `WET ${Math.ceil(this.wetT)}s - ${this.ringsHit}/3 wet rings - ${Math.ceil(this.left)}s left` : `DRY CHUTE - pump it - ${this.ringsHit}/3 rings - ${Math.ceil(this.left)}s left`);
    // show + pulse the unhit hoops so the run reads at a glance
    if (this.phase === 2) {
      const pulse = 1.1 + Math.sin(this.game.time * 6) * 0.08;
      for (let i = 0; i < 3; i++) if (!this.ringDone[i]) this.hoops[i].set(CX + RING_X[i], this.base + 1.7, RING_Z - 0.45, pulse).setVisible(true);
    }
    this.finishRing.set(CX, this.base + 0.08, FINISH_Z, 3 + Math.sin(this.game.time * 4) * 0.3);
  }
}
