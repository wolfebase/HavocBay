/**
 * S297 - The public street piano. Four upright street pianos on sidewalks
 * (-41,-32), (123,32), (-287,32), (205,368), each with a coin slot, a tip
 * bowl, a crowd ring and a chalk scoreboard, plus a roving busker 17:00-22:00.
 * Press E at a piano for a 3-minute set: a melody scrolls and you press the
 * four mapped keys (A/S/D/F) in the green zone. 8 correct notes earns tips,
 * 12 correct notes draws a second crowd ring. Press E at the tip bowl for a
 * 5 dollar tune that restores 10 HP. Pianos + rings in one merged mesh,
 * crowd + busker in one InstancedMesh, key lights in one InstancedMesh.
 * Skipped beyond 600 m from every piano. Procedural only (no asset needed).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const PIANOS: { x: number; z: number; yaw: number }[] = [
  { x: -41, z: -32, yaw: Math.PI },
  { x: 123, z: 32, yaw: 0 },
  { x: -287, z: 32, yaw: 0 },
  { x: 205, z: 368, yaw: 0 },
];
const KEY_CODES = ['KeyA', 'KeyS', 'KeyD', 'KeyF'];
const KEY_COLS = [0xffd23e, 0xff6b81, 0x4ecdc4, 0xa78bfa];
const CROWD_N = 65; // 4 pianos x 16 slots + 1 busker
const SLOT_R1 = 8, SLOT_R2 = 8;
const SET_SECS = 180, NOTE_WINDOW = 1.35, NOTES_TOTAL = 24;
const TIP_COST = 5, TIP_HEAL = 10, TIP_CD = 30;
const MAX_DIST = 600;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function put(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x = 0, y = 0, z = 0, yaw = 0) {
  if (yaw) g.rotateY(yaw);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  put(parts, new THREE.CylinderGeometry(0.20, 0.26, 0.95, 8), 0x3a4a6b, 0, 0.95, 0);
  put(parts, new THREE.BoxGeometry(0.34, 0.55, 0.24), 0x2b3448, 0, 0.28, 0);
  put(parts, new THREE.SphereGeometry(0.19, 10, 8), 0xe8b88a, 0, 1.65, 0);
  put(parts, new THREE.BoxGeometry(0.42, 0.08, 0.42), 0x222222, 0, 1.78, 0);
  return mergeGeometries(parts, false)!;
}

export class StreetPiano implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private kit!: THREE.Mesh;
  private crowd!: THREE.InstancedMesh;
  private keyLights!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private gy = new Float32Array(PIANOS.length);
  private bowlX = new Float32Array(PIANOS.length);
  private bowlZ = new Float32Array(PIANOS.length);
  private frontX = new Float32Array(PIANOS.length);
  private frontZ = new Float32Array(PIANOS.length);
  private cx = new Float32Array(CROWD_N);
  private cz = new Float32Array(CROWD_N);
  private cyaw = new Float32Array(CROWD_N);
  private cphase = new Float32Array(CROWD_N);
  private cslot = new Float32Array(CROWD_N * 2); // target x,z
  private cactive = new Uint8Array(CROWD_N);
  private desired = new Uint8Array(PIANOS.length);
  private playing = false;
  private playPiano = -1;
  private seq = new Uint8Array(NOTES_TOTAL);
  private noteIdx = 0;
  private noteLeft = NOTE_WINDOW;
  private setLeft = SET_SECS;
  private correct = 0;
  private missed = 0;
  private tipCd = 0;
  private celebratePiano = -1;
  private celebrateLeft = 0;
  private buskerTarget = 1;
  private buskerPause = 0;
  private wasVisible = false;
  private lastHud = '';
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).streetPiano = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;top:84px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;text-shadow:0 0 12px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;background:rgba(10,12,20,.55);border:1px solid rgba(255,210,62,.6);border-radius:10px;padding:8px 16px;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);

    const rng = mulberry32(297297);
    for (let i = 0; i < PIANOS.length; i++) {
      try { const y = game.city.heightAt(PIANOS[i].x, PIANOS[i].z); if (Number.isFinite(y)) this.gy[i] = y; } catch { /* sidewalk fallback */ }
      const fx = Math.sin(PIANOS[i].yaw), fz = Math.cos(PIANOS[i].yaw);
      this.frontX[i] = PIANOS[i].x + fx * 1.5; this.frontZ[i] = PIANOS[i].z + fz * 1.5;
      const px = Math.cos(PIANOS[i].yaw), pz = -Math.sin(PIANOS[i].yaw);
      this.bowlX[i] = PIANOS[i].x + px * 1.35 + fx * 0.5; this.bowlZ[i] = PIANOS[i].z + pz * 1.35 + fz * 0.5;
      for (let s = 0; s < SLOT_R1 + SLOT_R2; s++) {
        const ring = s < SLOT_R1 ? 1 : 2;
        const a = (s % SLOT_R1) / SLOT_R1 * Math.PI * 2 + ring * 0.35;
        const r = ring === 1 ? 2.7 + rng() * 0.4 : 4.1 + rng() * 0.4;
        const idx = i * (SLOT_R1 + SLOT_R2) + s;
        this.cslot[idx * 2] = PIANOS[i].x + Math.cos(a) * r;
        this.cslot[idx * 2 + 1] = PIANOS[i].z + Math.sin(a) * r;
        this.cx[idx] = this.cslot[idx * 2]; this.cz[idx] = this.cslot[idx * 2 + 1];
        this.cphase[idx] = rng() * Math.PI * 2;
        this.cactive[idx] = 0;
      }
    }
    this.cx[64] = PIANOS[0].x + 3; this.cz[64] = PIANOS[0].z; this.cphase[64] = 1;
    this.buildKit();
    this.crowd = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), CROWD_N);
    this.crowd.name = 'street-piano-crowd'; this.crowd.frustumCulled = false; this.crowd.visible = false;
    this.crowd.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < CROWD_N; i++) {
      const v = 0.82 + rng() * 0.28;
      this.tmp.setRGB(v, v, v * (i === 64 ? 0.9 : 1));
      this.crowd.setColorAt(i, this.tmp);
    }
    if (this.crowd.instanceColor) this.crowd.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.crowd);
    this.folk = dressPeople(this.crowd, 'casual', { trial: true, owner: this.crowd, act: (i) => (i % 4 ? 'stand' : 'clap') });
    this.keyLights = new THREE.InstancedMesh(new THREE.BoxGeometry(0.34, 0.07, 0.3), mats.basic({ color: 0xffffff }), PIANOS.length * 4);
    this.keyLights.name = 'street-piano-keys'; this.keyLights.frustumCulled = false; this.keyLights.visible = false;
    game.gfx.scene.add(this.keyLights);
    this.placeKeyLights();
  }

  private placeKeyLights() {
    for (let i = 0; i < PIANOS.length; i++) {
      const fx = Math.sin(PIANOS[i].yaw), fz = Math.cos(PIANOS[i].yaw);
      const px = Math.cos(PIANOS[i].yaw), pz = -Math.sin(PIANOS[i].yaw);
      for (let k = 0; k < 4; k++) {
        const off = (k - 1.5) * 0.36;
        this.pos.set(PIANOS[i].x + px * off + fx * 0.25, this.gy[i] + 1.22, PIANOS[i].z + pz * off + fz * 0.25);
        this.euler.set(0, PIANOS[i].yaw, 0); this.quat.setFromEuler(this.euler);
        this.scl.setScalar(1);
        this.mat.compose(this.pos, this.quat, this.scl);
        this.keyLights.setMatrixAt(i * 4 + k, this.mat);
        this.keyLights.setColorAt(i * 4 + k, this.tmp.setHex(KEY_COLS[k]));
      }
    }
    this.keyLights.instanceMatrix.needsUpdate = true;
    if (this.keyLights.instanceColor) this.keyLights.instanceColor.needsUpdate = true;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < PIANOS.length; i++) {
      const P = PIANOS[i], y = this.gy[i];
      const add = (g: THREE.BufferGeometry, hex: number, x: number, yy: number, z: number, yaw = 0) => {
        g.rotateY(P.yaw + yaw); g.translate(P.x + x, y + yy, P.z + z);
        parts.push(tint(flat(g), hex));
      };
      // upright piano: cabinet, top, raised back, keys, black keys, coin slot, legs
      add(new THREE.BoxGeometry(1.5, 1.05, 0.65), 0x6b3a1e, 0, 0.53, 0);
      add(new THREE.BoxGeometry(1.56, 0.07, 0.72), 0x8a4d26, 0, 1.09, 0);
      add(new THREE.BoxGeometry(1.5, 0.55, 0.09), 0x5e3218, 0, 1.35, -0.28);
      add(new THREE.BoxGeometry(1.38, 0.05, 0.2), 0xf5f1e6, 0, 1.07, 0.24);
      for (let k = 0; k < 7; k++) add(new THREE.BoxGeometry(0.09, 0.05, 0.13), 0x1c1c22, -0.54 + k * 0.18, 1.09, 0.22);
      add(new THREE.BoxGeometry(0.16, 0.1, 0.05), 0xffd23e, 0.62, 0.85, 0.34);
      for (const [lx, lz] of [[-0.65, -0.25], [0.65, -0.25], [-0.65, 0.25], [0.65, 0.25]] as [number, number][])
        add(new THREE.BoxGeometry(0.09, 0.12, 0.09), 0x4a2a12, lx, 0.06, lz);
      // bench
      add(new THREE.BoxGeometry(1.2, 0.09, 0.38), 0x7a4423, 0, 0.52, 0.95);
      add(new THREE.BoxGeometry(0.1, 0.5, 0.1), 0x4a2a12, -0.5, 0.25, 0.95);
      add(new THREE.BoxGeometry(0.1, 0.5, 0.1), 0x4a2a12, 0.5, 0.25, 0.95);
      // tip bowl (local +x side) with coins
      const bdx = Math.cos(P.yaw) * 1.35 + Math.sin(P.yaw) * 0.5, bdz = -Math.sin(P.yaw) * 1.35 + Math.cos(P.yaw) * 0.5;
      put(parts, new THREE.CylinderGeometry(0.3, 0.22, 0.14, 12), 0x9aa3ad, P.x + bdx, y + 0.07, P.z + bdz);
      for (let c = 0; c < 3; c++) put(parts, new THREE.CylinderGeometry(0.05, 0.05, 0.02, 8), 0xffd23e, P.x + bdx + (c - 1) * 0.1, y + 0.15, P.z + bdz);
      // chalk scoreboard on a stand
      const sdx = -Math.cos(P.yaw) * 1.6, sdz = Math.sin(P.yaw) * 1.6;
      put(parts, new THREE.BoxGeometry(0.09, 1.1, 0.09), 0x4a2a12, P.x + sdx, y + 0.55, P.z + sdz);
      put(parts, new THREE.BoxGeometry(1.15, 0.72, 0.05), 0x2e5240, P.x + sdx, y + 1.25, P.z + sdz, P.yaw);
      for (let r = 0; r < 3; r++) put(parts, new THREE.BoxGeometry(0.85, 0.05, 0.02), 0xf5f1e6, P.x + sdx, y + 1.1 + r * 0.18, P.z + sdz + Math.cos(P.yaw) * 0.04);
      // crowd rings + lamp post
      const ring = new THREE.RingGeometry(2.6, 2.78, 40); ring.rotateX(-Math.PI / 2);
      ring.translate(P.x, y + 0.03, P.z); parts.push(tint(flat(ring), 0xffd23e));
      const ring2 = new THREE.RingGeometry(4.0, 4.12, 40); ring2.rotateX(-Math.PI / 2);
      ring2.translate(P.x, y + 0.03, P.z); parts.push(tint(flat(ring2), 0x8a6d1f));
      const lx = P.x - Math.cos(P.yaw) * 2.4, lz = P.z + Math.sin(P.yaw) * 2.4;
      put(parts, new THREE.CylinderGeometry(0.06, 0.08, 3.4, 7), 0x22242a, lx, y + 1.7, lz);
      put(parts, new THREE.SphereGeometry(0.16, 10, 8), 0xffd9a0, lx, y + 3.5, lz);
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.05 }));
    this.kit.name = 'street-piano-kit'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.game.gfx.scene.add(this.kit);
  }

  private nearestPiano(): number {
    const p = this.game.player.position;
    let best = -1, bd = 1e9;
    for (let i = 0; i < PIANOS.length; i++) {
      const d = Math.hypot(p.x - PIANOS[i].x, p.z - PIANOS[i].z);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  private startSet(i: number) {
    this.playing = true; this.playPiano = i;
    this.noteIdx = 0; this.correct = 0; this.missed = 0; this.setLeft = SET_SECS; this.noteLeft = NOTE_WINDOW;
    for (let n = 0; n < NOTES_TOTAL; n++) this.seq[n] = Math.floor(Math.random() * 4);
    this.game.bus.emit('toast', { big: 'STREET PIANO SET', small: 'Press A / S / D / F when the note is in the green - 8 hits earns tips' });
    this.game.bus.emit('mission', { kind: 'activity', id: 'streetpiano', text: 'street piano set started' });
    this.refreshKeyLights();
  }

  private refreshKeyLights() {
    for (let i = 0; i < PIANOS.length; i++) for (let k = 0; k < 4; k++) {
      const hot = this.playing && i === this.playPiano && k === this.seq[this.noteIdx];
      this.keyLights.setColorAt(i * 4 + k, this.tmp.setHex(KEY_COLS[k]).multiplyScalar(hot ? 1 : 0.25));
    }
    if (this.keyLights.instanceColor) this.keyLights.instanceColor.needsUpdate = true;
  }

  private endSet() {
    const pay = this.correct >= 12 ? 90 : this.correct >= 8 ? 40 + (this.correct - 8) * 6 : 0;
    if (pay > 0) {
      this.game.bus.emit('cash', { amount: pay, reason: 'street piano tips' });
      this.game.bus.emit('toast', { big: 'CROWD LOVED IT!', small: `+${pay} dollars in tips - ${this.correct} correct notes` });
    } else this.game.bus.emit('toast', { big: 'CROWD DRIFTS OFF', small: `${this.correct} correct notes - you needed 8` });
    this.celebratePiano = this.playPiano; this.celebrateLeft = 15;
    this.playing = false; this.playPiano = -1;
    this.game.bus.emit('mission', { kind: 'activity', id: 'streetpiano', text: `street piano set ended: ${this.correct} correct` });
    this.refreshKeyLights();
  }

  debug() {
    return {
      active: this.playing, visible: this.wasVisible, pianos: PIANOS.length,
      playing: this.playing, piano: this.playPiano, correct: this.correct, missed: this.missed,
      notes: this.noteIdx, crowd: this.crowd.visible ? CROWD_N : 0, busker: this.game.gfx.timeOfDay >= 17 && this.game.gfx.timeOfDay < 22,
    };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay;
    this.tipCd = Math.max(0, this.tipCd - dt);
    const near = this.nearestPiano();
    const dist = near >= 0 ? Math.hypot(p.x - PIANOS[near].x, p.z - PIANOS[near].z) : 1e9;
    const visible = dist <= MAX_DIST;
    this.wasVisible = visible;
    this.kit.visible = this.crowd.visible = visible;
    if (!visible) {
      if (this.playing) this.endSet();
      this.keyLights.visible = false;
      this.hint.style.opacity = '0'; this.hud.style.opacity = '0';
      return;
    }
    if (this.playing && g.player.vehicle) this.endSet();
    if (this.celebrateLeft > 0) { this.celebrateLeft -= dt; if (this.celebrateLeft <= 0) this.celebratePiano = -1; }

    // desired crowd per piano
    const crowdWindow = tod >= 10 && tod < 22;
    for (let i = 0; i < PIANOS.length; i++) {
      let d = 0;
      if (this.playing && i === this.playPiano) d = this.correct >= 12 ? 16 : this.correct >= 8 ? 12 : 8;
      else if (i === this.celebratePiano) d = 16;
      else if (crowdWindow) d = 8;
      this.desired[i] = d;
    }
    const showBusker = tod >= 17 && tod < 22;

    // crowd walk-in / clap
    for (let i = 0; i < CROWD_N - 1; i++) {
      const pi = Math.floor(i / (SLOT_R1 + SLOT_R2));
      const want = i < pi * (SLOT_R1 + SLOT_R2) + this.desired[pi];
      const tx = this.cslot[i * 2], tz = this.cslot[i * 2 + 1];
      const dx = tx - this.cx[i], dz = tz - this.cz[i], d = Math.hypot(dx, dz);
      if (want && d > 0.05) { const step = Math.min(d, 2.2 * dt); this.cx[i] += (dx / d) * step; this.cz[i] += (dz / d) * step; }
      if (want !== (this.cactive[i] === 1)) this.cactive[i] = want ? 1 : 0;
      const active = this.cactive[i] === 1;
      const speed = this.playing ? 9 : 2.2;
      const bob = active ? Math.abs(Math.sin(g.time * speed + this.cphase[i])) * 0.09 : 0;
      this.euler.set(0, Math.atan2(PIANOS[pi].x - this.cx[i], PIANOS[pi].z - this.cz[i]), 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.cx[i], this.gy[pi] + 0.18 + bob, this.cz[i]);
      this.scl.setScalar(active ? 1 : 0.001);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.crowd.setMatrixAt(i, this.mat);
    }
    // busker roves between pianos 17:00-22:00, pauses to play at each
    if (showBusker) {
      const target = PIANOS[this.buskerTarget];
      const dx = target.x + 2.2 - this.cx[64], dz = target.z - this.cz[64], d = Math.hypot(dx, dz);
      if (this.buskerPause > 0) {
        this.buskerPause -= dt;
        if (this.buskerPause <= 0) this.buskerTarget = (this.buskerTarget + 1) % PIANOS.length;
      } else if (d > 0.3) {
        const step = Math.min(d, 1.7 * dt);
        this.cx[64] += (dx / d) * step; this.cz[64] += (dz / d) * step;
        this.cyaw[64] = Math.atan2(dx, dz);
      } else {
        this.cyaw[64] = Math.atan2(target.x - this.cx[64], target.z - this.cz[64]);
        if (this.buskerPause <= 0) this.buskerPause = 6;
      }
      const bob = this.buskerPause > 0 ? Math.abs(Math.sin(g.time * 7 + this.cphase[64])) * 0.12 : 0;
      this.euler.set(0, this.cyaw[64], 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(this.cx[64], this.gy[this.buskerTarget] + 0.18 + bob, this.cz[64]);
      this.scl.setScalar(1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.crowd.setMatrixAt(64, this.mat);
    } else {
      this.scl.setScalar(0.001); this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0);
      this.crowd.setMatrixAt(64, this.mat);
    }
    this.crowd.instanceMatrix.needsUpdate = true;

    // playing set
    if (this.playing) {
      this.setLeft -= dt; this.noteLeft -= dt;
      if (this.noteLeft <= 0 || this.setLeft <= 0 || this.noteIdx >= NOTES_TOTAL) {
        if (this.noteIdx < NOTES_TOTAL && this.setLeft > 0) this.missed++;
        this.noteIdx++; this.noteLeft = NOTE_WINDOW;
        if (this.noteIdx >= NOTES_TOTAL || this.setLeft <= 0) this.endSet();
        else this.refreshKeyLights();
      }
      for (let k = 0; k < 4; k++) {
        if (g.input.pressed(KEY_CODES[k])) {
          if (this.playing) {
            if (k === this.seq[this.noteIdx]) this.correct++; else this.missed++;
            this.noteIdx++; this.noteLeft = NOTE_WINDOW;
            if (this.noteIdx >= NOTES_TOTAL) this.endSet(); else this.refreshKeyLights();
          }
          break;
        }
      }
      if (this.playing) {
        const keyNames = ['A', 'S', 'D', 'F'];
        const line = `STREET PIANO  ${keyNames[this.seq[this.noteIdx]]}  <- in the green  (${this.correct} hits, ${this.missed} misses)\n${Math.ceil(this.setLeft)}s left - 8 hits pays, 12 draws a 2nd ring`;
        if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
        this.hud.style.opacity = '1';
      } else { this.hud.style.opacity = '0'; this.lastHud = ''; }
      this.hint.style.opacity = '0';
      this.keyLights.visible = true;
      return;
    }
    this.keyLights.visible = false;
    this.hud.style.opacity = '0';

    // interaction hints + E
    let action = '';
    let bowlNear = -1, bd = 1.7;
    let pianoNear = -1, pd = 2.5;
    if (!g.player.vehicle) {
      for (let i = 0; i < PIANOS.length; i++) {
        const db = Math.hypot(p.x - this.bowlX[i], p.z - this.bowlZ[i]);
        if (db < bd) { bd = db; bowlNear = i; }
        const df = Math.hypot(p.x - this.frontX[i], p.z - this.frontZ[i]);
        if (df < pd) { pd = df; pianoNear = i; }
      }
    }
    if (bowlNear >= 0) action = this.tipCd > 0 ? `Tip bowl - ${Math.ceil(this.tipCd)}s` : `E - Drop a tip - ${TIP_COST} dollars, +${TIP_HEAL} HP`;
    else if (pianoNear >= 0) action = 'E - Play the street piano';
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (g.input.pressed('KeyE') && !g.player.vehicle) {
      if (bowlNear >= 0 && this.tipCd <= 0) {
        if (g.player.cash < TIP_COST) g.bus.emit('toast', { big: 'EMPTY POCKETS', small: `A tip tune costs ${TIP_COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -TIP_COST, reason: 'street piano tip tune' });
          g.player.health = Math.min((g.player as any).maxHealth ?? 100, g.player.health + TIP_HEAL);
          this.tipCd = TIP_CD;
          g.bus.emit('toast', { big: 'A TUNE FOR YOUR TIP', small: `+${TIP_HEAL} HP - the crowd claps` });
        }
      } else if (pianoNear >= 0) this.startSet(pianoNear);
    }
  }
}
