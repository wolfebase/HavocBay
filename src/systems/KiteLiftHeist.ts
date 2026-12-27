import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -110, CZ = 1940; // east shore, flat sand above the water
const NEAR = 400;
const RUN_SECS = 120;
const PAD_R = 8;
const TETHER = 14;
const SNAP_DIST = 16.5;
const HOOK_R = 5;
const SAFES: { x: number; z: number }[] = [
  { x: -122, z: 1932 }, { x: -98, z: 1932 }, { x: -122, z: 1948 }, { x: -98, z: 1948 },
];
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _mid = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  if (n !== g) g.dispose();
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class KiteLiftHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private restRing!: InstHandle;
  private kite = new THREE.Group();
  private tail = new THREE.Group();
  private safeMesh!: THREE.Mesh;
  private stringMesh!: THREE.Mesh;
  private lampMesh!: THREE.Mesh;
  private stringMat = mats.uniqueBasic({ color: 0xffe08a });
  private lampMat = mats.unique({ color: 0x201408, emissive: 0xffb347, emissiveIntensity: 1 });
  private padRing!: InstHandle;
  private targetRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 11 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 1.9;
  private active = false;
  private hooked = false;
  private idx = 0;
  private landed = 0;
  private timeLeft = 0;
  private snapT = 0;
  private wins = 0;
  private gust = 0; // 0 flat .. 1 full gust
  private climbing = false;
  private lastGustBand = -1;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [this.stringMat, this.lampMat];
  private windCache = { x: 0, z: 0, speed: 1 };
  private kx = CX + 8; private ky = 13; private kz = CZ - 6;
  private kvx = 0; private kvy = 0; private kvz = 0;
  private sx = SAFES[0].x; private sy = 0.8; private sz = SAFES[0].z;
  private swingX = 0.15; private swingZ = -0.1; private swingVX = 0; private swingVZ = 0;
  private tension = 0;
  private lastTensionBand = -1;
  private dropY = -1;

  constructor(private game: Game) {
    (game as any).kiteLiftHeist = this;
    this.group.name = 'kite-lift-heist';
    game.gfx.scene.add(this.group);
    this.live.name = 'kite-lift-heist-live';
    this.live.visible = false;
    game.gfx.scene.add(this.live);
    this.gy = Math.max(0, game.city.heightAt(CX, CZ));
    this.sy = this.gy + 0.8;
    this.build();
    this.restRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.padRing = inst.add('ring', { x: CX, y: this.gy + 0.09, z: CZ, scale: PAD_R, color: 0xffd23f, owner: this.live });
    this.targetRing = inst.add('ring', { x: SAFES[0].x, y: this.gy + 0.09, z: SAFES[0].z, scale: 3.2, color: 0xff8a2a, owner: this.live });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { const s = JSON.parse(localStorage.getItem('havocbay-kite-lift') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false, 'You went down mid-heist'); });
  }

  busy(): boolean { return this.active; }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 16; }

  private build() {
    // At rest: only the KITE sign and its 2.5 m ring on the sand.
    props.add(this.group, 'sign', { x: CX, y: this.gy, z: CZ, text: 'KITE', color: 0x35e0ff });
    // Six PropKit props only, live-only: stall, lamp, floodlight, cones, neon KITE, desk.
    props.add(this.live, 'stall', { x: CX - 13, y: this.gy, z: CZ + 1, rotY: 0.15, text: 'KITE LIFT', color: 0xff8a2a });
    props.add(this.live, 'lamp', { x: CX + 3, y: this.gy, z: CZ + 2 });
    props.add(this.live, 'floodlight', { x: CX + 12, y: this.gy, z: CZ - 4, rotY: -0.4, color: 0x35e0ff });
    props.add(this.live, 'cones', { x: CX - 6, y: this.gy, z: CZ + 10, rotY: Math.PI / 2 });
    props.add(this.live, 'neon', { x: CX, y: this.gy + 4.2, z: CZ - 5, text: 'KITE', color: 0x35e0ff });
    props.add(this.live, 'desk', { x: CX + 6, y: this.gy, z: CZ + 6, rotY: -0.4, text: 'SAFES' });

    const sail = mats.std({ vertexColors: true, roughness: 0.65, side: THREE.DoubleSide });
    const parts: THREE.BufferGeometry[] = [];
    const tri = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, hex: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([ax, ay, az, bx, by, bz, cx, cy, cz]), 3));
      const c = new THREE.Color(hex);
      g.setAttribute('color', new THREE.BufferAttribute(new Float32Array([c.r, c.g, c.b, c.r, c.g, c.b, c.r, c.g, c.b]), 3));
      g.computeVertexNormals();
      parts.push(g);
    };
    // Big diamond sail, front (turquoise/coral) and back (yellow/sea blue), bowed on a ridge.
    tri(0, 3.1, 0.35, -3.3, 0, 0, 0, -2.5, -0.25, 0xff8a2a);
    tri(0, 3.1, 0.35, 0, -2.5, -0.25, 3.3, 0, 0, 0x35e0ff);
    tri(0, 3.1, -0.35, 3.3, 0, 0, 0, -2.5, 0.25, 0xffe08a);
    tri(0, 3.1, -0.35, 0, -2.5, 0.25, -3.3, 0, 0, 0x2a6ab0);
    const bar = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = tint(new THREE.BoxGeometry(w, h, d), hex); g.translate(x, y, z); parts.push(g);
    };
    bar(7.0, 0.14, 0.14, 0, 0, 0, 0x8a6a40);
    bar(0.14, 6.0, 0.14, 0, 0.3, 0, 0x8a6a40);
    bar(0.14, 0.14, 1.0, 0, 3.1, 0, 0x8a6a40);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, sail); mesh.castShadow = false;
      this.kite.add(mesh);
    }
    // Long bow tail: five streaming bows on a line, in its own group so it can wave.
    const tp: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const g = tint(new THREE.BoxGeometry(1.0 - i * 0.08, 0.75, 0.06), i % 2 ? 0xffe08a : 0xff8a2a);
      g.rotateY(i % 2 ? 0.35 : -0.35); g.translate((i % 2 ? 0.35 : -0.35) * i * 0.3, -1.0 - i * 0.95, -0.2 * i); tp.push(g);
      const l = tint(new THREE.BoxGeometry(0.05, 1.0, 0.05), 0xffe08a);
      l.translate((i % 2 ? 0.35 : -0.35) * (i + 0.5) * 0.3, -0.55 - i * 0.95, -0.1 * (i + 1)); tp.push(l);
    }
    const tgeo = mergeGeometries(tp, false);
    tp.forEach((g) => g.dispose());
    if (tgeo) {
      this.myGeos.push(tgeo);
      const tm = new THREE.Mesh(tgeo, sail); tm.castShadow = false;
      this.tail.add(tm);
    }
    this.tail.position.set(0, -2.5, 0);
    this.kite.add(this.tail);
    this.live.add(this.kite);

    // Launch stake + coil of line, one merged static mesh in world coords.
    const sp: THREE.BufferGeometry[] = [];
    const boxAt = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, rz = 0) => {
      const g = tint(new THREE.BoxGeometry(w, h, d), hex);
      if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); g.translate(x, y, z); sp.push(g);
    };
    boxAt(0.22, 2.6, 0.22, CX - 2, this.gy + 1.3, CZ + 3, 0x8a6a40, 0, 0.28);
    boxAt(1.6, 0.14, 0.14, CX - 2.6, this.gy + 2.2, CZ + 3, 0x6b4a2e, 0, 0.28);
    boxAt(0.9, 0.35, 0.9, CX - 2, this.gy + 0.18, CZ + 3, 0xb09a6a);
    for (let i = 0; i < 3; i++) {
      const t = tint(new THREE.TorusGeometry(0.55, 0.09, 6, 20), i % 2 ? 0xffe08a : 0xd8c49a);
      t.rotateX(Math.PI / 2); t.translate(CX + 2.5, this.gy + 0.12 + i * 0.16, CZ + 4); sp.push(t);
    }
    boxAt(1.4, 0.08, 0.08, CX + 3.2, this.gy + 0.25, CZ + 4.4, 0xffe08a, 0, -0.5);
    const sgeo = mergeGeometries(sp, false);
    sp.forEach((g) => g.dispose());
    if (sgeo) {
      this.myGeos.push(sgeo);
      const mesh = new THREE.Mesh(sgeo, sail); mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.live.add(mesh);
    }

    // Small shore cart: bed, wheels, handle, crate, and a pulsing lamp on a post.
    const cart = new THREE.Group();
    cart.name = 'kite-shore-cart';
    cart.position.set(CX + 5, this.gy, CZ + 5); cart.rotation.y = -0.5;
    const cp: THREE.BufferGeometry[] = [];
    const cbar = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = tint(new THREE.BoxGeometry(w, h, d), hex); g.translate(x, y, z); cp.push(g);
    };
    cbar(2.4, 0.22, 1.4, 0, 0.6, 0, 0x35e0ff);
    cbar(2.2, 0.5, 1.2, 0, 0.45, 0, 0x8a6a40);
    cbar(1.1, 0.7, 0.9, -0.3, 1.1, 0, 0xff8a2a);
    cbar(0.12, 1.0, 0.12, 1.2, 1.0, -0.5, 0x8a6a40);
    cbar(0.12, 1.0, 0.12, 1.2, 1.0, 0.5, 0x8a6a40);
    cbar(0.7, 0.12, 1.1, 1.45, 1.45, 0, 0x8a6a40);
    for (const wx of [-0.9, 0.9]) for (const wz of [-0.85, 0.85]) {
      const w = tint(new THREE.CylinderGeometry(0.34, 0.34, 0.12, 12), 0x22262b);
      w.rotateX(Math.PI / 2); w.translate(wx, 0.34, wz); cp.push(w);
    }
    const cgeo = mergeGeometries(cp, false);
    cp.forEach((g) => g.dispose());
    if (cgeo) {
      this.myGeos.push(cgeo);
      const cm = new THREE.Mesh(cgeo, sail); cm.castShadow = false; cm.matrixAutoUpdate = false; cm.updateMatrix();
      cart.add(cm);
    }
    const post = tint(new THREE.CylinderGeometry(0.06, 0.06, 1.9, 8), 0x8a6a40);
    post.translate(-1.1, 1.0, -0.5);
    this.myGeos.push(post);
    const pm = new THREE.Mesh(post, sail); pm.castShadow = false;
    cart.add(pm);
    const lgeo = new THREE.SphereGeometry(0.22, 12, 10);
    this.myGeos.push(lgeo);
    this.lampMesh = new THREE.Mesh(lgeo, this.lampMat);
    this.lampMesh.position.set(-1.1, 2.05, -0.5); this.lampMesh.castShadow = false;
    cart.add(this.lampMesh);
    this.live.add(cart);

    // The one safe: steel box, lid trim, dial and handle, merged vertex-coloured.
    const sg: THREE.BufferGeometry[] = [];
    const sbar = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = tint(new THREE.BoxGeometry(w, h, d), hex); g.translate(x, y, z); sg.push(g);
    };
    sbar(1.3, 1.05, 0.9, 0, 0.53, 0, 0x39506a);
    sbar(1.4, 0.12, 1.0, 0, 1.1, 0, 0xd8a02a);
    sbar(1.4, 0.1, 1.0, 0, 0.06, 0, 0x22262b);
    sbar(0.5, 0.4, 0.08, 0, 0.65, 0.48, 0x8a9299);
    sbar(0.7, 0.12, 0.12, 0, 0.35, 0.5, 0xd8dbe0);
    const safeGeo = mergeGeometries(sg, false);
    sg.forEach((g) => g.dispose());
    if (safeGeo) {
      this.myGeos.push(safeGeo);
      const safeMat = mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.6 });
      this.safeMesh = new THREE.Mesh(safeGeo, safeMat); this.safeMesh.castShadow = false;
      this.live.add(this.safeMesh);
    }
    const strGeo = new THREE.CylinderGeometry(0.03, 0.03, 1, 5);
    this.myGeos.push(strGeo);
    this.stringMesh = new THREE.Mesh(strGeo, this.stringMat);
    this.stringMesh.castShadow = false; this.stringMesh.visible = false;
    this.live.add(this.stringMesh);
  }

  private wind() {
    const w = (this.game as any).weather;
    if (w && w.wind && typeof w.wind.x === 'number' && typeof w.wind.z === 'number') {
      this.windCache.x = w.wind.x; this.windCache.z = w.wind.z;
      this.windCache.speed = Math.hypot(w.wind.x, w.wind.z) || 1;
    } else {
      const a = 0.7 + Math.sin(this.game.time * 0.11) * 0.35;
      this.windCache.x = Math.cos(a) * 3.2; this.windCache.z = Math.sin(a) * 3.2; this.windCache.speed = 3.2;
    }
  }

  private start() {
    if (this.active || !this.openHours()) return;
    this.active = true; this.live.visible = true; this.hooked = false; this.idx = 0; this.landed = 0;
    this.timeLeft = RUN_SECS; this.snapT = 0; this.dropY = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'kite-lift-heist', text: 'Lift 4 safes - work lifts in a gust for double' });
    this.game.hud.toast('KITE LIFT HEIST', 'Hook a safe, hold the string taut, work the lift in a GUST for double pay');
    this.parkSafe();
    this.tryAudio('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private parkSafe() {
    const s = SAFES[this.idx];
    this.sx = s.x; this.sz = s.z; this.sy = this.gy + 0.8; this.hooked = false;
    this.targetRing.set(s.x, this.gy + 0.09, s.z, 3.2);
  }

  private hook() {
    if (!this.active || this.hooked || this.dropY > 0) return;
    this.hooked = true;
    this.swingX = 0.1; this.swingZ = -0.05; this.swingVX = 0; this.swingVZ = 0;
    this.tryAudio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  // Gust Lift: worked while the kite is climbing (gust) pays double; a flat lift costs 10 s.
  private tryLift() {
    if (!this.active || !this.hooked) return;
    const nearPad = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < PAD_R + 3;
    const taut = this.tension > 0.62 && this.tension < 1.15;
    if (!nearPad || !taut) return;
    this.land(this.climbing || this.gust > 0.6);
  }

  private land(gustLift: boolean) {
    this.landed++;
    const pay = gustLift ? PAY.job * 2 : PAY.job;
    this.game.bus.emit('cash', { amount: pay, reason: gustLift ? 'kite gust lift' : 'kite-lift safe' });
    this.tryAudio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    if (gustLift) this.game.hud.toast(`GUST LIFT ${this.landed}/4`, `Kite climbing - double, +${pay} dollars`);
    else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast(`FLAT LIFT ${this.landed}/4`, `+${pay} dollars - flat lift costs 10 s`);
    }
    if (this.landed >= 4) {
      this.active = false; this.hooked = false; this.live.visible = false;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'kite-lift heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'kite-lift-heist' });
      this.game.hud.toast('HEIST BANKED', `All 4 safes - +${PAY.heist} dollars`);
      this.wins++;
      try { localStorage.setItem('havocbay-kite-lift', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
    } else {
      this.idx++;
      this.parkSafe();
    }
  }

  private snap() {
    this.hooked = false; this.snapT = 0;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.dropY = this.sy;
    (this.game as any).wanted?.addHeat(15);
    this.game.bus.emit('crime', { kind: 'kite-string-snap', heat: 0, position: this.game.player.position.clone() });
    this.game.hud.toast('STRING SNAPPED', '-10 s and +15 heat - re-hook the safe');
    this.tryAudio('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  private stop(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.hooked = false; this.live.visible = false; this.dropY = -1;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'kite-lift-heist' });
    if (!ok) this.game.hud.toast('HEIST OVER', why);
    this.parkSafe();
  }

  private tryAudio(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ }
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.active) return;
    const p = this.game.player.position;
    const dx = p.x - CX, dz = p.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return;
    const d = Math.min(dt, 0.05);
    this.wind();
    const g0 = Math.sin(this.game.time * 0.55);
    this.gust = g0 > 0 ? g0 * g0 : 0;
    const ws = this.windCache.speed * (0.8 + this.gust * 0.5);
    // Kite climbs only in a gust: target height rises ~13 m at gust peak.
    const reach = 7 + ws * 1.1;
    const tx = p.x + (this.windCache.x / (ws || 1)) * reach;
    const tz = p.z + (this.windCache.z / (ws || 1)) * reach;
    const ty = this.gy + 9 + this.gust * 13 + ws * 0.2 + Math.sin(this.game.time * 0.8) * 0.8;
    this.kvx += ((tx - this.kx) * 3 - this.kvx * 2.2) * d;
    this.kvy += ((ty - this.ky) * 3 - this.kvy * 2.2) * d;
    this.kvz += ((tz - this.kz) * 3 - this.kvz * 2.2) * d;
    this.kx += this.kvx * d; this.ky += this.kvy * d; this.kz += this.kvz * d;
    this.climbing = this.kvy > 1.0;
    this.tension = Math.hypot(this.kx - p.x, this.kz - p.z) / TETHER;
    if (this.hooked) {
      this.swingVX += (-this.swingX * 22 - this.swingVX * 1.6 + (this.kvx * 0.25 + this.windCache.x * 0.12)) * d;
      this.swingVZ += (-this.swingZ * 22 - this.swingVZ * 1.6 + (this.kvz * 0.25 + this.windCache.z * 0.12)) * d;
      this.swingX += this.swingVX * d; this.swingZ += this.swingVZ * d;
      const taut = this.tension > 0.62 && this.tension < 1.15;
      const nearPad = Math.hypot(p.x - CX, p.z - CZ) < PAD_R + 4;
      const stringLen = 8.5;
      this.sx = this.kx + Math.sin(this.swingX) * stringLen;
      this.sz = this.kz + Math.sin(this.swingZ) * stringLen;
      const wantY = taut && nearPad ? this.gy + 1.6 : this.gy + 3.2 + ws * 0.4 - this.gust * 1.2;
      this.sy += (wantY - this.sy) * Math.min(1, d * (taut && nearPad ? 1.6 : 0.7));
      if (this.tension > SNAP_DIST / TETHER) {
        this.snapT += d;
        if (this.snapT > 0.4) this.snap();
      } else this.snapT = 0;
    } else if (this.dropY > 0) {
      this.dropY = Math.max(this.gy + 0.8, this.dropY - 9 * d);
      this.sy = this.dropY;
      if (this.dropY <= this.gy + 0.8) { this.dropY = -1; this.targetRing.set(this.sx, this.gy + 0.09, this.sz, 3.2); }
    } else if (!this.active) {
      this.sx = SAFES[this.idx].x; this.sz = SAFES[this.idx].z; this.sy = this.gy + 0.8;
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.live.visible = near && this.active;
    if (!near) { this.setHud(''); return; }
    if (!this.active) {
      this.setHud('');
      const p0 = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && this.game.gfx.timeOfDay >= 11 && this.game.gfx.timeOfDay < 16 && Math.hypot(p0.x - CX, p0.z - CZ) < 6) {
        (this.game as any).interact?.offer({
          id: 'kite-lift-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start the kite heist - 4 safes, ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      this.game.frameBlips.push(this.blip);
      return;
    }
    const t = this.game.time;
    this.lampMat.emissiveIntensity = 0.9 + 0.8 * (0.5 + 0.5 * Math.sin(t * 4)) + this.gust * 1.4;
    this.tail.rotation.x = Math.sin(t * 3.1) * (0.18 + this.gust * 0.3);
    this.tail.rotation.z = Math.sin(t * 2.3 + 1) * (0.22 + this.gust * 0.25);
    const gustBand = this.gust > 0.6 ? 1 : 0;
    if (gustBand !== this.lastGustBand) {
      this.lastGustBand = gustBand;
      this.padRing.setColor(gustBand ? 0x35e0ff : 0xffd23f);
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.stop(false, 'The wind died - out of time'); this.setHud(''); return; }
      const band = this.tension < 0.62 ? 0 : this.tension < 1.15 ? 1 : 2;
      if (band !== this.lastTensionBand) {
        this.lastTensionBand = band;
        this.stringMat.color.setHex(band === 1 ? 0x7dff8a : band === 2 ? 0xff5544 : 0xffe08a);
      }
      if (this.hooked) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; }
      else { this.blip.x = this.sx; this.blip.z = this.sz; this.blip.color = '#ff8a2a'; }
      this.game.frameBlips.push(this.blip);
      if (!this.hooked && this.dropY < 0 && onFoot && Math.hypot(p.x - this.sx, p.z - this.sz) < HOOK_R) {
        (this.game as any).interact?.offer({
          id: 'kite-lift-hook', x: this.sx, y: 1, z: this.sz, r: HOOK_R, priority: 3,
          label: 'Hook the safe to the string', act: () => this.hook(),
        });
      }
      if (this.hooked && onFoot) {
        const nearPad = Math.hypot(p.x - CX, p.z - CZ) < PAD_R + 3;
        const taut = this.tension > 0.62 && this.tension < 1.15;
        if (nearPad && taut) {
          (this.game as any).interact?.offer({
            id: 'kite-lift-work', x: CX, y: 1, z: CZ, r: PAD_R + 3, priority: 4,
            label: this.climbing || this.gust > 0.6 ? 'Work GUST lift - double pay' : 'Work lift - flat, -10 s',
            act: () => this.tryLift(),
          });
        }
      }
      const state = this.climbing ? 'GUST - work it now!' : this.hooked
        ? (band === 1 ? 'TAUT - hold it here' : band === 2 ? 'STRAINING - walk back!' : 'SLACK - walk downwind')
        : 'Find the next safe';
      this.setHud(`KITE LIFT ${this.landed}/4 - ${Math.ceil(this.timeLeft)}s - ${state}`);
    }
    this.kite.position.set(this.kx, this.ky, this.kz);
    this.kite.rotation.y = Math.atan2(this.kvx, this.kvz);
    this.kite.rotation.z = Math.max(-0.25, Math.min(0.25, this.swingX * 0.4));
    if (this.safeMesh) {
      this.safeMesh.position.set(this.sx, this.sy, this.sz);
      this.safeMesh.rotation.y = Math.atan2(this.swingX, this.swingZ);
    }
    if (this.hooked && this.stringMesh) {
      this.stringMesh.visible = true;
      _v.set(p.x, 1.4, p.z);
      _mid.set(this.sx, this.sy + 1.1, this.sz);
      _dir.subVectors(_mid, _v);
      const len = Math.max(0.1, _dir.length());
      _mid.addVectors(_v, _mid).multiplyScalar(0.5);
      _q.setFromUnitVectors(_up, _dir.normalize());
      _m2.makeRotationFromQuaternion(_q);
      _m.makeScale(1, len, 1).premultiply(_m2);
      _m.setPosition(_mid.x, _mid.y, _mid.z);
      this.stringMesh.matrixAutoUpdate = false;
      this.stringMesh.matrix.copy(_m);
    } else if (this.stringMesh) this.stringMesh.visible = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, hooked: this.hooked, landed: this.landed, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), tension: +this.tension.toFixed(2), gust: +this.gust.toFixed(2), climbing: this.climbing, wins: this.wins };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    this.padRing.remove();
    this.targetRing.remove();
    this.restRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.live);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    delete (this.game as any).kiteLiftHeist;
  }
}
