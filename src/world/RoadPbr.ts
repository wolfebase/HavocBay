/**
 * S143 - Rain-slick grid roads: six storm drains in one InstancedMesh (hold E 3 s to clear a blocked one for cash) and one
 * pooled Points foam spray when a vehicle crosses a wet puddle cell. The asphalt, its wet look and the lane paint are the
 * ground itself (Roads.ts); do not lay a see-through road sheet over it, that hides paint, arrows and crossings.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { globalUniforms } from '../render/Gfx';
import { PITCH, ROAD } from './Layout';
import { sprayMaterial, SPRAY_GONE } from '../fx/Spray';
import type { Game, System } from '../core/Game';

const DRAINS: { x: number; z: number; clearUntil: number }[] = [
  { x: -82, z: 0, clearUntil: 0 }, { x: 82, z: 0, clearUntil: 0 }, { x: -164, z: 164, clearUntil: 0 },
  { x: 164, z: -164, clearUntil: 0 }, { x: 287, z: 41, clearUntil: 0 }, { x: -287, z: 287, clearUntil: 0 },
];
const FOAM_N = 240;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

/** Coloured box geometry, baked vertex colours, transformed in place. */
function colBox(w: number, h: number, d: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.translate(x, y, z);
  return g;
}

/** Deterministic 0..1 hash of a puddle cell (8 m), stable across frames. */
function cellHash(cx: number, cz: number) {
  let h = (cx * 374761393 + cz * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export class RoadPbr implements System {
  private root = new THREE.Group();
  private drains!: THREE.InstancedMesh;
  private foam!: THREE.Points;
  private foamPos = new Float32Array(FOAM_N * 3);
  private foamVel = new Float32Array(FOAM_N * 3);
  private foamLife = new Float32Array(FOAM_N);
  private foamCursor = 0;
  private hint = document.createElement('div');
  private nearDrain = -1; private holdT = 0;
  private sprayCd = 0; private lastPuddleCell = '';
  private visible = false;

  constructor(private game: Game) {
    (game as any).roadPbr = this;
    this.root.name = 'road-pbr';
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildDrains();
    this.buildFoam();
  }

  debug() {
    return {
      active: this.nearDrain >= 0 && this.holdT > 0, visible: this.visible,
      wet: +globalUniforms.uWet.value.toFixed(2),
      drainsBlocked: DRAINS.filter((d) => this.game.time >= d.clearUntil).length,
    };
  }

  private buildDrains() {
    const parts: THREE.BufferGeometry[] = [
      colBox(1.8, 0.08, 1.8, 0, 0.04, 0, 0x2c2f33), // grate slab
      colBox(1.5, 0.03, 0.14, 0, 0.09, -0.45, 0x454a50),
      colBox(1.5, 0.03, 0.14, 0, 0.09, 0, 0x454a50),
      colBox(1.5, 0.03, 0.14, 0, 0.09, 0.45, 0x454a50),
      colBox(0.9, 0.14, 0.7, 0.25, 0.14, 0.2, 0xc97a1a), // leaf blockage mound
      colBox(0.5, 0.11, 0.45, -0.4, 0.12, -0.3, 0xb05a1a),
    ];
    const geo = mergeGeometries(parts)!;
    parts.forEach((g) => g.dispose());
    this.drains = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.1 }), DRAINS.length);
    this.drains.name = 'road-pbr-drains'; this.drains.castShadow = true; this.drains.frustumCulled = false;
    DRAINS.forEach((d, i) => {
      _p.set(d.x, 0.02, d.z); _q.identity();
      _m.compose(_p, _q, _s); this.drains.setMatrixAt(i, _m);
      this.drains.setColorAt(i, new THREE.Color(0xffffff));
    });
    this.drains.instanceMatrix.needsUpdate = true;
    if (this.drains.instanceColor) this.drains.instanceColor.needsUpdate = true;
    this.root.add(this.drains);
  }

  private buildFoam() {
    const geo = new THREE.BufferGeometry();
    this.foamPos.fill(SPRAY_GONE); // nothing waits at 0,0,0
    geo.setAttribute('position', new THREE.BufferAttribute(this.foamPos, 3));
    this.foam = new THREE.Points(geo, sprayMaterial());
    this.foam.name = 'road-pbr-foam'; this.foam.frustumCulled = false; this.foam.renderOrder = 5; this.foam.visible = false;
    this.root.add(this.foam);
  }

  private spray(x: number, y: number, z: number) {
    for (let n = 0; n < 16; n++) {
      const i = this.foamCursor; this.foamCursor = (this.foamCursor + 1) % FOAM_N;
      this.foamPos[i * 3] = x + (Math.random() - 0.5) * 2; this.foamPos[i * 3 + 1] = y + 0.1; this.foamPos[i * 3 + 2] = z + (Math.random() - 0.5) * 2;
      this.foamVel[i * 3] = (Math.random() - 0.5) * 3.2; this.foamVel[i * 3 + 1] = 2 + Math.random() * 3; this.foamVel[i * 3 + 2] = (Math.random() - 0.5) * 3.2;
      this.foamLife[i] = 0.6 + Math.random() * 0.4;
    }
  }

  private setHint(text: string) {
    if (this.hint.textContent !== text) this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private isOnRoad(x: number, z: number) {
    const dx = Math.abs(x - Math.round(x / PITCH) * PITCH);
    const dz = Math.abs(z - Math.round(z / PITCH) * PITCH);
    return dx < ROAD / 2 || dz < ROAD / 2;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    this.visible = Math.hypot(p.x, p.z) < 700;
    this.root.visible = this.visible;
    if (!this.visible) { this.setHint(''); return; }
    // Foam: vehicle on a road over a "deep" (hash > 0.62) puddle cell while wet.
    this.sprayCd = Math.max(0, this.sprayCd - dt);
    const pv = this.game.player.vehicle;
    if (pv && Math.abs(pv.speed) > 3 && this.sprayCd <= 0 && globalUniforms.uWet.value > 0.3 && this.isOnRoad(pv.position.x, pv.position.z)) {
      const key = `${Math.floor(pv.position.x / 8)},${Math.floor(pv.position.z / 8)}`;
      if (key !== this.lastPuddleCell && cellHash(Math.floor(pv.position.x / 8), Math.floor(pv.position.z / 8)) > 0.62) {
        this.spray(pv.position.x, pv.position.y + 0.35, pv.position.z); this.sprayCd = 0.7;
      }
      this.lastPuddleCell = key;
    }
    let anyFoam = false;
    for (let i = 0; i < FOAM_N; i++) {
      if (this.foamLife[i] <= 0) continue;
      anyFoam = true; this.foamLife[i] -= dt;
      if (this.foamLife[i] <= 0) { this.foamPos[i * 3 + 1] = SPRAY_GONE; continue; }
      this.foamPos[i * 3] += this.foamVel[i * 3] * dt;
      this.foamPos[i * 3 + 1] += this.foamVel[i * 3 + 1] * dt;
      this.foamPos[i * 3 + 2] += this.foamVel[i * 3 + 2] * dt;
      this.foamVel[i * 3 + 1] -= 9 * dt;
      if (this.foamPos[i * 3 + 1] < 0.1) { this.foamPos[i * 3 + 1] = SPRAY_GONE; this.foamLife[i] = 0; }
    }
    (this.foam.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.foam.visible = anyFoam;
    // Storm drains: on foot, hold E for 3 s. Stepping away resets the hold.
    let hint = '';
    if (!pv) {
      this.nearDrain = -1;
      for (let i = 0; i < DRAINS.length; i++) {
        if (this.game.time < DRAINS[i].clearUntil) continue;
        if (Math.hypot(p.x - DRAINS[i].x, p.z - DRAINS[i].z) < 2.4) { this.nearDrain = i; break; }
      }
      if (this.nearDrain >= 0) {
        if (this.game.input.down('KeyE')) {
          this.holdT += dt;
          hint = `HOLD E - CLEARING DRAIN ${Math.min(3, this.holdT).toFixed(1)} / 3.0 s`;
          if (this.holdT >= 3) {
            const d = DRAINS[this.nearDrain];
            d.clearUntil = this.game.time + 1200; // 20 real minutes
            this.drains.setColorAt(this.nearDrain, new THREE.Color(0x2a2d30));
            if (this.drains.instanceColor) this.drains.instanceColor.needsUpdate = true;
            const pay = 40 + Math.floor(Math.random() * 51);
            this.game.bus.emit('cash', { amount: pay, reason: 'cleared storm drain' });
            this.game.bus.emit('toast', { big: 'DRAIN CLEARED!', small: `Storm drain unblocked - +${pay} dollars` });
            this.holdT = 0; hint = '';
          }
        } else {
          this.holdT = 0;
          hint = 'HOLD E - Clear blocked storm drain';
        }
      } else this.holdT = 0;
    } else this.holdT = 0;
    this.setHint(hint);
  }
}
