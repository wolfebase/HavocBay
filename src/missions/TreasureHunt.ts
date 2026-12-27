/**
 * S185 — The Havoc Bay Treasure Hunt. At 08:00 each in-game day a treasure
 * (300–1000 dollars) is buried at a random landmark. Five clue posters at six
 * fixed district spots give rhyming hints; read a clue, then mark it found at
 * the same board to reveal the dig marker. Hold E 4 s at the spot before
 * 20:00 to dig: 5 clues pays double, 4 pays full, 3 or fewer pays half.
 * A rival hunter races the same route and digs first if you dawdle.
 * 12 instanced hunters browse the posters. One merged kit, one InstancedMesh,
 * one dig-marker mesh: 3 draw calls, all skipped > 600 m from every spot.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const MAX_DIST = 600;
const OPEN = 8, CLOSE = 20;
const DIG_HOLD = 4;
const SPOTS = [
  { x: 262, z: 640, name: 'Pier', district: 'Sunset Shore' },
  { x: 155, z: -82, name: 'Neon Strip', district: 'Neon Strip' },
  { x: -339.5, z: 30, name: 'Rust Docks', district: 'Rust Docks' },
  { x: 82, z: 360, name: 'Sunset Shore', district: 'Sunset Shore' },
  { x: -41, z: 41, name: 'Central Park', district: 'Central Park' },
  { x: -574, z: 1772, name: 'Fortuna Jetty', district: 'Isla Fortuna' },
] as const;
const BURIALS = [
  { x: 262, z: 660, landmark: 'the pier rails', district: 'Sunset Shore' },
  { x: -154, z: 1928, landmark: 'the lighthouse path', district: 'Isla Fortuna' },
  { x: 164, z: 82, landmark: 'the neon glow', district: 'Neon Strip' },
  { x: -41, z: 41, landmark: 'the park fountain', district: 'Central Park' },
  { x: -339.5, z: 46, landmark: 'the container stacks', district: 'Rust Docks' },
  { x: 30, z: 398.5, landmark: 'the surf racks', district: 'Sunset Shore' },
  { x: -410, z: 1752, landmark: 'the bridge end', district: 'Isla Fortuna' },
  { x: -41, z: -41, landmark: 'the old clock tower', district: 'Downtown' },
  { x: 82, z: 82, landmark: 'the midline market', district: 'Midline' },
  { x: 369, z: 234.5, landmark: 'the Palm Flats palms', district: 'Palm Flats' },
  { x: 1006, z: -420, landmark: 'the barn door', district: 'Larkin Farm' },
  { x: 262, z: 560, landmark: 'the beach steps', district: 'Sunset Shore' },
  { x: -451, z: -123, landmark: 'the dockyard gate', district: 'Rust Docks' },
  { x: 833, z: 200, landmark: 'the airport steps', district: 'Airport' },
  { x: -41, z: 152.5, landmark: 'the school gates', district: 'Crown Heights' },
  { x: 45, z: 152.5, landmark: 'the museum steps', district: 'Crown Heights' },
] satisfies readonly { x: number; z: number; landmark: string; district: string }[];
const RHYMES = [
  ['low', 'ago'], ['sea', 'free'], ['light', 'bright'], ['sand', 'land'],
  ['gate', 'late'], ['tide', 'hide'], ['glow', 'slow'], ['shore', 'more'],
] as const;
const HUNTER_HEX = [0x2456d6, 0xe25822, 0x2fa84f, 0x9c7a44, 0xf2b705, 0x8a4a6a, 0x4a6a8a, 0xd92b1e, 0x3aa0b8, 0x7a8a3a, 0xc94a8a, 0x555b66];

interface Clue { spot: number; read: boolean; found: boolean; text: string; }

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
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, hex = 0xffffff) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}
function hunterGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.CapsuleGeometry(0.24, 0.55, 4, 8); torso.translate(0, 1.05, 0);
  parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.62, 0);
  parts.push(tint(flat(head), 0xf0c8a0));
  const hat = new THREE.CylinderGeometry(0.27, 0.29, 0.07, 10); hat.translate(0, 1.74, 0);
  parts.push(tint(flat(hat), 0xffd23f));
  for (const s of [-1, 1]) {
    const leg = new THREE.CylinderGeometry(0.09, 0.09, 0.55, 6); leg.translate(s * 0.11, 0.28, 0);
    parts.push(tint(flat(leg), 0x3a3f4a));
    const arm = new THREE.CylinderGeometry(0.07, 0.07, 0.5, 6); arm.translate(s * 0.32, 1.1, 0);
    parts.push(tint(flat(arm), 0xffffff));
  }
  return mergeGeometries(parts, false)!;
}

export class TreasureHunt implements System {
  private group = new THREE.Group();
  private hunters!: THREE.InstancedMesh;
  private marker!: THREE.Mesh;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private day = 0; private lastTod = 0; private huntDay = -1;
  private state: 'idle' | 'active' | 'done' = 'idle';
  private joined = false;
  private clues: Clue[] = [];
  private bury = BURIALS[0]; private treasure = 0; private lastBury = -1;
  private revealed = false; private hold = 0; private foundCount = 0;
  private rivalLeft = 0; private rivalRoute: { x: number; z: number }[] = [];
  private rivalAt = 0; private rx = 0; private rz = 0; private ryaw = 0;
  private hx = new Float32Array(12); private hz = new Float32Array(12);
  private hyaw = new Float32Array(12); private htx = new Float32Array(12); private htz = new Float32Array(12);
  private htimer = new Float32Array(12); private hphase = new Float32Array(12);
  private spotY = new Float32Array(SPOTS.length);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).treasureHunt = this;
    const rng = mulberry32(1850312);
    for (let i = 0; i < SPOTS.length; i++) this.spotY[i] = this.gy(SPOTS[i].x, SPOTS[i].z);
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffd23f;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.hunters = new THREE.InstancedMesh(hunterGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 12);
    this.hunters.name = 'treasure-hunters'; this.hunters.frustumCulled = false;
    this.hunters.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 12; i++) {
      const s = SPOTS[i % SPOTS.length];
      this.hx[i] = s.x + (rng() - 0.5) * 6; this.hz[i] = s.z + (rng() - 0.5) * 6;
      this.htx[i] = this.hx[i]; this.htz[i] = this.hz[i];
      this.hphase[i] = rng() * Math.PI * 2; this.htimer[i] = rng() * 2;
      this.tmp.setHex(i === 0 ? 0xd92b1e : HUNTER_HEX[i]); this.hunters.setColorAt(i, this.tmp);
    }
    if (this.hunters.instanceColor) this.hunters.instanceColor.needsUpdate = true;
    this.group.add(this.hunters);
    const mparts: THREE.BufferGeometry[] = [];
    for (const [rx, rz] of [[0.5, 0.5], [-0.5, -0.5]] as const) {
      const bar = new THREE.BoxGeometry(0.22, 0.06, 1.6); bar.rotateY(Math.atan2(rx, rz)); mparts.push(bar);
    }
    const ring = new THREE.TorusGeometry(1.4, 0.07, 6, 24); ring.rotateX(Math.PI / 2); mparts.push(ring);
    this.marker = new THREE.Mesh(mergeGeometries(mparts, false)!, new THREE.MeshStandardMaterial({ color: 0xffd23f, emissive: 0xffaa00, emissiveIntensity: 1.4, roughness: 0.4 }));
    this.marker.name = 'treasure-dig-marker'; this.marker.frustumCulled = false; this.marker.visible = false;
    this.group.add(this.marker);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return { active: this.state === 'active', visible: this.group.visible, clues: this.foundCount,
      buried: this.treasure, state: this.state, revealed: this.revealed, hold: +this.hold.toFixed(2),
      rival: Math.max(0, Math.ceil(this.rivalLeft)), day: this.day,
      tod: +this.game.gfx.timeOfDay.toFixed(2), bury: this.state === 'active' ? { x: this.bury.x, z: this.bury.z } : null };
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); return Number.isFinite(y) ? y : 0; } catch { return 0; }
  }
  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const s of SPOTS) {
      const y = this.gy(s.x, s.z);
      parts.push(part(new THREE.BoxGeometry(0.18, 2.6, 0.18), s.x, y + 1.3, s.z, 0, 0x6b4a2a));
      parts.push(part(new THREE.BoxGeometry(2.0, 1.3, 0.1), s.x, y + 1.9, s.z, 0, 0xffd23f));
      parts.push(part(new THREE.BoxGeometry(1.8, 1.1, 0.12), s.x, y + 1.9, s.z, 0, 0x14213d));
      parts.push(part(new THREE.OctahedronGeometry(0.28), s.x, y + 2.95, s.z, 0, 0xffd23f));
      parts.push(part(new THREE.BoxGeometry(1.2, 0.12, 1.2), s.x, y + 0.06, s.z, 0, 0x8a7a5a));
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
    kit.name = 'treasure-posters'; kit.frustumCulled = false;
    this.group.add(kit);
  }
  private placeHunter(i: number, bob: number) {
    this.euler.set(0, this.hyaw[i], 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(this.hx[i], this.gy(this.hx[i], this.hz[i]) + bob, this.hz[i]); this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.hunters.setMatrixAt(i, this.mat);
  }
  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
  }
  private setHud(text: string) {
    this.hudT -= 1 / 60;
    if (text !== this.lastHud || this.hudT <= 0) {
      this.lastHud = text; this.hudT = 0.12;
      this.hud.textContent = text; this.hud.style.opacity = text ? '1' : '0';
    }
  }
  private clueText(spotIdx: number, k: number): string {
    const s = SPOTS[spotIdx], b = this.bury;
    const dx = b.x - s.x, dz = b.z - s.z;
    const dir = Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north');
    const [r1, r2] = RHYMES[k % RHYMES.length];
    return `${s.name}: Past ${b.landmark}, head ${dir} and low, / a prize sleeps there — ${r1} and ${r2}.`;
  }
  start(auto = false) {
    if (this.state === 'active') { if (!auto) this.joined = true; return; }
    if (!auto) this.joined = true;
    let bi = Math.floor(Math.random() * BURIALS.length);
    if (bi === this.lastBury) bi = (bi + 1 + Math.floor(Math.random() * (BURIALS.length - 1))) % BURIALS.length;
    this.lastBury = bi; this.bury = BURIALS[bi];
    this.treasure = Math.round((300 + Math.random() * 700) / 10) * 10;
    const order = SPOTS.map((_, i) => i).sort(() => Math.random() - 0.5).slice(0, 5);
    this.clues = order.map((spot, k) => ({ spot, read: false, found: false, text: this.clueText(spot, k) }));
    this.revealed = false; this.hold = 0; this.foundCount = 0;
    this.rivalLeft = 360 + Math.random() * 180;
    this.rivalRoute = this.clues.map((c) => ({ x: SPOTS[c.spot].x, z: SPOTS[c.spot].z }));
    this.rivalRoute.push({ x: this.bury.x, z: this.bury.z });
    this.rivalAt = 0; this.rx = this.rivalRoute[0].x + 6; this.rz = this.rivalRoute[0].z + 6;
    this.state = 'active'; this.huntDay = this.day;
    this.game.bus.emit('toast', { big: 'TREASURE HUNT!', small: `A treasure worth ${this.treasure} dollars is buried — read the clue posters` });
  }
  private endHunt(reason: string, pay: number) {
    this.state = 'done'; this.joined = false; this.hold = 0; this.marker.visible = false;
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Treasure Hunt' });
    this.game.bus.emit('toast', { big: reason, small: pay > 0 ? `+${pay} dollars` : 'The treasure is gone for today' });
    this.setHud(''); this.setHint('');
  }
  busy() { return this.joined && this.state === 'active'; }
  stop() {
    this.joined = false;
    if (this.state === 'active') this.endHunt('HUNT CANCELLED', 0);
    else { this.setHud(''); this.setHint(''); }
  }
  private updateHunters(dt: number, t: number) {
    for (let i = 0; i < 12; i++) {
      if (i === 0) { this.placeHunter(0, Math.abs(Math.sin(t * 5 + this.hphase[0])) * 0.05); continue; } // rival is owned by updateRival
      this.htimer[i] -= dt;
      const dx = this.htx[i] - this.hx[i], dz = this.htz[i] - this.hz[i], d = Math.hypot(dx, dz);
      if (d < 0.6 || this.htimer[i] <= 0) {
        const s = SPOTS[i % SPOTS.length];
        this.htx[i] = s.x + (Math.random() - 0.5) * 10; this.htz[i] = s.z + (Math.random() - 0.5) * 10;
        this.htimer[i] = 2 + Math.random() * 3; continue;
      }
      const step = Math.min(d, 1.1 * dt);
      this.hx[i] += (dx / d) * step; this.hz[i] += (dz / d) * step;
      const want = Math.atan2(dx, dz);
      let dy = want - this.hyaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.hyaw[i] += dy * Math.min(1, 4 * dt);
      this.placeHunter(i, Math.abs(Math.sin(t * 5 + this.hphase[i])) * 0.05);
    }
    this.hunters.instanceMatrix.needsUpdate = true;
  }
  private updateRival(dt: number) {
    this.rivalLeft -= dt;
    if (this.rivalAt >= this.rivalRoute.length || this.rivalLeft <= 0) { this.endHunt('A RIVAL DUG IT FIRST!', 0); return; }
    const wp = this.rivalRoute[this.rivalAt];
    const dx = wp.x - this.rx, dz = wp.z - this.rz, d = Math.hypot(dx, dz);
    if (d < 1.2) { this.rivalAt++; return; }
    const speed = 4.5;
    this.rx += (dx / d) * Math.min(d, speed * dt); this.rz += (dz / d) * Math.min(d, speed * dt);
    const want = Math.atan2(dx, dz);
    let dy = want - this.ryaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.ryaw += dy * Math.min(1, 4 * dt);
    this.hx[0] = this.rx; this.hz[0] = this.rz; this.hyaw[0] = this.ryaw;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, pp = g.player.position, tod = g.gfx.timeOfDay;
    if (this.lastTod > tod + 12) this.day++;
    const crossedOpen = this.lastTod < OPEN && tod >= OPEN;
    this.lastTod = tod;
    if (this.state !== 'active' && ((crossedOpen && this.huntDay !== this.day) || (tod >= OPEN && tod < CLOSE && this.huntDay !== this.day))) this.start(true);
    if (this.state === 'active' && tod >= CLOSE) { this.endHunt('THE HUNT ENDED AT 20:00', 0); }
    if (this.state !== 'active') {
      this.group.visible = false; this.marker.visible = false; this.setHint(''); this.setHud('');
      return;
    }
    let nearAny = Math.hypot(pp.x - this.bury.x, pp.z - this.bury.z) <= MAX_DIST;
    for (const s of SPOTS) if (Math.hypot(pp.x - s.x, pp.z - s.z) <= MAX_DIST) nearAny = true;
    this.group.visible = true; // kit stays on camera for the stream; only hunter animation is distance-gated
    const t = g.time;
    if (this.revealed) {
      this.marker.visible = true;
      this.marker.position.set(this.bury.x, this.gy(this.bury.x, this.bury.z) + 0.15, this.bury.z);
      const s = 1 + Math.sin(t * 3) * 0.12; this.marker.scale.set(s, 1, s);
      g.frameBlips.push({ x: this.bury.x, z: this.bury.z, color: '#ffd23f', size: 2.2 });
    }
    for (const c of this.clues) if (!c.found) g.frameBlips.push({ x: SPOTS[c.spot].x, z: SPOTS[c.spot].z, color: '#ffd23f', size: 1.4 });
    this.updateRival(dt);
    if (this.state !== 'active') return;
    if (nearAny) this.updateHunters(dt, t);
    const mm = Math.floor(Math.max(0, this.rivalLeft) / 60), ss = Math.floor(Math.max(0, this.rivalLeft) % 60);
    this.setHud(this.joined ? `TREASURE HUNT  ·  ${this.foundCount}/5 clues  ·  rival digs in ${mm}:${String(ss).padStart(2, '0')}\n${this.revealed ? 'Dig marker shown — hold E 4 s at the gold X' : 'Read and mark posters to reveal the dig spot'}` : '');
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    let acted = false;
    for (const c of this.clues) {
      if (c.found) continue;
      const s = SPOTS[c.spot];
      if (Math.hypot(pp.x - s.x, pp.z - s.z) < 3.2) {
        this.setHint(c.read ? 'E — Mark clue found' : 'E — Read clue poster');
        if (g.input.pressed('KeyE')) {
          if (!c.read) { c.read = true; this.joined = true; g.bus.emit('toast', { big: 'CLUE READ', small: c.text }); }
          else {
            c.found = true; this.foundCount++;
            if (!this.revealed) {
              this.revealed = true;
              g.bus.emit('toast', { big: 'THE DIG SPOT GLINTS!', small: 'Follow the gold marker — hold E 4 s to dig' });
            } else g.bus.emit('toast', { big: 'CLUE MARKED!', small: `${this.foundCount}/5 clues found` });
          }
        }
        acted = true; break;
      }
    }
    if (acted) return;
    if (this.revealed && Math.hypot(pp.x - this.bury.x, pp.z - this.bury.z) < 3.5) {
      if (g.input.down('KeyE')) {
        this.hold += dt;
        this.setHint(`DIGGING… ${this.hold.toFixed(1)}/${DIG_HOLD}s — hold E`);
        if (this.hold >= DIG_HOLD) {
          const mult = this.foundCount >= 5 ? 2 : this.foundCount >= 4 ? 1 : 0.5;
          this.endHunt('TREASURE FOUND!', Math.round((this.treasure * mult) / 10) * 10);
        }
        return;
      }
      this.hold = Math.max(0, this.hold - dt * 2);
      this.setHint(`E (hold ${DIG_HOLD}s) — Dig for treasure · ${this.foundCount}/5 clues`);
      return;
    }
    this.hold = Math.max(0, this.hold - dt * 2);
    this.setHint('');
  }
}
