/**
 * S310 - The Soundwalk. Night buskers on the southern beachfront (z = 451,
 * x = -41..287): eight pitches - guitar, sax, violin, drums, beatbox,
 * harmonica, theremin and a street piano - each with a hat, a lamp and a
 * listening crowd. A 2 m sound-ripple ring breathes out of every active
 * pitch. DO: E at a pitch for a 60 s listening session (alternate A/D on
 * the beat, 8 good steps pays 25 dollars); E at a hat tips 5 dollars for a
 * 10 minute hint blip to the next gig; E at the piano runs a 5-minute
 * busking shift (hit E in the green 8 times for 150-300 dollars).
 * 18:00-02:00 only. Kit = 1 merged mesh, crowd = 1 InstancedMesh,
 * ripples = 1 InstancedMesh. Skipped beyond 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const NAMES = ['GUITAR', 'SAX', 'VIOLIN', 'DRUMS', 'BEATBOX', 'HARMONICA', 'THEREMIN', 'PIANO'];
const COLS = [0xff6b4a, 0xffd23e, 0x4ecdc4, 0xff4d8d, 0x8b7bff, 0x3ddc84, 0x54b7ff, 0xff9f1a];
const Z = 451;
const PIANO = 7;
const MAX_DIST = 600;
const CROWD_N = 30;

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
  put(parts, new THREE.CylinderGeometry(0.20, 0.26, 0.95, 8), 0xffffff, 0, 0.95, 0);
  put(parts, new THREE.BoxGeometry(0.34, 0.55, 0.24), 0xffffff, 0, 0.28, 0);
  put(parts, new THREE.SphereGeometry(0.19, 10, 8), 0xe8b88a, 0, 1.65, 0);
  put(parts, new THREE.BoxGeometry(0.42, 0.08, 0.42), 0x222222, 0, 1.78, 0);
  const merged = mergeGeometries(parts, false)!;
  for (const p of parts) p.dispose();
  return merged;
}

export class Soundwalk implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private kit!: THREE.Mesh;
  private crowd!: THREE.InstancedMesh;
  private rings!: InstBatch;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private px = new Float32Array(8);
  private gy = new Float32Array(8);
  private hatX = new Float32Array(8);
  private hatZ = new Float32Array(8);
  private cx = new Float32Array(CROWD_N);
  private cz = new Float32Array(CROWD_N);
  private cslot = new Float32Array(CROWD_N * 2);
  private cphase = new Float32Array(CROWD_N);
  private cpitch = new Uint8Array(CROWD_N);
  private mode: 'none' | 'listen' | 'shift' = 'none';
  private pitch = -1;
  private modeT = 0;
  private beatT = 0;
  private expectRight = true;
  private good = 0;
  private marker = 0;
  private markerDir = 1;
  private hits = 0;
  private misses = 0;
  private hintTarget = -1;
  private hintLeft = 0;
  private wasVisible = false;
  private active = false;
  private disposed = false;
  private lastHud = '';
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).soundwalk = this;
    const mk = (top: number, fs: number, col: string) => {
      const d = document.createElement('div');
      d.style.cssText = `position:fixed;left:50%;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:${fs}px;font-weight:700;letter-spacing:2px;color:${col};text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap`;
      if (top > 0) d.style.top = top + 'px'; else d.style.bottom = '96px';
      (document.getElementById('ui') ?? document.body).appendChild(d);
      return d;
    };
    this.hint = mk(0, 19, '#ffe9c8');
    this.hud = mk(84, 20, '#ffffff');
    this.hud.style.cssText += ';background:rgba(10,12,20,.55);border:1px solid rgba(255,210,62,.6);border-radius:10px;padding:8px 16px';

    const rng = mulberry32(310310);
    const PX = [-41, 16, 53, 100, 146, 193, 230, 287]; // off the x = 0 / 246 streets
    for (let i = 0; i < 8; i++) {
      this.px[i] = PX[i];
      try { const y = game.city.heightAt(this.px[i], Z); if (Number.isFinite(y)) this.gy[i] = y; } catch { /* beach fallback */ }
      // hat sits 1.6 m to the pitch's right (facing -z, right is -x? use +x for a visible side spot)
      this.hatX[i] = this.px[i] + 1.7; this.hatZ[i] = Z + 0.6;
      const perPitch = Math.floor(CROWD_N / 8), extra = i < CROWD_N % 8 ? 1 : 0;
      const start = i * perPitch + Math.min(i, CROWD_N % 8);
      for (let s = 0; s < perPitch + extra; s++) {
        const idx = start + s;
        const a = (s / (perPitch + extra)) * Math.PI * 2 + i * 0.7;
        const r = s % 2 ? 3.4 + rng() * 0.5 : 2.5 + rng() * 0.4;
        this.cslot[idx * 2] = this.px[i] + Math.cos(a) * r;
        this.cslot[idx * 2 + 1] = Z + Math.sin(a) * r;
        this.cx[idx] = this.cslot[idx * 2]; this.cz[idx] = this.cslot[idx * 2 + 1];
        this.cphase[idx] = rng() * Math.PI * 2;
        this.cpitch[idx] = i;
      }
    }
    this.buildKit();
    this.crowd = new THREE.InstancedMesh(personGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), CROWD_N);
    this.crowd.name = 'soundwalk-crowd'; this.crowd.frustumCulled = false; this.crowd.visible = false;
    this.crowd.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < CROWD_N; i++) this.crowd.setColorAt(i, this.tmp.setHSL((i * 0.618 + 0.1) % 1, 0.7, 0.55));
    if (this.crowd.instanceColor) this.crowd.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.crowd);
    this.folk = dressPeople(this.crowd, 'casual', { trial: true, owner: this.crowd });
    this.rings = inst.batch('ringThin', 8, { base: new THREE.Matrix4().makeScale(1, 1, 1), color: 0xffd98a });
    this.rings.name = 'soundwalk-rings'; this.rings.visible = false;
    this.rings.renderOrder = 4;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 8; i++) {
      const x = this.px[i], y = this.gy[i];
      const add = (g: THREE.BufferGeometry, hex: number, lx: number, ly: number, lz: number, yaw = 0) => {
        g.rotateY(Math.PI + yaw); g.translate(x + lx, y + ly, Z + lz);
        parts.push(tint(flat(g), hex));
      };
      // platform + ring + performer (facing -z)
      add(new THREE.CylinderGeometry(1.35, 1.45, 0.22, 16), COLS[i], 0, 0.11, 0);
      const ring = new THREE.RingGeometry(2.15, 2.28, 36); ring.rotateX(-Math.PI / 2);
      ring.translate(x, y + 0.03, Z); parts.push(tint(flat(ring), COLS[i]));
      add(new THREE.CylinderGeometry(0.2, 0.26, 0.95, 8), 0x2b3448, 0, 0.95, 0);
      add(new THREE.BoxGeometry(0.34, 0.55, 0.24), COLS[i], 0, 0.28, 0);
      add(new THREE.SphereGeometry(0.19, 10, 8), 0xe8b88a, 0, 1.65, 0);
      add(new THREE.BoxGeometry(0.42, 0.08, 0.42), 0x1c1c22, 0, 1.78, 0);
      // instruments: distinct silhouette per pitch
      if (i === 0) { // guitar
        add(new THREE.BoxGeometry(0.45, 0.12, 0.7), 0xb45a26, 0.45, 1.0, 0.35, 0.5);
        add(new THREE.CylinderGeometry(0.04, 0.04, 0.7, 6), 0x6b3a1e, 0.65, 1.25, 0.15, 0.5);
      } else if (i === 1) { // sax
        add(new THREE.CylinderGeometry(0.09, 0.12, 1.1, 8), 0xd9a441, 0.35, 1.05, 0.3);
        add(new THREE.BoxGeometry(0.08, 0.5, 0.08), 0xb8862e, 0.35, 1.7, 0.3);
      } else if (i === 2) { // violin
        add(new THREE.BoxGeometry(0.42, 0.08, 0.62), 0x8a4d26, 0.4, 1.25, 0.25, -0.3);
        add(new THREE.CylinderGeometry(0.03, 0.03, 0.6, 6), 0x5e3218, 0.55, 1.45, 0.1, -0.3);
      } else if (i === 3) { // drum kit
        add(new THREE.CylinderGeometry(0.42, 0.42, 0.5, 14), 0xc23b3b, -0.4, 0.5, 0.5);
        add(new THREE.CylinderGeometry(0.32, 0.32, 0.45, 12), 0x2ec4ff, 0.45, 0.45, 0.45);
        add(new THREE.CylinderGeometry(0.3, 0.3, 0.3, 12), 0xffd23e, 0, 0.9, 0.55);
      } else if (i === 4) { // beatbox
        add(new THREE.BoxGeometry(0.7, 0.5, 0.4), 0x23262e, 0.3, 0.5, 0.4);
        for (let k = 0; k < 3; k++) add(new THREE.CylinderGeometry(0.08, 0.08, 0.05, 10), 0x54b7ff, 0.05 + k * 0.25, 0.78, 0.62);
      } else if (i === 5) { // harmonica stand
        add(new THREE.CylinderGeometry(0.05, 0.05, 1.0, 6), 0x8a939c, 0.3, 0.5, 0.35);
        add(new THREE.BoxGeometry(0.5, 0.09, 0.12), 0xd9a441, 0.3, 1.05, 0.35);
      } else if (i === 6) { // theremin
        add(new THREE.CylinderGeometry(0.05, 0.05, 1.0, 6), 0x54b7ff, 0.3, 0.5, 0.35);
        add(new THREE.CylinderGeometry(0.05, 0.05, 1.3, 6), 0x54b7ff, -0.1, 0.65, 0.35, Math.PI / 2);
        add(new THREE.BoxGeometry(0.8, 0.4, 0.3), 0x2b3448, 0.1, 0.25, 0.35);
      } else { // street piano (reuse the S297 upright silhouette)
        add(new THREE.BoxGeometry(1.5, 1.05, 0.65), 0x6b3a1e, 0, 0.53, 0);
        add(new THREE.BoxGeometry(1.56, 0.07, 0.72), 0x8a4d26, 0, 1.09, 0);
        add(new THREE.BoxGeometry(1.38, 0.05, 0.2), 0xf5f1e6, 0, 1.07, 0.24);
        add(new THREE.BoxGeometry(1.2, 0.09, 0.38), 0x7a4423, 0, 0.52, 0.95);
        add(new THREE.BoxGeometry(0.16, 0.1, 0.05), 0xffd23e, 0.62, 0.85, 0.34);
      }
      // hat on the side + coins
      put(parts, new THREE.CylinderGeometry(0.32, 0.24, 0.13, 12), 0x9aa3ad, this.hatX[i], y + 0.07, this.hatZ[i]);
      for (let c = 0; c < 3; c++) put(parts, new THREE.CylinderGeometry(0.05, 0.05, 0.02, 8), 0xffd23e, this.hatX[i] + (c - 1) * 0.11, y + 0.15, this.hatZ[i]);
      // lamp (PropKit, added below the merged kit)
    }
    const kitGeo = mergeGeometries(parts, false)!;
    for (const p of parts) p.dispose();
    this.kit = new THREE.Mesh(kitGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0.08 }));
    this.kit.name = 'soundwalk-kit'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.game.gfx.scene.add(this.kit);
    for (let i = 0; i < 8; i++) props.add(this.kit, 'lamp', { x: this.px[i] - 2.2, y: this.gy[i], z: Z - 1.2 });
  }

  debug() {
    return { active: this.mode !== 'none' || this.active, visible: this.wasVisible, pitches: 8, listeners: this.crowd.visible ? CROWD_N : 0, mode: this.mode, pitch: this.pitch, good: this.good, hits: this.hits, misses: this.misses, hint: this.hintTarget };
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.folk?.dispose();
    this.hint.remove(); this.hud.remove();
    delete (this.game as any).soundwalk;
    if (this.kit) { this.game.gfx.scene.remove(this.kit); this.kit.geometry.dispose(); (this.kit.material as THREE.Material).dispose(); }
    if (this.crowd) { this.game.gfx.scene.remove(this.crowd); this.crowd.geometry.dispose(); (this.crowd.material as THREE.Material).dispose(); this.crowd.dispose(); }
    this.rings?.dispose();
  }

  private endMode(pay: number, big: string, small: string) {
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'soundwalk' });
    this.game.bus.emit('toast', { big, small });
    this.mode = 'none'; this.pitch = -1; this.hud.style.opacity = '0'; this.lastHud = '';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay;
    this.active = tod >= 18 || tod < 2;
    this.hintLeft = Math.max(0, this.hintLeft - dt);
    if (this.hintLeft <= 0) this.hintTarget = -1;
    const dist = Math.hypot(p.x - THREE.MathUtils.clamp(p.x, -41, 287), p.z - Z);
    const visible = this.active && dist <= MAX_DIST;
    this.wasVisible = visible;
    this.kit.visible = this.crowd.visible = this.rings.visible = visible;
    if (!visible) {
      if (this.mode !== 'none') { this.mode = 'none'; this.pitch = -1; }
      this.hint.style.opacity = '0'; this.hud.style.opacity = '0';
      return;
    }
    if (g.player.vehicle && this.mode !== 'none') this.endMode(0, 'SOUNDWALK', 'You jumped in a vehicle');
    // ripple rings: 2 m rings breathing out of each pitch
    for (let i = 0; i < 8; i++) {
      const ph = (g.time * 0.55 + i * 0.17) % 1;
      const s = 1.1 + ph * 3.4;
      this.pos.set(this.px[i], this.gy[i] + 0.06, Z);
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.scl.setScalar(s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.rings.setMatrixAt(i, this.mat);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    // crowd: drift to slots, bob to the beat (faster while you perform)
    const beat = this.mode !== 'none' ? 9 : 3.2;
    for (let i = 0; i < CROWD_N; i++) {
      const tx = this.cslot[i * 2], tz = this.cslot[i * 2 + 1];
      const dx = tx - this.cx[i], dz = tz - this.cz[i], d = Math.hypot(dx, dz);
      if (d > 0.05) { const step = Math.min(d, 2.4 * dt); this.cx[i] += (dx / d) * step; this.cz[i] += (dz / d) * step; }
      const bob = Math.abs(Math.sin(g.time * beat + this.cphase[i])) * (this.mode !== 'none' ? 0.14 : 0.06);
      this.euler.set(0, Math.atan2(this.px[this.cpitch[i]] - this.cx[i], Z - this.cz[i]), 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.cx[i], this.gy[this.cpitch[i]] + 0.05 + bob, this.cz[i]);
      this.scl.setScalar(1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.crowd.setMatrixAt(i, this.mat);
    }
    this.crowd.instanceMatrix.needsUpdate = true;
    if (this.hintTarget >= 0) g.frameBlips.push({ x: this.px[this.hintTarget], z: Z, color: '#ffd23e', size: 2.2 });

    if (this.mode !== 'none') { this.runMode(dt); return; }
    this.hud.style.opacity = '0';

    // idle hints / E: hats first (closer, distinct spot), then pitches
    let action = '';
    let hat = -1, hd = 1.7;
    let near = -1, nd = 3.4;
    if (!g.player.vehicle) {
      for (let i = 0; i < 8; i++) {
        const dh = Math.hypot(p.x - this.hatX[i], p.z - this.hatZ[i]);
        if (dh < hd) { hd = dh; hat = i; }
        const dp = Math.hypot(p.x - this.px[i], p.z - Z);
        if (dp < nd) { nd = dp; near = i; }
      }
    }
    if (hat >= 0) action = `E - Tip ${NAMES[hat]} 5 dollars for a hint blip`;
    else if (near >= 0) action = near === PIANO ? 'E - Busk the street piano (5 min shift)' : `E - Listen to ${NAMES[near]} (60 s beat session)`;
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (g.input.pressed('KeyE') && !g.player.vehicle) {
      if (hat >= 0) {
        if (g.player.cash < 5) g.bus.emit('toast', { big: 'EMPTY POCKETS', small: 'A tip costs 5 dollars' });
        else {
          g.bus.emit('cash', { amount: -5, reason: 'soundwalk tip' });
          this.hintTarget = (hat + 1 + Math.floor(Math.random() * 7)) % 8;
          this.hintLeft = 600;
          g.bus.emit('toast', { big: 'TIPPED!', small: `${NAMES[hat]} points you to ${NAMES[this.hintTarget]} - follow the gold blip` });
          g.bus.emit('bark', { text: 'Thanks, neighbour!', position: new THREE.Vector3(this.px[hat], 1.6, Z), kind: 'busker' });
        }
        return;
      }
      if (near === PIANO) {
        this.mode = 'shift'; this.pitch = near; this.modeT = 300; this.hits = 0; this.misses = 0; this.marker = 0; this.markerDir = 1;
        g.bus.emit('toast', { big: 'STREET PIANO SHIFT', small: 'Press E in the green (0.42-0.58) - 8 hits pays 150-300 dollars' });
      } else if (near >= 0) {
        this.mode = 'listen'; this.pitch = near; this.modeT = 60; this.beatT = 0; this.good = 0; this.expectRight = true;
        g.bus.emit('toast', { big: `${NAMES[near]} - LISTENING`, small: 'Alternate A / D with the beat - 8 good steps pays 25 dollars' });
      }
    }
  }

  private runMode(dt: number) {
    const g = this.game, p = g.player.position;
    const far = Math.hypot(p.x - this.px[this.pitch], p.z - Z) > 7 || g.player.vehicle;
    if (this.mode === 'listen') {
      this.modeT -= dt; this.beatT += dt;
      if (far) { this.endMode(0, 'LISTENING', 'You wandered off'); return; }
      if (g.input.pressed('KeyD') && this.expectRight) { this.good++; this.expectRight = false; g.shake += 0.02; }
      else if (g.input.pressed('KeyA') && !this.expectRight) { this.good++; this.expectRight = true; g.shake += 0.02; }
      else if (g.input.pressed('KeyA') || g.input.pressed('KeyD')) this.good = Math.max(0, this.good - 1);
      const line = `LISTENING: ${NAMES[this.pitch]}  next ${this.expectRight ? 'D' : 'A'}  ${this.good}/8 good steps\n${Math.ceil(this.modeT)}s left - beat ${Math.floor(this.beatT * 2) % 2 ? 'ON' : 'off'}`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
      this.hud.style.opacity = '1';
      if (this.good >= 8) this.endMode(25, 'GREAT EARS!', '25 dollars - the crowd sways with you');
      else if (this.modeT <= 0) this.endMode(0, 'LISTENING', `${this.good} good steps - you needed 8`);
      return;
    }
    // piano shift: marker ping-pongs, E in the green scores
    this.modeT -= dt;
    this.marker += this.markerDir * dt * 0.62;
    if (this.marker > 1) { this.marker = 1; this.markerDir = -1; }
    if (this.marker < 0) { this.marker = 0; this.markerDir = 1; }
    if (far) { this.endMode(0, 'PIANO SHIFT', 'You walked away from the piano'); return; }
    if (g.input.pressed('KeyE')) {
      if (this.marker >= 0.42 && this.marker <= 0.58) {
        this.hits++;
        if (this.hits >= 8) { const pay = Math.round(150 + 150 * (1 - this.misses / 3)); this.endMode(Math.min(300, pay), 'PIANO STAR!', `${pay} dollars - the beachfront applauds`); return; }
      } else {
        this.misses++;
        if (this.misses >= 3) { this.endMode(0, 'PIANO SHIFT', 'Three misses - the crowd drifts off'); return; }
      }
    }
    const line = `STREET PIANO  marker ${this.marker.toFixed(2)}  (green 0.42-0.58)\n${this.hits}/8 hits, ${this.misses}/3 misses, ${Math.ceil(this.modeT)}s left`;
    if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    this.hud.style.opacity = '1';
    if (this.modeT <= 0) this.endMode(0, 'PIANO SHIFT', 'Shift over - no pay');
  }
}
