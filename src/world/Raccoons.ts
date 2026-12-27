/**
 * S336 — The Raccoon Bandits. 14 raccoons in 3 bands (Rust Docks alleys,
 * Neon Strip bins, pier car park) active 19:00-05:00. They forage in bins,
 * tip trays, flee a torch-closing player or fast vehicle within 8 m, and
 * sleep in nest boxes by day. Press E near one (5 dollars of fish) to feed
 * it: it sits beside you for 2 real minutes and a second E makes it fetch
 * a cash stack for 10 dollars. Press E at a tipped tray for a 3-hit
 * timing-bar scare (25 dollars). A stolen-item blip appears every 20 real
 * minutes; recover it within 3 minutes for 75 dollars.
 * One InstancedMesh for raccoons, one merged props mesh (bins, nest boxes,
 * cash stacks), one InstancedMesh for trays + stolen marker. No allocation
 * in the hot loop; bands beyond 600 m are skipped.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const N = 14;
const MAX_DIST = 600;
const START = 19, END = 5;
const FEED_COST = 5, FED_SECS = 120, FETCH_PAY = 10;
const SCARE_HITS = 3, SCARE_SECS = 12;
const STEAL_EVERY = 1200, STEAL_WINDOW = 180, STEAL_PAY = 75;
const TRAY_COUNT = 6;

interface Band { name: string; x: number; z: number; r: number; count: number; }
const BANDS: Band[] = [
  { name: 'Rust Docks alleys', x: -369, z: -41, r: 16, count: 5 },
  { name: 'Neon Strip bins', x: 164, z: 41, r: 15, count: 5 },
  { name: 'Pier car park', x: 262, z: 560, r: 16, count: 4 },
];
const STACKS: [number, number][] = [
  [-374, -47], [-364, -35], [-369, -41],
  [158, 35], [170, 47], [164, 41],
  [256, 554], [268, 566], [262, 560],
];
const TRAYS: [number, number][] = [
  [-372, -44], [-366, -38], [160, 38], [168, 44], [258, 557], [266, 563],
];
const COATS = [0x6a6a70, 0x8a7a68, 0x5a5a62, 0x9a8a78, 0x4a4a52];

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

/** Low-poly raccoon, +Z forward: body, masked head, ears, legs, striped tail. */
function raccoonGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.15, 10, 8); body.scale(0.9, 0.9, 1.5); body.translate(0, 0.19, 0);
  parts.push(tint(flat(body), 0xffffff));
  const head = new THREE.SphereGeometry(0.11, 10, 8); head.translate(0, 0.31, 0.26);
  parts.push(tint(flat(head), 0xe8e0d0));
  const mask = new THREE.BoxGeometry(0.17, 0.05, 0.05); mask.translate(0, 0.32, 0.35);
  parts.push(tint(flat(mask), 0x1a1a1e));
  const snout = new THREE.BoxGeometry(0.08, 0.05, 0.07); snout.translate(0, 0.28, 0.4);
  parts.push(tint(flat(snout), 0xd8d0c0));
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.04, 0.09, 6); ear.translate(s * 0.08, 0.43, 0.24);
    parts.push(tint(flat(ear), 0xffffff));
    for (const zz of [0.13, -0.13]) {
      const leg = new THREE.CylinderGeometry(0.03, 0.026, 0.18, 6); leg.translate(s * 0.07, 0.09, zz);
      parts.push(tint(flat(leg), 0xf0f0f0));
    }
  }
  const segs = [0x2a2a2e, 0xe8e0d0, 0x2a2a2e, 0xe8e0d0, 0x2a2a2e];
  for (let k = 0; k < segs.length; k++) {
    const seg = new THREE.CylinderGeometry(0.035 - k * 0.003, 0.04 - k * 0.003, 0.11, 6);
    seg.rotateX(1.9); seg.translate(0, 0.24 + k * 0.045, -0.32 - k * 0.07);
    parts.push(tint(flat(seg), segs[k]));
  }
  return mergeGeometries(parts, false)!;
}

export class Raccoons implements System {
  readonly position = new THREE.Vector3(-369, 0.18, -41);
  private mesh!: THREE.InstancedMesh;
  private props!: THREE.Mesh;
  private trays!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private bar: HTMLDivElement;
  private barFill: HTMLDivElement;
  private bandOf = new Uint8Array(N);
  private homeX = new Float32Array(N); private homeZ = new Float32Array(N);
  private x = new Float32Array(N); private z = new Float32Array(N);
  private yaw = new Float32Array(N); private phase = new Float32Array(N);
  private scale = new Float32Array(N); private wait = new Float32Array(N);
  private tx = new Float32Array(N); private tz = new Float32Array(N);
  private speed = new Float32Array(N);
  private state = new Uint8Array(N); // 0 idle, 1 move, 2 forage, 3 fetch-to, 4 fetch-back
  private fed = -1; private fedUntil = 0;
  private trayTipped = new Uint8Array(TRAY_COUNT);
  private scareTray = -1; private scareHits = 0; private scareLeft = 0; private scarePos = 0; private scareDir = 1;
  private stealIn = STEAL_EVERY; private stolen = false; private stolenLeft = 0;
  private stolenX = 0; private stolenZ = 0;
  private blip: { x: number; z: number; color: string; size?: number } | null = null;
  private announced = false; private fedCount = 0; private fetchCount = 0; private stealsRecovered = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).raccoons = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.bar = document.createElement('div');
    this.bar.style.cssText = 'position:fixed;left:50%;bottom:140px;transform:translateX(-50%);width:320px;height:22px;background:rgba(10,10,14,.75);border:2px solid #ffd25a;border-radius:6px;pointer-events:none;opacity:0;z-index:30;overflow:hidden';
    this.barFill = document.createElement('div');
    this.barFill.style.cssText = 'position:absolute;top:0;left:0;height:100%;width:40%;background:linear-gradient(90deg,#3a9a4a,#3a9a4a 35%,#ffd25a 35%,#ffd25a 60%,#c33 60%)';
    this.bar.appendChild(this.barFill);
    (document.getElementById('ui') ?? document.body).appendChild(this.bar);

    const rng = mulberry32(33636);
    this.mesh = new THREE.InstancedMesh(raccoonGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), N);
    this.mesh.name = 'raccoon-bandits'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    let idx = 0;
    for (let b = 0; b < BANDS.length; b++) {
      const band = BANDS[b];
      for (let k = 0; k < band.count; k++, idx++) {
        const a = rng() * Math.PI * 2, r = rng() * band.r * 0.6;
        this.bandOf[idx] = b;
        this.homeX[idx] = band.x + Math.cos(a) * r; this.homeZ[idx] = band.z + Math.sin(a) * r;
        this.x[idx] = this.homeX[idx]; this.z[idx] = this.homeZ[idx];
        this.yaw[idx] = rng() * Math.PI * 2; this.phase[idx] = rng() * Math.PI * 2;
        this.scale[idx] = 0.9 + rng() * 0.25;
        this.wait[idx] = rng() * 4; this.speed[idx] = 1.2;
        this.tmp.setHex(COATS[Math.floor(rng() * COATS.length)]);
        this.mesh.setColorAt(idx, this.tmp);
      }
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.mesh);
    this.buildProps();
    this.buildTrays();
  }

  debug() {
    return {
      active: this.mesh.visible, visible: this.mesh.visible,
      raccoons: N, bands: BANDS.length, fed: this.fed >= 0 && this.game.time < this.fedUntil,
      fedCount: this.fedCount, fetchCount: this.fetchCount, stolen: this.stolen,
      stolenLeft: Math.max(0, Math.round(this.stolenLeft)), stealsRecovered: this.stealsRecovered,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
  private buildProps() {
    const parts: THREE.BufferGeometry[] = [];
    for (const band of BANDS) {
      for (let k = 0; k < 3; k++) {
        const bx = band.x + Math.cos(k * 2.1 + band.x) * (band.r * 0.55), bz = band.z + Math.sin(k * 2.1 + band.x) * (band.r * 0.55);
        const bin = new THREE.CylinderGeometry(0.55, 0.45, 1.1, 10); bin.translate(bx, this.ground(bx, bz) + 0.55, bz);
        parts.push(tint(flat(bin), k % 2 ? 0x3a6a8a : 0x5a8a4a));
        const lid = new THREE.CylinderGeometry(0.58, 0.58, 0.08, 10); lid.translate(bx, this.ground(bx, bz) + 1.14, bz);
        parts.push(tint(flat(lid), 0x222228));
        const nest = new THREE.BoxGeometry(1.1, 0.8, 1.1); nest.translate(band.x + Math.cos(k * 2.1 + 1) * band.r * 0.8, this.ground(band.x, band.z) + 0.45, band.z + Math.sin(k * 2.1 + 1) * band.r * 0.8);
        parts.push(tint(flat(nest), 0x8a6a42));
      }
    }
    for (const [sx, sz] of STACKS) {
      const s = new THREE.BoxGeometry(0.42, 0.14, 0.3); s.translate(sx, this.ground(sx, sz) + 0.08, sz);
      parts.push(tint(flat(s), 0x2a7a3a));
      const s2 = new THREE.BoxGeometry(0.38, 0.12, 0.26); s2.translate(sx, this.ground(sx, sz) + 0.2, sz);
      parts.push(tint(flat(s2), 0x3aa44a));
    }
    this.props = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9 }));
    this.props.name = 'raccoon-props'; this.props.frustumCulled = false; this.props.visible = false;
    this.game.gfx.scene.add(this.props);
  }
  private buildTrays() {
    // tray geometry: flat box + rim; instance TRAY_COUNT+1 (last = stolen marker)
    const parts: THREE.BufferGeometry[] = [];
    const tray = new THREE.BoxGeometry(1.0, 0.08, 0.7); tray.translate(0, 0.25, 0);
    parts.push(tint(flat(tray), 0xb8b0a0));
    const rim = new THREE.BoxGeometry(1.05, 0.1, 0.08); rim.translate(0, 0.32, 0.36);
    parts.push(tint(flat(rim), 0x8a8070));
    const geo = mergeGeometries(parts, false)!;
    this.trays = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }), TRAY_COUNT + 1);
    this.trays.name = 'raccoon-trays'; this.trays.frustumCulled = false; this.trays.visible = false;
    this.trays.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < TRAY_COUNT; i++) this.placeTray(i);
    this.placeMarker(0, 0);
    this.game.gfx.scene.add(this.trays);
  }
  private placeTray(i: number) {
    const [x, z] = TRAYS[i];
    const tipped = this.trayTipped[i] === 1;
    this.euler.set(tipped ? 1.1 : 0, i * 0.7, 0, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(x, this.ground(x, z) + (tipped ? 0.12 : 0), z);
    this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.trays.setMatrixAt(i, this.mat);
  }
  private placeMarker(x: number, z: number) {
    const on = this.stolen;
    this.euler.set(0, this.game.time * 1.5, 0, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(x, this.ground(x, z) + 0.6, z);
    this.scl.set(on ? 1 : 0, on ? 1 : 0, on ? 1 : 0);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.trays.setMatrixAt(TRAY_COUNT, this.mat);
  }
  private place(i: number, pitch: number, roll: number) {
    this.euler.set(pitch, this.yaw[i], roll, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.x[i], this.ground(this.x[i], this.z[i]) + 0.02, this.z[i]);
    this.scl.set(this.scale[i], this.scale[i], this.scale[i]);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.mesh.setMatrixAt(i, this.mat);
  }
  private moveTo(i: number, speed: number, dt: number): boolean {
    const dx = this.tx[i] - this.x[i], dz = this.tz[i] - this.z[i], d = Math.hypot(dx, dz);
    if (d < 0.4) return true;
    const step = Math.min(d, speed * dt);
    this.x[i] += (dx / d) * step; this.z[i] += (dz / d) * step;
    const want = Math.atan2(dx, dz);
    let dy = want - this.yaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw[i] += dy * Math.min(1, 8 * dt);
    return false;
  }
  private pickTarget(i: number) {
    const band = BANDS[this.bandOf[i]];
    const r = Math.random();
    if (r < 0.3) { // forage at a bin: pick a STACKS point in this band
      let best = STACKS[0]; let bd = Infinity;
      for (const s of STACKS) if (Math.hypot(s[0] - band.x, s[1] - band.z) < band.r + 6) {
        const d = Math.hypot(s[0] - this.x[i], s[1] - this.z[i]); if (d < bd) { bd = d; best = s; }
      }
      this.tx[i] = best[0]; this.tz[i] = best[1]; this.speed[i] = 1.6; this.state[i] = 1;
    } else {
      const a = Math.random() * Math.PI * 2, rr = Math.random() * band.r;
      this.tx[i] = band.x + Math.cos(a) * rr; this.tz[i] = band.z + Math.sin(a) * rr;
      this.speed[i] = 1.2; this.state[i] = 1;
    }
  }
  private feed(i: number) {
    if (this.game.player.cash < FEED_COST) { this.game.bus.emit('toast', { big: 'FISH STASH', small: `Feeding a raccoon costs ${FEED_COST} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -FEED_COST, reason: 'raccoon fish' });
    this.fed = i; this.fedUntil = this.game.time + FED_SECS; this.state[i] = 0; this.fedCount++;
    this.game.bus.emit('toast', { big: 'FED A BANDIT', small: 'It sits beside you for 2 minutes — press E again to fetch a cash stack' });
    this.game.bus.emit('bark', { text: 'CHITTER!', position: new THREE.Vector3(this.x[i], this.ground(this.x[i], this.z[i]) + 0.4, this.z[i]), kind: 'raccoon' });
  }
  private startFetch() {
    const i = this.fed;
    let best = STACKS[0]; let bd = Infinity;
    for (const s of STACKS) { const d = Math.hypot(s[0] - this.x[i], s[1] - this.z[i]); if (d < bd) { bd = d; best = s; } }
    this.tx[i] = best[0]; this.tz[i] = best[1]; this.speed[i] = 4.2; this.state[i] = 3;
  }
  spawnStolen() {
    const band = BANDS[Math.floor(Math.random() * BANDS.length)];
    const a = Math.random() * Math.PI * 2, r = 4 + Math.random() * band.r * 0.6;
    this.stolenX = band.x + Math.cos(a) * r; this.stolenZ = band.z + Math.sin(a) * r;
    this.stolen = true; this.stolenLeft = STEAL_WINDOW;
    this.blip = { x: this.stolenX, z: this.stolenZ, color: '#ffd25a', size: 12 };
    this.game.blips.push(this.blip);
    this.game.bus.emit('toast', { big: 'STOLEN ITEM!', small: 'A raccoon nicked something shiny — follow the gold blip, recover within 3 minutes for 75 dollars' });
  }
  private endStolen(paid: boolean) {
    if (this.blip) { const k = this.game.blips.indexOf(this.blip); if (k >= 0) this.game.blips.splice(k, 1); this.blip = null; }
    this.stolen = false; this.placeMarker(0, 0);
    if (paid) { this.stealsRecovered++; this.game.bus.emit('cash', { amount: STEAL_PAY, reason: 'raccoon stolen item' }); this.game.bus.emit('toast', { big: 'RECOVERED!', small: `The shiny item is yours again. +${STEAL_PAY} dollars` }); }
    else this.game.bus.emit('toast', { big: 'GONE', small: 'The bandits kept the shiny item' });
  }
  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay, t = this.game.time, p = this.game.player.position;
    const night = tod >= START || tod < END;
    if (!night) {
      if (this.fed >= 0) { this.fed = -1; this.scareTray = -1; }
      if (this.stolen) this.endStolen(false);
      this.mesh.visible = this.props.visible = this.trays.visible = false;
      this.hint.style.opacity = '0'; this.bar.style.opacity = '0';
      return;
    }
    let nearBand = Infinity;
    for (const band of BANDS) nearBand = Math.min(nearBand, Math.hypot(p.x - band.x, p.z - band.z));
    if (nearBand > MAX_DIST && this.fed < 0) {
      this.mesh.visible = this.props.visible = this.trays.visible = false;
      this.hint.style.opacity = '0'; this.bar.style.opacity = '0';
      return;
    }
    this.mesh.visible = this.props.visible = this.trays.visible = true;
    if (!this.announced) { this.announced = true; this.game.bus.emit('toast', { big: 'THE RACCOON BANDITS', small: 'Night foragers in the bins — feed one with fish, press E' }); }
    // stolen-item timer
    if (!this.stolen) { this.stealIn -= dt; if (this.stealIn <= 0) { this.stealIn = STEAL_EVERY; this.spawnStolen(); } }
    else {
      this.stolenLeft -= dt;
      if (this.stolenLeft <= 0) this.endStolen(false);
      else if (Math.hypot(p.x - this.stolenX, p.z - this.stolenZ) < 3 && !this.game.player.vehicle && this.game.input.pressed('KeyE')) { this.endStolen(true); this.stolenLeft = -1; }
      this.placeMarker(this.stolenX, this.stolenZ);
    }
    // scare timing bar
    if (this.scareTray >= 0) {
      this.scareLeft -= dt; this.scarePos += this.scareDir * dt * 1.1;
      if (this.scarePos > 1) { this.scarePos = 1; this.scareDir = -1; }
      if (this.scarePos < 0) { this.scarePos = 0; this.scareDir = 1; }
      this.barFill.style.width = `${this.scarePos * 100}%`;
      if (this.scareLeft <= 0) { this.scareTray = -1; this.bar.style.opacity = '0'; this.game.bus.emit('toast', { big: 'TOO SLOW', small: 'The bandits kept the tray' }); }
    }
    const isFed = this.fed >= 0 && t < this.fedUntil;
    if (this.fed >= 0 && !isFed) this.fed = -1;
    for (let i = 0; i < N; i++) {
      const band = BANDS[this.bandOf[i]];
      const far = Math.hypot(p.x - band.x, p.z - band.z) > MAX_DIST && i !== this.fed;
      if (far) { this.scl.set(0, 0, 0); this.pos.set(0, -50, 0); this.mat.compose(this.pos, this.quat.identity(), this.scl); this.mesh.setMatrixAt(i, this.mat); continue; }
      if (i === this.fed && isFed) {
        if (this.state[i] === 3) { if (this.moveTo(i, this.speed[i], dt)) { this.state[i] = 4; this.speed[i] = 4.2; } }
        else if (this.state[i] === 4) {
          this.tx[i] = p.x - Math.sin(this.game.player.facing) * 2.5; this.tz[i] = p.z - Math.cos(this.game.player.facing) * 2.5;
          if (this.moveTo(i, this.speed[i], dt)) {
            this.state[i] = 0; this.fetchCount++; this.fedUntil = t + FED_SECS;
            this.game.bus.emit('cash', { amount: FETCH_PAY, reason: 'raccoon fetch' });
            this.game.bus.emit('toast', { big: 'FETCHED!', small: `The raccoon brought back a cash stack. +${FETCH_PAY} dollars` });
          }
        } else {
          this.tx[i] = p.x - Math.sin(this.game.player.facing) * 2.5; this.tz[i] = p.z - Math.cos(this.game.player.facing) * 2.5;
          const d = Math.hypot(this.tx[i] - this.x[i], this.tz[i] - this.z[i]);
          if (d > 2.2) this.moveTo(i, 4.2, dt); else this.state[i] = 0;
        }
        this.place(i, Math.sin(t * 2 + this.phase[i]) > 0.9 ? -0.25 : 0, Math.sin(t * 1.3 + this.phase[i]) * 0.08);
        continue;
      }
      // flee: close player on foot, or fast vehicle within 8 m
      const dp = Math.hypot(p.x - this.x[i], p.z - this.z[i]);
      let flee = dp < 8 && !this.game.player.vehicle;
      if (!flee) for (const v of this.game.vehicles) {
        if (!v.destroyed && Math.abs(v.speed) > 8 && Math.hypot(v.position.x - this.x[i], v.position.z - this.z[i]) < 8) { flee = true; break; }
      }
      if (flee && this.state[i] !== 1) {
        const a = Math.atan2(this.z[i] - p.z, this.x[i] - p.x);
        this.tx[i] = this.x[i] + Math.cos(a) * 6; this.tz[i] = this.z[i] + Math.sin(a) * 6;
        this.speed[i] = 5; this.state[i] = 1;
      }
      if (this.state[i] === 0) {
        this.wait[i] -= dt;
        if (this.wait[i] <= 0) {
          if (Math.random() < 0.25 && this.trayTipped[Math.floor(Math.random() * TRAY_COUNT)] === 0) {
            // tip a tray in this band area
            for (let k = 0; k < TRAY_COUNT; k++) if (Math.hypot(TRAYS[k][0] - band.x, TRAYS[k][1] - band.z) < band.r + 6 && this.trayTipped[k] === 0) {
              this.trayTipped[k] = 1; this.placeTray(k); this.wait[i] = 2 + Math.random() * 4; break;
            }
          } else this.pickTarget(i);
        }
        this.place(i, Math.sin(t * 1.8 + this.phase[i]) > 0.93 ? -0.35 : 0, Math.sin(t * 0.9 + this.phase[i] * 2) * 0.09);
        continue;
      }
      if (this.state[i] === 2) { // forage: head-down nibble
        this.wait[i] -= dt;
        this.place(i, -0.5 + Math.sin(t * 5 + this.phase[i]) * 0.08, 0);
        if (this.wait[i] <= 0) { this.state[i] = 0; this.wait[i] = 2 + Math.random() * 5; }
        continue;
      }
      if (this.moveTo(i, this.speed[i], dt)) {
        if (this.state[i] === 1 && this.speed[i] > 1.4 && Math.random() < 0.5) { this.state[i] = 2; this.wait[i] = 1.5 + Math.random() * 2; }
        else { this.state[i] = 0; this.wait[i] = 2 + Math.random() * 5; }
      }
      this.place(i, Math.abs(Math.sin(t * 9 + this.phase[i])) * 0.07, 0);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.trays.instanceMatrix.needsUpdate = true;
    if (this.fed >= 0 && isFed) this.position.set(this.x[this.fed], this.ground(this.x[this.fed], this.z[this.fed]), this.z[this.fed]);
    // ---- E interactions (on foot only) ----
    let action = '', nearFed = -1, nearTray = -1, nd = 3.5;
    if (!this.game.player.vehicle && !isFed) {
      for (let i = 0; i < N; i++) { const d = Math.hypot(p.x - this.x[i], p.z - this.z[i]); if (d < nd) { nd = d; nearFed = i; } }
      for (let k = 0; k < TRAY_COUNT; k++) if (this.trayTipped[k] === 1 && Math.hypot(p.x - TRAYS[k][0], p.z - TRAYS[k][1]) < 3) nearTray = k;
      if (nearFed >= 0) action = `E — Feed fish to the raccoon · ${FEED_COST} dollars`;
      else if (nearTray >= 0 && this.scareTray < 0) action = 'E — Scare it off the tipped tray';
      else if (this.stolen && Math.hypot(p.x - this.stolenX, p.z - this.stolenZ) < 3) action = 'E — Recover the stolen item · 75 dollars';
    }
    if (isFed && this.state[this.fed] !== 3 && this.state[this.fed] !== 4) action = 'E — Send the raccoon to fetch a cash stack';
    else if (isFed) action = 'The raccoon is fetching a cash stack...';
    if (this.scareTray >= 0) action = `SCARE! Hit E in the green zone — ${this.scareHits}/${SCARE_HITS} hits · ${Math.ceil(this.scareLeft)}s`;
    this.hint.textContent = action;
    this.hint.style.opacity = action ? '1' : '0';
    this.bar.style.opacity = this.scareTray >= 0 ? '1' : '0';
    if (this.game.input.pressed('KeyE') && !this.game.player.vehicle) {
      if (this.scareTray >= 0) {
        if (this.scarePos >= 0.35 && this.scarePos <= 0.6) {
          this.scareHits++;
          if (this.scareHits >= SCARE_HITS) {
            const k = this.scareTray; this.scareTray = -1; this.bar.style.opacity = '0';
            this.trayTipped[k] = 0; this.placeTray(k);
            this.game.bus.emit('cash', { amount: 25, reason: 'raccoon tray scare' });
            this.game.bus.emit('toast', { big: 'SCARED OFF!', small: 'The tray is saved. +25 dollars' });
          }
        } else this.game.bus.emit('toast', { big: 'MISSED', small: 'Hit E when the marker is in the green zone' });
      } else if (isFed && this.state[this.fed] !== 3 && this.state[this.fed] !== 4) this.startFetch();
      else if (nearFed >= 0) this.feed(nearFed);
      else if (nearTray >= 0) { this.scareTray = nearTray; this.scareHits = 0; this.scareLeft = SCARE_SECS; this.scarePos = 0; this.scareDir = 1; }
    }
  }
}
