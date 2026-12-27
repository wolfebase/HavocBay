/**
 * S153 - The eclipse. Once every 5 in-game days at 12:00 (or cheat-callable
 * via `game.eclipse.start()`), a 6 real-minute solar eclipse: a shader moon
 * disc slides over the Celestial sun, the directional light falls 70%, the
 * sky darkens toward night, peds are told to look up (bus `eclipse`), and
 * three viewing decks open (pier, plaza, a hero roof).
 * DO: press E at a deck for 10 dollars of eclipse glasses, then press E in
 * the green zone 3 times during the 2-minute totality for 100-250 dollars.
 * Pressing E away from a deck during totality without glasses costs 10 HP
 * of eye strain. Perf: one sky-disc draw, one merged mesh per deck kit,
 * one InstancedMesh of viewers - <= 3 draw calls, nothing runs outside
 * an eclipse. Procedural corona only: no eclipse HDRI was available, so
 * the shader disc is the fallback by design.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const DURATION = 360, TOTALITY_START = 120, TOTALITY_END = 240;
const GLASSES_COST = 10, HITS_NEEDED = 3;
const DECK_R = 3.6, NEAR_R = 600;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}
function smooth(a: number, b: number, x: number) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
function personGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.CylinderGeometry(0.17, 0.21, 0.78, 8); body.translate(0, 0.85, 0); parts.push(tint(flat(body), 0xffffff));
  const head = new THREE.SphereGeometry(0.14, 10, 8); head.translate(0, 1.38, 0); parts.push(tint(flat(head), 0xe8b88a));
  for (const s of [-1, 1]) {
    const arm = new THREE.CylinderGeometry(0.05, 0.05, 0.55, 6); arm.rotateZ(s * 0.35); arm.translate(s * 0.27, 1.0, 0);
    parts.push(tint(flat(arm), 0xe8b88a));
    const leg = new THREE.CylinderGeometry(0.07, 0.06, 0.5, 6); leg.translate(s * 0.11, 0.25, 0);
    parts.push(tint(flat(leg), 0x2c3a52));
  }
  return mergeGeometries(parts, false)!;
}

interface Deck { x: number; y: number; z: number; name: string; kit: THREE.Mesh | null; }

export class Eclipse implements System {
  private active = false;
  private elapsed = 0;
  private cover = 0; // 0..1, 1 = totality
  private glasses = false;
  private hits = 0;
  private done = false;
  private eyeCd = 0;
  private day = 0;
  private lastDay = -99;
  private prevTod = 0;
  private sweep = 0; // 0..1 ping-pong marker
  private sweepDir = 1;
  private decks: Deck[] = [];
  private roofDeckBuilt = false;
  private moon!: THREE.Mesh;
  private moonMat!: THREE.ShaderMaterial;
  private viewers!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private bar: HTMLDivElement;
  private marker: HTMLDivElement;
  private updAt = -1e9;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1); private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).eclipse = this;
    this.prevTod = game.gfx.timeOfDay;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.bar = document.createElement('div');
    this.bar.style.cssText = 'position:fixed;left:50%;bottom:140px;transform:translateX(-50%);width:320px;height:18px;border:2px solid #ffe9b0;background:rgba(0,0,0,.55);border-radius:4px;pointer-events:none;opacity:0;z-index:30;overflow:hidden';
    this.bar.innerHTML = '<div style="position:absolute;left:42%;width:16%;top:0;bottom:0;background:rgba(90,255,140,.75)"></div>';
    this.marker = document.createElement('div');
    this.marker.style.cssText = 'position:absolute;top:0;bottom:0;width:4px;background:#fff;left:0%';
    this.bar.appendChild(this.marker);
    (document.getElementById('ui') ?? document.body).appendChild(this.bar);
    // Moon disc: same billboard trick as Celestial.sun, drawn after it (renderOrder -3 > -5).
    this.moonMat = new THREE.ShaderMaterial({
      uniforms: { uShift: { value: -1.2 }, uCorona: { value: 0 }, uTime: { value: 0 } },
      transparent: true, depthWrite: false, fog: false,
      vertexShader: `varying vec2 vUv;
        void main(){ vUv = uv * 2.0 - 1.0;
          vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          vec2 s = vec2(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz));
          mv.xy += position.xy * s; gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform float uShift, uCorona, uTime; varying vec2 vUv;
        void main(){
          vec2 p = vUv - vec2(uShift, 0.0);
          float r = length(p);
          float disc = smoothstep(0.36, 0.335, r);
          float a = atan(p.y, p.x);
          float rays = pow(0.5 + 0.5 * sin(a * 7.0 + 1.7 * sin(a * 3.0 + uTime * 0.4)), 8.0);
          float ring = exp(-(r - 0.38) * 7.0);
          float halo = exp(-r * 3.0) * 0.12;
          float corona = (rays * ring * 2.4 + halo) * uCorona;
          vec3 dark = vec3(0.015, 0.016, 0.028);
          vec3 glow = vec3(1.0, 0.85, 0.6);
          float alpha = max(disc, min(1.0, corona));
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(mix(dark, glow, clamp(corona, 0.0, 1.0) * (1.0 - disc)), alpha);
        }`,
    });
    this.moon = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.moonMat);
    this.moon.scale.setScalar(120);
    this.moon.frustumCulled = false; this.moon.renderOrder = -3; this.moon.visible = false;
    game.gfx.scene.add(this.moon);
    // Viewer figures: 4 per deck, heads tilted up toward the sun.
    this.viewers = new THREE.InstancedMesh(personGeo(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 12);
    this.viewers.name = 'eclipse-viewers'; this.viewers.frustumCulled = false; this.viewers.visible = false;
    const coats = [0xe2575a, 0x2fb3c8, 0xf2c14e, 0x7d5fc2, 0x3fa46a, 0xd97a12, 0x4a90d9, 0xe8e8e8, 0xc94f3d, 0x5a7a3a, 0x8a5a2b, 0x224466];
    for (let i = 0; i < 12; i++) { this.tmp.setHex(coats[i]); this.viewers.setColorAt(i, this.tmp); }
    if (this.viewers.instanceColor) this.viewers.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.viewers);
    // Dimming must land AFTER Gfx.applyTime() (systems run before gfx.update),
    // so wrap the instance method - the same pattern HdriSkies uses.
    const gfx = game.gfx as any;
    if (!gfx.__eclipseWrapped) {
      const orig = gfx.update.bind(game.gfx);
      const own = Object.prototype.hasOwnProperty.call(gfx, 'update') ? gfx.update : null;
      const mine = (gfx.update = (dt: number, focus: unknown) => { orig(dt, focus); this.applyDim(); });
      gfx.__eclipseWrapped = true;
      // taken off only while it is the outermost wrapper; under another one it stays and does nothing (active is false)
      this.unwrap = () => { if (gfx.update !== mine) return; if (own) gfx.update = own; else delete gfx.update; gfx.__eclipseWrapped = false; };
    }
    this.buildDeck(262, 600, 'Pier deck', () => { try { const y = game.city.waterLevel(262, 600); if (y !== null && Number.isFinite(y)) return y + 1.2; } catch { /* sea fallback */ } return -0.6 + 1.2; });
    this.buildDeck(-41, -41, 'Plaza deck', () => 0.18);
  }

  private buildDeck(x: number, z: number, name: string, groundY: () => number) {
    const y = groundY();
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(9, 0.4, 5.5, x, y + 0.2, z, 0x8a6a42));
    for (const dx of [-4.2, 4.2]) for (const dz of [-2.4, 2.4]) parts.push(box(0.3, y > 0.5 ? 1.4 : 0.4, 0.3, x + dx, y + 0.2, z + dz, 0x6a4e2e));
    // Telescope on a tripod.
    const tube = new THREE.CylinderGeometry(0.16, 0.2, 1.5, 10); tube.rotateX(Math.PI / 2.6); tube.translate(x - 2.5, y + 1.35, z - 1.2);
    parts.push(tint(flat(tube), 0xc94f3d));
    for (let k = 0; k < 3; k++) { const leg = new THREE.CylinderGeometry(0.05, 0.05, 1.1, 6); leg.rotateZ((k / 3) * Math.PI * 2); leg.translate(x - 2.5 + Math.cos((k / 3) * Math.PI * 2) * 0.25, y + 0.55, z - 1.2 + Math.sin((k / 3) * Math.PI * 2) * 0.25); parts.push(tint(flat(leg), 0x333333)); }
    // Glasses table, banner board, flag poles.
    parts.push(box(2.2, 0.9, 0.8, x + 2.2, y + 0.45, z + 1.4, 0x3a6a9a));
    parts.push(box(0.1, 1.6, 0.1, x, y + 0.8, z - 2.4, 0xd8d8d8));
    parts.push(box(4.4, 1.0, 0.1, x, y + 1.8, z - 2.4, 0xffe9b0));
    for (const dx of [-3.6, 3.6]) {
      parts.push(box(0.08, 3.2, 0.08, x + dx, y + 1.6, z - 2.4, 0xcccccc));
      parts.push(box(1.0, 0.6, 0.05, x + dx + (dx < 0 ? 0.5 : -0.5), y + 2.9, z - 2.4, dx < 0 ? 0xc94f3d : 0x3a6a9a));
    }
    // Glasses rack: little red wedges on the table.
    for (let k = 0; k < 5; k++) parts.push(box(0.22, 0.1, 0.12, x + 1.4 + k * 0.4, y + 0.95, z + 1.4, 0xff4040));
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, emissive: 0x201608, emissiveIntensity: 0.6 }));
    mesh.name = `eclipse-deck-${name}`; mesh.frustumCulled = false; mesh.visible = false;
    this.game.gfx.scene.add(mesh);
    this.decks.push({ x, y: y + 0.4, z, name, kit: mesh });
  }

  private tryRoofDeck() {
    if (this.roofDeckBuilt) return;
    const roofs = this.game.city.baseJumpRoofs ?? [];
    const roof = roofs.find((r) => /gemini/i.test(r.name)) ?? roofs.find((r) => /meridian/i.test(r.name)) ?? roofs[0];
    if (!roof) return; // skyline may not be built yet; poll again next frame
    this.roofDeckBuilt = true;
    this.buildDeck(roof.x, roof.z, 'Roof deck', () => roof.roofY + 0.3);
  }

  start() {
    if (this.active) return;
    this.active = true; this.elapsed = 0; this.cover = 0;
    this.glasses = false; this.hits = 0; this.done = false; this.eyeCd = 0;
    this.lastDay = this.day;
    (this.game.bus as any).emit('eclipse', { phase: 'ingress', cover: 0 });
    this.game.bus.emit('toast', { big: 'TOTAL SOLAR ECLIPSE!', small: 'Grab glasses at a viewing deck - totality in 2 minutes' });
  }

  private phase(): string { return this.elapsed < TOTALITY_START ? 'ingress' : this.elapsed < TOTALITY_END ? 'totality' : 'egress'; }

  private unwrap: (() => void) | null = null;
  dispose() {
    this.active = false; this.cover = 0; this.unwrap?.();
    this.hint.remove(); this.bar.remove();
    const s = this.game.gfx.scene;
    for (const m of [this.moon, this.viewers]) { s.remove(m); m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
    this.viewers.dispose();
    for (const d of this.decks) if (d.kit) { s.remove(d.kit); d.kit.geometry.dispose(); (d.kit.material as THREE.Material).dispose(); }
    delete (this.game as any).eclipse;
  }

  private applyDim() {
    // Gfx owns the light: it dims sun, shade, sky and haze together. A cover that is no longer updated (event culled or
    // paused) counts as none, so it can never leave the day dark.
    if (this.active && this.cover > 0.01 && performance.now() - this.updAt < 1000) this.game.gfx.eclipse = this.cover;
  }

  debug() {
    return { active: this.active, visible: this.moon.visible || this.decks.some((d) => d.kit?.visible), phase: this.active ? this.phase() : 'none', cover: +this.cover.toFixed(3), viewers: this.viewers.visible ? 12 : 0, decks: this.decks.length, glasses: this.glasses, hits: this.hits, done: this.done, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, tod = g.gfx.timeOfDay, was = this.prevTod;
    // the demo reel jumps the clock many times a minute: a day is over only at midnight, and noon only counts when time ran into it
    if (was > 23 && tod < 1) this.day++;
    this.prevTod = tod; this.updAt = performance.now();
    if (this.active && (tod < 6 || tod > 18)) { // the clock left the day (NetEvents may start one from 6 to 18)
      this.active = false; this.cover = 0;
      (g.bus as any).emit('eclipse', { phase: 'end', cover: 0 });
    }
    if (!this.active && was < 12 && tod >= 12 && tod - was < 0.2 && this.day - this.lastDay >= 5) this.start();
    if (!this.active) { this.moon.visible = false; this.viewers.visible = false; this.bar.style.opacity = '0'; this.hint.style.opacity = '0'; for (const d of this.decks) if (d.kit) d.kit.visible = false; return; }
    this.elapsed += dt;
    this.tryRoofDeck();
    const t = this.elapsed;
    // Cover: 0->1 over ingress, hold, 1->0 over egress. Moon slides in from -x, out to +x.
    if (t < TOTALITY_START) this.cover = smooth(0, TOTALITY_START, t);
    else if (t < TOTALITY_END) this.cover = 1;
    else this.cover = 1 - smooth(TOTALITY_END, DURATION, t);
    const shift = t < TOTALITY_START ? -(1 - this.cover) * 1.15 : t < TOTALITY_END ? 0 : (1 - this.cover) * 1.15;
    this.moonMat.uniforms.uShift.value = shift;
    this.moonMat.uniforms.uCorona.value = smooth(0.92, 1.0, this.cover) * (t >= TOTALITY_START ? 1 : 0.35);
    this.moonMat.uniforms.uTime.value += dt;
    this.moon.visible = g.gfx.sunDir.y > -0.05;
    if (this.moon.visible) {
      this.moon.position.copy(g.gfx.camera.position).addScaledVector(g.gfx.sunDir, 2800);
      this.moon.lookAt(g.gfx.camera.position);
    }
    for (const d of this.decks) if (d.kit) d.kit.visible = true;
    this.viewers.visible = true;
    // Viewers stand on each deck, heads tilted up toward the sun azimuth.
    const az = Math.atan2(g.gfx.sunDir.x, g.gfx.sunDir.z);
    let vi = 0;
    for (const d of this.decks) {
      if (vi >= 12) break;
      for (let k = 0; k < 4 && vi < 12; k++, vi++) {
        this.euler.set(-0.35 + Math.sin(g.time * 1.1 + vi * 1.7) * 0.06, az + (k - 1.5) * 0.35, 0);
        this.pos.set(d.x - 2.6 + k * 1.7, d.y, d.z + 1.2);
        this.quat.setFromEuler(this.euler); this.mat.compose(this.pos, this.quat, this.scl);
        this.viewers.setMatrixAt(vi, this.mat);
      }
    }
    this.viewers.instanceMatrix.needsUpdate = true;
    // Interactions only on foot and near a deck; eye strain away from decks in totality.
    const p = g.player.position, onFoot = !g.player.vehicle;
    let near: Deck | null = null;
    for (const d of this.decks) if (Math.hypot(p.x - d.x, p.z - d.z) < DECK_R && Math.abs(p.y - d.y) < 4) { near = d; break; }
    const nearDeck = this.decks.some((d) => Math.hypot(p.x - d.x, p.z - d.z) < NEAR_R);
    if (!nearDeck) { this.hint.style.opacity = '0'; this.bar.style.opacity = '0'; }
    const totality = this.phase() === 'totality';
    if (near && onFoot) {
      for (const d of this.decks) g.frameBlips.push({ x: d.x, z: d.z, color: '#ffe9b0', size: 2 });
      if (this.done) this.hint.textContent = `${near.name}: watched - totality paid`;
      else if (totality && this.glasses) this.hint.textContent = `ECLIPSE WATCH ${this.hits}/${HITS_NEEDED} - press E in the green zone`;
      else if (!this.glasses) this.hint.textContent = `E - Eclipse glasses · ${GLASSES_COST} dollars`;
      else this.hint.textContent = `${near.name}: glasses on - totality next`;
      this.hint.style.opacity = '1';
      if (g.input.pressed('KeyE')) {
        if (!this.glasses) {
          if (g.player.cash < GLASSES_COST) g.bus.emit('toast', { big: 'NO CASH', small: `Eclipse glasses cost ${GLASSES_COST} dollars` });
          else { g.bus.emit('cash', { amount: -GLASSES_COST, reason: 'eclipse glasses' }); this.glasses = true; g.bus.emit('toast', { big: 'ECLIPSE GLASSES', small: 'Safe to watch - hit the green zone in totality' }); }
        } else if (totality && !this.done) {
          if (this.sweep >= 0.42 && this.sweep <= 0.58) {
            this.hits++;
            if (this.hits >= HITS_NEEDED) {
              const pay = 100 + Math.floor(Math.random() * 151);
              this.done = true;
              g.bus.emit('cash', { amount: pay, reason: 'eclipse watch' });
              g.bus.emit('toast', { big: 'TOTALITY WITNESSSED!', small: `+${pay} dollars - the whole bay looked up` });
            } else g.bus.emit('toast', { big: `LOCKED ${this.hits}/${HITS_NEEDED}`, small: 'The corona holds steady' });
          } else g.bus.emit('toast', { big: 'MISSED THE ZONE', small: 'Watch the marker, press E in the green' });
        }
      }
    } else if (totality && !this.glasses && onFoot && this.eyeCd <= 0 && g.input.pressed('KeyE')) {
      this.eyeCd = 3;
      g.player.health = Math.max(1, g.player.health - 10);
      g.bus.emit('toast', { big: 'EYE STRAIN!', small: '-10 HP - get glasses at a deck' });
    }
    // Timing sweep (only meaningful at a deck with glasses during totality).
    const showBar = !!near && onFoot && totality && this.glasses && !this.done;
    this.bar.style.opacity = showBar ? '1' : '0';
    if (showBar) {
      this.sweep += this.sweepDir * dt * 1.1;
      if (this.sweep > 1) { this.sweep = 1; this.sweepDir = -1; }
      else if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
      this.marker.style.left = `${this.sweep * 100}%`;
    }
    if (this.eyeCd > 0) this.eyeCd -= dt;
    if (t >= DURATION) {
      this.active = false; this.cover = 0; this.moon.visible = false; this.viewers.visible = false;
      (g.bus as any).emit('eclipse', { phase: 'end', cover: 0 });
      g.bus.emit('toast', { big: 'THE SUN RETURNS', small: 'Daylight floods Havoc Bay' });
    }
  }
}
