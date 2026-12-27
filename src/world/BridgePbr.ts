/**
 * S206 - Fortuna Bridge PBR realism upgrade. Never rebuilds the structure
 * (Bridge.ts owns the deck, towers, cables and colliders): this system adds
 * one merged PBR patch mesh per 128 m chunk (never over the driving deck: the road with
 * its asphalt, wet look and lane lines is RuralRoads' highway ribbon) over the two
 * girder fascias, cable stays and tower bands, sampled from the same GRADED
 * 'Fortuna Bridge' profile Bridge.ts uses. Painted-steel / concrete CC0 sets
 * (Poly Haven, 1k) with world-scaled UVs, wet-darkening and a night sheen
 * tied to globalUniforms.uWet / uNight, fading out beyond 120 m. If the
 * textures fail to load the patch layer hides and the procedural bridge
 * underneath still works.
 * DO: hold E at any of 6 marked deck debris spots for 3 s to clear it
 * (40-90 dollars, clear for 20 real minutes, re-blocked overnight); a vehicle
 * crossing the wet deck over 0.8 m of standing water sprays foam.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { GRADED } from './Heightfield';
import { BRIDGE as B } from './IslandLayout';
import { sprayMaterial } from '../fx/Spray';
import { canvasTex } from './Materials';
import type { Game, System } from '../core/Game';

const CHUNK = 128;
const FADE_NEAR = 120, FADE_FAR = 150;
const HOLD_T = 3, CLEAR_T = 1200, N_DEBRIS = 6;
const FOAM_N = 240;

function tex(name: string, kind: string, srgb: boolean): THREE.Texture {
  return Assets.texture(`assets/textures/bridge/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 });
}

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

/** Slope-aligned geometry between two deck points at lateral offset lat. */
function segGeo(z0: number, z1: number, lat: number, deckY: (z: number) => number, w: number, h: number, hex: number): THREE.BufferGeometry {
  const y0 = deckY(z0), y1 = deckY(z1);
  const dir = new THREE.Vector3(0, y1 - y0, z1 - z0);
  const len = dir.length();
  dir.normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const g = new THREE.BoxGeometry(w, h, len + 0.04);
  g.translate(0, -h / 2, 0);
  g.applyQuaternion(q);
  g.translate(B.x + lat, (y0 + y1) / 2, (z0 + z1) / 2);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 3, uv.getY(i) * 3);
  return paint(g, hex);
}

/** Cable stay on one side of the deck: tower-leg saddle (top) to the main-cable plane at the girder edge (bottom).
 * Both ends stay at |lat| >= B.cable (13.6 m, outside the girder/parapet), so the stay never crosses the lanes. */
function stayGeo(z: number, towerZ: number, side: number, deckY: (z: number) => number): THREE.BufferGeometry {
  const a = new THREE.Vector3(B.x + side * B.cable, deckY(z) + 1.2, z);
  const b = new THREE.Vector3(B.x + side * B.leg, B.towerTop, towerZ);
  const dir = b.clone().sub(a);
  const len = dir.length();
  dir.normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  const g = new THREE.BoxGeometry(0.15, len, 0.15);
  g.applyQuaternion(q);
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  const uv = g.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 2, uv.getY(i) * len / 4);
  return paint(g, 0x6f9a94);
}

export class BridgePbr implements System {
  private root = new THREE.Group();
  private chunks: THREE.Mesh[] = [];
  private debris!: THREE.InstancedMesh;
  private debrisSpots: { x: number; y: number; z: number; clearedUntil: number }[] = [];
  private foam!: THREE.Points;
  private foamPos = new Float32Array(FOAM_N * 3);
  private foamVel = new Float32Array(FOAM_N * 3);
  private foamLife = new Float32Array(FOAM_N);
  private foamCursor = 0;
  private deckY: ((z: number) => number) | null = null;
  private built = false;
  private signBuilt = false;
  private texturesOk = true;
  private holdT = 0;
  private holdIdx = -1;
  private prevTod = -1;
  private hint = document.createElement('div');
  private readonly dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).bridgePbr = this;
    this.root.name = 'bridge-pbr';
    this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try {
      this.buildDebris();
      this.buildFoam();
      this.buildPatches();
      this.buildSouthSign();
      for (let i = 0; i < N_DEBRIS; i++) this.setDebris(i, this.game.time >= this.debrisSpots[i].clearedUntil);
    } catch { this.texturesOk = false; }
    fetch('/assets/textures/bridge/painted_metal_shutter_diff_1k.jpg')
      .then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; })
      .catch(() => { this.texturesOk = false; });
  }

  debug() {
    return {
      active: this.built && this.root.visible, visible: this.root.visible,
      patches: this.chunks.length, debris: this.debrisSpots.filter((d) => this.game.time >= d.clearedUntil).length,
      texturesOk: this.texturesOk, wet: +globalUniforms.uWet.value.toFixed(2),
    };
  }

  private makePatchMaterial(): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      map: tex('painted_metal_shutter', 'diff', true),
      normalMap: tex('painted_metal_shutter', 'nor_gl', false),
      roughnessMap: tex('painted_metal_shutter', 'rough', false),
      vertexColors: true, roughness: 1, metalness: 0.25,
      transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    mat.onBeforeCompile = (s) => {
      s.uniforms.uWet = globalUniforms.uWet;
      s.uniforms.uNight = globalUniforms.uNight;
      s.vertexShader = 'varying vec3 vHbW;\n' + s.vertexShader
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\n vHbW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      s.fragmentShader = 'varying vec3 vHbW;\nuniform float uWet;\nuniform float uNight;\n' + s.fragmentShader
        .replace('#include <color_fragment>', `#include <color_fragment>
          diffuseColor.rgb *= 1.0 - 0.35 * uWet;
          diffuseColor.rgb *= 1.0 + 0.18 * uNight * (0.5 + 0.5 * sin(vHbW.x * 2.1 + vHbW.z * 1.7));
          diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW));`);
    };
    return mat;
  }

  private buildPatches() {
    const road = GRADED.find((g) => g.def.name === 'Fortuna Bridge');
    if (!road || road.pts.length < 2) return;
    const zs = road.pts.map((p) => p[1]), ys = road.y;
    const deckY = (z: number) => {
      if (z <= zs[0]) return ys[0];
      const i = Math.min(zs.length - 2, Math.max(0, Math.floor((z - zs[0]) / 4)));
      const t = Math.min(1, Math.max(0, (z - zs[i]) / (zs[i + 1] - zs[i])));
      return ys[i] + (ys[i + 1] - ys[i]) * t;
    };
    this.deckY = deckY;
    const mat = this.makePatchMaterial();
    for (let z0 = B.z0; z0 < B.zEnd - 0.1; z0 += CHUNK) {
      const z1 = Math.min(B.zEnd, z0 + CHUNK);
      const parts: THREE.BufferGeometry[] = [];
      for (let z = z0; z < z1 - 0.1; z += 16) {
        const a = Math.max(z, B.z0), b = Math.min(z + 16, B.zEnd);
        if (b - a < 1) continue;
        parts.push(segGeo(a, b, B.girder - 0.35, deckY, 0.5, 2.2, 0x9aa2a8));
        parts.push(segGeo(a, b, -(B.girder - 0.35), deckY, 0.5, 2.2, 0x9aa2a8));
      }
      for (const tz of [B.towerN, B.towerS]) {
        if (tz < z0 || tz > z1) continue;
        // a band round each tower leg (4.0 x 6.6 m there), never across the deck: one box over the full width hid every car behind it
        for (const side of [-1, 1]) {
          const band = new THREE.BoxGeometry(4.2, 4, 6.8);
          band.translate(B.x + side * B.leg, deckY(tz) + 2, tz);
          parts.push(paint(band, 0xc9c2b4));
        }
        for (const off of [-128, -96, -64, -32, 32, 64, 96, 128]) {
          const zz = tz + off;
          if (zz >= z0 && zz <= z1 && zz > B.anchorN && zz < B.anchorS) for (const side of [-1, 1]) parts.push(stayGeo(zz, tz, side, deckY));
        }
      }
      if (!parts.length) continue;
      const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mat);
      mesh.name = `bridge-pbr-${Math.round(z0)}`;
      mesh.renderOrder = 3;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.root.add(mesh);
      this.chunks.push(mesh);
    }
    this.built = true;
    for (const d of this.debrisSpots) d.y = deckY(d.z);
  }

  /** The bridge's only name sign: one FORTUNA BRIDGE panel on the south (island) anchorage housing,
   * facing the city approach. No sign at the north anchor, on the towers, or over the deck:
   * direction gantries belong to BridgeGantry and the deck itself to Bridge.ts. The panel sits on
   * the housing face (off the deck and the walkway), so nothing blocks the 2 m walkway. */
  private buildSouthSign() {
    if (this.signBuilt || !this.deckY) return;
    const y = this.deckY(B.anchorS);
    const hx = B.x - (B.girder + 4.6); // west anchorage housing centre (housing spans anchorS +/- 17)
    const tex = canvasTex(1024, 272, (g) => {
      g.fillStyle = '#0d5a34'; g.fillRect(0, 0, 1024, 272);
      g.strokeStyle = '#f2f2ea'; g.lineWidth = 8; g.strokeRect(12, 12, 1000, 248);
      g.fillStyle = '#f2f2ea'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = 'bold 104px "Arial Narrow", Arial, sans-serif';
      g.fillText('FORTUNA BRIDGE', 512, 108);
      g.font = '50px "Arial Narrow", Arial, sans-serif';
      g.fillText('ISLA FORTUNA  ·  HAVOC BAY', 512, 202);
    });
    const back = new THREE.Mesh(new THREE.BoxGeometry(11.2, 3.1, 0.12),
      new THREE.MeshStandardMaterial({ color: 0x9aa2a8, metalness: 0.7, roughness: 0.45 }));
    back.position.set(hx, y + 3.4, B.anchorS - 17.02);
    back.matrixAutoUpdate = false; back.updateMatrix();
    const face = new THREE.Mesh(new THREE.PlaneGeometry(11, 2.9),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55 }));
    face.position.set(hx, y + 3.4, B.anchorS - 17.1);
    face.rotation.y = Math.PI; // face -z, toward the city approach
    face.matrixAutoUpdate = false; face.updateMatrix();
    back.name = 'bridge-pbr-south-sign-backing'; face.name = 'bridge-pbr-south-sign';
    this.root.add(back, face);
    this.signBuilt = true;
  }

  private buildDebris() {
    const zs = [620, 840, 1060, 1280, 1500, 1720];
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(new THREE.BoxGeometry(1.6, 0.9, 1.1).translate(0, 0.45, 0), 0x8a6a3a));
    parts.push(paint(new THREE.BoxGeometry(1.1, 0.7, 0.9).translate(0.7, 1.15, 0.3), 0xb03028));
    parts.push(paint(new THREE.BoxGeometry(0.9, 0.6, 0.8).translate(-0.6, 1.1, -0.2), 0x4a5a68));
    const geo = mergeGeometries(parts, false)!;
    this.debris = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }), N_DEBRIS);
    this.debris.name = 'bridge-pbr-debris';
    this.debris.castShadow = true;
    this.debris.frustumCulled = false;
    // Lateral placement (m from B.x): highway road half B.half = 9.5 (RuralRoads MARKINGS highway:
    // edge lines |lat| 7.95, lane dividers 4.1, so lane centres are +/-2.05 and +/-6.03); RuralRoads
    // guard rail at half + 0.7 = +/-10.2; parapet (Bridge.ts) centred at B.girder - 0.25 = +/-12.95,
    // 0.5 wide, so its inner face is +/-12.7 and the walkway is 9.5 -> 12.7. The pile footprint is
    // 1.25 (x) by 0.75 (z) m, up to 1.44 m in x once setDebris rotates it by i * 0.7. At +/-11.1 a
    // pile spans 9.66 -> 12.54: clear of the asphalt edge and the parapet, and >= 2.5 m from a car
    // driving straight in the outer lane (centre 6.03 + half-width ~1.1) - never within 1 m.
    for (let i = 0; i < N_DEBRIS; i++) {
      const z = zs[i];
      const x = B.x + (i % 2 === 0 ? -11.1 : 11.1);
      this.debrisSpots.push({ x, y: this.deckY?.(z) ?? 15, z, clearedUntil: 0 });
      this.setDebris(i, true);
    }
    this.root.add(this.debris);
  }

  private setDebris(i: number, show: boolean) {
    const d = this.debrisSpots[i];
    this.dummy.position.set(d.x, d.y + 0.06, d.z);
    this.dummy.rotation.set(0, i * 0.7, 0);
    this.dummy.scale.setScalar(show ? 1 : 0.001);
    this.dummy.updateMatrix();
    this.debris.setMatrixAt(i, this.dummy.matrix);
    this.debris.instanceMatrix.needsUpdate = true;
  }

  private buildFoam() {
    for (let i = 0; i < FOAM_N; i++) { this.foamPos[i * 3 + 1] = -999; this.foamLife[i] = 0; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.foamPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.foam = new THREE.Points(geo, sprayMaterial());
    this.foam.name = 'bridge-pbr-foam';
    this.foam.frustumCulled = false;
    this.root.add(this.foam);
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
      this.hint.style.opacity = '0';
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
      this.game.bus.emit('cash', { amount: pay, reason: 'Bridge debris cleared' });
      this.game.bus.emit('toast', { big: 'DEBRIS CLEARED', small: `+${pay} dollars - spot stays clear for 20 minutes` });
      this.holdT = 0; this.holdIdx = -1;
      this.hint.style.opacity = '0';
    }
  }

  private updateFoam(dt: number, t: number) {
    const v = this.game.player.vehicle;
    const onBridge = this.deckY !== null && v && Math.abs(this.game.player.position.x - B.x) < 12
      && this.game.player.position.z > B.z0 && this.game.player.position.z < B.zEnd;
    if (onBridge && globalUniforms.uWet.value > 0.5 && Math.abs(v!.speed) > 8) {
      for (let k = 0; k < 3; k++) {
        const i = this.foamCursor;
        this.foamCursor = (this.foamCursor + 1) % FOAM_N;
        this.foamPos[i * 3] = this.game.player.position.x + (Math.random() * 2 - 1) * 1.2;
        this.foamPos[i * 3 + 1] = this.deckY!(this.game.player.position.z) + 0.4;
        this.foamPos[i * 3 + 2] = this.game.player.position.z - Math.sign(v!.speed) * 2.2 + (Math.random() * 2 - 1) * 1.2;
        this.foamVel[i * 3] = (Math.random() * 2 - 1) * 1.5;
        this.foamVel[i * 3 + 1] = 2 + Math.random() * 2.5;
        this.foamVel[i * 3 + 2] = -Math.sign(v!.speed) * (3 + Math.random() * 3);
        this.foamLife[i] = 0.7 + Math.random() * 0.3;
      }
    }
    for (let i = 0; i < FOAM_N; i++) {
      if (this.foamLife[i] <= 0) continue;
      this.foamLife[i] -= dt;
      if (this.foamLife[i] <= 0) { this.foamPos[i * 3 + 1] = -999; continue; }
      this.foamVel[i * 3 + 1] -= 9.8 * dt;
      this.foamPos[i * 3] += this.foamVel[i * 3] * dt;
      this.foamPos[i * 3 + 1] += this.foamVel[i * 3 + 1] * dt;
      this.foamPos[i * 3 + 2] += this.foamVel[i * 3 + 2] * dt;
    }
    void t;
    (this.foam.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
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
    const p = this.game.player.position;
    if (!this.built) {
      try {
        this.buildPatches();
        this.buildSouthSign();
        for (let i = 0; i < N_DEBRIS; i++) this.setDebris(i, this.game.time >= this.debrisSpots[i].clearedUntil);
      } catch { this.texturesOk = false; }
    }
    // Camera-gated chunks: the show camera sees the bridge even when the
    // player is far away; debris/foam work stays player-gated below. The
    // south-anchor sign shows even if the PBR textures failed to load.
    const cam = this.game.gfx.camera.position;
    let anyChunk = false;
    if (this.built && this.texturesOk) {
      for (const m of this.chunks) {
        const centre = (m.name.slice(11) ? Number(m.name.slice(11)) : B.z0) + CHUNK / 2;
        m.visible = Math.hypot(cam.x - B.x, cam.z - centre) < 620 && Math.abs(cam.x - B.x) < 300;
        if (m.visible) anyChunk = true;
      }
    }
    this.root.visible = anyChunk || (this.signBuilt && Math.hypot(cam.x - B.x, cam.z - B.anchorS) < 620);
    const nearBridge = Math.hypot(Math.abs(p.x - B.x), p.z < B.z0 ? B.z0 - p.z : p.z > B.zEnd ? p.z - B.zEnd : 0) < 600;
    if (!nearBridge || !this.texturesOk) {
      if (!nearBridge) { this.hint.style.opacity = '0'; this.holdT = 0; this.holdIdx = -1; }
      return;
    }
    this.root.visible = true;
    this.updateDebris(dt);
    this.updateFoam(dt, this.game.time);
  }
}
