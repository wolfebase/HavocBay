import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Act, Ped } from './PedTypes';
import type { ClipKey, LookKind } from '../entities/CharacterModel';
import type { PedBehaviors } from './PedBehaviors';
import * as LY from '../world/Layout';
import { LAKE } from '../world/Parks';
import { OBST_CELL, sidewalkObstacles } from '../world/SidewalkObstacles';
import { P, HALF, EXT, RH, INNER, WALL, CS, SLAB, INWARD, rnd, angDiff, clampB, ringSnap, edgePoint, blockOf, key, CHAT, CHEER, type Bench, type Goal, type Group, type Show, type SpawnReq } from './PedCommon';


/** stands for a phone that is a layer of the character model */
const HELD = new THREE.Object3D();

/** Umbrella instancing and phone props (mixed into PedBehaviors.prototype; `this` is the PedBehaviors instance). */
export const propMethods = {
  /** ONE shared InstancedMesh (24 umbrellas, 1 draw call); per-instance tint, matrices follow the owners each frame */
  ensureUmb(this: PedBehaviors): THREE.InstancedMesh {
    if (this.umbMesh) return this.umbMesh;
    const canopy = new THREE.SphereGeometry(0.62, 14, 6, 0, Math.PI * 2, 0, Math.PI / 2); canopy.scale(1, 0.5, 1); canopy.translate(0, 2.0, 0);
    const pole = new THREE.CylinderGeometry(0.014, 0.014, 1.1, 5); pole.translate(0, 1.45, 0);
    for (const [g, c] of [[canopy, 0xffffff], [pole, 0x303034]] as [THREE.BufferGeometry, number][]) {
      const n = g.getAttribute('position').count, a = new Float32Array(n * 3), cc = new THREE.Color(c);
      for (let i = 0; i < n; i++) { a[i * 3] = cc.r; a[i * 3 + 1] = cc.g; a[i * 3 + 2] = cc.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    }
    const m = new THREE.InstancedMesh(mergeGeometries([canopy, pole])!, this.umbMat, 24);
    m.frustumCulled = false; m.castShadow = false; m.count = 0;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 24; i++) m.setColorAt(i, this.umbC.set(0xffffff));
    this.game.gfx.scene.add(m);
    return (this.umbMesh = m);
  },
  addUmbrella(this: PedBehaviors, p: Ped) {
    if (p.umb || !p.model.ready) return;
    const m = this.ensureUmb();
    let i = this.umbPeds.indexOf(null);
    if (i < 0) { if (this.umbPeds.length >= 24) return; i = this.umbPeds.length; this.umbPeds.push(null); }
    this.umbPeds[i] = p;
    p.umb = this.umbTok;
    m.setColorAt(i, this.umbC.set([0xd23a3a, 0x2f5fd0, 0x23252b, 0xe0b020, 0x2f9a5a, 0x8a3fc0][(Math.random() * 6) | 0]));
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  },
  removeUmbrella(this: PedBehaviors, p: Ped) {
    if (!p.umb) return;
    const i = this.umbPeds.indexOf(p);
    if (i >= 0) this.umbPeds[i] = null;
    p.umb = null;
  },
  updateUmbrellas(this: PedBehaviors) {
    const m = this.umbMesh;
    if (!m) return;
    let n = 0;
    for (let i = 0; i < this.umbPeds.length; i++) {
      const p = this.umbPeds[i];
      if (p && p.model.object.visible && p.state !== 'tumble' && p.state !== 'down' && p.state !== 'dead') {
        n = i + 1;
        const c = Math.cos(p.yaw), sn = Math.sin(p.yaw);
        this.umbP.set(p.position.x + 0.22 * c + 0.05 * sn, p.position.y, p.position.z - 0.22 * sn + 0.05 * c);
        this.umbQ.setFromAxisAngle(this.umbUp, p.yaw);
        this.umbM.compose(this.umbP, this.umbQ, this.umbS);
      } else { this.umbP.set(0, -50, 0); this.umbM.makeScale(0, 0, 0); if (p) n = Math.max(n, i + 1); }
      m.setMatrixAt(i, this.umbM);
    }
    if (m.count !== n || n > 0) { m.count = n; m.instanceMatrix.needsUpdate = true; }
  },
  /** ear: a call, the phone at the ear */
  addPhone(this: PedBehaviors, p: Ped, ear = false) {
    if (ear) { if (p.phone) this.removePhone(p); p.model.call(true); } else if (p.phone) return;
    if (p.model.setPhone(true)) { p.phone = HELD; return; } // part of the character's own mesh, no extra draw
    const hand = p.model.object.getObjectByName('hand_r');
    if (!hand) return;
    const m = this.phonePool.pop() ?? new THREE.Mesh(this.phoneGeo, this.phoneMat);
    m.position.set(0, 0.08, 0.03);
    m.castShadow = false;
    hand.add(m);
    p.phone = m;
  },
  removePhone(this: PedBehaviors, p: Ped) {
    const m = p.phone as THREE.Mesh | null;
    if (!m) return;
    p.model.call(false);
    if (p.phone === HELD) { p.model.setPhone(false); p.phone = null; return; }
    m.parent?.remove(m);
    this.phonePool.push(m);
    p.phone = null;
  },
};
export type PropMethods = typeof propMethods;
