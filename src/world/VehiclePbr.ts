/**
 * S323 - Vehicle paint and chrome PBR. A 1 Hz director upgrades live vehicles in place:
 * the shared clear-coat paint material (Vehicle.bodyMat, made by makePaintMaterial in
 * VehicleVisuals) gets a true-PBR finish (clearcoat, env intensity, wet-satin roughness
 * tied to globalUniforms.uWet), and name-classified chrome / glass / rubber materials are
 * tuned once per shared material. No new material or draw call is ever created per car.
 * Six roadside wash bays (one InstancedMesh kit + pulsing rings + one foam Points pool)
 * support a 5-minute detailing shift: press E beside a parked car, then hold E for 2 s at
 * each bay in order. Procedural only - no downloaded assets needed, the paint shader
 * already carries the look; this pass makes it wet-aware and chrome-aware.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { globalUniforms } from '../render/Gfx';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstBatch } from '../render/SharedInst';

const SKIN_DIST = 120;
const SHIFT_SECONDS = 300;
const HOLD_SECONDS = 2;

const BAYS: { x: number; z: number; yaw: number }[] = [
  { x: -41, z: -91, yaw: 0 },
  { x: 41, z: 50, yaw: Math.PI },
  { x: -91, z: 123, yaw: Math.PI / 2 },
  { x: 173, z: -41, yaw: -Math.PI / 2 },
  { x: -41, z: 360, yaw: 0 },
  { x: 237, z: 41, yaw: -Math.PI / 2 },
];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

function paint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  _c.set(color);
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = paint(new THREE.BoxGeometry(w, h, d), color);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}
function colCyl(rt: number, rb: number, h: number, x: number, y: number, z: number, color: number, seg = 10): THREE.BufferGeometry {
  const g = paint(new THREE.CylinderGeometry(rt, rb, h, seg), color);
  g.translate(x, y, z);
  return g;
}

export class VehiclePbr implements System {
  /** updated to the nearest skinned car so --follow vehiclePbr tracks a real vehicle */
  position = new THREE.Vector3(-41, 1, -82);
  private root = new THREE.Group();
  private kit!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private foamGeo!: THREE.BufferGeometry;
  private foamPos!: Float32Array;
  private foamVel: Float32Array = new Float32Array(0);
  private foamLife: Float32Array = new Float32Array(0);
  private foamPoints!: THREE.Points;
  private seenMats = new WeakSet<THREE.Material>();
  private skinned: Vehicle[] = [];
  private tickAcc = 0;
  private visible = false;
  private shiftActive = false;
  private shiftIdx = 0;
  private holdT = 0;
  private holdBay = -1;
  private timeLeft = 0;
  private washedCount = 0;
  private hint = document.createElement('div');

  constructor(private game: Game) {
    (game as any).vehiclePbr = this;
    this.root.name = 'vehicle-pbr';
    this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildKit();
    this.buildRings();
    this.buildFoam();
  }

  debug() {
    return {
      active: this.shiftActive,
      visible: this.visible,
      skinned: this.skinned.length,
      washed: this.washedCount,
      shift: this.shiftActive ? this.shiftIdx : -1,
      wet: +globalUniforms.uWet.value.toFixed(2),
      hour: this.game.gfx.timeOfDay,
    };
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [
      colBox(0.25, 3.1, 0.25, -1.9, 1.55, 0, 0, 0x39424e),
      colBox(0.25, 3.1, 0.25, 1.9, 1.55, 0, 0, 0x39424e),
      colBox(4.6, 0.3, 0.35, 0, 3.15, 0, 0, 0xd8dde2),
      colBox(4.0, 0.7, 0.12, 0, 2.55, 0.18, 0, 0x1f8fff),
      colBox(0.7, 0.35, 0.7, 0, 0.18, -1.1, 0, 0xe8e4da),
      colCyl(0.32, 0.32, 0.5, 1.2, 0.25, 0.9, 0x2a6fdb, 12),
      colCyl(0.22, 0.22, 0.42, -1.2, 0.21, 0.9, 0xe8b83a, 12),
    ];
    const geo = mergeGeometries(parts)!;
    parts.forEach((g) => g.dispose());
    this.kit = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.35 }), BAYS.length);
    this.kit.name = 'vehicle-pbr-bays';
    this.kit.castShadow = true;
    this.kit.receiveShadow = true;
    this.kit.frustumCulled = false;
    BAYS.forEach((b, i) => {
      _p.set(b.x, 0.18, b.z);
      _e.set(0, b.yaw, 0);
      _q.setFromEuler(_e);
      _m.compose(_p, _q, _s);
      this.kit.setMatrixAt(i, _m);
      this.kit.setColorAt(i, _c.setHex(0xffffff));
    });
    this.kit.instanceMatrix.needsUpdate = true;
    if (this.kit.instanceColor) this.kit.instanceColor.needsUpdate = true;
    this.root.add(this.kit);
  }

  private buildRings() {
    // shared ring markers (one draw for every ring in the city)
    this.rings = inst.batch('ring', BAYS.length, { owner: this.root, base: new THREE.Matrix4().makeScale(1.5, 1.5, 1.5), color: 0xffd23f });
    this.rings.name = 'vehicle-pbr-rings';
    this.rings.frustumCulled = false;
    this.rings.renderOrder = 2;
    BAYS.forEach((b, i) => {
      _p.set(b.x, 0.24, b.z);
      _q.identity();
      _m.compose(_p, _q, _s);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0xffd23f));
    });
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }

  private buildFoam() {
    const N = 240;
    this.foamPos = new Float32Array(N * 3);
    this.foamVel = new Float32Array(N * 3);
    this.foamLife = new Float32Array(N);
    for (let i = 0; i < N; i++) this.foamLife[i] = -1;
    this.foamGeo = new THREE.BufferGeometry();
    this.foamGeo.setAttribute('position', new THREE.BufferAttribute(this.foamPos, 3));
    this.foamPoints = new THREE.Points(this.foamGeo, new THREE.PointsMaterial({
      color: 0xeaf6ff, size: 0.32, transparent: true, opacity: 0.85, depthWrite: false,
    }));
    this.foamPoints.name = 'vehicle-pbr-foam';
    this.foamPoints.frustumCulled = false;
    this.root.add(this.foamPoints);
  }

  private burstFoam(x: number, z: number) {
    let spawned = 0;
    for (let i = 0; i < this.foamLife.length && spawned < 60; i++) {
      if (this.foamLife[i] >= 0) continue;
      this.foamLife[i] = 0.9 + Math.random() * 0.5;
      this.foamPos[i * 3] = x + (Math.random() - 0.5) * 3.4;
      this.foamPos[i * 3 + 1] = 0.3 + Math.random() * 1.6;
      this.foamPos[i * 3 + 2] = z + (Math.random() - 0.5) * 3.4;
      this.foamVel[i * 3] = (Math.random() - 0.5) * 1.6;
      this.foamVel[i * 3 + 1] = 1.2 + Math.random() * 2.2;
      this.foamVel[i * 3 + 2] = (Math.random() - 0.5) * 1.6;
      spawned++;
    }
  }

  private skinVehicle(v: Vehicle, px: number, pz: number) {
    const bm = (v as any).bodyMat as THREE.MeshPhysicalMaterial | undefined;
    if (!bm) return;
    if (!bm.userData.vehiclePbr) {
      bm.userData.vehiclePbr = true;
      const matte = bm.roughness > 0.5;
      bm.userData.baseRough = bm.roughness;
      bm.userData.baseEnv = bm.envMapIntensity;
      if (matte) { bm.clearcoat = 0.35; bm.clearcoatRoughness = 0.35; bm.envMapIntensity = 1.1; }
      else { bm.clearcoat = 1; bm.clearcoatRoughness = 0.05; bm.envMapIntensity = 1.5; bm.roughness = Math.min(bm.roughness, 0.28); bm.userData.baseRough = bm.roughness; }
      bm.needsUpdate = false;
      v.mesh.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mat = mesh.material as THREE.MeshStandardMaterial | undefined;
        if (!mat || mat === bm || !(mat as any).isMeshStandardMaterial || this.seenMats.has(mat)) return;
        this.seenMats.add(mat);
        const name = (mat.name || '').toLowerCase();
        if (/glass|window|windshield/.test(name)) { mat.roughness = 0.05; mat.metalness = 0.1; mat.envMapIntensity = 1.6; }
        else if (/chrome|trim|alloy|metal/.test(name)) { mat.metalness = 1; mat.roughness = 0.15; mat.envMapIntensity = 1.4; }
        else if (/rubber|tyre|tire/.test(name)) { mat.roughness = 0.92; mat.metalness = 0; }
        else if (/lamp|light|tail|head/.test(name)) { mat.metalness = 0.2; mat.roughness = 0.3; }
      });
      if (!this.skinned.includes(v)) this.skinned.push(v);
    }
    const wet = globalUniforms.uWet.value;
    const baseRough = bm.userData.baseRough as number;
    const baseEnv = bm.userData.baseEnv as number;
    bm.roughness = baseRough + wet * 0.09;
    bm.envMapIntensity = baseEnv * (1 - wet * 0.22);
    if (v.position.distanceToSquared(_p.set(px, v.position.y, pz)) < 1e8) {
      const d = Math.hypot(v.position.x - px, v.position.z - pz);
      if (d < 140) this.position.set(v.position.x, v.position.y + 1.2, v.position.z);
    }
  }

  private director(px: number, pz: number) {
    const vehicles = this.game.vehicles;
    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      if (v.destroyed || !v.mesh) continue;
      const d = Math.hypot(v.position.x - px, v.position.z - pz);
      if (d <= SKIN_DIST) this.skinVehicle(v, px, pz);
    }
    this.skinned = this.skinned.filter((v) => !v.destroyed);
  }

  private nearestParkedCar(px: number, pz: number): Vehicle | null {
    let best: Vehicle | null = null;
    let bestD = 3.6;
    for (const v of this.game.vehicles) {
      if (v.destroyed || v.driver !== null || Math.abs(v.speed) > 0.5) continue;
      const d = Math.hypot(v.position.x - px, v.position.z - pz);
      if (d < bestD) { bestD = d; best = v; }
    }
    return best;
  }

  private endShift(ok: boolean, pay = 0) {
    if (this.shiftActive && ok) {
      this.game.bus.emit('cash', { amount: pay, reason: 'detailing shift' });
      this.game.bus.emit('toast', { big: 'WASH COMPLETE!', small: `All 6 bays polished - +${pay} dollars` });
    } else if (this.shiftActive && !ok) {
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: this.timeLeft <= 0 ? 'Time ran out - the bays stay dirty' : 'Detailing run reset' });
    }
    this.shiftActive = false;
    this.shiftIdx = 0;
    this.holdT = 0;
    this.holdBay = -1;
    this.timeLeft = 0;
    this.washedCount = 0;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    let nearest = Infinity;
    for (const b of BAYS) nearest = Math.min(nearest, Math.hypot(p.x - b.x, p.z - b.z));
    this.visible = nearest < 600;
    this.root.visible = this.visible;
    if (!this.visible) {
      this.hint.style.opacity = '0';
      this.tickAcc = 0;
      return;
    }
    this.tickAcc += dt;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      this.director(p.x, p.z);
    }
    const pulse = 1 + Math.sin(this.game.time * 3.2) * 0.12;
    for (let i = 0; i < BAYS.length; i++) {
      const active = this.shiftActive && i === this.shiftIdx;
      _p.set(BAYS[i].x, 0.24, BAYS[i].z);
      _q.identity();
      const sc = active ? pulse : 0.8;
      _s.set(sc, 1, sc);
      _m.compose(_p, _q, _s);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(active ? 0x7dff5a : i < this.shiftIdx ? 0x5ac8ff : 0xffd23f));
    }
    _s.setScalar(1);
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    let foamAny = false;
    for (let i = 0; i < this.foamLife.length; i++) {
      if (this.foamLife[i] < 0) continue;
      foamAny = true;
      this.foamLife[i] -= dt;
      if (this.foamLife[i] <= 0) { this.foamLife[i] = -1; this.foamPos[i * 3 + 1] = -10; continue; }
      this.foamVel[i * 3 + 1] -= 3.2 * dt;
      this.foamPos[i * 3] += this.foamVel[i * 3] * dt;
      this.foamPos[i * 3 + 1] += this.foamVel[i * 3 + 1] * dt;
      this.foamPos[i * 3 + 2] += this.foamVel[i * 3 + 2] * dt;
      if (this.foamPos[i * 3 + 1] < 0.15) this.foamPos[i * 3 + 1] = 0.15;
    }
    if (foamAny) this.foamGeo.attributes.position.needsUpdate = true;

    let hint = '';
    if (!this.game.player.vehicle) {
      if (this.shiftActive) {
        this.timeLeft -= dt;
        if (this.timeLeft <= 0) { this.endShift(false); }
        else {
          const target = BAYS[this.shiftIdx];
          this.game.frameBlips.push({ x: target.x, z: target.z, color: '#7dff5a' });
          let held = false;
          for (let i = 0; i < BAYS.length; i++) {
            if (Math.hypot(p.x - BAYS[i].x, p.z - BAYS[i].z) < 2.8) {
              hint = i === this.shiftIdx
                ? `HOLD E - WASHING BAY ${this.shiftIdx + 1} / 6  ${Math.min(HOLD_SECONDS, this.holdT).toFixed(1)} / ${HOLD_SECONDS.toFixed(1)} s  (${Math.ceil(this.timeLeft)} s left)`
                : i < this.shiftIdx ? 'Bay already washed - hold E resets the run!' : 'That bay is not next - follow the green ring';
              if (i === this.shiftIdx || i < this.shiftIdx) {
                if (this.holdBay === i && this.game.input.down('KeyE')) {
                  this.holdT += dt;
                  if (this.holdT >= HOLD_SECONDS) {
                    if (i < this.shiftIdx) { this.endShift(false); hint = ''; }
                    else {
                      this.burstFoam(BAYS[i].x, BAYS[i].z);
                      this.washedCount++;
                      this.game.bus.emit('toast', { big: `BAY ${i + 1} SHINING!`, small: `${this.washedCount} of 6 washed` });
                      this.holdT = 0;
                      this.holdBay = -1;
                      this.shiftIdx++;
                      if (this.shiftIdx >= BAYS.length) {
                        const pay = 150 + Math.floor(Math.random() * 151);
                        this.endShift(true, pay);
                      }
                    }
                  }
                } else { this.holdT = 0; this.holdBay = i; }
              }
              held = true;
            }
          }
          if (!held) { this.holdT = 0; this.holdBay = -1; }
        }
      } else if (this.game.input.pressed('KeyE')) {
        if (this.nearestParkedCar(p.x, p.z)) {
          this.shiftActive = true;
          this.shiftIdx = 0;
          this.holdT = 0;
          this.holdBay = -1;
          this.timeLeft = SHIFT_SECONDS;
          this.washedCount = 0;
          this.game.bus.emit('toast', { big: 'DETAILING SHIFT!', small: 'Wash all 6 bays in order - follow the green ring' });
        } else {
          this.game.bus.emit('toast', { big: 'PARKED CAR NEEDED', small: 'Press E beside a parked car to start the shift' });
        }
      } else if (this.nearestParkedCar(p.x, p.z)) {
        hint = 'E - Detailing shift (6 bays, 5 minutes)';
      }
    }
    if (this.hint.textContent !== hint) this.hint.textContent = hint;
    this.hint.style.opacity = hint ? '1' : '0';
  }
}
