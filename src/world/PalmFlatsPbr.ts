/**
 * Palm Flats plaza (CX 451, CZ 369, ground y 0). All standing parts —
 * stucco wall bands, pool decks, sand shades and the lifeguard stand — are
 * merged into ONE mesh on ONE shared vertex-colour material, which the
 * resort-prop InstancedMesh shares too. A second merged mesh carries the
 * glow strips (pool edges, stand roof trim) on ONE glow material. That is
 * the whole plaza: 2 materials, 2 standing draw calls. Markers and string
 * lights ride SharedInst. 6 power-washable grime spots and a lifeguard
 * rescue shift at the stand. update() returns on its first line when the
 * camera is over 300 m. At rest only the front sign + one ring show;
 * props, markers and lights appear only while a run is live (S3945).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { cityArt } from './CityArt';
import { districtAt } from './Layout';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';

const X0 = 328, X1 = 574, Z0 = 205, Z1 = 492;
const CX = 451, CZ = 369;
const GATE = 300;
const STAND = { x: 451, z: 340 };
const GRIME_HOLD = 3, CLEAN_SECS = 1200;
const SHIFT_SECS = 300, SHIFT_HOLD = 2;

const SWIMMERS: { x: number; z: number }[] = [
  { x: 410, z: 540 }, { x: 451, z: 560 }, { x: 492, z: 540 }, { x: 451, z: 520 },
];
const POOLS: { x: number; z: number; w: number; d: number }[] = [
  { x: 451, z: 369, w: 28, d: 14 }, { x: 451, z: 451, w: 28, d: 14 }, // block centres: x 410 and 492 are streets
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

function plane(w: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  // Non-indexed, no uv — groundParts merges planes with flat() boxes; indexed/uv mismatch made mergeGeometries return null.
  const g = new THREE.PlaneGeometry(w, d).toNonIndexed(); g.rotateX(-Math.PI / 2); g.translate(x, y, z); g.deleteAttribute('uv');
  return tint(g, hex);
}
function wall(w: number, h: number, x: number, y: number, z: number, yaw: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, h); g.rotateY(yaw); g.translate(x, y, z);
  const n = g.toNonIndexed(); n.deleteAttribute('uv'); // same shape as plane()/box(): merges with them
  return tint(n, hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, yaw = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d); if (yaw) g.rotateY(yaw); g.translate(x, y, z);
  return tint(flat(g), hex);
}

/** Palm trunk + fronds + umbrella + lounger cluster, origin at ground. */
function propGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.18, 0.3, 5.4, 7); trunk.translate(0, 2.7, 0);
  parts.push(tint(flat(trunk), 0x8a6242));
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    const frond = new THREE.BoxGeometry(3.6, 0.08, 0.55); frond.rotateY(a); frond.translate(Math.cos(a) * 1.5, 0, Math.sin(a) * 1.5);
    frond.rotateX(0.35);
    parts.push(tint(flat(frond), i % 2 ? 0x2f8a4a : 0x3fae5a));
  }
  const pole = new THREE.CylinderGeometry(0.05, 0.05, 2.4, 6); pole.translate(1.6, 1.2, 1.2);
  parts.push(tint(flat(pole), 0xb8b8c0));
  const shade = new THREE.ConeGeometry(1.7, 0.5, 10); shade.translate(1.6, 2.5, 1.2);
  parts.push(tint(flat(shade), 0xffd23a));
  const lounger = new THREE.BoxGeometry(2.0, 0.35, 0.7); lounger.rotateY(-0.4); lounger.translate(-1.4, 0.35, 1.4);
  parts.push(tint(flat(lounger), 0xe8e4da));
  const back = new THREE.BoxGeometry(0.7, 0.9, 0.35); back.rotateY(-0.4); back.translate(-2.2, 0.7, 1.1);
  parts.push(tint(flat(back), 0xd8452e));
  return mergeGeometries(parts, false)!;
}

export class PalmFlatsPbr implements System {
  private front = new THREE.Group();
  private frontRing!: InstHandle;
  private standing!: THREE.Mesh;
  private glow!: THREE.Mesh;
  private props!: THREE.InstancedMesh;
  private flatMarkers!: InstBatch;
  private hoopMarker!: InstBatch;
  private lights!: InstBatch;
  private hint: HTMLDivElement;
  private built = false;
  private disposed = false;
  private patchPlanes = 0;
  private grime: { x: number; z: number; cleanUntil: number }[] = [];
  private cleaned = 0;
  private grimeHold = 0; private grimeNear = -1;
  private shift = false; private shiftUntil = 0; private shiftNext = 0; private shiftHold = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private markerCache: { x: number; y: number; z: number; s: number; on: boolean }[] = [];
  private blip = { x: 0, z: 0, color: '#ffd23a' };

  constructor(private game: Game) {
    (game as any).palmFlatsPbr = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    for (let i = 0; i < 6; i++) this.grime.push({ x: POOLS[i % POOLS.length].x + (i % 4 < 2 ? 14 : -14), z: POOLS[i % POOLS.length].z + (i % 3 - 1) * 5, cleanUntil: 0 });
    try { this.build(); } catch { this.built = false; }
    // Rest front only: one lettered sign + one 2.2 m ring, south of the stand
    // (stand base ends z 341.6, ring edge 342.8; road z 328 is north, off-pavement).
    this.front.name = 'palm-flats-front';
    props.add(this.front, 'sign', { x: STAND.x, z: 345, rotY: 0, text: 'PALM FLATS', color: 0x26c6d9 });
    this.frontRing = inst.add('ring', { x: STAND.x, y: 0.06, z: 345, scale: 2.2, color: 0x26c6d9, owner: this.front });
    this.front.visible = false;
    game.gfx.scene.add(this.front);
  }

  private build() {
    const g = this.game;
    // Palm Flats identity: the rect is the spec area; districtAt says suburbs
    // on the north half and beach on the south — the patch layer covers both.
    void districtAt(CX, CZ);
    // Every standing part goes into ONE list, tinted per part, and merges
    // into a single mesh on one shared vertex-colour material (the props
    // InstancedMesh below shares that same material object).
    const standingMat = mats.std({ vertexColors: true, roughness: 0.85 });
    const parts: THREE.BufferGeometry[] = [];
    const push = (geo: THREE.BufferGeometry) => parts.push(geo);
    // Stucco bands on building faces that front a road, within the rect.
    if (cityArt.sheets) for (const b of g.city.buildings) { // the 4.2 m band lay over windows and doors: off (?sheets=1)
      if (b.x < X0 || b.x > X1 || b.z < Z0 || b.z > Z1 || b.h < 4 || b.h > 30) continue;
      const faces: { w: number; nx: number; nz: number }[] = [
        { w: b.w, nx: -1, nz: 0 }, { w: b.w, nx: 1, nz: 0 }, { w: b.d, nx: 0, nz: -1 }, { w: b.d, nx: 0, nz: 1 },
      ];
      for (const f of faces) {
        const fx = b.x + f.nx * (b.w / 2 + 0.12);
        const fz = b.z + f.nz * (b.d / 2 + 0.12);
        const nearRoad = f.nx !== 0 ? Math.abs(fx - Math.round(fx / 82) * 82) : Math.abs(fz - Math.round(fz / 82) * 82);
        if (nearRoad < 8.4 || nearRoad > 14) continue;
        const yaw = f.nx !== 0 ? (f.nx < 0 ? -Math.PI / 2 : Math.PI / 2) : f.nz < 0 ? Math.PI : 0;
        push(wall(f.w - 1.5, Math.min(4.2, b.h * 0.8), fx, (b.y0 ?? 0) + 2.1, fz, yaw, 0xd8cdb8));
        break;
      }
    }
    // Pool decks: pale surround + blue water inset.
    for (const p of POOLS) {
      push(plane(p.w + 4, p.d + 4, p.x, 0.24, p.z, 0xc4d4d8));
      push(plane(p.w, p.d, p.x, 0.28, p.z, 0x2fa3c8));
    }
    // Sand shade under the palms.
    for (const cz of [287, 369, 451]) { // block interiors only: x 410 / 492 are streets, the block edges are sidewalk
      push(plane(10, 10, 451 - 18, 0.22, cz + 18, 0xe0d0a8));
      push(plane(10, 10, 451 + 18, 0.22, cz === 369 ? cz - 18 : cz + 18, 0xe0d0a8));
    }
    // Lifeguard stand (concrete base, stucco hut, red roof) at the south road.
    push(box(3.2, 0.3, 3.2, STAND.x, 0.35, STAND.z, 0xe8e8e8));
    for (const sx of [-1.3, 1.3]) for (const sz of [-1.3, 1.3]) push(box(0.25, 2.6, 0.25, STAND.x + sx, 1.6, STAND.z + sz, 0x9aa4b0));
    push(box(3.4, 0.2, 3.4, STAND.x, 3.0, STAND.z, 0xd8452e));
    push(box(2.6, 0.9, 2.6, STAND.x, 1.1, STAND.z, 0xf2e2c8));
    this.patchPlanes = parts.length;
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!merged) { this.built = false; return; }
    this.standing = new THREE.Mesh(merged, standingMat);
    this.standing.name = 'palm-flats-standing'; this.standing.renderOrder = 3;
    this.standing.receiveShadow = true; this.standing.visible = false; this.standing.frustumCulled = false;
    this.standing.matrixAutoUpdate = false; this.standing.updateMatrix();
    g.gfx.scene.add(this.standing);
    // Glow strips: pool-deck edges and the lifeguard roof trim, one mesh, one material.
    const glowParts: THREE.BufferGeometry[] = [];
    for (const p of POOLS) {
      glowParts.push(box(p.w + 4, 0.08, 0.3, p.x, 0.33, p.z - p.d / 2 - 2, 0x26c6d9));
      glowParts.push(box(p.w + 4, 0.08, 0.3, p.x, 0.33, p.z + p.d / 2 + 2, 0x26c6d9));
      glowParts.push(box(0.3, 0.08, p.d + 4, p.x - p.w / 2 - 2, 0.33, p.z, 0x26c6d9));
      glowParts.push(box(0.3, 0.08, p.d + 4, p.x + p.w / 2 + 2, 0.33, p.z, 0x26c6d9));
    }
    glowParts.push(box(3.4, 0.1, 0.25, STAND.x, 3.12, STAND.z - 1.6, 0xffd23a));
    glowParts.push(box(3.4, 0.1, 0.25, STAND.x, 3.12, STAND.z + 1.6, 0xffd23a));
    glowParts.push(box(0.25, 0.1, 3.2, STAND.x - 1.6, 3.12, STAND.z, 0xffd23a));
    glowParts.push(box(0.25, 0.1, 3.2, STAND.x + 1.6, 3.12, STAND.z, 0xffd23a));
    const glowMerged = mergeGeometries(glowParts, false);
    glowParts.forEach((p) => p.dispose());
    if (!glowMerged) { this.built = false; return; }
    this.glow = new THREE.Mesh(glowMerged, mats.basic({ vertexColors: true }));
    this.glow.name = 'palm-flats-glow'; this.glow.renderOrder = 4;
    this.glow.visible = false; this.glow.frustumCulled = false;
    this.glow.matrixAutoUpdate = false; this.glow.updateMatrix();
    g.gfx.scene.add(this.glow);

    // Resort prop clusters around the pools / paths: ONE InstancedMesh, sharing the standing material, 8 instances.
    this.props = new THREE.InstancedMesh(propGeometry(), standingMat, POOLS.length * 4);
    this.props.name = 'palm-resort-props'; this.props.frustumCulled = false; this.props.visible = false;
    const tints = [0xffffff, 0xffe9c8, 0xc8e8ff, 0xfff2b0, 0xe8ffd8];
    let pi = 0;
    for (const p of POOLS) for (const [ox, oz] of [[-p.w / 2 - 4, 0], [p.w / 2 + 4, 0], [0, -p.d / 2 - 4], [0, p.d / 2 + 4]] as const) {
      this.euler.set(0, (pi * 2.39) % Math.PI * 2, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(p.x + ox, 0.2, p.z + oz); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.props.setMatrixAt(pi, this.mat);
      this.props.setColorAt(pi, this.tmpColor.setHex(tints[pi % tints.length]));
      pi++;
    }
    if (this.props.instanceColor) this.props.instanceColor.needsUpdate = true;
    this.props.instanceMatrix.needsUpdate = true;
    g.gfx.scene.add(this.props);

    // Markers on SharedInst: 10 flat rings (6 grime + 4 swimmers) + 1 upright lifeguard hoop.
    this.flatMarkers = inst.batch('ring', 10, { color: 0xffffff });
    this.hoopMarker = inst.batch('hoop', 1, { color: 0x22d8ff });
    for (let i = 0; i < 6; i++) this.flatMarkers.setColorAt(i, this.tmpColor.setHex(0xff8a3d));
    for (let i = 0; i < 4; i++) this.flatMarkers.setColorAt(6 + i, this.tmpColor.setHex(0xffd23a));
    this.flatMarkers.visible = false; this.hoopMarker.visible = false;

    // String lights: 64 warm orbs catenary-strung between prop clusters.
    this.lights = inst.batch('orb', 64, { color: 0xffd98a, base: new THREE.Matrix4().makeScale(0.28, 0.28, 0.28) });
    for (let i = 0; i < 64; i++) {
      const span = i % 16, t = span / 15;
      const ax = 390 + (span % 4) * 22, az = 260 + Math.floor(span / 4) * 60;
      this.pos.set(ax + t * 14, 4.6 - Math.sin(t * Math.PI) * 0.8, az + t * 6);
      this.mat.makeTranslation(this.pos.x, this.pos.y, this.pos.z);
      this.lights.setMatrixAt(i, this.mat);
    }
    this.lights.visible = false;
    this.built = true;
  }

  debug() {
    return {
      active: this.built,
      visible: this.built && (!!this.standing && this.standing.visible),
      patches: this.patchPlanes, chunks: 1,
      cleaned: this.cleaned, shift: this.shift, shiftNext: this.shift ? this.shiftNext : -1,
      grimeDirty: this.grime.filter((g) => g.cleanUntil <= this.game.time).length,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  /** Assign .visible only when it actually changes (THREE objects and InstBatch both expose it). */
  private setVis(o: THREE.Object3D | InstBatch, on: boolean) {
    if (o.visible !== on) o.visible = on;
  }

  private hideAll() {
    this.setVis(this.front, false);
    if (this.standing) this.setVis(this.standing, false);
    if (this.glow) this.setVis(this.glow, false);
    if (this.props) this.setVis(this.props, false);
    if (this.flatMarkers) this.setVis(this.flatMarkers, false);
    if (this.hoopMarker) this.setVis(this.hoopMarker, false);
    if (this.lights) this.setVis(this.lights, false);
    this.setHint('');
  }

  private setMarker(i: number, x: number, y: number, z: number, scale: number, on: boolean, flatDown = false) {
    const batch = flatDown ? this.flatMarkers : this.hoopMarker;
    if (!batch || !batch.visible) return; // hidden batch: skip the matrix write, cache stays stale so re-show writes
    const last = this.markerCache[i];
    if (last && last.x === x && last.y === y && last.z === z && last.s === scale && last.on === on) return;
    const idx = flatDown ? (i < 6 ? i : i - 1) : 0;
    if (!on) { this.scl.set(0, 0, 0); this.mat.compose(this.pos.set(0, -999, 0), this.quat.identity(), this.scl); }
    else {
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler); // 'ring' geometry is already flat; 'hoop' is upright
      this.pos.set(x, y, z); this.scl.set(scale, scale, scale); this.mat.compose(this.pos, this.quat, this.scl);
    }
    batch.setMatrixAt(idx, this.mat);
    this.markerCache[i] = { x, y, z, s: scale, on };
  }
  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camSq = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ);
    if (camSq > GATE * GATE) { this.hideAll(); return; } // > 300 m: first line, no work at all
    if (!this.built) { this.setHint(''); return; }
    const g = this.game, p = g.player.position;
    this.setVis(this.standing, true);
    this.setVis(this.glow, true);
    this.setVis(this.front, true);
    // Rest front (S3945): only the PALM FLATS sign + one 2.2 m ring (front
    // group) plus the merged standing mesh behind it (lifeguard stand, pool
    // decks, palm rows). Props, markers and string lights appear only while
    // a run is live - rescue shift, power-washing a grime spot, or standing
    // at the stand to start one - and disappear when it ends.
    let atGrime = false;
    for (const gr of this.grime) if (Math.hypot(p.x - gr.x, p.z - gr.z) < 3.5) atGrime = true;
    const standDist = Math.hypot(p.x - STAND.x, p.z - STAND.z);
    const runLive = this.shift || atGrime || (standDist < 4.5 && !g.player.vehicle);
    const showDress = runLive;
    this.setVis(this.props, showDress);
    this.setVis(this.flatMarkers, showDress); this.setVis(this.hoopMarker, showDress);
    const tod = g.gfx.timeOfDay;
    this.setVis(this.lights, showDress && (tod >= 17.5 || tod < 6.5));

    // Grime spots: hold E 3 s within 3.5 m to power-wash.
    let hint = '';
    this.grimeNear = -1;
    for (let i = 0; i < this.grime.length; i++) {
      const gr = this.grime[i];
      const dirty = gr.cleanUntil <= g.time;
      this.setMarker(i, gr.x, 0.35, gr.z, dirty ? 1.4 + 0.25 * Math.sin(g.time * 3 + i) : 0.7, true, true);
      if (dirty && !g.player.vehicle && Math.hypot(p.x - gr.x, p.z - gr.z) < 3.5) this.grimeNear = i;
    }
    this.setMarker(6, STAND.x, 3.6, STAND.z, this.shift ? 1.2 : 0.9 + 0.15 * Math.sin(g.time * 2), true);
    for (let i = 0; i < 4; i++) {
      const s = SWIMMERS[i];
      this.setMarker(7 + i, s.x, 0.6, s.z, 2.2, this.shift && i === this.shiftNext, true);
    }

    if (this.shift) {
      if (g.time >= this.shiftUntil) {
        this.shift = false; this.toast('SHIFT OVER', 'A swimmer got away - no pay this time');
      } else {
        const s = SWIMMERS[this.shiftNext];
        const d = Math.hypot(p.x - s.x, p.z - s.z);
        this.blip.x = s.x; this.blip.z = s.z;
        g.frameBlips.push(this.blip);
        if (d < 8 && g.input.down('KeyE')) {
          this.shiftHold += dt;
          if (this.shiftHold >= SHIFT_HOLD) {
            this.shiftHold = 0; this.shiftNext++;
            if (this.shiftNext >= 4) {
              this.shift = false;
              const amt = 150 + Math.floor(Math.random() * 151);
              this.pay(amt, 'lifeguard rescue shift');
              this.toast('SHIFT COMPLETE', `${amt} dollars - all four swimmers saved`);
            } else this.toast('SWIMMER SAVED', `Rescuer ${this.shiftNext} of 4 - next blip is gold`);
          }
        } else this.shiftHold = Math.max(0, this.shiftHold - dt * 2);
        hint = `RESCUE ${this.shiftNext + 1}/4 - hold E beside the gold ring (${this.shiftHold.toFixed(1)} / ${SHIFT_HOLD} s)`;
      }
    } else if (this.grimeNear >= 0) {
      if (g.input.down('KeyE')) {
        this.grimeHold += dt;
        if (this.grimeHold >= GRIME_HOLD) {
          this.grimeHold = 0;
          const gr = this.grime[this.grimeNear];
          gr.cleanUntil = g.time + CLEAN_SECS; this.cleaned++;
          const amt = 40 + Math.floor(Math.random() * 51);
          this.pay(amt, 'power wash grime');
          this.toast('SPARKLING', `${amt} dollars - grime spot clean for 20 minutes`);
        }
      } else this.grimeHold = Math.max(0, this.grimeHold - dt * 2);
      hint = `Hold E to power-wash the grime (${this.grimeHold.toFixed(1)} / ${GRIME_HOLD} s)`;
    } else if (standDist < 4.5 && !g.player.vehicle) {
      if (g.input.pressed('KeyE')) {
        this.shift = true; this.shiftUntil = g.time + SHIFT_SECS; this.shiftNext = 0; this.shiftHold = 0;
        this.toast('RESCUE SHIFT', 'Hold E beside each gold ring in the bay - 4 swimmers, 5 minutes');
      }
      hint = 'E - lifeguard rescue shift (5 min, 4 swimmers)';
    }
    this.setHint(hint);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.built = false;
    this.game.gfx.scene.remove(this.front);
    this.frontRing?.remove();
    if (this.standing) { this.game.gfx.scene.remove(this.standing); this.standing.geometry.dispose(); }
    if (this.glow) { this.game.gfx.scene.remove(this.glow); this.glow.geometry.dispose(); }
    if (this.props) { this.game.gfx.scene.remove(this.props); this.props.geometry.dispose(); }
    // standing/glow materials are shared via mats.* (dispose is a no-op for them); do not dispose them.
    this.flatMarkers?.dispose(); this.hoopMarker?.dispose(); this.lights?.dispose();
    this.hint?.remove();
    delete (this.game as any).palmFlatsPbr;
  }

  private setHint(hint: string) {
    if (hint !== this.hint.textContent) this.hint.textContent = hint;
    const op = hint ? '1' : '0';
    if (this.hint.style.opacity !== op) this.hint.style.opacity = op;
  }
}
