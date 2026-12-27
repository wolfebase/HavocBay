/**
 * S325 - Interior PBR. Room.finish() (Interiors.ts) builds every walk-in room from one
 * shared path: a DressKit merged mesh (vertex colour + aGlow, `interior-v3` shader with
 * lamp pools / wall AO / interior fill) plus an `interior-atlas-*` textured mesh. This
 * system runs after all Room systems are constructed but before the first render, so it
 * can skin that shared path in place with zero extra draw calls: procedural wood / brushed
 * steel / marble / fabric / ceramic-tile bump + roughness maps are assigned to each
 * room's own base material. Vertex colours, lamp pools, portal culling and InteriorLife
 * doors are untouched. Bump fades out beyond 90 m from the player. The atlas (labels,
 * menus) is left alone on purpose - a bump map there would smear the print.
 *
 * Six room-keeper stations (one per district, outside the first six registered rooms)
 * support a 5-minute tidy shift: press E at a station, then hold E for 2 s at each of
 * the 6 clutter spots inside that room, in order. Tidying a spot twice resets the run.
 * Procedural textures only - no download can break an interior.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { globalUniforms } from '../render/Gfx';
import { INTERIORS, type Interior } from './Interiors';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';

const SHIFT_SECONDS = 300;
const HOLD_SECONDS = 2;
const FADE_DIST = 90;
const SPOTS_PER_SHIFT = 6;

interface Station {
  x: number; y: number; z: number;
  room: Interior | null;
  spots: { x: number; y: number; z: number }[];
}
interface Skin {
  mat: THREE.MeshStandardMaterial;
  cx: number; cz: number;
  baseRough: number;
  kind: number;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = a + Math.imul(a ^ (a >>> 15), 1 | a); t = t + Math.imul(t ^ (t >>> 7), 61 | t) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

type Kind = 'wood' | 'steel' | 'marble' | 'fabric' | 'tile';
const KINDS: Kind[] = ['wood', 'steel', 'marble', 'fabric', 'tile'];

/** One 256px detail texture (greyscale bump/roughness variant or a faint colour tint). */
function detailTex(kind: Kind, grey: boolean): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d')!;
  const r = mulberry(3250 + KINDS.indexOf(kind) * 97 + (grey ? 7 : 0));
  g.fillStyle = grey ? '#808080' : '#ffffff';
  g.fillRect(0, 0, 256, 256);
  const v = (lo: number, hi: number) => (lo + r() * (hi - lo)) * 255 | 0;
  const px = (rgb: number, a: number) => grey ? `rgba(${rgb},${rgb},${rgb},${a})` : `rgba(${rgb},${rgb},${rgb},${a})`;
  if (kind === 'wood') {
    for (let y = 0; y < 256; y += 32) {
      for (let x = 0; x < 256; x += 64) {
        g.fillStyle = px(v(0.32, 0.55), 0.65); g.fillRect(x + 1, y + 1, 62, 30);
        g.fillStyle = px(v(0.6, 0.8), 0.5); g.fillRect(x + 1, y + 1, 62, 2);
      }
      for (let i = 0; i < 26; i++) { g.fillStyle = px(v(0.25, 0.45), 0.35); g.fillRect(r() * 256, y + r() * 30, 12 + r() * 30, 1.4); }
    }
  } else if (kind === 'steel') {
    for (let i = 0; i < 240; i++) { g.fillStyle = px(v(0.3, 0.85), 0.3); g.fillRect(0, r() * 256, 256, 1); }
    for (let i = 0; i < 10; i++) { g.fillStyle = px(v(0.15, 0.3), 0.5); g.fillRect(0, r() * 256, 256, 3); }
  } else if (kind === 'marble') {
    for (let i = 0; i < 7; i++) {
      g.strokeStyle = px(v(0.25, 0.5), 0.6); g.lineWidth = 1 + r() * 2; g.beginPath();
      let x = r() * 256, y = r() * 256; g.moveTo(x, y);
      for (let s = 0; s < 5; s++) { x += (r() - 0.5) * 90; y += (r() - 0.5) * 90; g.lineTo(x, y); }
      g.stroke();
    }
    for (let i = 0; i < 300; i++) { g.fillStyle = px(v(0.7, 0.95), 0.25); g.fillRect(r() * 256, r() * 256, 2, 2); }
  } else if (kind === 'fabric') {
    for (let y = 0; y < 256; y += 6) for (let x = 0; x < 256; x += 6) {
      g.fillStyle = px(v(0.4, 0.75), 0.5); g.fillRect(x + (y % 12 ? 0 : 3), y, 5, 5);
    }
  } else {
    for (let y = 0; y < 256; y += 64) for (let x = 0; x < 256; x += 64) {
      g.fillStyle = px(v(0.55, 0.85), 0.55); g.fillRect(x + 2, y + 2, 60, 60);
      g.fillStyle = px(0.2, 0.9); g.fillRect(x, y, 64, 2); g.fillRect(x, y, 2, 64);
    }
    for (let i = 0; i < 200; i++) { g.fillStyle = px(v(0.3, 0.5), 0.3); g.fillRect(r() * 256, r() * 256, 2, 2); }
  }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 4;
  return t;
}

function paint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  _c.set(color);
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
function colBox(w: number, h: number, d: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(w, h, d), color).translate(x, y, z);
}
function colCyl(rt: number, rb: number, h: number, x: number, y: number, z: number, color: number, seg = 10): THREE.BufferGeometry {
  const g = paint(new THREE.CylinderGeometry(rt, rb, h, seg), color);
  g.translate(x, y, z);
  return g;
}

export class InteriorPbr implements System {
  position = new THREE.Vector3(205, 1, -32);
  private root = new THREE.Group();
  private stations: Station[] = [];
  private skins: Skin[] = [];
  private clutter!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private sparkGeo!: THREE.BufferGeometry;
  private sparkPos!: Float32Array;
  private sparkVel = new Float32Array(0);
  private sparkLife = new Float32Array(0);
  private sparks!: THREE.Points;
  private visible = false;
  private shiftActive = false;
  private shiftStation = -1;
  private shiftIdx = 0;
  private holdT = 0;
  private holdSpot = -1;
  private timeLeft = 0;
  private tidiedCount = 0;
  private tickAcc = 0;
  private hint = document.createElement('div');

  constructor(private game: Game) {
    (game as any).interiorPbr = this;
    this.root.name = 'interior-pbr';
    this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9a0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try {
      this.skinMaterials();
      this.buildStations();
      this.buildClutter();
      this.buildSparks();
      this.refreshClutter();
    } catch {
      this.skins.length = 0;
    }
  }

  debug() {
    return {
      active: this.shiftActive,
      visible: this.visible,
      skinned: this.skins.length,
      tidied: this.tidiedCount,
      stations: this.stations.length,
      shift: this.shiftActive ? this.shiftIdx : -1,
      wet: +globalUniforms.uWet.value.toFixed(2),
      hour: this.game.gfx.timeOfDay,
    };
  }

  /** Assign bump + roughness detail to every interior base material, before first render. */
  private skinMaterials() {
    const maps: THREE.CanvasTexture[][] = KINDS.map((k) => [detailTex(k, true), detailTex(k, true)]);
    const seen = new Set<THREE.Material>();
    this.game.gfx.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || typeof mesh.name !== 'string') return;
      if (!mesh.name.startsWith('interior-') || mesh.name.startsWith('interior-atlas-') ||
          mesh.name.startsWith('interior-glass-') || mesh.name.startsWith('interior-door:') ||
          mesh.name.startsWith('interior-ext')) return;
      const mat = mats.own(mesh, 'interior-pbr') as THREE.MeshStandardMaterial; // shared (Mats) -> private copy before re-skinning
      if (!mat || seen.has(mat) || !(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) return;
      seen.add(mat);
      let hash = 0;
      for (let i = 0; i < mesh.name.length; i++) hash = (hash * 31 + mesh.name.charCodeAt(i)) >>> 0;
      const kind = hash % KINDS.length;
      const geo = mesh.geometry;
      geo.computeBoundingBox();
      const ctr = geo.boundingBox!.getCenter(new THREE.Vector3());
      mat.bumpMap = maps[kind][0];
      mat.roughnessMap = maps[kind][1];
      mat.bumpScale = 0.35;
      mat.roughness = Math.min(1, Math.max(0.4, mat.roughness));
      this.skins.push({ mat, cx: ctr.x, cz: ctr.z, baseRough: mat.roughness, kind });
    });
  }

  private buildStations() {
    const fallback: [number, number][] = [
      [205, -32], [123, 33], [-41, 197], [205, 197], [-123, 197], [287, -295],
    ];
    const picked: Interior[] = [];
    if (INTERIORS.length) {
      const step = Math.max(1, Math.floor(INTERIORS.length / 6));
      for (let i = 0; i < 6 && i * step < INTERIORS.length; i++) picked.push(INTERIORS[i * step]);
    }
    for (let i = 0; i < 6; i++) {
      const room = picked[i] ?? null;
      let x: number, z: number, y: number;
      if (room && room.doors.length) {
        const d = room.doors[0];
        x = d.x + d.nx * 2.4; z = d.z + d.nz * 2.4; y = d.y;
      } else {
        [x, z] = fallback[i] as [number, number]; y = 0.18;
      }
      const spots: Station['spots'] = [];
      if (room) {
        const fracs: [number, number][] = [[0.2, 0.25], [0.45, 0.3], [0.72, 0.25], [0.25, 0.62], [0.55, 0.66], [0.8, 0.6]];
        for (const [fx, fz] of fracs) spots.push({
          x: room.min.x + fx * (room.max.x - room.min.x),
          y: room.min.y + 0.45,
          z: room.min.z + fz * (room.max.z - room.min.z),
        });
      } else {
        for (let s = 0; s < SPOTS_PER_SHIFT; s++) spots.push({ x: x - 4 + (s % 3) * 4, y: y + 0.45, z: z - 3 + Math.floor(s / 3) * 6 });
      }
      this.stations.push({ x, y, z, room, spots });
    }
    const parts: THREE.BufferGeometry[] = [];
    for (const st of this.stations) {
      parts.push(
        colBox(1.6, 1.0, 0.7, st.x, st.y + 0.5, st.z, 0x7a5a34), // keeper counter
        colBox(1.8, 0.08, 0.9, st.x, st.y + 1.04, st.z, 0x9a7a48), // counter top
        colCyl(0.05, 0.05, 2.2, st.x - 0.7, st.y + 1.1, st.z - 0.3, 0x3a3f46, 6), // sign post
        colBox(1.3, 0.5, 0.05, st.x - 0.7, st.y + 2.3, st.z - 0.3, 0xffd25a), // KEEPERS sign board
        colCyl(0.04, 0.04, 1.5, st.x + 0.65, st.y + 0.75, st.z + 0.25, 0x8a6a34, 6), // broom handle
        colBox(0.18, 0.45, 0.08, st.x + 0.65, st.y + 0.22, st.z + 0.25, 0xd8b84a), // broom head
        colCyl(0.22, 0.18, 0.3, st.x + 0.3, st.y + 0.15, st.z + 0.3, 0x4a90d9, 10), // bucket
        colCyl(0.09, 0.09, 0.12, st.x - 0.7, st.y + 2.62, st.z - 0.3, 0xffe9a0, 8), // lamp bulb
      );
    }
    const geo = mergeGeometries(parts)!;
    parts.forEach((g) => g.dispose());
    const kit = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));
    kit.name = 'interior-pbr-stations';
    kit.castShadow = true;
    kit.receiveShadow = true;
    this.root.add(kit);
    if (this.stations.length) this.position.set(this.stations[0].x, this.stations[0].y + 1, this.stations[0].z);
  }

  private buildClutter() {
    const geo = mergeGeometries([
      colBox(0.7, 0.5, 0.7, 0, 0.25, 0, 0xb08a4a), // crate
      colBox(0.5, 0.35, 0.5, 0.25, 0.68, 0.15, 0x8a6a3a), // stacked box
      colCyl(0.09, 0.09, 1.1, -0.3, 0.55, -0.2, 0x5a4632, 6), // mop
      colBox(0.3, 0.2, 0.3, -0.3, 0.1, 0.25, 0xc8c2b0), // rag pile
    ])!;
    this.clutter = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }), SPOTS_PER_SHIFT);
    this.clutter.name = 'interior-pbr-clutter';
    this.clutter.frustumCulled = false;
    this.root.add(this.clutter);
    // shared ring markers (one draw for every ring in the city)
    this.rings = inst.batch('ring', SPOTS_PER_SHIFT, { owner: this.root, base: new THREE.Matrix4().makeScale(1.1, 1.1, 1.1), color: 0xffd25a });
    this.rings.name = 'interior-pbr-rings';
    this.rings.frustumCulled = false;
    this.rings.renderOrder = 2;
  }

  private refreshClutter() {
    const st = this.shiftActive ? this.stations[this.shiftStation] : null;
    for (let i = 0; i < SPOTS_PER_SHIFT; i++) {
      const s = st ? st.spots[i] : null;
      const scale = s ? 1 : 0.001;
      _p.set(s?.x ?? 0, s ? s.y - 0.45 : -10, s?.z ?? 0);
      _q.identity();
      _s.setScalar(scale);
      _m.compose(_p, _q, _s);
      this.clutter.setMatrixAt(i, _m);
      _p.set(s?.x ?? 0, s ? s.y - 0.4 : -10, s?.z ?? 0);
      _m.compose(_p, _q, _s);
      this.rings.setMatrixAt(i, _m);
    }
    _s.setScalar(1);
    this.clutter.instanceMatrix.needsUpdate = true;
    this.rings.instanceMatrix.needsUpdate = true;
  }

  private buildSparks() {
    const N = 120;
    this.sparkPos = new Float32Array(N * 3);
    this.sparkVel = new Float32Array(N * 3);
    this.sparkLife = new Float32Array(N);
    for (let i = 0; i < N; i++) { this.sparkLife[i] = -1; this.sparkPos[i * 3 + 1] = -10; }
    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(this.sparkPos, 3));
    this.sparks = new THREE.Points(this.sparkGeo, new THREE.PointsMaterial({ color: 0xffe9a0, size: 0.18, transparent: true, opacity: 0.95, depthWrite: false }));
    this.sparks.name = 'interior-pbr-sparks';
    this.sparks.frustumCulled = false;
    this.root.add(this.sparks);
  }

  private burst(x: number, y: number, z: number) {
    let spawned = 0;
    for (let i = 0; i < this.sparkLife.length && spawned < 30; i++) {
      if (this.sparkLife[i] >= 0) continue;
      this.sparkLife[i] = 0.6 + Math.random() * 0.4;
      this.sparkPos[i * 3] = x + (Math.random() - 0.5) * 1.2;
      this.sparkPos[i * 3 + 1] = y + 0.2;
      this.sparkPos[i * 3 + 2] = z + (Math.random() - 0.5) * 1.2;
      this.sparkVel[i * 3] = (Math.random() - 0.5) * 1.6;
      this.sparkVel[i * 3 + 1] = 1.4 + Math.random() * 2.2;
      this.sparkVel[i * 3 + 2] = (Math.random() - 0.5) * 1.6;
      spawned++;
    }
  }

  private nearestStation(px: number, pz: number): number {
    let best = -1, bestD = 3.2;
    for (let i = 0; i < this.stations.length; i++) {
      const d = Math.hypot(px - this.stations[i].x, pz - this.stations[i].z);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  private insideRoom(st: Station, px: number, pz: number): boolean {
    if (!st.room) return true;
    const r = st.room;
    return px > r.min.x - 1 && px < r.max.x + 1 && pz > r.min.z - 1 && pz < r.max.z + 1;
  }

  private endShift(ok: boolean, pay = 0) {
    if (this.shiftActive && ok) {
      this.game.bus.emit('cash', { amount: pay, reason: 'room-keeper tidy shift' });
      this.game.bus.emit('toast', { big: 'ROOM TIDIED!', small: `All 6 clutter spots cleared - +${pay} dollars` });
    } else if (this.shiftActive) {
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: this.timeLeft <= 0 ? 'Time ran out - the room stays messy' : 'Tidy run reset' });
    }
    this.shiftActive = false;
    this.shiftStation = -1;
    this.shiftIdx = 0;
    this.holdT = 0;
    this.holdSpot = -1;
    this.timeLeft = 0;
    this.refreshClutter();
  }

  private director() {
    const px = this.game.player.position.x, pz = this.game.player.position.z;
    const wet = globalUniforms.uWet.value;
    for (const sk of this.skins) {
      const d = Math.hypot(px - sk.cx, pz - sk.cz);
      sk.mat.bumpScale = d > FADE_DIST ? 0.05 : 0.35 * (1 - 0.25 * (d / FADE_DIST));
      sk.mat.roughness = sk.baseRough - wet * (sk.kind === 1 ? 0.14 : 0.06); // steel wets most
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const p = this.game.player.position;
    let nearest = Infinity;
    for (const st of this.stations) nearest = Math.min(nearest, Math.hypot(p.x - st.x, p.z - st.z));
    this.visible = nearest < 600;
    this.root.visible = this.visible;
    if (!this.visible) { this.hint.style.opacity = '0'; this.tickAcc = 0; return; }
    this.tickAcc += dt;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.director(); }

    let sparkAny = false;
    for (let i = 0; i < this.sparkLife.length; i++) {
      if (this.sparkLife[i] < 0) continue;
      sparkAny = true;
      this.sparkLife[i] -= dt;
      if (this.sparkLife[i] <= 0) { this.sparkLife[i] = -1; this.sparkPos[i * 3 + 1] = -10; continue; }
      this.sparkVel[i * 3 + 1] -= 3.5 * dt;
      this.sparkPos[i * 3] += this.sparkVel[i * 3] * dt;
      this.sparkPos[i * 3 + 1] += this.sparkVel[i * 3 + 1] * dt;
      this.sparkPos[i * 3 + 2] += this.sparkVel[i * 3 + 2] * dt;
      if (this.sparkPos[i * 3 + 1] < 0.1) this.sparkPos[i * 3 + 1] = 0.1;
    }
    if (sparkAny) this.sparkGeo.attributes.position.needsUpdate = true;

    let hint = '';
    const nearStation = this.nearestStation(p.x, p.z);
    if (!this.game.player.vehicle) {
      if (this.shiftActive) {
        this.timeLeft -= dt;
        if (this.timeLeft <= 0) this.endShift(false);
        else {
          const st = this.stations[this.shiftStation];
          const target = st.spots[this.shiftIdx];
          this.game.frameBlips.push({ x: target.x, z: target.z, color: '#ffd25a' });
          this.position.set(target.x, target.y, target.z);
          const pulse = 1 + Math.sin(this.game.time * 3.2) * 0.12;
          for (let i = 0; i < SPOTS_PER_SHIFT; i++) {
            _p.set(st.spots[i].x, st.spots[i].y - 0.4, st.spots[i].z);
            _q.identity();
            const active = i === this.shiftIdx;
            _s.set(active ? pulse : 0.8, 1, active ? pulse : 0.8);
            _m.compose(_p, _q, _s);
            this.rings.setMatrixAt(i, _m);
          }
          _s.setScalar(1);
          this.rings.instanceMatrix.needsUpdate = true;
          if (!this.insideRoom(st, p.x, p.z)) {
            hint = `Enter the room - clutter spot ${this.shiftIdx + 1} / 6 is inside (${Math.ceil(this.timeLeft)} s left)`;
            this.holdT = 0; this.holdSpot = -1;
          } else {
            let near = -1, bestD = 2.5;
            for (let i = 0; i < SPOTS_PER_SHIFT; i++) {
              const d = Math.hypot(p.x - st.spots[i].x, p.z - st.spots[i].z);
              if (d < bestD) { bestD = d; near = i; }
            }
            if (near >= 0) {
              if (near === this.shiftIdx) {
                hint = `HOLD E - TIDY SPOT ${this.shiftIdx + 1} / 6  ${Math.min(HOLD_SECONDS, this.holdT).toFixed(1)} / ${HOLD_SECONDS.toFixed(1)} s  (${Math.ceil(this.timeLeft)} s left)`;
                if (this.holdSpot === near && this.game.input.down('KeyE')) {
                  this.holdT += dt;
                  if (this.holdT >= HOLD_SECONDS) {
                    this.tidiedCount++;
                    this.burst(st.spots[near].x, st.spots[near].y, st.spots[near].z);
                    this.game.bus.emit('toast', { big: `SPOT ${near + 1} TIDIED!`, small: `${this.shiftIdx + 1} of 6 cleared` });
                    this.holdT = 0; this.holdSpot = -1; this.shiftIdx++;
                    if (this.shiftIdx >= SPOTS_PER_SHIFT) this.endShift(true, 120 + Math.floor(Math.random() * 131));
                  }
                } else { this.holdT = 0; this.holdSpot = near; }
              } else if (near < this.shiftIdx) {
                hint = 'Spot already tidied - hold E resets the run!';
                if (this.holdSpot === near && this.game.input.down('KeyE')) {
                  this.holdT += dt;
                  if (this.holdT >= HOLD_SECONDS) { this.endShift(false); hint = ''; }
                } else { this.holdT = 0; this.holdSpot = near; }
              } else {
                hint = 'That spot is not next - follow the pulsing gold ring';
                this.holdT = 0; this.holdSpot = -1;
              }
            } else { this.holdT = 0; this.holdSpot = -1; }
          }
        }
      } else if (this.game.input.pressed('KeyE')) {
        if (nearStation >= 0) {
          this.shiftActive = true; this.shiftStation = nearStation; this.shiftIdx = 0;
          this.holdT = 0; this.holdSpot = -1; this.timeLeft = SHIFT_SECONDS;
          this.refreshClutter();
          this.game.bus.emit('toast', { big: 'TIDY SHIFT!', small: 'Clear all 6 clutter spots in order - enter the room' });
        }
      } else if (nearStation >= 0) {
        hint = 'E - Room-keeper tidy shift (6 spots, 5 minutes)';
      }
    }
    if (this.hint.textContent !== hint) this.hint.textContent = hint;
    this.hint.style.opacity = hint ? '1' : '0';
  }
}
