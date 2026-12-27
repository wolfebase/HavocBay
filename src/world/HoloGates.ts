/**
 * S13 — Holographic district gates. Eight arches stand on main roads where
 * `city.districtAt` actually changes across the road. Each gate has two
 * solid pylons and a top beam (one merged static mesh), one translucent
 * curtain (one InstancedMesh, scanline + fresnel ShaderMaterial, additive)
 * and two huge floating district names (one merged mesh, one CanvasTexture
 * atlas of 16 cells — each side shows the district on that side of the
 * road). Driving (or walking) through a gate pulses the curtain, sweeps a
 * bright band up it and toasts `WELCOME TO <DISTRICT>`. Three draws total,
 * no per-frame allocation; all holo work skips when the player is > 600 m
 * from every gate.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const MAX_DIST = 600;
const PULSE_TIME = 2.8;
const SPAN = 10.5; // pylon offset from road centre (kerb is +-9, sidewalk 9..13.5)
const GATE_H = 12;

interface GateDef { x: number; z: number; axis: 'x' | 'z' }
interface Side { key: string; name: string; hex: number; css: string }

// S2985: the monorail loop runs at 12 m along z = 0, x = 246, z = -246 and
// x = -328 (MonorailTrack). Old gates at (-232, -246) and (246, -180) sat on
// the z = -246 / x = 246 lines and trains drove through the 12 m beams.
// Both now stand on the next street over (82 m off a monorail line, pylons
// still on sidewalks): (-232, -164) and (328, -180); the second then went to a
// real district border, (214, -164).
const GATES: GateDef[] = [
  { x: -232, z: -82, axis: 'x' },   // Rust Docks <-> Midline (S2880: shifted 14 m off the x = -246 crossing)
  { x: -232, z: -164, axis: 'x' },  // Rust Docks <-> Midline (S2985: was (-232, -246), on the monorail line)
  { x: -123, z: -82, axis: 'x' },   // Midline <-> Crown Heights
  { x: 123, z: 82, axis: 'x' },     // Crown Heights <-> Neon Strip
  { x: -82, z: 271, axis: 'z' },    // Midline <-> Sunset Shore
  { x: 82, z: 271, axis: 'z' },      // Neon Strip <-> Sunset Shore
  { x: 214, z: -164, axis: 'x' },   // Midline <-> Palm Flats (was (328, -180): Palm Flats on both sides)
  { x: 328, z: 178, axis: 'z' },     // Neon Strip <-> Palm Flats (S2880: shifted 14 m off the z = 164 crossing)
];

const COLORS: Record<string, { hex: number; css: string }> = {
  downtown: { hex: 0xffd34d, css: '#ffd34d' },
  midtown: { hex: 0x36d8ff, css: '#36d8ff' },
  neon: { hex: 0xff3aa8, css: '#ff3aa8' },
  docks: { hex: 0xff8c3a, css: '#ff8c3a' },
  suburbs: { hex: 0x7ee87a, css: '#7ee87a' },
  beach: { hex: 0x6ff2e0, css: '#6ff2e0' },
};

interface Gate {
  def: GateDef; gy: number; sides: [Side, Side];
  prevSign: number; pulse: number; lastCross: number;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class HoloGates implements System {
  private holo = new THREE.Group();
  private curtain!: THREE.InstancedMesh;
  private curtainMat!: THREE.ShaderMaterial;
  private fadeAttr!: THREE.InstancedBufferAttribute;
  private pulseAttr!: THREE.InstancedBufferAttribute;
  private textMat!: THREE.MeshBasicMaterial;
  private gates: Gate[] = [];
  private dummy = new THREE.Object3D();
  private crossings = 0;
  private lastWelcome = '';
  private visible = false;

  constructor(private game: Game) {
    (game as any).holoGates = this;
    for (const def of GATES) {
      const gy = this.groundY(def.x, def.z);
      const a = def.axis === 'x' ? this.side(def.x - 16, def.z) : this.side(def.x, def.z - 16);
      const b = def.axis === 'x' ? this.side(def.x + 16, def.z) : this.side(def.x, def.z + 16);
      this.gates.push({ def, gy, sides: [a, b], prevSign: 0, pulse: 0, lastCross: -99 });
    }
    this.buildStatic();
    this.buildCurtains();
    this.buildText();
    this.holo.visible = false;
    this.game.gfx.scene.add(this.holo);
  }

  debug() {
    const p = this.game.player.position;
    let nearest = Infinity;
    for (const g of this.gates) nearest = Math.min(nearest, Math.hypot(p.x - g.def.x, p.z - g.def.z));
    return {
      gates: this.gates.length, draws: 3, visible: this.visible, crossings: this.crossings,
      lastWelcome: this.lastWelcome, tod: +this.game.gfx.timeOfDay.toFixed(2),
      night: +this.game.gfx.night.toFixed(2), nearest: +nearest.toFixed(1),
      list: this.gates.map((g) => ({ x: g.def.x, z: g.def.z, axis: g.def.axis, from: g.sides[0].name, to: g.sides[1].name, pulse: +g.pulse.toFixed(2) })),
    };
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat city fallback */ }
    return 0.18;
  }

  private side(x: number, z: number): Side {
    const d = this.game.city.districtAt(x, z);
    const c = COLORS[d.key] ?? COLORS.midtown;
    return { key: d.key, name: d.name, hex: c.hex, css: c.css };
  }

  // ---------- static: pylons, beams, caps, ground pads (one draw) ----------
  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    for (const g of this.gates) {
      const { x, z, axis } = g.def, gy = g.gy;
      const offs: [number, number][] = axis === 'x' ? [[0, -SPAN], [0, SPAN]] : [[-SPAN, 0], [SPAN, 0]];
      for (let i = 0; i < 2; i++) {
        const [ox, oz] = offs[i], px = x + ox, pz = z + oz;
        const col = g.sides[i].hex;
        parts.push(tint(new THREE.BoxGeometry(1.25, GATE_H, 1.25).translate(px, gy + GATE_H / 2, pz), 0x2b3340));
        parts.push(tint(new THREE.BoxGeometry(1.75, 0.55, 1.75).translate(px, gy + GATE_H + 0.1, pz), 0x39434e));
        parts.push(tint(new THREE.BoxGeometry(2.3, 0.5, 2.3).translate(px, gy + 0.25, pz), 0x3a4048));
        // glowing cap + road-side face strip in the district's own colour
        parts.push(tint(new THREE.BoxGeometry(1.5, 0.35, 1.5).translate(px, gy + GATE_H + 0.55, pz), col));
        if (axis === 'x') parts.push(tint(new THREE.BoxGeometry(0.35, GATE_H - 1.5, 0.9).translate(px, gy + GATE_H / 2, pz - oz * 0.72), col));
        else parts.push(tint(new THREE.BoxGeometry(0.9, GATE_H - 1.5, 0.35).translate(px - ox * 0.72, gy + GATE_H / 2, pz), col));
        // ground pad running along the road at the pylon base
        if (axis === 'x') parts.push(tint(new THREE.BoxGeometry(3.6, 0.12, 1.7).translate(px, gy + 0.07, pz), 0x36d8ff));
        else parts.push(tint(new THREE.BoxGeometry(1.7, 0.12, 3.6).translate(px, gy + 0.07, pz), 0x36d8ff));
        this.game.world.createCollider(
          RAPIER.ColliderDesc.cuboid(0.65, GATE_H / 2, 0.65).setTranslation(px, gy + GATE_H / 2, pz));
      }
      // top beam across the road + a bright under-strip
      if (axis === 'x') {
        parts.push(tint(new THREE.BoxGeometry(1.6, 1.1, 2 * SPAN + 2.2).translate(x, gy + GATE_H + 1.05, z), 0x2b3340));
        parts.push(tint(new THREE.BoxGeometry(0.4, 0.3, 2 * SPAN + 2.2).translate(x, gy + GATE_H + 0.4, z), 0xffffff));
      } else {
        parts.push(tint(new THREE.BoxGeometry(2 * SPAN + 2.2, 1.1, 1.6).translate(x, gy + GATE_H + 1.05, z), 0x2b3340));
        parts.push(tint(new THREE.BoxGeometry(2 * SPAN + 2.2, 0.3, 0.4).translate(x, gy + GATE_H + 0.4, z), 0xffffff));
      }
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.55, metalness: 0.55,
    }));
    mesh.name = 'holo-gates-static';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    this.game.gfx.scene.add(mesh);
  }

  // ---------- curtains: one InstancedMesh, scanline + fresnel ----------
  private buildCurtains() {
    const geo = new THREE.PlaneGeometry(2 * SPAN, 7.4, 1, 1);
    const fades = new Float32Array(this.gates.length);
    const pulses = new Float32Array(this.gates.length);
    const phases = new Float32Array(this.gates.length);
    const colA = new Float32Array(this.gates.length * 3);
    const colB = new Float32Array(this.gates.length * 3);
    this.gates.forEach((g, i) => {
      phases[i] = i * 0.173;
      const a = new THREE.Color(g.sides[0].hex), b = new THREE.Color(g.sides[1].hex);
      colA[i * 3] = a.r; colA[i * 3 + 1] = a.g; colA[i * 3 + 2] = a.b;
      colB[i * 3] = b.r; colB[i * 3 + 1] = b.g; colB[i * 3 + 2] = b.b;
    });
    this.fadeAttr = new THREE.InstancedBufferAttribute(fades, 1).setUsage(THREE.DynamicDrawUsage);
    this.pulseAttr = new THREE.InstancedBufferAttribute(pulses, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aFade', this.fadeAttr);
    geo.setAttribute('aPulse', this.pulseAttr);
    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
    geo.setAttribute('aColA', new THREE.InstancedBufferAttribute(colA, 3));
    geo.setAttribute('aColB', new THREE.InstancedBufferAttribute(colB, 3));
    this.curtainMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uNight: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute float aFade; attribute float aPulse; attribute float aPhase;
        attribute vec3 aColA; attribute vec3 aColB;
        varying vec2 vUv; varying float vFade; varying float vPulse; varying float vPhase;
        varying vec3 vColA; varying vec3 vColB; varying vec3 vNorm; varying vec3 vView;
        void main(){
          vUv = uv; vFade = aFade; vPulse = aPulse; vPhase = aPhase; vColA = aColA; vColB = aColB;
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          vNorm = normalize(mat3(modelViewMatrix) * mat3(instanceMatrix) * normal);
          vView = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform float uNight;
        varying vec2 vUv; varying float vFade; varying float vPulse; varying float vPhase;
        varying vec3 vColA; varying vec3 vColB; varying vec3 vNorm; varying vec3 vView;
        void main(){
          vec3 col = mix(vColA, vColB, vUv.x);
          float scan = 0.82 + 0.18 * sin(vUv.y * 190.0 - uTime * 5.0 + vPhase * 20.0);
          float drift = 0.85 + 0.15 * sin(uTime * 1.4 + vPhase * 9.0 + vUv.x * 4.0);
          float band = exp(-pow((vUv.y - fract(uTime * 0.22 + vPhase) - 0.5) * 3.2, 2.0)) * 0.30;
          float edge = smoothstep(0.0, 0.07, vUv.x) * smoothstep(1.0, 0.93, vUv.x)
                     * smoothstep(0.0, 0.05, vUv.y) * smoothstep(1.0, 0.95, vUv.y);
          float fres = pow(1.0 - abs(dot(normalize(vNorm), normalize(vView))), 1.6);
          float sweep = vPulse > 0.001 ? exp(-pow((vUv.y - vPulse) * 3.4, 2.0)) * (1.4 + 0.6 * (1.0 - vPulse)) : 0.0;
          float a = (0.16 + 0.55 * fres + band) * scan * drift * edge * vFade * (0.75 + 0.25 * uNight);
          a += sweep * edge * vFade * 0.9;
          if (a < 0.004) discard;
          gl_FragColor = vec4(col * (1.2 + 1.6 * fres + vPulse * 1.2), a);
        }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.curtain = new THREE.InstancedMesh(geo, this.curtainMat, this.gates.length);
    this.curtain.name = 'holo-gates-curtains';
    this.curtain.frustumCulled = false;
    this.curtain.renderOrder = 8;
    this.curtain.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.gates.forEach((g, i) => {
      this.dummy.position.set(g.def.x, g.gy + 4.9, g.def.z);
      this.dummy.rotation.set(0, g.def.axis === 'x' ? Math.PI / 2 : 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.curtain.setMatrixAt(i, this.dummy.matrix);
    });
    this.curtain.instanceMatrix.needsUpdate = true;
    this.holo.add(this.curtain);
  }

  // ---------- floating district names: one atlas, one merged mesh ----------
  private buildText() {
    const COLS = 4, ROWS = 4, CW = 512, CH = 128;
    const canvas = document.createElement('canvas');
    canvas.width = CW * COLS; canvas.height = CH * ROWS;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      this.gates.forEach((g, gi) => g.sides.forEach((s, si) => this.drawCell(ctx, gi * 2 + si, CW, CH, s)));
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.textMat = new THREE.MeshBasicMaterial({
      map: tex, transparent: true, depthWrite: false, toneMapped: false, side: THREE.FrontSide,
    });
    const geos: THREE.BufferGeometry[] = [];
    this.gates.forEach((g, gi) => {
      g.sides.forEach((s, si) => {
        const cell = gi * 2 + si, col = cell % COLS, row = Math.floor(cell / COLS);
        const geo = new THREE.PlaneGeometry(19, 2.9);
        const uv = geo.attributes.uv as THREE.BufferAttribute;
        const u0 = col / COLS, v0 = 1 - ((row + 1) / ROWS), v1 = 1 - (row / ROWS);
        for (let k = 0; k < uv.count; k++) uv.setXY(k, u0 + uv.getX(k) / COLS, v0 + uv.getY(k) * (v1 - v0));
        // plane faces along the travel axis: -side looks back at drivers coming from -, +side forward
        if (g.def.axis === 'x') {
          if (si === 0) { geo.rotateY(-Math.PI / 2); geo.translate(g.def.x - 0.4, g.gy + 10.3, g.def.z); }
          else { geo.rotateY(Math.PI / 2); geo.translate(g.def.x + 0.4, g.gy + 10.3, g.def.z); }
        } else if (si === 0) {
          geo.rotateY(Math.PI); geo.translate(g.def.x, g.gy + 10.3, g.def.z - 0.4);
        } else {
          geo.translate(g.def.x, g.gy + 10.3, g.def.z + 0.4);
        }
        geos.push(geo);
      });
    });
    const mesh = new THREE.Mesh(mergeGeometries(geos, false)!, this.textMat);
    mesh.name = 'holo-gates-text';
    mesh.frustumCulled = false;
    mesh.renderOrder = 9;
    this.holo.add(mesh);
  }

  private drawCell(ctx: CanvasRenderingContext2D, cell: number, cw: number, ch: number, s: Side) {
    const ox = (cell % 4) * cw, oy = Math.floor(cell / 4) * ch;
    ctx.save();
    ctx.beginPath(); ctx.rect(ox, oy, cw, ch); ctx.clip();
    ctx.fillStyle = 'rgba(4,8,16,0.42)';
    ctx.fillRect(ox + 6, oy + 8, cw - 12, ch - 16);
    ctx.strokeStyle = s.css; ctx.lineWidth = 5;
    ctx.strokeRect(ox + 10, oy + 12, cw - 20, ch - 24);
    ctx.fillStyle = s.css;
    ctx.fillRect(ox, oy + 12, 26, ch - 24); ctx.fillRect(ox + cw - 26, oy + 12, 26, ch - 24);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    let px = 62;
    ctx.font = `900 ${px}px "Arial Black", Impact, Arial, sans-serif`;
    while (ctx.measureText(s.name).width > cw - 90 && px > 22) { px -= 4; ctx.font = `900 ${px}px "Arial Black", Impact, Arial, sans-serif`; }
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = s.css; ctx.shadowBlur = 18;
    ctx.fillText(s.name.toUpperCase(), ox + cw / 2, oy + ch / 2 - 10);
    ctx.shadowBlur = 0;
    ctx.font = 'bold 21px Arial, sans-serif'; ctx.fillStyle = s.css;
    ctx.fillText('HAVOC BAY  ·  DISTRICT GATE', ox + cw / 2, oy + ch - 26);
    ctx.restore();
  }

  private welcome(g: Gate, side: Side) {
    const other = side === g.sides[0] ? g.sides[1] : g.sides[0];
    this.crossings++;
    this.lastWelcome = side.name;
    g.pulse = 0.001; // restart the sweep from the bottom
    this.game.shake += 0.015;
    this.game.bus.emit('toast', { big: `WELCOME TO ${side.name.toUpperCase()}`, small: `${other.name === side.name ? '' : `from ${other.name} · `}gate ${this.gates.indexOf(g) + 1} of ${this.gates.length}` });
    (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(g.def.x, g.gy + 4.9, g.def.z), { intensity: 0.7 });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    let nearest = Infinity;
    for (const gate of this.gates) nearest = Math.min(nearest, Math.hypot(p.x - gate.def.x, p.z - gate.def.z));
    if (nearest > MAX_DIST) { if (this.visible) { this.visible = false; this.holo.visible = false; } return; }
    this.visible = true; this.holo.visible = true;
    const night = g.gfx.night;
    this.curtainMat.uniforms.uTime.value = g.time;
    this.curtainMat.uniforms.uNight.value = night;
    this.textMat.color.setScalar(0.85 + 0.4 * night);
    let dirty = false;
    for (let i = 0; i < this.gates.length; i++) {
      const gate = this.gates[i];
      const d = Math.hypot(p.x - gate.def.x, p.z - gate.def.z);
      const prox = d < 260 ? 1 : Math.max(0.15, (MAX_DIST - d) / 340);
      (this.fadeAttr.array as Float32Array)[i] = prox * (0.55 + 0.45 * night);
      if (gate.pulse > 0) {
        gate.pulse += dt / PULSE_TIME;
        if (gate.pulse >= 1) gate.pulse = 0;
        dirty = true;
      }
      (this.pulseAttr.array as Float32Array)[i] = gate.pulse;
      const along = gate.def.axis === 'x' ? p.x - gate.def.x : p.z - gate.def.z;
      const across = gate.def.axis === 'x' ? p.z - gate.def.z : p.x - gate.def.x;
      const sign = along > 0 ? 1 : along < 0 ? -1 : 0;
      if (sign !== 0 && Math.abs(across) < 9.5 && gate.prevSign !== 0 && sign !== gate.prevSign && g.time - gate.lastCross > 4) {
        gate.lastCross = g.time;
        this.welcome(gate, sign > 0 ? gate.sides[1] : gate.sides[0]);
      }
      if (sign !== 0) gate.prevSign = sign;
    }
    if (dirty || true) { this.fadeAttr.needsUpdate = true; this.pulseAttr.needsUpdate = true; }
  }
}
