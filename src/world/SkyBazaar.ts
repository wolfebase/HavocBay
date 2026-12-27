/**
 * S128 - The Floating Sky Bazaar. Six balloon-borne market stalls drift in a
 * loose ring 45 m over the bay at (262, 45, 720), tethered, bobbing and
 * wandering their own arcs, with string lights, awnings, petal drift and a
 * single slim lift mast at the sea end of the deck (276, 686). Dusk only (18:00-23:00); by day the stalls hang
 * low and dark. Ride the lift up (10 dollars) and back down (10 dollars),
 * haggle at stalls (3-round DOM panel), hold E at stalls in order for a
 * 5-minute arranging shift, and launch sky lanterns from the lift (5).
 * Draws: one InstancedMesh balloons, one InstancedMesh stall kits, one
 * Points pool (string lights + petals), one InstancedMesh lanterns, one
 * merged lift kit, one LineSegments tether set, one player gondola.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const CX = 262, CZ = 720, RING_R = 60, RIDE_H = 45;
const LIFT = { x: 276, z: 686 }; // clear of the east stall (290, 682), the tent (284, 674) and the clock tower (262, 683)
const START = 18, END = 23, MAX_DIST = 700, STALLS = 6, LANTERNS = 12;
const KINDS = ['Spice Silk', 'Moon Glass', 'Tide Toys', 'Star Sweets', 'Drift Maps', 'Pearl Beads'];
const ITEMS = ['spiced silk scarf', 'moon-glass orb', 'tide-wood toy', 'star-sugar tin', 'drift chart', 'pearl bead strand'];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); p.push(tint(flat(g), hex));
}
function beam(p: THREE.BufferGeometry[], x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1, len = Math.hypot(dx, dy, dz);
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
  g.applyQuaternion(q); g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  p.push(tint(flat(g), hex));
}

export class SkyBazaar implements System {
  readonly position = new THREE.Vector3(LIFT.x, 2, LIFT.z);
  private envelopes!: THREE.InstancedMesh;
  private stallMesh!: THREE.InstancedMesh;
  private points!: THREE.Points;
  private pointGeo!: THREE.BufferGeometry;
  private pointPos!: Float32Array;
  private lanternMesh!: THREE.InstancedMesh;
  private tethers!: THREE.LineSegments;
  private tetherPos!: Float32Array;
  private gondola!: THREE.Mesh;
  private kit!: THREE.Mesh;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private ang = new Float32Array(STALLS); private rad = new Float32Array(STALLS);
  private spd = new Float32Array(STALLS); private phase = new Float32Array(STALLS);
  private sx = new Float32Array(STALLS); private sy = new Float32Array(STALLS); private sz = new Float32Array(STALLS);
  private lantern: { x: number; y: number; z: number; life: number }[] = [];
  private mode: 'ground' | 'lift' | 'ride' | 'lower' = 'ground';
  private modeT = 0; private rideAng = 0; private rideT = 0;
  private pressT = -1;
  private shift = false; private shiftIdx = 0; private shiftLeft = 0;
  private haggle = false; private hStall = 0; private hRound = 0; private hAsk = 0; private hFloor = 0;
  private hintEl!: HTMLDivElement; private panel!: HTMLDivElement; private pTitle!: HTMLDivElement;
  private pBody!: HTMLDivElement; private pBtns!: HTMLDivElement;
  private lastHint = ''; private wasActive = false; private announced = false;
  private liftY = 2;

  constructor(private game: Game) {
    (game as any).skyBazaar = this;
    try { const y = game.city.heightAt(LIFT.x, LIFT.z); if (Number.isFinite(y) && y > -2) this.liftY = y; } catch { /* pier deck */ }
    for (let i = 0; i < STALLS; i++) {
      this.ang[i] = (i / STALLS) * Math.PI * 2 + 0.3;
      this.rad[i] = RING_R + (i % 2 ? 7 : -7);
      this.spd[i] = 0.02 + (i % 3) * 0.006 + (i % 2 ? 0.004 : 0);
      this.phase[i] = i * 1.37;
    }
    for (let i = 0; i < LANTERNS; i++) this.lantern.push({ x: 0, y: -100, z: 0, life: 0 });
    this.buildStalls();
    this.buildKit();
    this.buildPoints();
    this.buildLanterns();
    this.buildTethers();
    this.buildGondola();
    this.buildDom();
    this.updateStallPositions(0);
  }

  debug() {
    return {
      active: this.mode !== 'ground' || (this.wasActive && this.game.gfx.timeOfDay >= START && this.game.gfx.timeOfDay < END),
      visible: this.envelopes.visible, stalls: STALLS,
      lanterns: this.lantern.filter((l) => l.life > 0).length,
      riding: this.mode === 'ride' || this.mode === 'lift' || this.mode === 'lower',
      mode: this.mode, shift: this.shift ? this.shiftIdx : -1,
      haggle: this.haggle, x: +this.position.x.toFixed(1), y: +this.position.y.toFixed(1), z: +this.position.z.toFixed(1),
    };
  }

  private open() { const t = this.game.gfx.timeOfDay; return t >= START && t < END; }

  private buildStalls() {
    // Balloon envelope: striped sphere, origin at basket height.
    const env = new THREE.SphereGeometry(3.2, 18, 12).toNonIndexed();
    const ep = env.attributes.position as THREE.BufferAttribute;
    const col = new Float32Array(ep.count * 3);
    for (let i = 0; i < ep.count; i++) {
      let px = ep.getX(i), py = ep.getY(i), pz = ep.getZ(i);
      if (py > 1.1) { const f = 1 - 0.35 * Math.pow((py - 1.1) / 2.1, 2); px *= f; pz *= f; }
      ep.setXYZ(i, px * 0.92, py + 6.2, pz * 0.92);
      const sector = Math.floor((((Math.atan2(px, pz) + Math.PI) / (Math.PI * 2)) * 8) % 8);
      const v = sector % 2 === 0 ? 1 : 0.42;
      col[i * 3] = v; col[i * 3 + 1] = v; col[i * 3 + 2] = v;
    }
    env.setAttribute('color', new THREE.BufferAttribute(col, 3));
    env.deleteAttribute('uv'); env.computeVertexNormals();
    this.envelopes = new THREE.InstancedMesh(env, mats.std({ vertexColors: true, roughness: 0.65, flatShading: true }), STALLS);
    this.envelopes.name = 'skybazaar-balloons'; this.envelopes.frustumCulled = false; this.envelopes.visible = false;
    this.envelopes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < STALLS; i++) {
      this.tmpColor.setHSL((i * 0.37 + 0.08) % 1, 0.8, 0.56);
      this.envelopes.setColorAt(i, this.tmpColor);
    }
    if (this.envelopes.instanceColor) this.envelopes.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.envelopes);

    // Stall kit: platform, counter, crates, posts, striped awning, lamp.
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(5.4, 0.35, 4.2), 0x8a6a42, 0, 0, 0);
    part(p, new THREE.BoxGeometry(4.6, 0.9, 1.1), 0x6b4a2c, 0, 0.6, 1.3);
    part(p, new THREE.BoxGeometry(0.8, 0.6, 0.8), 0xd8b878, -1.6, 0.47, -1.1);
    part(p, new THREE.BoxGeometry(0.7, 0.5, 0.7), 0xc94f6a, 0.4, 0.42, -1.2);
    part(p, new THREE.BoxGeometry(0.7, 0.5, 0.7), 0x3fae8a, 1.6, 0.42, -1.1);
    for (const px of [-2.5, 2.5]) for (const pz of [-1.9, 1.9]) beam(p, px, 0, pz, px, 2.6, pz, 0.07, 0x4a3626);
    part(p, new THREE.BoxGeometry(5.9, 0.12, 4.7), 0xffd23f, 0, 2.75, 0, 0, 0, 0);
    part(p, new THREE.BoxGeometry(5.9, 0.12, 4.7), 0xc23b4e, 0, 2.7, 0);
    part(p, new THREE.BoxGeometry(0.35, 0.35, 0.35), 0xffe9a8, 0, 2.15, 0);
    for (const px of [-2.5, 2.5]) for (const pz of [-1.9, 1.9])
      beam(p, px, 0.2, pz, px * 0.8, 3.0, pz * 0.8, 0.04, 0x4a3626);
    const stallGeo = mergeGeometries(p, false)!;
    this.stallMesh = new THREE.InstancedMesh(stallGeo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.1, emissive: 0x442200, emissiveIntensity: 0.35 }), STALLS);
    this.stallMesh.name = 'skybazaar-stalls'; this.stallMesh.frustumCulled = false; this.stallMesh.visible = false;
    this.stallMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.game.gfx.scene.add(this.stallMesh);
  }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    const steel = 0x8a8f99, dark = 0x3a3f4a, gold = 0xffd23f, cream = 0xf2e6c8;
    // One slim lift mast to 48 m: tapered pole, thin diagonal guys to
    // ground anchors, a few ring braces, platform and cage.
    const H = 0.42; // lattice: four thin legs, a cross on each side every 4 m
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) part(p, new THREE.BoxGeometry(0.09, 48, 0.09), steel, LIFT.x + sx * H, this.liftY + 24, LIFT.z + sz * H);
    for (let k = 0; k < 12; k++) {
      const a = this.liftY + k * 4, b = a + 4, s = k % 2 ? 1 : -1;
      for (const q of [-1, 1]) {
        beam(p, LIFT.x - s * H, a, LIFT.z + q * H, LIFT.x + s * H, b, LIFT.z + q * H, 0.03, steel);
        beam(p, LIFT.x + q * H, a, LIFT.z - s * H, LIFT.x + q * H, b, LIFT.z + s * H, 0.03, steel);
      }
    }
    for (const [dx, dz] of [[-3, 0], [3, 0], [0, -3], [0, 3]] as const) {
      beam(p, LIFT.x + dx, this.liftY, LIFT.z + dz, LIFT.x, this.liftY + 10, LIFT.z, 0.05, dark);
      part(p, new THREE.BoxGeometry(0.7, 0.4, 0.7), dark, LIFT.x + dx, this.liftY + 0.2, LIFT.z + dz);
    }
    for (const y of [12, 24, 36]) {
      part(p, new THREE.TorusGeometry(0.75, 0.05, 6, 14), dark, LIFT.x, this.liftY + y, LIFT.z);
    }
    part(p, new THREE.BoxGeometry(3.2, 0.3, 3.2), gold, LIFT.x, 48.2, LIFT.z);
    part(p, new THREE.BoxGeometry(2.2, 2.2, 2.2), 0x2e7d9e, LIFT.x, this.liftY + 1.1, LIFT.z);
    part(p, new THREE.BoxGeometry(2.4, 0.15, 2.4), dark, LIFT.x, this.liftY + 2.3, LIFT.z);
    part(p, new THREE.BoxGeometry(0.9, 0.9, 0.2), gold, LIFT.x, this.liftY + 4.6, LIFT.z + 2.2);
    part(p, new THREE.CylinderGeometry(0.08, 0.12, 5, 6), steel, LIFT.x + 3, this.liftY + 2.5, LIFT.z + 2);
    part(p, new THREE.ConeGeometry(0.35, 1.6, 8), 0xff7a1a, LIFT.x + 3, this.liftY + 5.2, LIFT.z + 2, 0, 0, Math.PI / 2);
    this.kit = new THREE.Mesh(mergeGeometries(p, false)!, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.3, side: THREE.DoubleSide }));
    this.kit.name = 'skybazaar-lift'; this.kit.frustumCulled = false;
    this.game.gfx.scene.add(this.kit);
  }

  private buildPoints() {
    const N = 240;
    this.pointPos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) this.pointPos[i * 3 + 1] = -100;
    this.pointGeo = new THREE.BufferGeometry();
    this.pointGeo.setAttribute('position', new THREE.BufferAttribute(this.pointPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(this.pointGeo, new THREE.PointsMaterial({
      color: 0xffd9a0, size: 0.9, sizeAttenuation: true, transparent: true, opacity: 0.9,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.points.name = 'skybazaar-lights-petals'; this.points.frustumCulled = false; this.points.visible = false;
    this.game.gfx.scene.add(this.points);
  }

  private buildLanterns() {
    const geo = new THREE.SphereGeometry(0.55, 10, 8).scale(1, 1.35, 1);
    this.lanternMesh = new THREE.InstancedMesh(geo, mats.std({ color: 0xffa63f, emissive: 0xff7a1a, emissiveIntensity: 2.2, roughness: 0.6 }), LANTERNS);
    this.lanternMesh.name = 'skybazaar-lanterns'; this.lanternMesh.frustumCulled = false; this.lanternMesh.visible = false;
    this.lanternMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.game.gfx.scene.add(this.lanternMesh);
  }

  private buildTethers() {
    this.tetherPos = new Float32Array(STALLS * 2 * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.tetherPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.tethers = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0xffe9c8, transparent: true, opacity: 0.25 }));
    this.tethers.name = 'skybazaar-tethers'; this.tethers.frustumCulled = false; this.tethers.visible = false;
    this.game.gfx.scene.add(this.tethers);
  }

  private buildGondola() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(1.5, 0.8, 1.5), 0x8a5a2e, 0, 0.4, 0);
    part(p, new THREE.BoxGeometry(1.7, 0.12, 1.7), 0x5a3a1e, 0, 0.85, 0);
    part(p, new THREE.CylinderGeometry(0.24, 0.3, 0.3, 8), 0x2b2f36, 0, 1.05, 0);
    this.gondola = new THREE.Mesh(mergeGeometries(p, false)!, mats.std({ vertexColors: true, roughness: 0.8 }));
    this.gondola.name = 'skybazaar-gondola'; this.gondola.visible = false;
    this.game.gfx.scene.add(this.gondola);
  }

  private buildDom() {
    const mk = (id: string, css: string) => {
      const d = document.createElement('div'); d.id = id; d.style.cssText = css;
      (document.getElementById('ui') ?? document.body).appendChild(d); return d;
    };
    this.hintEl = mk('skybazaar-hint', 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center');
    this.panel = mk('skybazaar-panel', 'position:fixed;left:50%;top:36%;transform:translateX(-50%);background:rgba(16,10,6,.88);border:2px solid #ffb03f;border-radius:12px;padding:16px 18px;color:#fff8e6;font-family:Rajdhani,sans-serif;z-index:40;display:none;min-width:340px;max-width:460px');
    this.pTitle = mk('skybazaar-pt', 'font-size:22px;font-weight:700;letter-spacing:2px;color:#ffd23f;margin-bottom:8px');
    this.pBody = mk('skybazaar-pb', 'font-size:17px;line-height:1.35;margin-bottom:12px;white-space:pre-line');
    this.pBtns = mk('skybazaar-pbtns', 'display:flex;gap:8px;flex-wrap:wrap');
    this.panel.append(this.pTitle, this.pBody, this.pBtns);
  }

  private setHint(t: string) {
    if (t === this.lastHint) return;
    this.lastHint = t; this.hintEl.textContent = t; this.hintEl.style.opacity = t ? '1' : '0';
  }
  private btn(label: string, fn: () => void) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'background:#ffb03f;color:#1a1206;border:none;border-radius:8px;padding:8px 12px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    b.onclick = fn; this.pBtns.appendChild(b);
  }
  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title; this.pBody.textContent = body; this.pBtns.innerHTML = '';
    this.panel.style.display = 'block';
  }
  private closePanel() { this.panel.style.display = 'none'; this.haggle = false; }

  private updateStallPositions(t: number) {
    const day = !this.open();
    for (let i = 0; i < STALLS; i++) {
      this.ang[i] += this.spd[i] * 0.016;
      const bob = Math.sin(t * 0.45 + this.phase[i]) * 1.6;
      this.sx[i] = CX + Math.cos(this.ang[i]) * this.rad[i];
      this.sz[i] = CZ + Math.sin(this.ang[i]) * this.rad[i];
      this.sy[i] = day ? 18 + bob * 0.4 : RIDE_H + bob;
      this.euler.set(Math.sin(t * 0.5 + this.phase[i]) * 0.03, -this.ang[i] + Math.PI / 2, Math.cos(t * 0.42 + this.phase[i]) * 0.03, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.sx[i], this.sy[i], this.sz[i]); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.envelopes.setMatrixAt(i, this.mat);
      this.stallMesh.setMatrixAt(i, this.mat);
    }
    this.envelopes.instanceMatrix.needsUpdate = true;
    this.stallMesh.instanceMatrix.needsUpdate = true;
  }

  private nearestStall(x: number, y: number, z: number, maxD: number): number {
    let best = -1, bd = maxD;
    for (let i = 0; i < STALLS; i++) {
      const d = Math.hypot(x - this.sx[i], y - this.sy[i], z - this.sz[i]);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  private payCheck(amount: number, what: string): boolean {
    if (this.game.player.cash < amount) { this.game.bus.emit('toast', { big: `NEED ${amount} DOLLARS`, small: what }); return false; }
    this.game.bus.emit('cash', { amount: -amount, reason: what });
    return true;
  }

  private startLift() {
    if (!this.payCheck(10, 'Sky Bazaar lift')) return;
    this.mode = 'lift'; this.modeT = 0; this.game.player.frozen = true;
    this.game.player.velocity.set(0, 0, 0);
    this.gondola.visible = true;
    this.game.bus.emit('toast', { big: 'LIFTING UP!', small: 'Riding the cage up to the floating stalls' });
  }

  private startLower() {
    if (!this.payCheck(10, 'Sky Bazaar lift down')) return;
    this.mode = 'lower'; this.modeT = 0;
    this.game.bus.emit('toast', { big: 'LOWERING DOWN!', small: 'Back to the pier lift' });
  }

  private endRide(announce = true) {
    this.mode = 'ground'; this.modeT = 0; this.shift = false; this.pressT = -1;
    this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.gondola.visible = false; this.closePanel();
    this.game.player.teleport(new THREE.Vector3(LIFT.x, this.liftY + 0.1, LIFT.z + 2));
    this.game.player.facing = Math.PI;
    if (announce) this.game.bus.emit('toast', { big: 'BACK ON THE PIER', small: 'The Sky Bazaar drifts on overhead' });
  }

  private openHaggle(i: number) {
    this.haggle = true; this.hStall = i; this.hRound = 0;
    this.hAsk = Math.round((20 + Math.random() * 40) / 5) * 5;
    this.hFloor = Math.max(10, Math.round(this.hAsk * (0.6 + Math.random() * 0.1) / 5) * 5);
    this.renderHaggle(`Round 1 of 3 - the ${KINDS[i]} vendor asks ${this.hAsk} dollars for a ${ITEMS[i]}. Offer 5-20 under asking.`);
  }

  private renderHaggle(body: string) {
    this.showPanel(`${KINDS[this.hStall].toUpperCase()} STALL - HAGGLE`, body);
    for (const d of [5, 10, 15, 20]) {
      const offer = this.hAsk - d;
      if (offer >= 5) this.btn(`Offer ${offer}`, () => this.haggleOffer(offer));
    }
    this.btn('Walk away', () => { this.closePanel(); this.game.bus.emit('toast', { big: 'WALKED AWAY', small: 'The vendor shrugs and turns back to the stall' }); });
  }

  private haggleOffer(offer: number) {
    if (!this.haggle) return;
    if (offer >= this.hFloor) {
      if (!this.payCheck(offer, 'Sky Bazaar purchase')) { this.closePanel(); return; }
      this.closePanel();
      this.game.bus.emit('toast', { big: 'DEAL!', small: `${ITEMS[this.hStall]} for ${offer} dollars` });
      return;
    }
    this.hRound++;
    if (this.hRound >= 3) {
      this.closePanel();
      this.game.bus.emit('toast', { big: 'VENDOR WALKS AWAY', small: 'Three rejections - the stall stays empty' });
      return;
    }
    this.hAsk = Math.max(this.hFloor, Math.round(this.hAsk * (1 - (0.1 + Math.random() * 0.2)) / 5) * 5);
    this.renderHaggle(`Rejected. Round ${this.hRound + 1} of 3 - the vendor counters at ${this.hAsk} dollars.`);
  }

  private launchLantern() {
    if (!this.payCheck(5, 'Sky lantern')) return;
    let slot = -1;
    for (let i = 0; i < LANTERNS; i++) if (this.lantern[i].life <= 0) { slot = i; break; }
    if (slot < 0) { this.game.bus.emit('toast', { big: 'SKY FULL', small: 'Wait for a lantern to fade' }); return; }
    this.lantern[slot] = { x: LIFT.x + (Math.random() - 0.5) * 2, y: this.liftY + 2.5, z: LIFT.z + 2.5, life: 60 };
    this.game.bus.emit('toast', { big: 'LANTERN AWAY!', small: 'It climbs over the bay' });
  }

  private completeArrange(i: number) {
    if (!this.shift && i !== 0) {
      this.game.bus.emit('toast', { big: 'WRONG STALL', small: 'Start the arranging shift at the first stall (Spice Silk)' });
      return;
    }
    if (!this.shift) {
      this.shift = true; this.shiftIdx = 0; this.shiftLeft = 300;
      this.game.bus.emit('toast', { big: 'ARRANGING SHIFT', small: 'Arrange all 6 stalls in order. Hold E at each stall for 2 seconds' });
    }
    if (i !== this.shiftIdx) {
      this.game.bus.emit('toast', { big: 'WRONG STALL', small: `Arrange stall ${this.shiftIdx + 1} first (${KINDS[this.shiftIdx]})` });
      return;
    }
    this.shiftIdx++;
    if (this.shiftIdx >= STALLS) {
      const pay = 120 + Math.round(this.shiftLeft) / 4;
      this.shift = false;
      this.game.bus.emit('cash', { amount: pay, reason: 'Sky Bazaar arranging' });
      this.game.bus.emit('toast', { big: 'ALL STALLS ARRANGED!', small: `+${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: `STALL ${this.shiftIdx} ARRANGED`, small: `Next: ${KINDS[this.shiftIdx]} - hold E for 2 seconds` });
    }
  }

  private updateLift(dt: number) {
    const g = this.game, p = g.player;
    if (p.vehicle || g.dead || p.health <= 0) { this.endRide(false); return; }
    this.modeT += dt;
    const t = Math.min(1, this.modeT / 8), e = t * t * (3 - 2 * t);
    const y = this.liftY + 1 + e * (RIDE_H - 1);
    p.teleport(new THREE.Vector3(LIFT.x, y, LIFT.z + 2));
    p.facing = Math.PI;
    this.gondola.position.set(LIFT.x, y, LIFT.z + 2);
    this.gondola.rotation.y = Math.PI;
    this.position.set(LIFT.x, y, LIFT.z + 2);
    if (t >= 1) {
      this.mode = 'ride'; this.modeT = 0; this.rideT = 0; this.rideAng = Math.PI / 2;
      g.bus.emit('toast', { big: 'SKY BAZAAR!', small: 'Your gondola drifts the ring. Press E near a stall to haggle; hold E 2 s to arrange' });
    }
  }

  private updateLower(dt: number) {
    const g = this.game, p = g.player;
    if (p.vehicle || g.dead || p.health <= 0) { this.endRide(false); return; }
    this.modeT += dt;
    const t = Math.min(1, this.modeT / 8), e = t * t * (3 - 2 * t);
    const sx = CX + Math.cos(this.rideAng) * RING_R, sz = CZ + Math.sin(this.rideAng) * RING_R;
    const x = sx + (LIFT.x - sx) * e, z = sz + (LIFT.z + 2 - sz) * e;
    const y = RIDE_H + (this.liftY + 1 - RIDE_H) * e;
    p.teleport(new THREE.Vector3(x, y, z)); p.facing = Math.PI;
    this.gondola.position.set(x, y, z); this.position.set(x, y, z);
    if (t >= 1) this.endRide();
  }

  private updateRide(dt: number) {
    const g = this.game, p = g.player, inp = g.input;
    if (p.vehicle || g.dead || p.health <= 0) { this.endRide(false); return; }
    if (!this.open()) { this.endRide(false); g.bus.emit('toast', { big: 'BAZAAR CLOSED', small: 'The stalls tether down until 18:00' }); return; }
    this.rideT += dt; this.rideAng += dt * 0.045;
    const x = CX + Math.cos(this.rideAng) * RING_R, z = CZ + Math.sin(this.rideAng) * RING_R;
    const y = RIDE_H + Math.sin(g.time * 0.5) * 1.2;
    p.teleport(new THREE.Vector3(x, y, z)); p.facing = -this.rideAng + Math.PI / 2;
    this.gondola.position.set(x, y, z); this.gondola.rotation.y = -this.rideAng + Math.PI / 2;
    this.position.set(x, y, z);
    if (this.shift) {
      this.shiftLeft -= dt;
      if (this.shiftLeft <= 0) { this.shift = false; this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'The stalls were not all arranged in time' }); }
    }
    const near = this.nearestStall(x, y, z, 14);
    // Press / hold logic: short press = haggle, 2 s hold = arrange.
    if (near >= 0 && inp.down('KeyE') && this.pressT < 0 && !this.haggle) this.pressT = g.time;
    if (near >= 0 && inp.down('KeyE') && this.pressT >= 0 && !this.haggle) {
      if (g.time - this.pressT >= 2) {
        this.pressT = -1;
        this.completeArrange(near);
      }
    }
    if (!inp.down('KeyE') && this.pressT >= 0) {
      if (g.time - this.pressT < 0.5 && near >= 0 && !this.shift) this.openHaggle(near);
      this.pressT = -1;
    }
    if (inp.pressed('KeyE') && near < 0 && !this.haggle) this.startLower();
    this.setHint(near >= 0
      ? (this.shift ? `Hold E - arrange ${KINDS[this.shiftIdx]} (stall ${this.shiftIdx + 1} of 6)` : `E - haggle at ${KINDS[near]} · hold E 2 s - start arranging`)
      : 'E - ride back down (10 dollars)');
  }

  private updateGround(dt: number) {
    const g = this.game, p = g.player;
    const d = Math.hypot(p.position.x - LIFT.x, p.position.z - LIFT.z);
    if (d <= 4 && !p.vehicle && !g.dead) {
      if (this.open()) {
        this.setHint('E - ride up to the Sky Bazaar (10 dollars) · L - lantern (5 dollars)');
        if (g.input.pressed('KeyE')) this.startLift();
        if (g.input.pressed('KeyL')) this.launchLantern();
      } else this.setHint('SKY BAZAAR CLOSED (18:00-23:00)');
    } else this.setHint('');
  }

  private updateFx(dt: number) {
    const t = this.game.time;
    // Tethers: stall envelope bottom -> ground anchor 30 m outboard.
    for (let i = 0; i < STALLS; i++) {
      const o = i * 6;
      this.tetherPos[o] = this.sx[i]; this.tetherPos[o + 1] = this.sy[i] + 2.6; this.tetherPos[o + 2] = this.sz[i];
      this.tetherPos[o + 3] = CX + Math.cos(this.ang[i]) * 95; this.tetherPos[o + 4] = this.liftY; this.tetherPos[o + 5] = CZ + Math.sin(this.ang[i]) * 95;
    }
    (this.tethers.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    // String lights along the ring (first 120 pts), petals drifting (rest).
    for (let i = 0; i < 120; i++) {
      const a = (i / 120) * Math.PI * 2 + t * 0.01;
      this.pointPos[i * 3] = CX + Math.cos(a) * 66;
      this.pointPos[i * 3 + 1] = RIDE_H + 6 + Math.sin(t * 2 + i * 0.7) * 0.6;
      this.pointPos[i * 3 + 2] = CZ + Math.sin(a) * 66;
    }
    for (let i = 120; i < 240; i++) {
      const s = i % STALLS;
      this.pointPos[i * 3] = this.sx[s] + Math.sin(t * 0.7 + i * 1.3) * 4;
      this.pointPos[i * 3 + 1] = this.sy[s] - 1 - ((t * 0.6 + i * 0.37) % 3);
      this.pointPos[i * 3 + 2] = this.sz[s] + Math.cos(t * 0.6 + i) * 4;
    }
    (this.pointGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    // Lanterns climb and fade.
    for (let i = 0; i < LANTERNS; i++) {
      const l = this.lantern[i];
      if (l.life > 0) { l.life -= dt; l.y += dt * 2.2; l.x += dt * 1.1; }
      const s = l.life > 0 ? Math.min(1, l.life / 3) : 0;
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(l.x, l.y, l.z); this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.lanternMesh.setMatrixAt(i, this.mat);
    }
    this.lanternMesh.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player;
    const pp = this.mode !== 'ground' ? this.position : p.position;
    const near = Math.hypot(pp.x - CX, pp.z - CZ) < MAX_DIST || Math.hypot(pp.x - LIFT.x, pp.z - LIFT.z) < MAX_DIST;
    const active = this.open();
    if (!active && !this.wasActive && this.mode === 'ground') {
      this.envelopes.visible = false; this.stallMesh.visible = false; this.tethers.visible = false; this.points.visible = false; this.lanternMesh.visible = false;
    } else {
      this.wasActive = active;
      if (active && !this.announced && this.mode === 'ground') {
        this.announced = true;
        g.bus.emit('toast', { big: 'SKY BAZAAR OPEN', small: 'Balloon stalls drifting over the bay - take the pier lift' });
        g.frameBlips.push({ x: LIFT.x, z: LIFT.z, color: '#ffb03f', size: 1.6 });
      }
      if (!active) this.announced = false;
      this.envelopes.visible = this.stallMesh.visible = this.tethers.visible = this.points.visible = this.lanternMesh.visible = true;
    }
    this.updateStallPositions(g.time);
    if (this.mode === 'lift') { this.updateLift(dt); return; }
    if (this.mode === 'lower') { this.updateLower(dt); return; }
    if (this.mode === 'ride') { this.updateRide(dt); this.updateFx(dt); return; }
    if (near) this.updateGround(dt);
    else this.setHint('');
    if (this.envelopes.visible) this.updateFx(dt);
  }
}
