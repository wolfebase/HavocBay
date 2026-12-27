/**
 * S201 - Puerto Fortuna harbour PBR: wet-stone / cobble re-skins for the quay
 * slabs and tavern forecourt, weathered-timber decking for the jetty, 6 marked
 * net-drying racks and 6 mooring barrels/rings, all heightfield-following.
 * Textures are the already-credited on-disk CC0 sets (harbour cobblestone_02,
 * concrete_pavement); if a file is missing the patch layer hides and the
 * procedural racks / barrels still work. Patches fade out 150-175 m, wet-darken
 * with uWet, and are rebuilt only when the player crosses a 128 m cell.
 * DO: hold E at a mooring ring for 3 s to haul a drifting crate (40-90
 * dollars), or press E at a net-drying rack to start a 5-minute net-mending
 * shift - visit the 6 racks in order, pick knot / patch / dry with A/D and
 * hold E for 2 s (a wrong pick resets that net). All work is skipped beyond
 * 650 m of the harbour, so the downtown frame rate is untouched.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import { groundSheet } from './RoadBed';
import { HARBOUR } from './IslandLayout';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import type { Game, System } from '../core/Game';

const CELL = 128;
const STEP = 4; // close to the 5 m terrain grid
const FADE_NEAR = 150, FADE_FAR = 175;
const QZ = HARBOUR.z + 50; // harbour apron face (IslandPOI qz)
const QUAY_HEAD = { x: -590, z: 1774 }; // the one HARBOUR sign + 2.5 m ring at rest
const HAUL_SECONDS = 20 * 60;
const PICKS = ['knot', 'patch', 'dry'] as const;

function tex(name: string, kind: string, srgb: boolean, dir: string): THREE.Texture {
  return Assets.texture(`assets/textures/${dir}/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 });
}
function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
  };
}
function groundMat(map: THREE.Texture, nor: THREE.Texture, rough: THREE.Texture, scale: number, wet: number, color: number, key: string) {
  const mat = new THREE.MeshStandardMaterial({
    map, normalMap: nor, roughnessMap: rough, color, roughness: 1, metalness: 0,
    transparent: true, depthWrite: false, vertexColors: true, // white, alpha 0 along the roads
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  return hook(mat, key, baseHook, worldUVHook(scale), fadeHook(), wetHook(wet));
}
function stoneMat() {
  return groundMat(tex('cobblestone_02', 'diff', true, 'harbour'), tex('cobblestone_02', 'nor_gl', false, 'harbour'), tex('cobblestone_02', 'rough', false, 'harbour'), 1 / 4.5, 1.3, 0xffffff, 'isle-harbour-stone-v2');
}
function woodMat() {
  return groundMat(tex('concrete_pavement', 'diff', true, 'concrete_pavement'), tex('concrete_pavement', 'nor_gl', false, 'concrete_pavement'), tex('concrete_pavement', 'rough', false, 'concrete_pavement'), 1 / 3.5, 1.1, 0xb08a54, 'isle-harbour-deck-v2');
}
const flatPlane = (w: number, d: number, x: number, y: number, z: number) => groundSheet(x - w / 2, z - d / 2, w, d, 2, () => y);
function paint(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color); const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3)); return g;
}
function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = paint(new THREE.BoxGeometry(w, h, d), color);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z)); return g;
}
function colCyl(r: number, h: number, x: number, y: number, z: number, color: number, seg = 8): THREE.BufferGeometry {
  const g = paint(new THREE.CylinderGeometry(r, r, h, seg), color); g.translate(x, y, z); return g;
}
function colTorus(r: number, tube: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  const g = paint(new THREE.TorusGeometry(r, tube, 6, 12), color); g.translate(x, y, z); return g;
}

export class IsleHarbourPbr implements System {
  private root = new THREE.Group();
  private stoneMesh = new THREE.Mesh(new THREE.BufferGeometry());
  private woodMesh = new THREE.Mesh(new THREE.BufferGeometry());
  private racks!: THREE.InstancedMesh;
  private moorings!: THREE.InstancedMesh;
  private racksMat!: THREE.MeshStandardMaterial;
  private rackSpots: { x: number; y: number; z: number }[] = [];
  private mooringSpots: { x: number; y: number; z: number; hauledUntil: number }[] = [];
  private cellX = Number.NaN; private cellZ = Number.NaN; private rebuildAt = 0;
  private patches = 0; private texturesOk = true; private checked = false;
  private near = false; private colTimer = 0;
  private holdT = 0; private holdIdx = -1; // mooring haul
  private mending = false; private mendIdx = 0; private mendPick = 0; private mendHold = 0; private mendEnds = 0;
  private hint = document.createElement('div');
  private restRing!: InstHandle;
  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  constructor(private game: Game) {
    (game as any).isleHarbourPbr = this;
    this.root.name = 'isle-harbour-pbr'; this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try {
      const mk = (mat: THREE.Material, name: string) => {
        const m = new THREE.Mesh(new THREE.BufferGeometry(), mat);
        m.name = name; m.renderOrder = 3; m.receiveShadow = true; m.visible = false; m.frustumCulled = false;
        this.root.add(m); return m;
      };
      this.stoneMesh = mk(stoneMat(), 'isle-harbour-stone');
      this.woodMesh = mk(woodMat(), 'isle-harbour-deck');
      this.buildKits();
    } catch { this.texturesOk = false; }
    fetch('/assets/textures/harbour/cobblestone_02_diff_1k.jpg')
      .then((r) => { r.body?.cancel(); this.checked = true; if (!r.ok) this.texturesOk = false; })
      .catch(() => { this.checked = true; this.texturesOk = false; });
    this.buildProps();
    this.buildRest();
  }

  debug() {
    return {
      active: this.near, visible: this.root.visible, patches: this.patches,
      nets: this.rackSpots.length, mending: this.mending ? { net: this.mendIdx + 1, pick: PICKS[this.mendPick] } : false,
      hauled: this.mooringSpots.filter((m) => this.game.time < m.hauledUntil).length,
      texturesOk: this.texturesOk, checked: this.checked, cell: [this.cellX, this.cellZ],
      wet: +globalUniforms.uWet.value.toFixed(2), hour: this.game.gfx.timeOfDay,
    };
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 1.7;
  }

  private buildKits() {
    // Cobble re-skin: flat apron planes + heightfield ground chunks (built in rebuild()).
    const stone: THREE.BufferGeometry[] = [
      flatPlane(112, 48, HARBOUR.x, this.groundY(HARBOUR.x, QZ - 23) + 0.12, QZ - 23), // tavern forecourt / apron
      flatPlane(20, 14, HARBOUR.x - 44, this.groundY(HARBOUR.x - 44, QZ + 6) + 0.12, QZ + 6), // hut forecourt
    ];
    const sg = mergeGeometries(stone)!; stone.forEach((g) => g.dispose());
    this.stoneMesh.geometry = sg;
    // Timber decking: quay edge strip + a jetty finger into the water.
    const wood: THREE.BufferGeometry[] = [
      flatPlane(112, 6, HARBOUR.x, this.groundY(HARBOUR.x, QZ + 2) + 0.14, QZ + 2),
      flatPlane(8, 34, HARBOUR.x + 42, 1.62, QZ + 17),
    ];
    const wg = mergeGeometries(wood)!; wood.forEach((g) => g.dispose());
    this.woodMesh.geometry = wg;
  }

  private buildProps() {
    // Net-drying rack: two posts, crossbar, draped net plane, coil + barrel.
    const rackParts: THREE.BufferGeometry[] = [
      colCyl(0.09, 1.9, -1.1, 0.95, 0, 0x6a4a2c), colCyl(0.09, 1.9, 1.1, 0.95, 0, 0x6a4a2c),
      colBox(2.6, 0.12, 0.12, 0, 1.9, 0, 0, 0x8a6238),
      colBox(2.2, 0.08, 0.08, 0, 1.55, 0, 0, 0x4a6a7a),
      colCyl(0.42, 0.8, 1.7, 0.4, 0.3, 0x7a5a34), // barrel
    ];
    const netPlane = paint(new THREE.PlaneGeometry(2.1, 1.3), 0x5a7a8a);
    netPlane.translate(0, 1.1, 0.06);
    rackParts.push(netPlane);
    const rackGeo = mergeGeometries(rackParts)!; rackParts.forEach((g) => g.dispose());
    this.racksMat = mats.unique({ vertexColors: true, roughness: 0.8, metalness: 0.1, emissive: 0xffb43a, emissiveIntensity: 0 });
    this.racks = new THREE.InstancedMesh(rackGeo, this.racksMat, 6);
    this.racks.name = 'isle-harbour-racks'; this.racks.castShadow = true; this.racks.frustumCulled = false;
    for (let i = 0; i < 6; i++) {
      const x = HARBOUR.x - 48 + i * 19.2, z = QZ - 12 + (i % 2) * 6;
      this.rackSpots.push({ x, y: this.groundY(x, z), z });
    }
    this.rackSpots.forEach((s, i) => {
      this.dummy.position.set(s.x, s.y, s.z); this.dummy.rotation.set(0, i * 0.22 - 0.5, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.racks.setMatrixAt(i, this.dummy.matrix);
      this.tmpColor.setHex([0xffe9b0, 0x9ad0e8, 0xffd0a0, 0x9ad0e8, 0xffe9b0, 0x9ad0e8][i]);
      this.racks.setColorAt(i, this.tmpColor);
    });
    this.racks.instanceMatrix.needsUpdate = true;
    if (this.racks.instanceColor) this.racks.instanceColor.needsUpdate = true;
    this.root.add(this.racks);
    // Mooring kit: post + ring + barrel (one merged geometry, one draw).
    const mooringParts: THREE.BufferGeometry[] = [
      colCyl(0.14, 1.0, 0, 0.5, 0, 0x3a3c40),
      colTorus(0.42, 0.06, 0, 1.15, 0, 0xe0b030),
      colCyl(0.4, 0.75, 1.1, 0.38, 0, 0x8a5a30),
    ];
    const mooringGeo = mergeGeometries(mooringParts)!; mooringParts.forEach((g) => g.dispose());
    this.moorings = new THREE.InstancedMesh(mooringGeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }), 6);
    this.moorings.name = 'isle-harbour-moorings'; this.moorings.castShadow = true; this.moorings.frustumCulled = false;
    for (let i = 0; i < 6; i++) {
      const x = HARBOUR.x - 42 + i * 16.8, z = QZ + 3.2;
      this.mooringSpots.push({ x, y: this.groundY(x, z), z, hauledUntil: 0 });
      this.dummy.position.set(x, this.mooringSpots[i].y, z); this.dummy.rotation.set(0, i * 0.5, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.moorings.setMatrixAt(i, this.dummy.matrix);
    }
    this.moorings.instanceMatrix.needsUpdate = true;
    this.root.add(this.moorings);
  }

  private buildRest() {
    // At rest the quay head shows one HARBOUR sign and one 2.5 m ring (sign
    // 2.5 m north of the ring, off the road edge); racks, moorings and the
    // jetty finger appear only while a boat, ferry or run is live.
    props.add(this.root, 'sign', { x: QUAY_HEAD.x, y: this.groundY(QUAY_HEAD.x, QUAY_HEAD.z - 2.5), z: QUAY_HEAD.z - 2.5, text: 'HARBOUR', color: 0x2a6a70 });
    this.restRing = inst.add('ring', { x: QUAY_HEAD.x, y: this.groundY(QUAY_HEAD.x, QUAY_HEAD.z) + 0.12, z: QUAY_HEAD.z, scale: 2.5, color: 0xf2c230, owner: this.root });
  }

  private heightChunk(x0: number, z0: number): THREE.BufferGeometry | null {
    const cy = this.groundY(x0 + CELL / 2, z0 + CELL / 2);
    if (cy < -1.2) return null; // open sea
    return groundSheet(x0, z0, CELL, CELL, STEP, (x, z) => this.groundY(x, z) + 0.07);
  }

  private rebuild() {
    const parts: THREE.BufferGeometry[] = [];
    for (let cx = this.cellX - 1; cx <= this.cellX + 1; cx++) for (let cz = this.cellZ - 1; cz <= this.cellZ + 1; cz++) {
      const x0 = cx * CELL, z0 = cz * CELL;
      if (x0 + CELL < HARBOUR.x - 150 || x0 > HARBOUR.x + 150 || z0 + CELL < QZ - 150 || z0 > QZ + 150) continue;
      const g = this.heightChunk(x0, z0);
      if (g) parts.push(g);
    }
    this.patches = parts.length;
    if (!parts.length) { this.stoneMesh.visible = false; return; }
    const merged = mergeGeometries(parts)!; parts.forEach((g) => g.dispose());
    // Chunks go into the stone mesh alongside the flat forecourt planes: rebuild
    // keeps the forecourt by re-merging it (cheap, only on cell crossing).
    const fore = flatPlane(112, 48, HARBOUR.x, this.groundY(HARBOUR.x, QZ - 23) + 0.12, QZ - 23);
    const all = mergeGeometries([merged, fore])!; merged.dispose(); fore.dispose();
    this.stoneMesh.geometry.dispose(); this.stoneMesh.geometry = all;
  }

  private pay(amount: number, reason: string, big: string, small: string) {
    this.game.bus.emit('cash', { amount, reason });
    this.game.bus.emit('toast', { big, small });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.near = Math.hypot(p.x - HARBOUR.x, p.z - QZ) < 650;
    this.root.visible = this.near;
    if (!this.near) { this.hint.style.opacity = '0'; this.holdT = 0; this.holdIdx = -1; this.mending = false; this.mendHold = 0; return; }
    const showKit = this.texturesOk;
    this.stoneMesh.visible = showKit; // ground re-skin only; the jetty deck is live-only
    const boats = (this.game as any).boats?.boats as any[] | undefined;
    const boatLive = !!boats?.some((b) => b.position && !b.wreck && Math.hypot(b.position.x - QUAY_HEAD.x, b.position.z - QUAY_HEAD.z) < 70);
    const runLive = this.mending || this.rackSpots.some((s) => Math.hypot(p.x - s.x, p.z - s.z) < 30)
      || this.mooringSpots.some((m) => Math.hypot(p.x - m.x, p.z - m.z) < 30);
    const live = boatLive || runLive;
    this.woodMesh.visible = showKit && live; // quay-edge decking + jetty finger
    this.racks.visible = live; this.moorings.visible = live;
    this.restRing.setVisible(!live);
    if (showKit) {
      const cx = Math.floor(p.x / CELL), cz = Math.floor(p.z / CELL);
      if ((cx !== this.cellX || cz !== this.cellZ) && this.game.time >= this.rebuildAt) {
        this.rebuildAt = this.game.time + 0.4; this.cellX = cx; this.cellZ = cz; this.rebuild();
      }
    }
    // Harbour lamps glow at night (cheap: one material intensity at 4 Hz).
    this.colTimer -= dt;
    if (this.colTimer <= 0) {
      this.colTimer = 0.25;
      this.racksMat.emissiveIntensity = globalUniforms.uNight.value * 0.7;
    }
    let hint = '';
    if (!this.game.player.vehicle) {
      if (this.mending) hint = this.updateMend(dt, p, hint);
      else hint = this.updateIdle(dt, p, hint);
    } else { this.holdT = 0; this.holdIdx = -1; }
    if (this.hint.textContent !== hint) this.hint.textContent = hint;
    this.hint.style.opacity = hint ? '1' : '0';
  }

  private startMend(p: THREE.Vector3): string {
    this.mending = true; this.mendIdx = 0; this.mendPick = 0; this.mendHold = 0;
    this.mendEnds = this.game.time + 300;
    this.game.bus.emit('toast', { big: 'NET-MENDING SHIFT', small: 'Visit all 6 racks in order - A/D pick knot, patch or dry, hold E for 2 s' });
    return `Net shift: rack 1 of 6 - go to the glowing rack`;
  }

  private updateMend(dt: number, p: THREE.Vector3, hint: string): string {
    if (this.game.time > this.mendEnds) { this.mending = false; this.mendHold = 0; return 'Shift over - no pay'; }
    const target = this.rackSpots[this.mendIdx];
    if (Math.hypot(p.x - target.x, p.z - target.z) > 3.5) { this.mendHold = 0; return `Net ${this.mendIdx + 1} of 6 - head to the rack (${Math.round(Math.hypot(p.x - target.x, p.z - target.z))} m)`; }
    if (this.game.input.pressed('KeyA')) this.mendPick = (this.mendPick + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.mendPick = (this.mendPick + 1) % 3;
    const correct = PICKS[this.mendIdx % 3];
    if (this.game.input.down('KeyE')) {
      this.mendHold += dt;
      if (this.mendHold >= 2) {
        if (PICKS[this.mendPick] === correct) {
          this.mendIdx++; this.mendHold = 0; this.mendPick = 0;
          if (this.mendIdx >= this.rackSpots.length) {
            this.mending = false;
            const payAmt = 120 + Math.floor(Math.random() * 131);
            this.pay(payAmt, 'net mending shift', 'NETS MENDED!', `All 6 racks done, +${payAmt} dollars`);
            return '';
          }
          return `Net ${this.mendIdx + 1} of 6 - A/D pick, hold E`;
        }
        this.mendHold = 0;
        this.game.bus.emit('toast', { big: 'WRONG PICK!', small: `That net needs a ${correct}, not ${PICKS[this.mendPick]}` });
        return `Wrong pick - the net needs ${correct}`;
      }
    } else this.mendHold = 0;
    return `Net ${this.mendIdx + 1} of 6 - pick ${PICKS[this.mendPick]} (A/D) - hold E ${Math.min(2, this.mendHold).toFixed(1)} / 2.0 s`;
  }

  private updateIdle(dt: number, p: THREE.Vector3, hint: string): string {
    // Mooring crate hauls first (3 s hold, tug wobble shown in the hint).
    for (let i = 0; i < this.mooringSpots.length; i++) {
      const m = this.mooringSpots[i];
      if (this.game.time < m.hauledUntil) continue;
      if (Math.hypot(p.x - m.x, p.z - m.z) < 3.2) {
        const tug = 0.35 + 0.3 * Math.sin(this.game.time * 3.1 + i);
        if (this.holdIdx === i && this.game.input.down('KeyE')) {
          this.holdT += dt;
          if (this.holdT >= 3) {
            m.hauledUntil = this.game.time + HAUL_SECONDS; this.holdT = 0; this.holdIdx = -1;
            const payAmt = 40 + Math.floor(Math.random() * 51);
            this.pay(payAmt, 'harbour crate haul', 'CRATE HAULED!', `A drifting crate, +${payAmt} dollars`);
            return '';
          }
        } else { this.holdT = 0; this.holdIdx = i; }
        return `Hold E - haul the drifting crate (${Math.min(3, this.holdT).toFixed(1)} / 3.0 s, tug ${Math.round(tug * 100)}%)`;
      }
    }
    if (this.holdIdx >= 0 && hint === '') { this.holdT = 0; this.holdIdx = -1; }
    // Press E at any rack to start the net-mending shift.
    for (const s of this.rackSpots) {
      if (Math.hypot(p.x - s.x, p.z - s.z) < 3.5) {
        if (this.game.input.pressed('KeyE')) return this.startMend(p);
        return 'Press E - start a net-mending shift';
      }
    }
    return '';
  }
}

