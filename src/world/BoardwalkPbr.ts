/**
 * S353 - Sunset Shore boardwalk PBR upgrade: re-skins the deck (x -246..369, z 369..385) with CC0
 * weathered-timber and damp-sand PBR (world-space UVs, wet-darkening with globalUniforms.uWet,
 * distance fade beyond 120 m), plus a merged prop kit of lifeguard chairs, lamp posts, benches and
 * rails, growing puddles, and a 6-ring beach-clean (hold E) for cash. Textures are the already
 * credited on-disk CC0 sets (wooden_planks, damp_beach_sand, concrete_pavement); if they 404 the
 * patch layer hides and the props, puddles and rings still work.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook, worldUVHook } from './Materials';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';

const REST_X = 61, REST_Z = 377; // the one sign + 2.2 m ring a visitor sees at rest

const X0 = -246, X1 = 369, DECK_Z0 = 370, DECK_Z1 = 382, SAND_Z1 = 389.5;
const DECK_Y = 0.24, SAND_Y = 0.21, FADE_NEAR = 92, FADE_FAR = 120;
const RINGS: { x: number; z: number }[] = [
  { x: -200, z: 376 }, { x: -110, z: 376 }, { x: -20, z: 376 },
  { x: 70, z: 376 }, { x: 160, z: 376 }, { x: 300, z: 376 },
];
const WOOD = 0x8a6742, WOOD_D = 0x6b4e30, RED = 0xc23a2a, WHITE = 0xe8e2d2, STEEL = 0x3c4148,
  LAMP = 0x2c2f33, RAIL = 0x7a5c38, TEAL = 0x1f7a7a, SAND = 0xc9b485;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function colBox(w: number, h: number, d: number, x: number, y: number, z: number, yaw: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const c = new THREE.Color(color), n = g.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}
function colCyl(r: number, h: number, x: number, y: number, z: number, color: number, seg = 10, rt?: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt ?? r, r, h, seg);
  const c = new THREE.Color(color), n = g.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.translate(x, y, z);
  return g;
}
function tintGeo(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color), n = g.attributes.position.count, col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.95;`);
  };
}
function tex(name: string, kind: string, srgb: boolean) {
  const slash = name.lastIndexOf('/'); // 'farms/wooden_planks' or bare 'damp_beach_sand' (tide/)
  const base = slash >= 0 ? name.slice(slash + 1) : name;
  const dir = slash >= 0 ? name.slice(0, slash) : (base === 'damp_beach_sand' ? 'tide' : base);
  return Assets.texture(`assets/textures/${dir}/${base}_${kind}_1k.jpg`, { srgb, aniso: 4 });
}

export class BoardwalkPbr implements System {
  private root = new THREE.Group();
  private deck: THREE.Mesh | null = null;
  private sand: THREE.Mesh | null = null;
  private props!: THREE.Mesh;
  private glows!: THREE.InstancedMesh;
  private puddles!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private restRing!: InstHandle;
  private puddleData: { x: number; z: number; r: number }[] = [];
  private lampPos: { x: number; y: number; z: number }[] = [];
  // The only four materials in this file: PBR deck, one shared vertex-colour
  // material for every standing part (props + sand strip), glow, puddles.
  private standMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 });
  private glowMat = mats.uniqueBasic({ color: 0xffe9a8, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
  private texturesOk = true;
  private next = 0; private hold = 0; private cleaned = 0; private splashCd = 0;
  private visible = false; private puddleTimer = 0;
  private hint = document.createElement('div');
  private scratchM = new THREE.Matrix4();
  private scratchC = new THREE.Color();
  private scratchQ = new THREE.Quaternion();
  private scratchPos = new THREE.Vector3();
  private scratchSc = new THREE.Vector3();
  private _lastWet = -1;
  private _lastRingNext = -1;
  private _hintOn = false;
  private _deckVis = false;
  private _lastGlow = -1;

  constructor(private game: Game) {
    (game as any).boardwalkPbr = this;
    this.root.name = 'boardwalk-pbr'; this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try {
      const deckMat = hook(new THREE.MeshStandardMaterial({
        map: tex('wooden_planks', 'diff', true), normalMap: tex('wooden_planks', 'nor_gl', false),
        roughnessMap: tex('wooden_planks', 'rough', false), roughness: 1, metalness: 0.02,
        transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }), 'boardwalk-deck-v1', baseHook, worldUVHook(1 / 2.5), fadeHook(), wetHook(1.2));
      // One deck mesh and one sand mesh for the whole run: the shader fade
      // (FADE_NEAR/FADE_FAR) replaces the old per-chunk visibility loop.
      const dg = new THREE.PlaneGeometry(X1 - X0, DECK_Z1 - DECK_Z0); dg.rotateX(-Math.PI / 2);
      dg.translate((X0 + X1) / 2, DECK_Y, (DECK_Z0 + DECK_Z1) / 2);
      this.deck = new THREE.Mesh(dg, deckMat); this.deck.name = 'boardwalk-deck';
      this.deck.renderOrder = 2; this.deck.receiveShadow = true; this.deck.visible = false;
      const sg = tintGeo(new THREE.PlaneGeometry(X1 - X0, SAND_Z1 - DECK_Z1), SAND);
      sg.rotateX(-Math.PI / 2); sg.translate((X0 + X1) / 2, SAND_Y, (DECK_Z1 + SAND_Z1) / 2);
      this.sand = new THREE.Mesh(sg, this.standMat); this.sand.name = 'boardwalk-sand';
      this.sand.renderOrder = 2; this.sand.receiveShadow = true; this.sand.visible = false;
      this.root.add(this.deck, this.sand);
    } catch { this.texturesOk = false; }
    fetch('/assets/textures/farms/wooden_planks/wooden_planks_diff_1k.jpg').then((r) => { r.body?.cancel(); if (!r.ok) this.texturesOk = false; })
      .catch(() => { this.texturesOk = false; });
    this.buildProps();
    this.buildPuddles();
    this.buildRings();
    this.buildRest();
  }

  debug() {
    const p = this.game.player.position;
    return { active: this.next > 0 || this.hold > 0, visible: this.visible, rings: this.next, cleaned: this.cleaned,
      wet: +globalUniforms.uWet.value.toFixed(2), texturesOk: this.texturesOk,
      playerDist: +Math.hypot(p.x - 61, p.z - 377).toFixed(1) };
  }

  private buildProps() {
    const parts: THREE.BufferGeometry[] = [];
    // Sea-side rail: posts every 8 m + two rails, along z = DECK_Z1 - 0.6.
    for (let x = X0 + 4; x <= X1 - 3; x += 8) {
      parts.push(colBox(0.14, 1.05, 0.14, x, DECK_Y + 0.52, DECK_Z1 - 0.6, 0, RAIL));
      parts.push(colBox(0.14, 0.1, 0.14, x, DECK_Y + 1.08, DECK_Z1 - 0.6, 0, TEAL));
    }
    for (let x = X0 + 4; x < X1 - 3; x += 8) {
      parts.push(colBox(8, 0.09, 0.09, x + 4, DECK_Y + 1.02, DECK_Z1 - 0.6, 0, RAIL));
      parts.push(colBox(8, 0.07, 0.07, x + 4, DECK_Y + 0.6, DECK_Z1 - 0.6, 0, WOOD_D));
    }
    const rng = mulberry(353);
    // Lifeguard chairs (8): tall legs, seat, back, roof on two posts, red/white.
    for (let i = 0; i < 8; i++) {
      const x = -220 + i * 88 + (rng() - 0.5) * 12, z = DECK_Z1 - 1.6;
      parts.push(colBox(0.14, 2.3, 0.14, x - 0.55, DECK_Y + 1.15, z - 0.3, 0, STEEL), colBox(0.14, 2.3, 0.14, x + 0.55, DECK_Y + 1.15, z - 0.3, 0, STEEL));
      parts.push(colBox(1.3, 0.1, 0.55, x, DECK_Y + 1.5, z, 0, RED), colBox(1.3, 1.1, 0.09, x, DECK_Y + 2.05, z - 0.28, 0, WHITE));
      parts.push(colBox(0.1, 1.0, 0.1, x - 0.6, DECK_Y + 2.9, z - 0.35, 0, STEEL), colBox(0.1, 1.0, 0.1, x + 0.6, DECK_Y + 2.9, z - 0.35, 0, STEEL));
      parts.push(colBox(1.7, 0.08, 0.9, x, DECK_Y + 3.4, z - 0.3, 0, RED));
    }
    // Lamp posts (8) on the road-side edge + benches (8) facing the sea.
    for (let i = 0; i < 8; i++) {
      const x = -204 + i * 88, z = DECK_Z0 + 1.2;
      parts.push(colCyl(0.09, 3.6, x, DECK_Y + 1.8, z, LAMP, 8), colCyl(0.16, 0.12, x, DECK_Y + 3.65, z, LAMP, 8));
      parts.push(colBox(0.5, 0.1, 0.5, x, DECK_Y + 3.78, z, 0, 0xffe9a8));
      this.lampPos.push({ x, y: DECK_Y + 3.78, z });
      const bx = -160 + i * 88, bz = DECK_Z0 + 2.6;
      parts.push(colBox(1.9, 0.08, 0.5, bx, DECK_Y + 0.45, bz, 0, WOOD), colBox(1.9, 0.45, 0.07, bx, DECK_Y + 0.8, bz - 0.26, 0, WOOD));
      parts.push(colBox(0.08, 0.45, 0.45, bx - 0.8, DECK_Y + 0.22, bz, 0, STEEL), colBox(0.08, 0.45, 0.45, bx + 0.8, DECK_Y + 0.22, bz, 0, STEEL));
    }
    // Umbrella stands + barrels for life along the deck.
    for (let i = 0; i < 6; i++) {
      const x = -180 + i * 120, z = 374;
      parts.push(colCyl(0.28, 0.8, x, DECK_Y + 0.4, z, TEAL, 10, 0.34), colCyl(0.05, 1.4, x, DECK_Y + 0.7, z, STEEL, 6));
      parts.push(colCyl(0.3, 0.8, x + 1.6, DECK_Y + 0.4, z + 0.8, WOOD_D, 10, 0.26));
    }
    const geo = mergeGeometries(parts);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.props = new THREE.Mesh(geo, this.standMat);
    this.props.name = 'boardwalk-props'; this.props.castShadow = true; this.props.receiveShadow = true;
    this.root.add(this.props);
    const glowGeo = new THREE.SphereGeometry(0.34, 8, 6);
    this.glows = new THREE.InstancedMesh(glowGeo, this.glowMat, this.lampPos.length);
    this.glows.name = 'boardwalk-lamp-glows'; this.glows.frustumCulled = false;
    const m = new THREE.Matrix4();
    this.lampPos.forEach((lp, i) => { m.makeTranslation(lp.x, lp.y, lp.z); this.glows.setMatrixAt(i, m); });
    this.glows.instanceMatrix.needsUpdate = true;
    this.root.add(this.glows);
  }

  private buildPuddles() {
    const rng = mulberry(5353);
    const geo = new THREE.CircleGeometry(1, 20); geo.rotateX(-Math.PI / 2);
    this.puddles = new THREE.InstancedMesh(geo, mats.std({
      color: 0x24384a, roughness: 0.05, metalness: 0.9, transparent: true, opacity: 0.6, depthWrite: false,
    }), 24);
    this.puddles.name = 'boardwalk-puddles'; this.puddles.renderOrder = 3; this.puddles.frustumCulled = false;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), sc = new THREE.Vector3();
    for (let i = 0; i < 24; i++) {
      const x = X0 + 10 + rng() * (X1 - X0 - 20), z = DECK_Z0 + 1.5 + rng() * (DECK_Z1 - DECK_Z0 - 3);
      const r = 1.1 + rng() * 1.4;
      this.puddleData.push({ x, z, r });
      pos.set(x, DECK_Y + 0.015, z); sc.set(0.001, 1, 0.001); m.compose(pos, q, sc);
      this.puddles.setMatrixAt(i, m);
    }
    this.puddles.instanceMatrix.needsUpdate = true;
    this.root.add(this.puddles);
  }

  private buildRings() {
    // shared ring markers (one draw for every ring in the city): outer radius 2 = 1 m kind x 2
    this.rings = inst.batch('ringThin', RINGS.length, { owner: this.root, base: new THREE.Matrix4().makeScale(2, 2, 2) });
    this.rings.name = 'boardwalk-rings';
    this.refreshRings(0);
  }

  private buildRest() {
    // At rest the deck shows one BOARDWALK sign and one 2.2 m ring; chairs, lamps and
    // the six cleaning rings only appear while the player is cleaning a ring.
    props.add(this.root, 'sign', { x: REST_X, y: DECK_Y, z: 374, text: 'BOARDWALK', color: 0x1f7a7a });
    this.restRing = inst.add('ring', { x: REST_X, y: DECK_Y + 0.04, z: REST_Z, scale: 2.2, color: 0xffd23e, owner: this.root });
    this.props.visible = false; this.glows.visible = false; this.rings.visible = false;
  }

  private refreshRings(time: number, forceAll = false) {
    const m = this.scratchM, c = this.scratchC;
    const onlyCurrent = !forceAll && this.next === this._lastRingNext;
    this._lastRingNext = this.next;
    for (let i = 0; i < RINGS.length; i++) {
      if (onlyCurrent && i !== this.next) continue;
      const done = i < this.next, cur = i === this.next;
      const pulse = cur ? 1 + Math.sin(time * 4) * 0.07 : 1;
      m.makeScale(pulse, 1, pulse).setPosition(RINGS[i].x, DECK_Y + 0.04, RINGS[i].z);
      this.rings.setMatrixAt(i, m);
      c.set(done ? 0x3cdc5a : cur ? 0xffd23e : 0x4a9ab0);
      this.rings.setColorAt(i, c);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }

  private setVis(o: THREE.Object3D | null, v: boolean) { if (o && o.visible !== v) o.visible = v; }

  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; const on = !!text; if (on !== this._hintOn) { this._hintOn = on; this.hint.style.opacity = on ? '1' : '0'; } }

  private completeRing() {
    this.next++; this.hold = 0;
    if (this.next >= RINGS.length) {
      this.cleaned += RINGS.length;
      const pay = 100 + Math.floor(Math.random() * 101);
      this.game.bus.emit('cash', { amount: pay, reason: 'boardwalk beach clean' });
      this.game.bus.emit('toast', { big: 'BEACH SPARKLING!', small: `All 6 rings cleaned - paid +${pay} dollars` });
      this.next = 0;
    } else {
      this.game.bus.emit('toast', { big: 'RING CLEANED', small: `${this.next} of 6 - next ring blipped` });
    }
    this.refreshRings(this.game.time, true);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = Math.max(X0 - cam.x, 0, cam.x - X1), dz = Math.max(DECK_Z0 - cam.z, 0, cam.z - DECK_Z1);
    if (dx * dx + dz * dz > 300 * 300) { if (this.visible) { this.visible = false; this.root.visible = false; } return; }
    if (dt <= 0) return;
    if (!this.visible) { this.visible = true; this.root.visible = true; }
    const p = this.game.player.position;
    const wet = globalUniforms.uWet.value;
    if (this._deckVis !== this.texturesOk) { this._deckVis = this.texturesOk; this.setVis(this.deck, this._deckVis); this.setVis(this.sand, this._deckVis); }
    const glow = THREE.MathUtils.clamp(globalUniforms.uNight.value * 0.9, 0, 0.9);
    if (glow !== this._lastGlow) { this._lastGlow = glow; this.glowMat.opacity = glow; }
    // Puddles grow with wetness (throttled, only while wet).
    this.puddleTimer -= dt;
    if (this.puddleTimer <= 0) {
      this.puddleTimer = 0.15;
      if (Math.abs(wet - this._lastWet) > 0.001) {
        this._lastWet = wet;
        const m = this.scratchM, q = this.scratchQ, pos = this.scratchPos, sc = this.scratchSc;
        for (let i = 0; i < this.puddleData.length; i++) {
          const d = this.puddleData[i], s = wet > 0.04 ? d.r * (0.35 + wet * 1.15) : 0.001;
          pos.set(d.x, DECK_Y + 0.015, d.z); sc.set(s, 1, s); m.compose(pos, q, sc);
          this.puddles.setMatrixAt(i, m);
        }
        this.puddles.instanceMatrix.needsUpdate = true;
      }
    }
    // Live only near the ring being cleaned: then the chairs / lamps and the six rings
    // appear; at rest only the BOARDWALK sign and its 2.2 m ring remain.
    const live = this.next < RINGS.length && Math.hypot(p.x - RINGS[this.next].x, p.z - RINGS[this.next].z) < 30;
    this.setVis(this.props, live); this.setVis(this.glows, live); this.rings.visible = live; // InstBatch setter writes only on change
    this.setVis(this.puddles, live && wet > 0.04);
    this.restRing.setVisible(!live);
    if (!live) { this.setHint(''); this.hold = 0; return; }
    // Splash reset: a fast vehicle through a puddle near the current ring.
    this.splashCd = Math.max(0, this.splashCd - dt);
    if (this.next < RINGS.length && wet > 0.1 && this.splashCd <= 0) {
      const r = RINGS[this.next];
      for (const v of this.game.vehicles) {
        if (Math.abs(v.speed) > 5 && Math.hypot(v.position.x - r.x, v.position.z - r.z) < 3.5) {
          this.next = 0; this.hold = 0; this.splashCd = 1.5;
          this.game.bus.emit('toast', { big: 'SPLASHED!', small: 'A vehicle sprayed the next ring - start over' });
          this.refreshRings(this.game.time, true);
          break;
        }
      }
    }
    // Clean the next ring: stand in it on foot and hold E for 1 s.
    let hint = '';
    const onFoot = !this.game.player.vehicle;
    if (onFoot && this.next < RINGS.length) {
      const r = RINGS[this.next];
      if (Math.hypot(p.x - r.x, p.z - r.z) < 2.3) {
        if (this.game.input.down('KeyE')) this.hold += dt; else this.hold = 0;
        hint = `Hold E - cleaning ring ${this.next + 1}/6 (${Math.min(1, this.hold).toFixed(1)} / 1.0 s)`;
        if (this.hold >= 1) this.completeRing();
      } else {
        this.hold = 0;
        if (Math.hypot(p.x - r.x, p.z - r.z) < 14) hint = `E - clean ring ${this.next + 1}/6 (stand in the gold ring)`;
      }
    }
    this.setHint(hint);
    this.refreshRings(this.game.time);
    if (this.next < RINGS.length && Math.hypot(p.x - RINGS[this.next].x, p.z - RINGS[this.next].z) < 150) {
      this.game.frameBlips.push({ x: RINGS[this.next].x, z: RINGS[this.next].z, color: '#ffd23e', size: 2 });
    }
  }
}
