/**
 * S194 / S3658 - Fortuna Coast: wet-sand patches on six beach pull-offs beside
 * the Fortuna Loop and Fortuna Coast Road (the verges are the terrain itself,
 * see Verge.ts). Standing parts (sand discs, COAST sign, rocks and driftwood)
 * are merged into one vertex-coloured mesh sharing one material with the
 * fallen-palm fronds (one InstancedMesh); one glow disc uses a second shared
 * material. Six fallen-palm-frond blockages pay 40-90 dollars for a 3 s hold-E
 * clear and stay clear for 20 real minutes, re-falling overnight. A boat
 * passing a pull-off sprays foam from one pooled Points draw. update()
 * returns on its first line when the camera is over 300 m from the coast.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { onPaved } from './RoadBed';
import { sprayMaterial } from '../fx/Spray';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import type { Game, System } from '../core/Game';

const COAST_X = -465, COAST_Z = 1868; // centroid of the six pull-offs
const CLEAR_SECONDS = 1200; // 20 real minutes (same clock convention as BeachPbr / IslandPbr)
const FOAM_N = 160;
const BLOCKAGES: { x: number; z: number; clearUntil: number }[] = [
  { x: -430, z: 1750, clearUntil: 0 }, { x: -380, z: 1820, clearUntil: 0 },
  { x: -500, z: 1900, clearUntil: 0 }, { x: -430, z: 1980, clearUntil: 0 },
  { x: -600, z: 1850, clearUntil: 0 }, { x: -350, z: 1760, clearUntil: 0 },
];
const PULLOFFS: { x: number; z: number; r: number }[] = [
  { x: -430, z: 1738, r: 7 }, { x: -380, z: 1832, r: 7 }, { x: -500, z: 1912, r: 7 },
  { x: -430, z: 1992, r: 7 }, { x: -600, z: 1862, r: 7 }, { x: -350, z: 1772, r: 7 },
];
const REST = PULLOFFS[0]; // -430, 1738: the one COAST sign + 2.2 m ring at rest
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
const _c2 = new THREE.Color();

function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  _c.set(color); const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}

/** Non-indexed disc tinted wet-dark at the centre fading to dry sand at the rim. */
function tintDisc(g: THREE.BufferGeometry, r: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const pos = geo.attributes.position;
  const col = new Float32Array(pos.count * 3);
  _c.setHex(0x9c8a64); _c2.setHex(0xdcc99f);
  for (let i = 0; i < pos.count; i++) {
    _c2.setHex(0xdcc99f).lerp(_c, Math.max(0, Math.min(1, 1 - Math.hypot(pos.getX(i), pos.getZ(i)) / r)));
    col[i * 3] = _c2.r; col[i * 3 + 1] = _c2.g; col[i * 3 + 2] = _c2.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

export class IslandCoastPbr implements System {
  private root = new THREE.Group();
  // One shared vertex-colour material for every standing part (merged mesh + fronds);
  // one shared glow material for the rest disc. Foam uses the shared spray material.
  private standingMat = mats.std({ vertexColors: true, roughness: 0.95 });
  private glowMat = mats.basic({ color: 0x7be8ff, transparent: true, opacity: 0.35, depthWrite: false });
  private staticMesh!: THREE.Mesh;
  private fronds!: THREE.InstancedMesh;
  private foam!: THREE.Points;
  private foamPos = new Float32Array(FOAM_N * 3);
  private foamVel = new Float32Array(FOAM_N * 3);
  private foamLife = new Float32Array(FOAM_N);
  private foamCursor = 0;
  private patches = 0;
  private visible = false;
  private holdT = 0; private holdIdx = -1;
  private prevHour = -1;
  private sprayAt = 0;
  private hint = document.createElement('div');
  private hintShown = false;
  private restRing!: InstHandle;
  private frondShown: boolean[] = [];
  private frondsShown = false;
  private ringShown = true;
  private foamShown = false;

  constructor(private game: Game) {
    (game as any).islandCoastPbr = this;
    this.root.name = 'island-coast-pbr'; this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildStatic();
    this.buildFronds();
    this.buildFoam();
    this.buildRest();
  }

  debug() {
    return {
      active: this.holdIdx >= 0 && this.holdT > 0,
      visible: this.visible,
      patches: this.patches,
      blockages: BLOCKAGES.filter((b) => this.game.time >= b.clearUntil).length,
      cleared: BLOCKAGES.filter((b) => this.game.time < b.clearUntil).length,
      foam: this.foamLife.reduce((n, l) => n + (l > 0 ? 1 : 0), 0),
      hour: this.game.gfx.timeOfDay,
    };
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 4;
  }

  /** Island road centrelines ([x, y, z] every 4 m). */
  private roadLines(): [number, number, number][][] {
    return this.game.city.rural.roads.filter((r) => (r.name === 'Fortuna Loop' || r.name === 'Fortuna Coast Road') && r.pts.length > 2).map((r) => r.pts);
  }

  /** All standing parts in ONE merged mesh: wet-sand discs + COAST sign + rocks / driftwood per pull-off. */
  private buildStatic() {
    const chunks = new Set<string>();
    for (const line of this.roadLines()) {
      for (let i = 0; i + 1 < line.length; i++) {
        const p0 = line[i], p1 = line[i + 1];
        chunks.add(Math.floor((p0[0] + p1[0]) / 2 / 128) + ',' + Math.floor((p0[2] + p1[2]) / 2 / 128));
      }
    }
    this.patches = chunks.size;
    const parts: THREE.BufferGeometry[] = [];
    for (const po of PULLOFFS) {
      if (onPaved(po.x, po.z, po.r)) continue; // no sand disc across the lanes
      const gy = this.groundY(po.x, po.z);
      const g = tintDisc(new THREE.CircleGeometry(po.r, 18), po.r);
      g.rotateX(-Math.PI / 2);
      g.translate(po.x, gy + 0.08, po.z);
      parts.push(g);
      for (let k = 0; k < 3; k++) {
        const a = k * 2.1 + 0.6;
        parts.push(colBox(0.7, 0.35, 0.5, po.x + Math.cos(a) * po.r * 0.78, gy + 0.17, po.z + Math.sin(a) * po.r * 0.78, a, k === 1 ? 0x8a867c : 0x7d7a72));
      }
      for (let k = 0; k < 2; k++) {
        const a = k * 3.1 + 1.4;
        parts.push(colBox(1.4, 0.18, 0.18, po.x + Math.cos(a) * po.r * 0.55, gy + 0.1, po.z + Math.sin(a) * po.r * 0.55, a, 0x7a5a34));
      }
    }
    // COAST sign at the rest pull-off: two posts, teal board, pale trim.
    const sy = this.groundY(REST.x, REST.z - 2.5);
    parts.push(colBox(0.12, 1.6, 0.12, REST.x - 0.7, sy + 0.8, REST.z - 2.5, 0, 0x6b4a2e));
    parts.push(colBox(0.12, 1.6, 0.12, REST.x + 0.7, sy + 0.8, REST.z - 2.5, 0, 0x6b4a2e));
    parts.push(colBox(2.0, 0.7, 0.08, REST.x, sy + 1.55, REST.z - 2.5, 0, 0x2a9db8));
    parts.push(colBox(2.1, 0.12, 0.1, REST.x, sy + 1.96, REST.z - 2.5, 0, 0xffd98a));
    const geo = mergeGeometries(parts);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.standingMat);
    mesh.name = 'coast-pbr-static'; mesh.renderOrder = 3; mesh.receiveShadow = true; mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.staticMesh = mesh;
    this.root.add(mesh);
  }

  /** Fallen palm: stub trunk + three drooping fronds, one merged vertex-coloured geometry. */
  private buildFronds() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(colBox(0.3, 1.2, 0.3, 0, 0.6, 0, 0, 0x6b4a2e));
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2;
      const g = new THREE.BoxGeometry(2.6, 0.08, 0.55);
      g.translate(1.3, 0, 0);
      g.applyMatrix4(new THREE.Matrix4().makeRotationY(a).setPosition(0, 1.05, 0));
      _c.setHex(k === 1 ? 0x7fae3f : 0x5d8f35); const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      parts.push(g);
    }
    const geo = mergeGeometries(parts)!; parts.forEach((g) => g.dispose());
    this.fronds = new THREE.InstancedMesh(geo, this.standingMat, BLOCKAGES.length);
    this.fronds.name = 'coast-pbr-fronds'; this.fronds.castShadow = true; this.fronds.frustumCulled = false;
    this.frondShown = BLOCKAGES.map(() => false);
    BLOCKAGES.forEach((_b, i) => this.placeFrond(i, true));
    this.root.add(this.fronds);
  }

  private placeFrond(i: number, show: boolean) {
    if (this.frondShown[i] === show) return; // write the matrix only on change
    this.frondShown[i] = show;
    const b = BLOCKAGES[i];
    _p.set(b.x, this.groundY(b.x, b.z), b.z);
    _q.setFromEuler(new THREE.Euler(0, i * 1.13, 0));
    _s.setScalar(show ? 1 : 0.001);
    _m.compose(_p, _q, _s);
    this.fronds.setMatrixAt(i, _m);
    this.fronds.instanceMatrix.needsUpdate = true;
  }

  private buildFoam() {
    for (let i = 0; i < FOAM_N; i++) this.foamPos[i * 3 + 1] = -999;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.foamPos, 3));
    this.foam = new THREE.Points(geo, sprayMaterial());
    this.foam.name = 'coast-pbr-foam'; this.foam.frustumCulled = false; this.foam.renderOrder = 5; this.foam.visible = false;
    this.root.add(this.foam);
  }

  private buildRest() {
    // At rest the beach edge shows one COAST sign (merged into the static
    // mesh) plus a glow disc and a 2.2 m ring; fallen palms appear only while
    // the player is near an uncleared one, and boat foam only beside a boat.
    const glowGeo = new THREE.CircleGeometry(2.2, 20);
    glowGeo.rotateX(-Math.PI / 2);
    glowGeo.translate(REST.x, this.groundY(REST.x, REST.z) + 0.14, REST.z);
    const glow = new THREE.Mesh(glowGeo, this.glowMat);
    glow.name = 'coast-pbr-glow'; glow.renderOrder = 4; glow.frustumCulled = false;
    glow.matrixAutoUpdate = false; glow.updateMatrix();
    this.root.add(glow);
    this.restRing = inst.add('ring', { x: REST.x, y: this.groundY(REST.x, REST.z) + 0.12, z: REST.z, scale: 2.2, color: 0x7be8ff, owner: this.root });
  }

  private spray(x: number, y: number, z: number) {
    for (let n = 0; n < 12; n++) {
      const i = this.foamCursor; this.foamCursor = (this.foamCursor + 1) % FOAM_N;
      this.foamPos[i * 3] = x + (Math.random() - 0.5) * 2; this.foamPos[i * 3 + 1] = y + 0.3; this.foamPos[i * 3 + 2] = z + (Math.random() - 0.5) * 2;
      this.foamVel[i * 3] = (Math.random() - 0.5) * 3.2; this.foamVel[i * 3 + 1] = 1.6 + Math.random() * 2.6; this.foamVel[i * 3 + 2] = (Math.random() - 0.5) * 3.2;
      this.foamLife[i] = 0.6 + Math.random() * 0.5;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - COAST_X) * (cam.x - COAST_X) + (cam.z - COAST_Z) * (cam.z - COAST_Z) > 300 * 300) return; // far: no work, nothing hidden
    if (dt <= 0) return;
    if (!this.visible) { this.visible = true; this.root.visible = true; } // shown once, never hidden again within reach
    const p = this.game.player.position;
    const live = BLOCKAGES.some((b) => this.game.time >= b.clearUntil && Math.hypot(p.x - b.x, p.z - b.z) < 25);
    if (this.frondsShown !== live) { this.frondsShown = live; this.fronds.visible = live; } // palms only while a clear-up run is live
    if (this.ringShown === live) { this.ringShown = !live; this.restRing.setVisible(this.ringShown); }
    const hour = this.game.gfx.timeOfDay;
    if (this.prevHour >= 20 && hour < 5 && BLOCKAGES.some((b) => b.clearUntil > 0)) {
      BLOCKAGES.forEach((b, i) => { b.clearUntil = 0; this.placeFrond(i, true); });
    }
    this.prevHour = hour;
    // Foam physics (cheap, only live particles move).
    let anyFoam = false;
    for (let i = 0; i < FOAM_N; i++) {
      if (this.foamLife[i] <= 0) continue;
      anyFoam = true;
      this.foamLife[i] -= dt;
      if (this.foamLife[i] <= 0) { this.foamPos[i * 3 + 1] = -999; continue; }
      this.foamVel[i * 3 + 1] -= 6 * dt;
      this.foamPos[i * 3] += this.foamVel[i * 3] * dt;
      this.foamPos[i * 3 + 1] += this.foamVel[i * 3 + 1] * dt;
      this.foamPos[i * 3 + 2] += this.foamVel[i * 3 + 2] * dt;
    }
    if (this.foamShown !== anyFoam) { this.foamShown = anyFoam; this.foam.visible = anyFoam; }
    if (anyFoam) (this.foam.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    // Boat spray near pull-offs, throttled.
    if (this.game.time >= this.sprayAt) {
      this.sprayAt = this.game.time + 0.25;
      const boats = (this.game as any).boats?.boats as any[] | undefined;
      if (boats?.length) {
        for (const b of boats) {
          if (!b.position || b.wreck || Math.abs(b.speed ?? 0) < 1) continue;
          for (const po of PULLOFFS) {
            if (Math.hypot(b.position.x - po.x, b.position.z - po.z) < 12) { this.spray(po.x, this.groundY(po.x, po.z), po.z); break; }
          }
        }
      }
    }
    // Hold-E frond clearing, on foot only.
    let hint = '';
    if (!this.game.player.vehicle) {
      for (let i = 0; i < BLOCKAGES.length; i++) {
        const b = BLOCKAGES[i];
        if (this.game.time < b.clearUntil) continue;
        if (Math.hypot(p.x - b.x, p.z - b.z) < 3.5) {
          this.game.frameBlips.push({ x: b.x, z: b.z, color: '#9dff6a' });
          hint = `HOLD E - CLEAR FALLEN PALM ${Math.min(3, this.holdT).toFixed(1)} / 3.0 s`;
          if (this.holdIdx === i && this.game.input.down('KeyE')) {
            this.holdT += dt;
            if (this.holdT >= 3) {
              b.clearUntil = this.game.time + CLEAR_SECONDS;
              this.placeFrond(i, false);
              const pay = 40 + Math.floor(Math.random() * 51);
              this.game.bus.emit('cash', { amount: pay, reason: 'cleared a fallen palm' });
              this.game.bus.emit('toast', { big: 'PALM CLEARED!', small: `Fortuna Coast road open - +${pay} dollars` });
              this.holdT = 0; this.holdIdx = -1; hint = '';
            }
          } else { this.holdT = 0; this.holdIdx = i; }
          break;
        }
      }
      if (this.holdIdx >= 0 && hint === '') { this.holdT = 0; this.holdIdx = -1; }
    } else { this.holdT = 0; this.holdIdx = -1; }
    if (this.hint.textContent !== hint) this.hint.textContent = hint;
    const showHint = !!hint;
    if (this.hintShown !== showHint) { this.hintShown = showHint; this.hint.style.opacity = showHint ? '1' : '0'; }
  }

  dispose() {
    this.game.gfx.scene.remove(this.root);
    this.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.restRing?.remove();
    this.hint.remove();
    delete (this.game as any).islandCoastPbr;
  }
}
