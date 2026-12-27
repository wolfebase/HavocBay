/**
 * S214 - Havoc Bay airport PBR realism upgrade. Never rebuilds the airfield
 * (Landmarks.ts owns the runway, taxiway, terminal and colliders): this
 * system re-skins the flat surfaces with PBR patch planes sampled in world
 * space (runway/taxiway from the local CC0 asphalt_02 set, apron from
 * concrete_floor_02, jet bridges from painted_metal_shutter - all Poly Haven
 * CC0, already credited in docs/CREDITS.md), paints runway/taxiway markings
 * in the shader, darkens and sheens when wet (globalUniforms.uWet) and
 * glows the markings at night (uNight), fading out beyond 150 m. Procedural
 * fallback: if the texture probe fails the patch layer hides and the
 * procedural airfield underneath still works.
 * DO: hold E at any of 6 apron debris spots for 3 s to clear it
 * (40-90 dollars, clear for 20 real minutes, re-blocked overnight); press E
 * at a jet bridge for a 5-minute marshalling shift - guide 4 marked ground
 * vehicles in order (hold E for 2 s each, a wrong vehicle resets it).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { mats } from '../render/Mats';
import { RUNWAY } from './Layout';
import type { Game, System } from '../core/Game';

const CHUNK = 128;
const FADE_NEAR = 120, FADE_FAR = 150;
const HOLD_T = 3, CLEAR_T = 1200, N_DEBRIS = 6;
const TW_X = RUNWAY.x + RUNWAY.w / 2 + 40; // 763, from Landmarks.ts
const TERM_X = TW_X + 70; // 833
const BRIDGES = [140, 170, 230, 260];
const SHIFT_T = 300, GUIDE_T = 2;

function tex(base: string, kind: string, srgb: boolean): THREE.Texture {
  return Assets.texture(`assets/textures/${base}/${base}_${kind}_1k.jpg`, { srgb, aniso: 4 });
}

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

/** Flat patch plane at height y, world-UV tiled every 4 m. */
function patchGeo(cx: number, z0: number, z1: number, width: number, y: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(width, z1 - z0);
  g.rotateX(-Math.PI / 2);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * width / 4, uv.getY(i) * (z1 - z0) / 4);
  g.translate(cx, y, (z0 + z1) / 2);
  return g;
}

export class AirportPbr implements System {
  private root = new THREE.Group();
  private chunks: THREE.Mesh[] = [];
  private debris!: THREE.InstancedMesh;
  private debrisSpots: { x: number; z: number; clearedUntil: number }[] = [];
  private lights!: THREE.InstancedMesh;
  private carts!: THREE.InstancedMesh;
  private cartState = Array.from({ length: 6 }, (_, i) => ({ x: 782 + i * 5, z: 135 + i * 25, dir: i % 2 ? -1 : 1, speed: 3 + i * 0.3 }));
  private shiftTrucks!: THREE.InstancedMesh;
  private marker!: THREE.Mesh;
  private built = false;
  private texturesOk = true;
  private holdT = 0;
  private holdIdx = -1;
  private prevTod = -1;
  private shiftOn = false;
  private shiftT = 0;
  private shiftIdx = 0;
  private guideT = 0;
  private hint = document.createElement('div');
  private readonly dummy = new THREE.Object3D();
  private readonly truckSpots = [
    { x: 735, z: 155 }, { x: 752, z: 155 }, { x: 769, z: 155 }, { x: 786, z: 155 },
  ];

  constructor(private game: Game) {
    (game as any).airportPbr = this;
    this.root.name = 'airport-pbr';
    this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try {
      this.buildPatches();
      this.buildBridges();
      this.buildLights();
      this.buildCarts();
      this.buildDebris();
      this.buildShiftTrucks();
    } catch { this.texturesOk = false; }
    fetch('/assets/textures/asphalt_02/asphalt_02_diff_1k.jpg')
      .then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; })
      .catch(() => { this.texturesOk = false; });
  }

  debug() {
    return {
      active: this.root.visible, visible: this.root.visible,
      patches: this.chunks.length, debris: this.debrisSpots.filter((d) => this.game.time >= d.clearedUntil).length,
      shift: this.shiftOn ? this.shiftIdx : -1, carts: this.cartState.length,
      texturesOk: this.texturesOk, wet: +globalUniforms.uWet.value.toFixed(2),
    };
  }

  private makeMaterial(base: string, markings: boolean): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      map: tex(base, 'diff', true), normalMap: tex(base, 'nor_gl', false),
      roughnessMap: tex(base, 'rough', false), roughness: 1, metalness: 0.05,
      transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    mat.onBeforeCompile = (s) => {
      s.uniforms.uWet = globalUniforms.uWet;
      s.uniforms.uNight = globalUniforms.uNight;
      s.vertexShader = 'varying vec3 vHbW;\n' + s.vertexShader
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vHbW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      const mark = markings ? `
        float dxr = abs(vHbW.x - ${RUNWAY.x.toFixed(1)});
        float fromEnd = min(vHbW.z - ${RUNWAY.z0.toFixed(1)}, ${RUNWAY.z1.toFixed(1)} - vHbW.z);
        float mark = 0.0; vec3 markCol = vec3(1.0, 0.95, 0.85);
        if (dxr < ${(RUNWAY.w / 2).toFixed(1)}) {
          mark += step(abs(dxr - ${(RUNWAY.w / 2 - 1.2).toFixed(1)}), 0.35);
          mark += step(abs(dxr), 0.3) * step(0.45, fract(vHbW.z / 50.0)) * step(60.0, fromEnd);
          mark += step(fromEnd, 30.0) * step(4.0, fromEnd) * step(0.5, fract(dxr / 3.6)) * step(dxr, ${(RUNWAY.w / 2 - 3).toFixed(1)});
          mark += step(abs(fromEnd - 150.0), 22.0) * step(abs(dxr - 8.0), 2.2);
          mark += step(abs(fromEnd - 36.0), 0.5) * step(dxr, ${(RUNWAY.w / 2 - 1.2).toFixed(1)});
        } else if (abs(vHbW.x - ${TW_X.toFixed(1)}) < 10.0) {
          mark += step(abs(vHbW.x - ${TW_X.toFixed(1)}), 0.25);
          mark += step(abs(abs(vHbW.x - ${TW_X.toFixed(1)}) - 9.2), 0.2);
          markCol = vec3(0.95, 0.75, 0.15);
        }
        diffuseColor.rgb = mix(diffuseColor.rgb, markCol * (0.85 + 0.45 * uNight), clamp(mark, 0.0, 1.0) * 0.9);` : '';
      s.fragmentShader = 'varying vec3 vHbW;\nuniform float uWet;\nuniform float uNight;\n' + s.fragmentShader
        .replace('#include <color_fragment>', `#include <color_fragment>
          diffuseColor.rgb *= 1.0 - 0.35 * uWet;
          diffuseColor.rgb *= 1.0 + 0.12 * uNight;
          ${mark}
          diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW));`);
    };
    return mat;
  }

  private buildPatches() {
    const mat = this.makeMaterial('asphalt_02', true);
    for (let z0 = RUNWAY.z0; z0 < RUNWAY.z1 - 0.1; z0 += CHUNK) {
      const z1 = Math.min(RUNWAY.z1, z0 + CHUNK);
      const parts: THREE.BufferGeometry[] = [
        patchGeo(RUNWAY.x, z0, z1, RUNWAY.w, 0.09),
      ];
      const tz0 = Math.max(z0, RUNWAY.z0 + 40), tz1 = Math.min(z1, RUNWAY.z1 - 40);
      if (tz1 > tz0) parts.push(patchGeo(TW_X, tz0, tz1, 20, 0.09));
      for (const z of [RUNWAY.z0 + 40, (RUNWAY.z0 + RUNWAY.z1) / 2, RUNWAY.z1 - 40]) {
        if (z > z0 - 9 && z < z1 + 9) parts.push(patchGeo(RUNWAY.x + RUNWAY.w / 2 + 15.5, z - 9, z + 9, 51, 0.09));
      }
      const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mat);
      mesh.name = `airport-pbr-${Math.round(z0)}`;
      mesh.renderOrder = 3;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.root.add(mesh);
      this.chunks.push(mesh);
    }
    // Apron in front of the terminal (west face at TERM_X - 15).
    const apron = new THREE.Mesh(patchGeo(TERM_X - 32.5, 125, 275, 45, 0.09), this.makeMaterial('concrete_floor_02', false));
    apron.name = 'airport-pbr-apron';
    apron.renderOrder = 3;
    apron.receiveShadow = true;
    apron.frustumCulled = false;
    apron.visible = false;
    this.root.add(apron);
    this.chunks.push(apron);
    this.built = true;
  }

  private buildBridges() {
    const parts: THREE.BufferGeometry[] = [];
    for (const z of BRIDGES) {
      parts.push(paint(new THREE.BoxGeometry(26, 2.2, 3).translate(805, 6, z), 0xb8bcc2));
      parts.push(paint(new THREE.BoxGeometry(4, 2.6, 4).translate(790, 6, z), 0x8f96a0));
      parts.push(paint(new THREE.BoxGeometry(0.5, 6, 0.5).translate(800, 3, z), 0x6a7078));
      parts.push(paint(new THREE.BoxGeometry(0.5, 6, 0.5).translate(812, 3, z), 0x6a7078));
      parts.push(paint(new THREE.BoxGeometry(26, 0.4, 3.4).translate(805, 7.3, z), 0x3c4a58));
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.6 }));
    mesh.name = 'airport-pbr-jetbridges';
    mesh.castShadow = true;
    this.root.add(mesh);
  }

  private buildLights() {
    const spots: { x: number; z: number; col: number }[] = [];
    for (const x of [RUNWAY.x - 18, RUNWAY.x - 6, RUNWAY.x + 6, RUNWAY.x + 18]) {
      spots.push({ x, z: RUNWAY.z0 - 1, col: 0x2eff6a });
      spots.push({ x, z: RUNWAY.z1 + 1, col: 0xff4030 });
    }
    this.lights = new THREE.InstancedMesh(new THREE.BoxGeometry(0.6, 0.9, 0.6), mats.uniqueBasic({ color: 0xffffff }) /* tinted by night below: own copy */, spots.length);
    this.lights.name = 'airport-pbr-threshold-lights';
    this.lights.frustumCulled = false;
    const col = new THREE.Color();
    spots.forEach((s, i) => {
      this.dummy.position.set(s.x, 0.45, s.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.lights!.setMatrixAt(i, this.dummy.matrix);
      this.lights!.setColorAt(i, col.setHex(s.col));
    });
    this.root.add(this.lights);
  }

  private buildCarts() {
    const parts: THREE.BufferGeometry[] = [
      paint(new THREE.BoxGeometry(3.2, 0.8, 1.8).translate(0, 0.5, 0), 0x5a6570),
      paint(new THREE.BoxGeometry(2.4, 0.7, 1.5).translate(-0.2, 1.25, 0), 0xd8d2c4),
      paint(new THREE.BoxGeometry(1.1, 0.9, 1.6).translate(1.2, 1.2, 0), 0xb03028),
      paint(new THREE.BoxGeometry(2.9, 0.3, 1.5).translate(0, 1.95, 0), 0x8a6a3a),
    ];
    this.carts = new THREE.InstancedMesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.8 }), 6);
    this.carts.name = 'airport-pbr-carts';
    this.carts.castShadow = true;
    this.carts.frustumCulled = false;
    this.root.add(this.carts);
    this.cartState.forEach((c, i) => {
      this.dummy.position.set(c.x, 0.1, c.z);
      this.dummy.rotation.set(0, c.dir > 0 ? 0 : Math.PI, 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.carts.setMatrixAt(i, this.dummy.matrix);
    });
    this.carts.instanceMatrix.needsUpdate = true;
  }

  private buildDebris() {
    const parts: THREE.BufferGeometry[] = [
      paint(new THREE.BoxGeometry(1.6, 0.9, 1.1).translate(0, 0.45, 0), 0x8a6a3a),
      paint(new THREE.BoxGeometry(1.1, 0.7, 0.9).translate(0.7, 1.15, 0.3), 0xb03028),
      paint(new THREE.BoxGeometry(0.9, 0.6, 0.8).translate(-0.6, 1.1, -0.2), 0x4a5a68),
    ];
    this.debris = new THREE.InstancedMesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.8 }), N_DEBRIS);
    this.debris.name = 'airport-pbr-debris';
    this.debris.castShadow = true;
    this.debris.frustumCulled = false;
    const zs = [145, 165, 185, 215, 235, 255];
    for (let i = 0; i < N_DEBRIS; i++) {
      this.debrisSpots.push({ x: 792 + (i % 2 ? 10 : -8), z: zs[i], clearedUntil: 0 });
      this.setDebris(i, true);
    }
    this.root.add(this.debris);
  }

  private setDebris(i: number, show: boolean) {
    const d = this.debrisSpots[i];
    this.dummy.position.set(d.x, 0.1, d.z);
    this.dummy.rotation.set(0, i * 0.7, 0);
    this.dummy.scale.setScalar(show ? 1 : 0.001);
    this.dummy.updateMatrix();
    this.debris.setMatrixAt(i, this.dummy.matrix);
    this.debris.instanceMatrix.needsUpdate = true;
  }

  private buildShiftTrucks() {
    const parts: THREE.BufferGeometry[] = [
      paint(new THREE.BoxGeometry(2, 1.6, 1.9).translate(2.6, 1.1, 0), 0xe8e2d4),
      paint(new THREE.BoxGeometry(5, 1.8, 2).translate(-1, 1.2, 0), 0x2e6db0),
      paint(new THREE.BoxGeometry(5.4, 0.5, 2.2).translate(0, 0.35, 0), 0x333333),
    ];
    this.shiftTrucks = new THREE.InstancedMesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.7 }), 4);
    this.shiftTrucks.name = 'airport-pbr-ground-vehicles';
    this.shiftTrucks.castShadow = true;
    this.shiftTrucks.frustumCulled = false;
    this.root.add(this.shiftTrucks);
    this.marker = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.12, 6, 24), mats.basic({ color: 0xffd25a, transparent: true, opacity: 0.9 }));
    this.marker.rotation.x = -Math.PI / 2;
    this.marker.visible = false;
    this.root.add(this.marker);
    this.layoutTrucks();
  }

  private layoutTrucks() {
    this.truckSpots.forEach((s, i) => {
      const target = this.shiftOn && i === this.shiftIdx;
      this.dummy.position.set(s.x, 0.1, s.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.setScalar(target ? 1.12 : 1);
      this.dummy.updateMatrix();
      this.shiftTrucks.setMatrixAt(i, this.dummy.matrix);
    });
    this.shiftTrucks.instanceMatrix.needsUpdate = true;
    if (this.shiftOn) {
      this.marker.position.set(this.truckSpots[this.shiftIdx].x, 0.3, this.truckSpots[this.shiftIdx].z);
      this.marker.visible = true;
    } else this.marker.visible = false;
  }

  private updateDebris(dt: number) {
    const p = this.game.player.position;
    let near = -1;
    for (let i = 0; i < N_DEBRIS; i++) {
      const d = this.debrisSpots[i];
      if (this.game.time < d.clearedUntil) continue;
      if (Math.hypot(p.x - d.x, p.z - d.z) < 3.2) { near = i; break; }
    }
    if (near >= 0) (this.game as any).interact?.line?.('Clear the debris', HOLD_T);
    if (near < 0 || !this.game.input.down('KeyE')) {
      this.holdT = 0; this.holdIdx = -1;
      if (!this.shiftOn) this.hint.style.opacity = '0';
      return;
    }
    if (near !== this.holdIdx) { this.holdIdx = near; this.holdT = 0; }
    this.holdT += dt;
    this.hint.style.opacity = '1';
    this.hint.textContent = `CLEARING DEBRIS ... ${Math.min(HOLD_T, this.holdT).toFixed(1)} / ${HOLD_T}s - HOLD E`;
    if (this.holdT >= HOLD_T) {
      const d = this.debrisSpots[near];
      d.clearedUntil = this.game.time + CLEAR_T;
      this.setDebris(near, false);
      const pay = 40 + Math.floor(Math.random() * 6) * 10;
      this.game.bus.emit('cash', { amount: pay, reason: 'Airport debris cleared' });
      this.game.bus.emit('toast', { big: 'DEBRIS CLEARED', small: `+${pay} dollars - spot stays clear for 20 minutes` });
      this.holdT = 0; this.holdIdx = -1;
      this.hint.style.opacity = '0';
    }
  }

  private updateShift(dt: number) {
    const p = this.game.player.position;
    if (!this.shiftOn) {
      const nearBridge = BRIDGES.some((z) => Math.hypot(p.x - (TERM_X - 17), p.z - z) < 5);
      if (nearBridge) (this.game as any).interact?.line?.('Start a marshalling shift');
      if (nearBridge && this.game.input.pressed('KeyE')) {
        this.shiftOn = true; this.shiftT = SHIFT_T; this.shiftIdx = 0; this.guideT = 0;
        this.layoutTrucks();
        this.game.bus.emit('toast', { big: 'MARSHALLING SHIFT', small: 'Guide 4 ground vehicles in order - hold E at each' });
      }
      return;
    }
    this.shiftT -= dt;
    if (this.shiftT <= 0) {
      this.shiftOn = false; this.layoutTrucks();
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'Out of time - no pay' });
      return;
    }
    const near = this.truckSpots.findIndex((s) => Math.hypot(p.x - s.x, p.z - s.z) < 4);
    if (near >= 0) (this.game as any).interact?.line?.('Guide the vehicle', GUIDE_T);
    if (near < 0 || !this.game.input.down('KeyE')) {
      this.guideT = 0;
      this.hint.style.opacity = '1';
      this.hint.textContent = `MARSHALLING ${this.shiftIdx + 1}/4 - ${Math.ceil(this.shiftT)}s LEFT - GO TO THE GOLD RING`;
      return;
    }
    this.guideT += dt;
    if (near === this.shiftIdx) {
      this.hint.style.opacity = '1';
      this.hint.textContent = `GUIDING VEHICLE ... ${Math.min(GUIDE_T, this.guideT).toFixed(1)} / ${GUIDE_T}s - HOLD E`;
      if (this.guideT >= GUIDE_T) {
        this.guideT = 0;
        this.shiftIdx++;
        if (this.shiftIdx >= 4) {
          this.shiftOn = false;
          const pay = 120 + Math.floor(this.shiftT / SHIFT_T * 130);
          this.game.bus.emit('cash', { amount: pay, reason: 'Marshalling shift complete' });
          this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `+${pay} dollars` });
          this.layoutTrucks();
        } else this.layoutTrucks();
      }
    } else {
      this.guideT = 0;
      this.hint.style.opacity = '1';
      this.hint.textContent = 'WRONG VEHICLE - GUIDE THE GOLD RING';
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod > tod) {
      for (let i = 0; i < N_DEBRIS; i++) {
        if (this.debrisSpots[i].clearedUntil > 0) { this.debrisSpots[i].clearedUntil = 0; this.setDebris(i, true); }
      }
    }
    this.prevTod = tod;
    if (!this.built) {
      try { this.buildPatches(); } catch { this.texturesOk = false; }
    }
    const cam = this.game.gfx.camera.position;
    const p = this.game.player.position;
    const nearCam = Math.hypot(cam.x - 770, cam.z - 200) < 620;
    const nearPlayer = Math.hypot(p.x - 770, p.z - 200) < 600;
    if (this.built && this.texturesOk) {
      for (const m of this.chunks) {
        const zc = m.name === 'airport-pbr-apron' ? 200 : Number(m.name.slice(13)) + CHUNK / 2;
        m.visible = Math.hypot(cam.x - 700, cam.z - zc) < 320;
      }
      this.root.visible = nearCam || nearPlayer;
    } else this.root.visible = false;
    if (!nearPlayer || !this.texturesOk) {
      if (!nearPlayer) { this.hint.style.opacity = '0'; this.holdT = 0; this.holdIdx = -1; this.guideT = 0; }
      return;
    }
    // Threshold lights breathe with the night; carts shuffle on the apron.
    (this.lights.material as THREE.MeshBasicMaterial).color.setScalar(0.25 + globalUniforms.uNight.value * 1.1);
    for (const c of this.cartState) {
      c.x += c.dir * c.speed * dt;
      if (c.x > 812) { c.x = 812; c.dir = -1; } else if (c.x < 782) { c.x = 782; c.dir = 1; }
    }
    this.cartState.forEach((c, i) => {
      this.dummy.position.set(c.x, 0.1, c.z);
      this.dummy.rotation.set(0, c.dir > 0 ? 0 : Math.PI, 0);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.carts.setMatrixAt(i, this.dummy.matrix);
    });
    this.carts.instanceMatrix.needsUpdate = true;
    if (this.marker.visible) this.marker.scale.setScalar(1 + 0.12 * Math.sin(this.game.time * 6));
    this.updateShift(dt);
    if (!this.shiftOn) this.updateDebris(dt);
  }
}
