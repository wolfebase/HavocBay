/**
 * S294 — The semaphore relay. A chain of 5 semaphore towers (Fort Esperanza,
 * the Fortuna Bridge north tower, the lighthouse path, the pier and a hero
 * roof standing in for city hall) with two rotating shutter arms and a signal
 * lamp each. A light pulse travels the chain; when idle the towers sweep a
 * demo message. DO: press E at any tower 06:00-22:00 for a 5-minute relay
 * shift — at each tower, A/D picks one of 4 arm positions and holding E for
 * 2 s sets it; a wrong arm resets the hold and costs 10 s. All 5 in order
 * pays 200-400 dollars. Press E at the pier tower while relaying (but not
 * when it is the current hop) for a 10 dollar foghorn blast (+10 HP).
 * One merged static mesh + one InstancedMesh of arms + one of lamps.
 */
import * as THREE from 'three';
import { bridgeDeckAt } from './IslandLayout';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const MAX_DIST = 600;
const SHIFT_SECS = 300;
const HOLD_SECS = 2;
const HORN_COST = 10;
const HORN_CD = 30;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function push(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number) { parts.push(tint(flat(g), hex)); }
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, rz = 0, rx = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (rz) g.rotateZ(rz); if (rx) g.rotateX(rx);
  g.translate(x, y, z); push(parts, g, hex);
}
function cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8) {
  const g = new THREE.CylinderGeometry(r, r, h, seg); g.translate(x, y, z); push(parts, g, hex);
}
function cone(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number) {
  const g = new THREE.ConeGeometry(r, h, 8); g.translate(x, y, z); push(parts, g, hex);
}
function armGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const shaft = new THREE.BoxGeometry(3.2, 0.16, 0.12); shaft.translate(1.6, 0, 0); push(p, shaft, 0x2c2e33);
  const pennant = new THREE.BoxGeometry(0.9, 0.55, 0.05); pennant.translate(2.9, -0.32, 0); push(p, pennant, 0xd8342c);
  const tip = new THREE.SphereGeometry(0.14, 8, 6); tip.translate(3.25, 0, 0); push(p, tip, 0xffd34d);
  return mergeGeometries(p, false)!;
}
const ARM_LABELS = ['DOWN', 'LOW', 'HIGH', 'UP'];

interface Tower { name: string; x: number; z: number; y: number; h: number; yaw: number; display: number; pitch: number[]; done: boolean; }

export class SemaphoreRelay implements System {
  private towers: Tower[] = [];
  private arms!: THREE.InstancedMesh;
  private lamps!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private relaying = false; private current = 0; private need: number[] = [];
  private selected = 0; private hold = 0; private remaining = 0;
  private hornCdUntil = 0; private fogClearUntil = 0; private near = false; private lastCycle = -1;
  private lastArmKey = -1;

  constructor(private game: Game) {
    (game as any).semaphore = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.pickTowers();
    this.buildStatic();
    this.buildArms();
    this.buildLamps();
  }

  debug() {
    return {       active: this.relaying, visible: this.arms.visible && this.lamps.visible,
      towers: this.towers.length, relaying: this.relaying, current: this.relaying ? this.current : -1,
      timeLeft: this.relaying ? Math.max(0, Math.round(this.remaining)) : 0,
      done: this.towers.filter((t) => t.done).length, fogClearUntil: Math.round(this.fogClearUntil) };
  }

  private ground(x: number, z: number, fallback: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return fallback;
  }

  private pickTowers() {
    const fort = this.ground(-708, 1830, 4);
    const bridge = bridgeDeckAt(-398.7, 1500) ?? 16; // on the east walkway, clear of the lanes
    const lh = this.ground(-146, 1936, 2.2);
    const pier = this.ground(262, 560, 1.2);
    let roof: { name: string; x: number; z: number; roofY: number } | undefined;
    try {
      const roofs = (this.game.city as any).baseJumpRoofs ?? [];
      roof = roofs.find((r: any) => /city hall/i.test(r.name)) ?? roofs.find((r: any) => /meridian|spire/i.test(r.name)) ?? roofs[0];
    } catch { /* fallback below */ }
    const hall = roof ? { x: roof.x, z: roof.z, y: roof.roofY, h: 9 } : { x: -41, z: -41, y: 0.18, h: 14 };
    const raw: { name: string; x: number; z: number; y: number; h: number }[] = [
      { name: 'Fort Esperanza', x: -708, z: 1830, y: fort, h: 10 },
      { name: 'Fortuna Bridge', x: -398.7, z: 1500, y: bridge, h: 10 },
      { name: 'Lighthouse Path', x: -146, z: 1936, y: lh, h: 11 },
      { name: 'Pier', x: 262, z: 560, y: pier, h: 12 },
      { name: 'City Hall Roof', x: hall.x, z: hall.z, y: hall.y, h: hall.h },
    ];
    this.towers = raw.map((r, i) => {
      const next = raw[(i + 1) % raw.length];
      return { ...r, yaw: Math.atan2(-(next.z - r.z), next.x - r.x), display: i % 4, pitch: [0, 0], done: false };
    });
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    for (const t of this.towers) {
      const top = t.y + t.h;
      box(parts, t.x, t.y + 0.2, t.z, 3.4, 0.4, 3.4, 0x6e6a60); // plinth
      box(parts, t.x, t.y + 0.7, t.z, 2.6, 0.5, 2.6, 0x8a8578);
      const inset = 0.85; // 4 tapered corner legs
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        const leg = new THREE.BoxGeometry(0.22, t.h, 0.22);
        leg.translate(t.x + sx * inset, t.y + t.h / 2 + 0.9, t.z + sz * inset);
        push(parts, leg, 0x9aa0a4);
      }
      for (let k = 1; k <= 3; k++) { // cross braces
        const y = t.y + 1.6 + (k * (t.h - 2.4)) / 4;
        box(parts, t.x, y, t.z - inset, inset * 2.2, 0.1, 0.1, 0x6a6e72, k % 2 ? 0.5 : -0.5);
        box(parts, t.x, y, t.z + inset, inset * 2.2, 0.1, 0.1, 0x6a6e72, k % 2 ? -0.5 : 0.5);
        box(parts, t.x - inset, y, t.z, 0.1, 0.1, inset * 2.2, 0x6a6e72, 0, k % 2 ? 0.5 : -0.5);
        box(parts, t.x + inset, y, t.z, 0.1, 0.1, inset * 2.2, 0x6a6e72, 0, k % 2 ? -0.5 : 0.5);
      }
      box(parts, t.x, top + 0.3, t.z, 2.2, 0.6, 2.2, 0x7a4a28); // cabin
      box(parts, t.x, top + 0.75, t.z, 2.5, 0.14, 2.5, 0x5a4632);
      cone(parts, t.x, top + 1.35, t.z, 1.9, 1.1, 0xc8262c); // roof cap
      // semaphore frame: two posts + crossbar above the cabin
      box(parts, t.x - 1.1, top + 1.9, t.z, 0.14, 2.0, 0.14, 0x3a3c40);
      box(parts, t.x + 1.1, top + 1.9, t.z, 0.14, 2.0, 0.14, 0x3a3c40);
      box(parts, t.x, top + 2.75, t.z, 2.5, 0.14, 0.14, 0x3a3c40);
      cyl(parts, t.x, top + 3.05, t.z, 0.05, 0.5, 0xffd34d, 6);
      // lamp housing on the facing side
      const fx = Math.cos(t.yaw), fz = -Math.sin(t.yaw);
      box(parts, t.x + fx * 1.25, top + 0.35, t.z + fz * 1.25, 0.4, 0.3, 0.4, 0x1a1c20);
      // ground signal board
      box(parts, t.x, t.y + 0.85, t.z - 2.4, 1.5, 0.9, 0.08, 0x2f6b3a);
      box(parts, t.x, t.y + 0.5, t.z - 2.4, 0.1, 0.9, 0.1, 0x6a6e72);
      void fx; void fz;
    }
    const geo = mergeGeometries(parts, false)!;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    mesh.name = 'semaphore-towers'; mesh.receiveShadow = true;
    this.game.gfx.scene.add(mesh);
  }

  private buildArms() {
    this.arms = new THREE.InstancedMesh(armGeometry(), mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }), this.towers.length * 2);
    this.arms.name = 'semaphore-arms'; this.arms.frustumCulled = false; this.arms.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.game.gfx.scene.add(this.arms);
  }

  private buildLamps() {
    const geo = new THREE.SphereGeometry(0.3, 10, 8);
    this.lamps = new THREE.InstancedMesh(geo, mats.basic({ toneMapped: false }), this.towers.length);
    this.lamps.name = 'semaphore-lamps'; this.lamps.frustumCulled = false; this.lamps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < this.towers.length; i++) this.lamps.setColorAt(i, this.tmp.setHex(0xffe9a8));
    if (this.lamps.instanceColor) this.lamps.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.lamps);
  }

  private place(i: number, mesh: THREE.InstancedMesh, x: number, y: number, z: number, yaw: number, pitch: number, s: number) {
    this.euler.set(pitch, yaw, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(x, y, z); this.scl.set(s, s, s);
    this.mat.compose(this.pos, this.quat, this.scl); mesh.setMatrixAt(i, this.mat);
  }

  private placeArm(i: number, x: number, y: number, z: number, yaw: number, pitch: number) {
    this.euler.set(0, yaw, pitch, 'YZX'); this.quat.setFromEuler(this.euler); // pitch about Z (arm runs along X), then yaw
    this.pos.set(x, y, z); this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl); this.arms.setMatrixAt(i, this.mat);
  }

  private updateArms(dt: number, t: number) {
    // Idle demo: every 6 s all towers step to the next canned message.
    if (!this.relaying) {
      const cycle = Math.floor(t / 6);
      if (cycle !== this.lastCycle) {
        this.lastCycle = cycle;
        this.towers.forEach((tw, i) => { tw.display = (cycle + i * 2 + ((cycle * 7 + i * 3) % 4)) % 4; });
      }
    }
    for (let i = 0; i < this.towers.length; i++) {
      const tw = this.towers[i];
      const top = tw.y + tw.h;
      const target = [-(tw.display - 1.5) * 0.55, (tw.display - 1.5) * 0.55];
      for (let a = 0; a < 2; a++) {
        tw.pitch[a] += (target[a] - tw.pitch[a]) * Math.min(1, dt * 3.2);
        const side = a === 0 ? -1.1 : 1.1;
        // arm pivots sit on the two frame posts, arms swing in the facing plane
        const px = tw.x + Math.cos(tw.yaw) * side * 0.15, pz = tw.z - Math.sin(tw.yaw) * side * 0.15;
        this.placeArm(i * 2 + a, px, top + 2.75, pz, tw.yaw + (a === 0 ? 0.32 : -0.32), tw.pitch[a]);
      }
    }
    this.arms.instanceMatrix.needsUpdate = true;
  }

  private updateLamps(t: number) {
    const pulse = Math.floor(t / 1.2) % this.towers.length; // light pulse travels the chain
    const night = this.game.gfx.night;
    for (let i = 0; i < this.towers.length; i++) {
      const tw = this.towers[i];
      const fx = Math.cos(tw.yaw), fz = -Math.sin(tw.yaw);
      const x = tw.x + fx * 1.35, z = tw.z + fz * 1.35, y = tw.y + tw.h + 0.35;
      const dPulse = Math.min(Math.abs(i - pulse), this.towers.length - Math.abs(i - pulse));
      let s = 0.7 + night * 0.4 + Math.max(0, 1.6 - dPulse * 0.7) * 0.9 + Math.sin(t * 2 + i) * 0.08;
      if (tw.done && this.relaying) { s = 1.5; this.tmp.setHex(0x59ff7a); }
      else if (dPulse === 0) { s = 2.1; this.tmp.setHex(0xffd34d); }
      else { this.tmp.setHex(0xffe9a8).multiplyScalar(0.35 + night * 0.5); }
      this.lamps.setColorAt(i, this.tmp);
      this.place(i, this.lamps, x, y, z, 0, 0, Math.max(0.6, s));
    }
    this.lamps.instanceMatrix.needsUpdate = true;
    if (this.lamps.instanceColor) this.lamps.instanceColor.needsUpdate = true;
  }

  private nearTower(max: number): number {
    const p = this.game.player.position;
    let best = -1, bd = max;
    this.towers.forEach((tw, i) => { const d = Math.hypot(p.x - tw.x, p.z - tw.z); if (d < bd) { bd = d; best = i; } });
    return best;
  }

  stop() {
    if (this.relaying) {
      this.relaying = false; this.hold = 0; this.remaining = 0;
      this.towers.forEach((tw) => (tw.done = false));
    }
    this.hint.textContent = ''; this.hint.style.opacity = '0';
  }

  private startRelay() {
    this.need = Array.from({ length: this.towers.length }, () => (Math.random() * 4) | 0);
    this.relaying = true; this.current = 0; this.selected = 0; this.hold = 0; this.remaining = SHIFT_SECS;
    this.towers.forEach((tw) => (tw.done = false));
    this.game.bus.emit('toast', { big: 'RELAY SHIFT START', small: `Signal ${this.need.map((n) => ARM_LABELS[n]).join(' -> ')} — tower 1 of ${this.towers.length}` });
  }

  private finishRelay() {
    const pay = Math.min(400, 200 + Math.round(this.remaining * 0.66));
    this.relaying = false; this.hold = 0;
    this.game.bus.emit('cash', { amount: pay, reason: 'semaphore relay complete' });
    this.game.bus.emit('toast', { big: 'MESSAGE DELIVERED', small: `+${pay} dollars — the fleet has your signal` });
  }

  private foghorn() {
    const p = this.game.player;
    if (p.cash < HORN_COST) { this.game.bus.emit('toast', { big: 'FOGHORN', small: `A blast costs ${HORN_COST} dollars` }); return; }
    if (this.game.time < this.hornCdUntil) return;
    this.hornCdUntil = this.game.time + HORN_CD; this.fogClearUntil = this.game.time + 60;
    p.health = Math.min(100, p.health + 10);
    this.game.bus.emit('cash', { amount: -HORN_COST, reason: 'foghorn blast' });
    this.game.shake += 0.35;
    this.game.bus.emit('toast', { big: 'FOGHORN BLAST', small: 'The fog thins around the pier for 60 seconds · +10 HP' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const t = this.game.time;
    const p = this.game.player.position;
    let nearest = Infinity;
    for (const tw of this.towers) nearest = Math.min(nearest, Math.hypot(p.x - tw.x, p.z - tw.z));
    this.near = nearest <= MAX_DIST;
    this.updateArms(dt, t);
    this.updateLamps(t);
    if (this.relaying) {
      this.remaining -= dt;
      if (this.remaining <= 0) { this.relaying = false; this.hold = 0; this.game.bus.emit('toast', { big: 'RELAY TIMED OUT', small: 'The message never reached the last tower' }); }
      else if (this.current < this.towers.length) this.game.frameBlips.push({ x: this.towers[this.current].x, z: this.towers[this.current].z, color: '#ffd34d', size: 2 });
    }
    const onFoot = !this.game.player.vehicle;
    const ni = onFoot ? this.nearTower(4.5) : -1;
    let action = '';
    if (ni >= 0) {
      const tw = this.towers[ni];
      const hour = this.game.gfx.timeOfDay;
      if (!this.relaying) {
        action = hour >= 6 && hour < 22
          ? `E — Relay shift at ${tw.name} · 5 towers, 5 minutes`
          : `${tw.name} — relay shifts run 06:00-22:00`;
        if (hour >= 6 && hour < 22 && this.game.input.pressed('KeyE')) this.startRelay();
      } else if (ni === this.current) {
        action = `TOWER ${this.current + 1}/${this.towers.length} ${tw.name} — need ${ARM_LABELS[this.need[this.current]]} · A/D arm: ${ARM_LABELS[this.selected]} · hold E ${HOLD_SECS}s · ${Math.max(0, Math.ceil(this.remaining))}s`;
        if (this.game.input.pressed('KeyA')) this.selected = (this.selected + 3) % 4;
        if (this.game.input.pressed('KeyD')) this.selected = (this.selected + 1) % 4;
        if (this.game.input.down('KeyE')) {
          this.hold += dt;
          if (this.hold >= HOLD_SECS) {
            this.hold = 0;
            if (this.selected === this.need[this.current]) {
              tw.done = true; tw.display = this.selected;
              this.game.bus.emit('toast', { big: `${tw.name} SIGNAL SET`, small: `Hop ${this.current + 1} of ${this.towers.length} — pulse relayed` });
              this.current++;
              if (this.current >= this.towers.length) this.finishRelay();
              else this.selected = 0;
            } else {
              this.remaining -= 10;
              this.game.bus.emit('toast', { big: 'WRONG ARM', small: 'Signal reset · -10 seconds' });
            }
          }
        } else this.hold = Math.max(0, this.hold - dt * 2);
      } else if (ni === 3) {
        action = `Pier tower — E foghorn blast (${HORN_COST} dollars) · relay next: ${this.towers[this.current].name}`;
        if (this.game.input.pressed('KeyE')) this.foghorn();
      } else {
        action = `Relay in progress — next hop: ${this.towers[this.current].name} (${this.current + 1}/${this.towers.length})`;
      }
    } else if (this.relaying) {
      action = `RELAY ${this.current + 1}/${this.towers.length} — go to ${this.towers[this.current].name} (${Math.max(0, Math.ceil(this.remaining))}s)`;
    }
    this.hint.textContent = action;
    this.hint.style.opacity = action ? '1' : '0';
    void this.lastArmKey;
  }
}
