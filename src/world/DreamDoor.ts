/**
 * S329 — The Dream Door. Sleep at a marked bed at night (the Havoc Heights
 * penthouse bed or a bed in the Hotel Fortuna lobby) and fall into a 3-minute
 * dream layer over the real city: a violet veil tints the world, 12 floating
 * dream orbs drift around the player, 6 sleepy dream peds wander the streets
 * and a giant glowing whale circles overhead. Collect 8+ orbs and wake for
 * 200-500 dollars (all 12 pays double). Press E again to wake early; health
 * is never lost in a dream. Orbs + bed markers share one InstancedMesh,
 * the whale is one merged mesh and the dream peds one InstancedMesh — plus
 * one veil sphere: 4 draws total, all work gated to dreaming / night.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const DREAM_LEN = 180; // seconds
const NEED = 8;
const ORBS = 12;
const PEDS = 6;
const WHALE_R = 46, WHALE_H = 55;
const NIGHT_START = 20, NIGHT_END = 6;
const MARKER_N = 2;

interface Bed { x: number; y: number; z: number; r: number; name: string }
interface Orb { x: number; y: number; z: number; phase: number; taken: number }
interface Ped { x: number; y: number; z: number; tx: number; tz: number; phase: number; pause: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number) { parts.push(tint(flat(g), hex)); }

function whaleGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.SphereGeometry(1, 14, 10).scale(3.2, 2.0, 7.5), 0x3a4a8a); // body
  part(p, new THREE.SphereGeometry(1, 12, 8).scale(2.6, 1.5, 3.4).translate(0, -0.7, 5.4), 0x6a86d8); // pale belly / head
  part(p, new THREE.ConeGeometry(1.3, 4.4, 8).rotateX(-Math.PI / 2).translate(0, 0.4, -8.6), 0x2e3c74); // tail stock
  part(p, new THREE.BoxGeometry(0.35, 2.6, 3.2).translate(0, 0.2, -10.4), 0x5468b8); // tail fin
  part(p, new THREE.BoxGeometry(4.6, 0.3, 2.0).translate(0, 1.6, -9.6), 0x5468b8); // fluke span
  part(p, new THREE.ConeGeometry(0.9, 2.4, 8).rotateZ(Math.PI / 2).translate(-3.4, -0.6, 3.4), 0x44549e); // fin L
  part(p, new THREE.ConeGeometry(0.9, 2.4, 8).rotateZ(-Math.PI / 2).translate(3.4, -0.6, 3.4), 0x44549e); // fin R
  part(p, new THREE.SphereGeometry(0.32, 8, 6).translate(-2.7, 0.9, 6.2), 0xbfe8ff); // eye L
  part(p, new THREE.SphereGeometry(0.32, 8, 6).translate(2.7, 0.9, 6.2), 0xbfe8ff); // eye R
  return mergeGeometries(p, false)!;
}

function pedGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.CylinderGeometry(0.34, 0.42, 1.25, 8).translate(0, 0.72, 0), 0x8a7ac8); // coat
  part(p, new THREE.SphereGeometry(0.3, 9, 7).translate(0, 1.62, 0), 0xe8dcc8); // head
  part(p, new THREE.BoxGeometry(0.55, 0.18, 0.4).translate(0, 0.1, 0), 0x4a4470); // feet
  return mergeGeometries(p, false)!;
}

export class DreamDoor implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private beds: Bed[] = [];
  private hint: HTMLDivElement;
  private orbsMesh!: THREE.InstancedMesh;
  private whale!: THREE.Group;
  private whaleBody!: THREE.Mesh;
  private pedsMesh!: THREE.InstancedMesh;
  private veil!: THREE.Mesh;
  private veilMat!: THREE.MeshBasicMaterial;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private orbs: Orb[] = [];
  private peds: Ped[] = [];
  private dreaming = false;
  private visible = false; // markers (night) or dream layer
  private anchor: Bed | null = null;
  private healthAtEntry = 100;
  private left = 0;
  private collected = 0;
  private dreams = 0;
  private whaleA = 0;
  private fade = 0;
  private bedY = 0;
  private justWoke = false;

  constructor(private game: Game) {
    (game as any).dreamDoor = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#e6d9ff;text-shadow:0 0 12px rgba(120,80,255,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    // Penthouse bed: RoomApartments CX 41, CZ -41, PH_Y 27, bed at X(-4.5), Z(-3.5).
    this.beds.push({ x: 36.5, y: 27, z: -44.5, r: 2.6, name: 'penthouse bed' });
    // Hotel Fortuna lobby bed: hx = RESORT.x + 8 = -200, sZ = 1771.5; a bed in the
    // lobby's west end. Ground y sampled at build time (falls back safely).
    let hy = 30;
    try { const y = game.city.heightAt(-214, 1761); if (Number.isFinite(y)) hy = y + 0.4; } catch { /* keep fallback */ }
    this.bedY = hy;
    this.beds.push({ x: -214, y: hy, z: 1761, r: 3.2, name: 'Hotel Fortuna bed' });
    for (let i = 0; i < ORBS; i++) this.orbs.push({ x: 0, y: -999, z: 0, phase: Math.random() * 6.28, taken: 0 });
    for (let i = 0; i < PEDS; i++) this.peds.push({ x: 0, y: 0, z: 0, tx: 0, tz: 0, phase: Math.random() * 6.28, pause: 0 });
    this.build();
  }

  debug() {
    return {
      active: this.dreaming || this.visible, visible: this.visible,
      dreaming: this.dreaming, orbs: this.collected, dreams: this.dreams,
      left: +this.left.toFixed(1), beds: this.beds.length,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  /** Cheat / on-air helper: fall asleep at the nearest bed, or the penthouse if none is close. */
  start() {
    const p = this.game.player.position;
    let best = this.beds[0], bd = Infinity;
    for (const b of this.beds) { const d = Math.hypot(p.x - b.x, p.z - b.z); if (d < bd) { bd = d; best = b; } }
    this.enter(best);
  }

  private build() {
    // One InstancedMesh: 2 bed-marker orbs (night) + 12 dream orbs.
    this.orbsMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.55, 12, 9),
      mats.basic({ color: 0xffffff, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending }),
      MARKER_N + ORBS,
    );
    this.orbsMesh.frustumCulled = false; this.orbsMesh.renderOrder = 5; this.orbsMesh.visible = false;
    this.game.gfx.scene.add(this.orbsMesh);
    for (let i = 0; i < MARKER_N + ORBS; i++) {
      this.orbsMesh.setColorAt(i, this.col.setHSL(i < MARKER_N ? 0.78 : 0.55 + (i % 4) * 0.09, 0.9, 0.65));
      this.dummy.position.set(0, -999, 0); this.dummy.scale.setScalar(0.001); this.dummy.updateMatrix();
      this.orbsMesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (this.orbsMesh.instanceColor) this.orbsMesh.instanceColor.needsUpdate = true;
    // Whale: one merged mesh in a group so it can bank into its circle.
    this.whale = new THREE.Group();
    this.whaleBody = new THREE.Mesh(whaleGeometry(), mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.15, emissive: 0x2a1a66, emissiveIntensity: 0.55 }));
    this.whaleBody.castShadow = false;
    this.whale.add(this.whaleBody);
    this.whale.visible = false; this.whale.frustumCulled = false;
    this.game.gfx.scene.add(this.whale);
    // Dream peds: one instanced low-poly figure, pale violet.
    this.pedsMesh = new THREE.InstancedMesh(pedGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), PEDS);
    this.pedsMesh.frustumCulled = false; this.pedsMesh.visible = false;
    this.game.gfx.scene.add(this.pedsMesh);
    this.folk = dressPeople(this.pedsMesh, 'casual', { trial: true, owner: this.pedsMesh });
    // Dream veil: a huge violet sphere around the player (BackSide, additive-ish tint).
    this.veilMat = mats.uniqueBasic({ color: 0x6a3ad8, transparent: true, opacity: 0, side: THREE.BackSide, depthWrite: false, fog: false });
    this.veil = new THREE.Mesh(new THREE.SphereGeometry(700, 20, 12), this.veilMat);
    this.veil.frustumCulled = false; this.veil.visible = false; this.veil.renderOrder = 1;
    this.game.gfx.scene.add(this.veil);
  }

  private isNight(): boolean { const h = this.game.gfx.timeOfDay; return h >= NIGHT_START || h < NIGHT_END; }

  private enter(bed: Bed) {
    if (this.dreaming) return;
    this.dreaming = true; this.anchor = bed; this.left = DREAM_LEN; this.collected = 0; this.dreams++;
    this.healthAtEntry = this.game.player.health;
    for (const o of this.orbs) { o.taken = 0; this.scatterOrb(o); }
    for (const pd of this.peds) {
      pd.x = bed.x + (Math.random() - 0.5) * 50; pd.z = bed.z + (Math.random() - 0.5) * 50;
      pd.y = bed.y; pd.tx = pd.x; pd.tz = pd.z; pd.pause = Math.random() * 2;
      try { const gy = this.game.city.heightAt(pd.x, pd.z); if (Number.isFinite(gy)) pd.y = gy; } catch { /* keep bed y */ }
    }
    this.whaleA = Math.random() * Math.PI * 2;
    this.game.shake += 0.08;
    this.game.bus.emit('toast', { big: 'THE DREAM DOOR', small: 'Collect 8 orbs before you wake. Press E to wake.' });
  }

  private wake(reason: string) {
    if (!this.dreaming) return;
    this.dreaming = false;
    this.justWoke = true;
    // Health is never lost in a dream.
    if (this.game.player.health < this.healthAtEntry) this.game.player.health = this.healthAtEntry;
    const c = this.collected;
    let pay = 0;
    if (c >= ORBS) pay = 1000; // all 12: double the top payout
    else if (c >= NEED) pay = 200 + (c - NEED) * 38;
    else pay = c * 18; // partial consolation
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'dream orbs' });
    if (c >= NEED) {
      this.game.bus.emit('toast', { big: 'YOU WAKE UP', small: `${c} of ${ORBS} orbs — +${pay} dollars. RESPECT +1` });
    } else {
      this.game.bus.emit('toast', { big: 'YOU WAKE UP', small: `${reason} — ${c} of ${ORBS} orbs. You needed ${NEED}.` });
    }
    this.anchor = null;
    for (const o of this.orbs) o.taken = 0;
  }

  private scatterOrb(o: Orb) {
    const p = this.game.player.position, a = Math.random() * Math.PI * 2, r = 18 + Math.random() * 38;
    o.x = p.x + Math.cos(a) * r; o.z = p.z + Math.sin(a) * r;
    o.y = p.y + 1.6 + Math.random() * 3.4;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time;
    const night = this.isNight();
    // Fade the veil in / out.
    const target = this.dreaming ? 0.16 : 0;
    this.fade += (target - this.fade) * Math.min(1, dt * 1.2);
    this.veil.visible = this.fade > 0.005;
    if (this.veil.visible) {
      this.veilMat.opacity = this.fade * (0.85 + 0.15 * Math.sin(t * 0.7));
      this.veil.position.copy(p);
    }
    if (this.dreaming) this.updateDream(dt, t);
    // Bed markers: visible at night, pulsing violet orbs above the beds.
    this.visible = night || this.dreaming;
    this.orbsMesh.visible = night || this.dreaming;
    for (let i = 0; i < MARKER_N; i++) {
      const b = this.beds[i];
      const pulse = 1 + 0.3 * Math.sin(t * 2.2 + i * 1.7);
      this.dummy.position.set(b.x, b.y + 2.2 + Math.sin(t * 1.4 + i) * 0.3, b.z);
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(night ? 0.8 * pulse : 0.001);
      this.dummy.updateMatrix(); this.orbsMesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (!this.dreaming) {
      for (let i = 0; i < ORBS; i++) {
        this.dummy.position.set(0, -999, 0); this.dummy.scale.setScalar(0.001); this.dummy.updateMatrix();
        this.orbsMesh.setMatrixAt(MARKER_N + i, this.dummy.matrix);
      }
      this.whale.visible = this.pedsMesh.visible = false;
    }
    this.orbsMesh.instanceMatrix.needsUpdate = true;
    // Sleeping entry / early wake.
    if (g.input.pressed('KeyE') && !this.justWoke) {
      if (this.dreaming) { this.wake('You pulled yourself awake'); }
      else if (night && !g.player.vehicle) {
        for (const b of this.beds) {
          if (Math.hypot(p.x - b.x, p.z - b.z) < b.r && Math.abs(p.y - b.y) < 3) { this.enter(b); break; }
        }
      }
    }
    // Hint.
    let hint = '';
    if (this.dreaming) {
      const m = Math.ceil(this.left / 60), s = Math.ceil(this.left % 60);
      hint = `DREAMING — ${this.collected}/${ORBS} orbs · ${m}:${s < 10 ? '0' : ''}${s} left · E to wake`;
    } else if (night && !g.player.vehicle) {
      for (const b of this.beds) {
        if (Math.hypot(p.x - b.x, p.z - b.z) < b.r && Math.abs(p.y - b.y) < 3) { hint = `E — Sleep at the ${b.name} (dream run)`; break; }
      }
    } else if (!night) {
      for (const b of this.beds) {
        if (Math.hypot(p.x - b.x, p.z - b.z) < b.r && Math.abs(p.y - b.y) < 3) { hint = 'The dream door opens at night'; break; }
      }
    }
    this.hint.textContent = hint;
    this.hint.style.opacity = hint ? '1' : '0';
    this.justWoke = false;
  }

  private updateDream(dt: number, t: number) {
    const g = this.game, p = g.player.position;
    this.left -= dt;
    if (this.left <= 0) { this.wake('The dream ran out of time'); return; }
    if (g.player.health < this.healthAtEntry) g.player.health = this.healthAtEntry;
    const anchor = this.anchor ?? this.beds[0];
    // Whale circles overhead, banking into the turn.
    this.whaleA += dt * 0.11;
    const wx = anchor.x + Math.cos(this.whaleA) * WHALE_R;
    const wz = anchor.z + Math.sin(this.whaleA) * WHALE_R;
    const wy = anchor.y + WHALE_H + Math.sin(t * 0.5) * 4;
    this.whale.position.set(wx, wy, wz);
    this.whale.rotation.set(0.06 * Math.sin(t * 0.5), Math.atan2(-Math.sin(this.whaleA), Math.cos(this.whaleA)) + Math.PI / 2, 0.22);
    this.whaleBody.rotation.z = Math.sin(t * 1.1) * 0.08;
    this.whale.visible = true;
    // Dream peds: slow wandering near the anchor, pausing to doze.
    this.pedsMesh.visible = true;
    for (let i = 0; i < PEDS; i++) {
      const pd = this.peds[i];
      if (pd.pause > 0) pd.pause -= dt;
      else {
        const dx = pd.tx - pd.x, dz = pd.tz - pd.z, d = Math.hypot(dx, dz);
        if (d < 1) { pd.pause = 1.5 + Math.random() * 3; pd.tx = anchor.x + (Math.random() - 0.5) * 70; pd.tz = anchor.z + (Math.random() - 0.5) * 70; }
        else {
          pd.x += (dx / d) * 0.65 * dt; pd.z += (dz / d) * 0.65 * dt;
          try { const gy = this.game.city.heightAt(pd.x, pd.z); if (Number.isFinite(gy)) pd.y = gy; } catch { /* keep y */ }
        }
      }
      this.dummy.position.set(pd.x, pd.y + Math.abs(Math.sin(t * 2 + pd.phase)) * 0.04, pd.z);
      this.dummy.rotation.set(0, Math.atan2(pd.tx - pd.x, pd.tz - pd.z), Math.sin(t * 0.8 + pd.phase) * 0.04);
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); this.pedsMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.pedsMesh.instanceMatrix.needsUpdate = true;
    // Orbs drift around the player; collect within 3 m.
    let nearest = Infinity, nearestX = 0, nearestZ = 0;
    for (let i = 0; i < ORBS; i++) {
      const o = this.orbs[i];
      if (o.taken > 0) {
        o.taken -= dt;
        if (o.taken <= 0) this.scatterOrb(o);
        this.dummy.position.set(0, -999, 0); this.dummy.scale.setScalar(0.001);
      } else {
        o.y += Math.sin(t * 1.6 + o.phase) * dt * 0.5;
        const d = Math.hypot(p.x - o.x, p.y - o.y, p.z - o.z);
        if (d < nearest) { nearest = d; nearestX = o.x; nearestZ = o.z; }
        if (d < 3) {
          o.taken = 5; this.collected++;
          g.shake += 0.04;
          if (this.collected === NEED) g.bus.emit('toast', { big: 'DREAM THRESHOLD', small: `${NEED} orbs — the whale glows brighter` });
          else if (this.collected === ORBS) g.bus.emit('toast', { big: 'ALL ORBS', small: 'A perfect dream — double payout on waking' });
          else if (this.collected % 4 === 0) g.bus.emit('toast', { big: 'DREAM ORB', small: `${this.collected} of ${ORBS} collected` });
          this.dummy.position.set(0, -999, 0); this.dummy.scale.setScalar(0.001);
        } else {
          const pulse = 0.9 + 0.25 * Math.sin(t * 3 + o.phase);
          this.dummy.position.set(o.x, o.y, o.z);
          this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(pulse);
        }
      }
      this.dummy.updateMatrix(); this.orbsMesh.setMatrixAt(MARKER_N + i, this.dummy.matrix);
    }
    if (nearest < 80) g.frameBlips.push({ x: nearestX, z: nearestZ, color: '#c9a6ff', size: 4 });
  }
}
