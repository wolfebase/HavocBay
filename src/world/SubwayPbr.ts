/**
 * S222 — Subway PBR upgrade. Overlay PBR patch layer for the existing
 * Subway.ts halls (stations (-41,-20) DOWNTOWN and (41,341) SUNSET SHORE,
 * platform y -3.6): tile platform + track-bed floors, concrete walls and
 * stair wells, painted-metal canopy / rails / tunnel panels along the bore
 * (-67,-17 -> -41,-17 -> 15,344 -> 41,344). CC0 sets already on disk
 * (concrete_floor_02, concrete_pavement, bridge painted-metal shutter),
 * world-space UVs, wet-darkening via uWet, distance-faded past 120 m.
 * 8 instanced benches, 4 instanced signal posts with pulsing glows, and
 * 4 clearable debris spots. DO: E at a street kiosk for a 5-minute train
 * shift (4 door stops in order, hold E 1 s each, wrong door resets),
 * hold E 3 s on debris for 40-90 dollars. Never rebuilds the stations.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook } from './Materials';
import type { Game, System } from '../core/Game';

const PY = -3.6;
const STATIONS = [
  { name: 'DOWNTOWN', cx: -41, cz: -20 },
  { name: 'SUNSET SHORE', cx: 41, cz: 341 },
];
const BORE: [number, number][] = [[-67, -17], [-41, -17], [15, 344], [41, 344]];
const OPEN_H = 5, REACH = 600, FADE_NEAR = 92, FADE_FAR = 120;
const SHIFT_SECS = 300, STOP_HOLD = 1, DEBRIS_HOLD = 3, CLEAN_SECS = 1200;

const STOP_OFFS = [-12, -4, 4, 12]; // stop x-offsets from station centre
const DEBRIS: { cx: number; cz: number; ox: number; oz: number }[] = [
  { cx: -41, cz: -20, ox: -8, oz: -1.2 }, { cx: -41, cz: -20, ox: 9, oz: -1.2 },
  { cx: 41, cz: 341, ox: -9, oz: -1.2 }, { cx: 41, cz: 341, ox: 8, oz: -1.2 },
];

function tex(dir: string, kind: string, srgb: boolean): THREE.Texture {
  return Assets.texture(`assets/textures/${dir}/${kind}`, { srgb, aniso: 4 });
}
function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.94;`);
  };
}
/** World-space UVs picked by dominant normal: floors use xz, walls use height + along-axis. */
function surfaceUVHook(scale: number) {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.vertexShader = s.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
      #ifdef USE_MAP
        vMapUv = (abs(vHbN.y) > 0.6 ? vHbW.xz : (abs(vHbN.x) > abs(vHbN.z) ? vec2(vHbW.z, vHbW.y) : vec2(vHbW.x, vHbW.y))) * ${scale.toFixed(5)};
      #endif
      #ifdef USE_NORMALMAP
        vNormalMapUv = (abs(vHbN.y) > 0.6 ? vHbW.xz : (abs(vHbN.x) > abs(vHbN.z) ? vec2(vHbW.z, vHbW.y) : vec2(vHbW.x, vHbW.y))) * ${scale.toFixed(5)};
      #endif
      #ifdef USE_ROUGHNESSMAP
        vRoughnessMapUv = (abs(vHbN.y) > 0.6 ? vHbW.xz : (abs(vHbN.x) > abs(vHbN.z) ? vec2(vHbW.z, vHbW.y) : vec2(vHbW.x, vHbW.y))) * ${scale.toFixed(5)};
      #endif`);
  };
}
function pbrMat(dir: string, stem: string, scale: number, key: string, wet: number, tint: number): THREE.MeshStandardMaterial {
  try {
    const mat = new THREE.MeshStandardMaterial({
      map: tex(dir, `${stem}_diff_1k.jpg`, true), normalMap: tex(dir, `${stem}_nor_gl_1k.jpg`, false),
      roughnessMap: tex(dir, `${stem}_rough_1k.jpg`, false), roughness: 1, metalness: 0.05,
      transparent: true, depthWrite: false, color: tint,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    return hook(mat, key, baseHook, surfaceUVHook(scale), fadeHook(), wetHook(wet));
  } catch {
    return mats.std({ color: tint, roughness: 0.9, metalness: 0.05, transparent: true, opacity: 0.94 });
  }
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

/** Horizontal patch, origin at its centre, top face up. */
function floorPatch(w: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return tint(flat(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).translate(x, y, z)), hex);
}
/** Vertical patch facing `yaw` (rotation about Y), centre at (x, y, z). */
function wallPatch(w: number, h: number, x: number, y: number, z: number, yaw: number, hex: number): THREE.BufferGeometry {
  return tint(flat(new THREE.PlaneGeometry(w, h).rotateY(yaw).translate(x, y, z)), hex);
}
/** Ceiling patch facing down. */
function ceilPatch(w: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return tint(flat(new THREE.PlaneGeometry(w, d).rotateX(Math.PI / 2).translate(x, y, z)), hex);
}
/** Long tunnel panel parallel to a bore segment, offset sideways by `off`. */
function borePanel(a: [number, number], b: [number, number], off: number, y: number, h: number, hex: number): THREE.BufferGeometry {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const nx = (b[1] - a[1]) / len * off, nz = -(b[0] - a[0]) / len * off;
  return tint(flat(new THREE.PlaneGeometry(len, h).rotateY(Math.atan2(b[0] - a[0], b[1] - a[1]) + Math.PI / 2)
    .translate((a[0] + b[0]) / 2 + nx, y, (a[1] + b[1]) / 2 + nz)), hex);
}
/** Horizontal ceiling panel spanning a bore segment, facing down. */
function boreCeil(a: [number, number], b: [number, number], hex: number): THREE.BufferGeometry {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return tint(flat(new THREE.PlaneGeometry(len, 6.8).rotateX(Math.PI / 2).rotateY(Math.atan2(-(b[1] - a[1]), b[0] - a[0]))
    .translate((a[0] + b[0]) / 2, PY + 3.4, (a[1] + b[1]) / 2)), hex);
}
function benchGeo(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const seat = new THREE.BoxGeometry(2.6, 0.12, 0.8); seat.translate(0, 0.45, 0); p.push(tint(flat(seat), 0x6a4630));
  const back = new THREE.BoxGeometry(2.6, 0.6, 0.1); back.translate(0, 0.85, -0.38); p.push(tint(flat(back), 0x6a4630));
  for (const s of [-1.2, 1.2]) {
    const leg = new THREE.BoxGeometry(0.1, 0.45, 0.7); leg.translate(s, 0.22, 0); p.push(tint(flat(leg), 0x39434e));
    const arm = new THREE.BoxGeometry(0.1, 0.35, 0.7); arm.translate(s, 0.62, 0); p.push(tint(flat(arm), 0x39434e));
  }
  return mergeGeometries(p, false)!;
}
function signalGeo(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const pole = new THREE.CylinderGeometry(0.06, 0.08, 3.2, 6); pole.translate(0, 1.6, 0); p.push(tint(flat(pole), 0x2c343c));
  const head = new THREE.BoxGeometry(0.3, 0.7, 0.3); head.translate(0, 3.3, 0); p.push(tint(flat(head), 0x111418));
  for (const [dy, col] of [[0.22, 0xff4040], [0, 0x35e08a], [-0.22, 0xffd23e]] as const) {
    const lens = new THREE.SphereGeometry(0.09, 8, 6); lens.translate(0, 3.3 + dy, 0.17); p.push(tint(flat(lens), col));
  }
  return mergeGeometries(p, false)!;
}

export class SubwayPbr implements System {
  private group = new THREE.Group();
  private benches!: THREE.InstancedMesh;
  private signals!: THREE.InstancedMesh;
  private rings!: THREE.InstancedMesh;
  private glows!: THREE.Points;
  private glowPos = new Float32Array(4 * 3);
  private hint: HTMLDivElement;
  private visible = false;
  private stations = 2;
  private debrisClearUntil = new Float32Array(DEBRIS.length);
  private debrisHold = 0; private debrisNear = -1;
  private shift = false; private shiftUntil = 0; private stopIdx = 0; private stopHold = 0;
  private running = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private lastHint = '';
  private sigCol = new THREE.Color();

  constructor(private game: Game) {
    (game as any).subwayPbr = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#9fe8ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);

    const tile: THREE.BufferGeometry[] = [], conc: THREE.BufferGeometry[] = [], metal: THREE.BufferGeometry[] = [];
    for (const s of STATIONS) {
      tile.push(floorPatch(31, 3.0, s.cx, PY + 0.02, s.cz - 0.7, 0xb8c0c8));        // platform
      tile.push(floorPatch(33, 4.6, s.cx, PY - 0.38, s.cz + 3.1, 0x565d64));        // track bed
      tile.push(floorPatch(8, 2.2, s.cx, 0.37, s.cz + 8.6, 0x9aa4ac));              // kiosk canopy
      conc.push(wallPatch(34.6, 6, s.cx, PY + 3, s.cz - 2.44, 0, 0x9aa4ac));          // back wall
      conc.push(wallPatch(9.4, 6, s.cx - 17, PY + 3, s.cz - 0.75, Math.PI / 2, 0x8a949c)); // west wall
      conc.push(wallPatch(9.4, 6, s.cx + 17, PY + 3, s.cz + 1.5, -Math.PI / 2, 0x8a949c)); // east wall
      conc.push(wallPatch(5.4, 6, s.cx - 11.5, PY + 3, s.cz + 5.44, Math.PI, 0x9aa4ac)); // front stubs
      conc.push(wallPatch(5.4, 6, s.cx + 11.5, PY + 3, s.cz + 5.44, Math.PI, 0x9aa4ac));
      conc.push(ceilPatch(34.6, 7.4, s.cx, PY + 6.05, s.cz - 1.2, 0x39434e));        // roof soffit
      for (let i = -15; i <= 15; i += 3) metal.push(floorPatch(0.35, 4.2, s.cx + i, PY - 0.39, s.cz + 3.1, 0x3a3f45)); // sleepers
      metal.push(wallPatch(32, 0.14, s.cx, PY + 5.7, s.cz - 2.42, 0, 0x1f7a8a));     // teal wall band
    }
    for (let i = 0; i < BORE.length - 1; i++) { // y -4.1 to -0.2: the tunnel ends below the street (it stood 1.1 m out of it, across the city and through the bank)
      metal.push(borePanel(BORE[i], BORE[i + 1], 3.4, PY + 1.45, 3.9, 0x6a7076));
      metal.push(borePanel(BORE[i], BORE[i + 1], -3.4, PY + 1.45, 3.9, 0x6a7076));
      metal.push(boreCeil(BORE[i], BORE[i + 1], 0x39434e));
    }
    const add = (geos: THREE.BufferGeometry[], m: THREE.Material) => {
      if (!geos.length) return;
      const mesh = new THREE.Mesh(mergeGeometries(geos, false)!, m);
      mesh.name = 'subway-pbr-patch'; mesh.frustumCulled = false; mesh.renderOrder = 1;
      this.group.add(mesh);
    };
    add(tile, pbrMat('concrete_floor_02', 'concrete_floor_02', 0.12, 'subwaypbr-tile', 0.9, 0xffffff));
    add(conc, pbrMat('concrete_pavement', 'concrete_pavement', 0.1, 'subwaypbr-concrete', 0.7, 0xc8ccd0));
    add(metal, pbrMat('bridge', 'painted_metal_shutter', 0.14, 'subwaypbr-metal', 1.1, 0xffffff));

    this.benches = new THREE.InstancedMesh(benchGeo(), mats.std({ vertexColors: true, roughness: 0.8 }), 8);
    this.benches.name = 'subway-pbr-benches'; this.benches.frustumCulled = false;
    let bi = 0;
    for (const s of STATIONS) for (const ox of [-11, -3.5, 4, 11.5]) {
      this.mat.compose(this.pos.set(s.cx + ox, PY, s.cz - 1.4), this.quat.setFromEuler(this.euler.set(0, Math.PI, 0)), this.scl);
      this.benches.setMatrixAt(bi++, this.mat);
    }
    this.benches.instanceMatrix.needsUpdate = true;
    this.group.add(this.benches);

    this.signals = new THREE.InstancedMesh(signalGeo(), mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.5, emissive: 0xffffff, emissiveIntensity: 0.25 }), 4);
    this.signals.name = 'subway-pbr-signals'; this.signals.frustumCulled = false;
    let si = 0;
    for (const s of STATIONS) for (const ox of [-13, 13]) {
      this.mat.compose(this.pos.set(s.cx + ox, PY, s.cz - 1.8), this.quat.setFromEuler(this.euler.set(0, 0, 0)), this.scl);
      this.signals.setMatrixAt(si++, this.mat);
      this.glowPos[si * 3] = s.cx + ox; this.glowPos[si * 3 + 1] = PY + 3.5; this.glowPos[si * 3 + 2] = s.cz - 1.6;
    }
    this.signals.instanceMatrix.needsUpdate = true;
    this.group.add(this.signals);

    this.rings = new THREE.InstancedMesh(new THREE.TorusGeometry(1, 0.09, 8, 28).rotateX(-Math.PI / 2),
      mats.basic({ color: 0xffd23e, transparent: true, opacity: 0.95, depthWrite: false }), DEBRIS.length);
    this.rings.name = 'subway-pbr-debris'; this.rings.frustumCulled = false; this.rings.renderOrder = 3;
    this.group.add(this.rings);

    const glowGeo = new THREE.BufferGeometry();
    glowGeo.setAttribute('position', new THREE.BufferAttribute(this.glowPos, 3));
    this.glows = new THREE.Points(glowGeo, new THREE.PointsMaterial({ color: 0xffd23e, size: 0.55, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.glows.name = 'subway-pbr-glows'; this.glows.frustumCulled = false;
    this.group.add(this.glows);

    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.visible, visible: this.visible, stations: this.stations,
      running: this.running, shift: this.shift, stop: this.stopIdx,
      debris: DEBRIS.map((_, i) => this.game.time < this.debrisClearUntil[i] ? 0 : 1),
      wet: +globalUniforms.uWet.value.toFixed(2), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private isOpen() { return this.game.gfx.timeOfDay >= OPEN_H; }
  private setHint(s: string) {
    if (s === this.lastHint) return; this.lastHint = s;
    this.hint.textContent = s; this.hint.style.opacity = s ? '1' : '0';
  }
  private nearStation(x: number, z: number): number {
    let best = 1e9, idx = -1;
    STATIONS.forEach((s, i) => { const d = Math.hypot(x - s.cx, z - s.cz); if (d < best) { best = d; idx = i; } });
    return best;
  }

  update(dt: number) {
    const g = this.game, p = g.player.position, cam = g.gfx.camera.position;
    const camNear = this.nearStation(cam.x, cam.z) < REACH;
    const open = this.isOpen();
    if (!open || !camNear) {
      if (this.visible) { this.visible = false; this.group.visible = false; this.setHint(''); }
      if (this.shift) { this.shift = false; this.stopIdx = 0; this.stopHold = 0; }
      return;
    }
    if (!this.visible) { this.visible = true; this.group.visible = true; }

    const night = g.gfx.night;
    // signal glows pulse at night; instance colours alternate red/green by game time
    (this.glows.material as THREE.PointsMaterial).opacity = 0.25 + night * 0.65 * (0.6 + 0.4 * Math.sin(g.time * 3));
    for (let i = 0; i < 4; i++) {
      this.signals.setColorAt(i, this.sigCol.setHex(Math.floor(g.time * 0.8 + i * 2) % 2 ? 0xff4040 : 0x35e08a));
    }
    if (this.signals.instanceColor) this.signals.instanceColor.needsUpdate = true;

    // debris rings: hidden while cleared, pulsing scale otherwise
    for (let i = 0; i < DEBRIS.length; i++) {
      const clear = g.time < this.debrisClearUntil[i];
      const sc = clear ? 0.001 : 1 + 0.12 * Math.sin(g.time * 3 + i);
      this.mat.compose(this.pos.set(DEBRIS[i].cx + DEBRIS[i].ox, PY + 0.05, DEBRIS[i].cz + DEBRIS[i].oz),
        this.quat.setFromEuler(this.euler.set(0, 0, 0)), this.scl.set(sc, 1, sc));
      this.rings.setMatrixAt(i, this.mat);
    }
    this.rings.instanceMatrix.needsUpdate = true;

    if (this.nearStation(p.x, p.z) > REACH || g.player.vehicle || g.dead) { this.setHint(''); return; }

    let hint = '';
    const below = Math.abs(p.y - PY) < 1.4;
    // ---- train shift ----
    if (this.shift) {
      this.running = 1;
      const rem = Math.max(0, this.shiftUntil - g.time);
      if (rem <= 0) { this.shift = false; this.stopIdx = 0; g.bus.emit('toast', { big: 'SHIFT OVER', small: 'Time ran out - no pay' }); }
      else {
        const s = STATIONS[this.stopIdx % STATIONS.length];
        const tx = s.cx + STOP_OFFS[this.stopIdx % STOP_OFFS.length], tz = s.cz - 1.2;
        const d = Math.hypot(p.x - tx, p.z - tz);
        if (below && d < 2.2 && g.input.down('KeyE')) {
          this.stopHold += dt;
          if (this.stopHold >= STOP_HOLD) {
            this.stopHold = 0; this.stopIdx++;
            g.bus.emit('toast', { big: `DOORS OPEN - STOP ${this.stopIdx} OF 4`, small: `${s.name} platform` });
            if (this.stopIdx >= 4) {
              const pay = 150 + Math.floor(Math.random() * 151);
              g.bus.emit('cash', { amount: pay, reason: 'Subway train shift' });
              g.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `${pay} dollars - all 4 stops served` });
              this.shift = false; this.stopIdx = 0;
            }
          }
        } else {
          if (below && g.input.down('KeyE')) { // holding E at a wrong stop resets the current stop
            let wrong = false;
            for (const st of STATIONS) for (const ox of STOP_OFFS) {
              if (Math.hypot(p.x - (st.cx + ox), p.z - (st.cz - 1.2)) < 2.2 && (st.cx + ox !== tx || st.cz - 1.2 !== tz)) wrong = true;
            }
            if (wrong) { this.stopHold = 0; g.bus.emit('toast', { big: 'WRONG DOOR', small: 'That stop is not next - hold resets' }); }
          }
          this.stopHold = 0;
        }
        hint = this.shift ? `TRAIN SHIFT ${this.stopIdx + 1}/4 - hold E at the gold-ring stop (${Math.floor(rem)}s left)` : hint;
      }
      if (!this.shift) this.running = 0;
    } else this.running = 0;

    // ---- kiosk: start a shift (street level, in front of the fare machines) ----
    if (!this.shift && Math.abs(p.y - 0.18) < 1.2) {
      for (const s of STATIONS) {
        if (Math.hypot(p.x - s.cx, p.z - (s.cz + 9.6)) < 2.6) {
          hint = hint || 'E - Train shift (5 min, 4 stops)';
          if (g.input.pressed('KeyE')) {
            this.shift = true; this.shiftUntil = g.time + SHIFT_SECS; this.stopIdx = 0; this.stopHold = 0;
            g.bus.emit('toast', { big: 'TRAIN SHIFT', small: 'Serve 4 stops in order - hold E 1s at each door' });
          }
          break;
        }
      }
    }
    // ---- debris clearing (hold E 3 s) ----
    if (!hint) {
      let nearest = -1, bd = 2.2;
      for (let i = 0; i < DEBRIS.length; i++) {
        if (g.time < this.debrisClearUntil[i]) continue;
        const d = Math.hypot(p.x - (DEBRIS[i].cx + DEBRIS[i].ox), p.z - (DEBRIS[i].cz + DEBRIS[i].oz));
        if (d < bd) { bd = d; nearest = i; }
      }
      if (nearest >= 0 && below) {
        if (g.input.down('KeyE')) {
          this.debrisHold += dt;
          if (this.debrisHold >= DEBRIS_HOLD) {
            this.debrisHold = 0; this.debrisClearUntil[nearest] = g.time + CLEAN_SECS;
            const pay = 40 + Math.floor(Math.random() * 51);
            g.bus.emit('cash', { amount: pay, reason: 'Platform debris cleared' });
            g.bus.emit('toast', { big: 'PLATFORM CLEAR', small: `${pay} dollars - kept clear for 20 min` });
          }
          hint = `Hold E to clear the debris (${this.debrisHold.toFixed(1)} / ${DEBRIS_HOLD} s)`;
        } else { this.debrisHold = 0; hint = 'Hold E to clear debris'; }
      }
    }
    this.setHint(hint);
  }
}
