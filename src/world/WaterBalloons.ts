/**
 * S536 - Water-balloon ambush. Toy over the existing z = 0 avenue only,
 * 11:00-17:00 daily. One BALLOON front on the north pavement at 24, 12
 * (9 m east of the PLANE sign) sells a 6-balloon pouch for PAY.petty; the
 * stall itself is shown only while a pouch run is live. Throw with the
 * mouse or KeyQ: lobbed balloons burst on a ped (they shake off, flee)
 * or on the ground, spraying one pooled Points splash. Six soaks in
 * 60 s pays PAY.job; soaking a police car raises wanted by one star.
 * One merged stall mesh, one balloon InstancedMesh, one Points draw.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { PAY } from '../systems/Bank';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';

const OPEN = 11, CLOSE = 17, POUCH_SIZE = 6, CHALLENGE_TIME = 60, NEED_SOAKS = 6;
const MAX_DIST = 600, SPLASH_N = 600, MAX_FLY = 6;
const STALL_X = [24]; // one front on the z = 0 pavement, 9 m east of the PLANE sign at x = 15
const STALL_Z = 12;
const BALLOON_COLOURS = [0xff4d6d, 0x3fa9f5, 0xffd23f, 0x5ad66a, 0xff8a3d, 0x9a5ad8];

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
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0) {
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

interface Fly { active: boolean; x: number; y: number; z: number; vx: number; vy: number; vz: number; spin: number; }

export class WaterBalloons implements System {
  static anchor = { x: 24, z: STALL_Z, r: 80 }; // the one BALLOON front on the pavement
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private frontRing!: InstHandle;
  private balloons!: THREE.InstancedMesh;
  private splash!: THREE.Points;
  private sPos!: THREE.BufferAttribute;
  private sVel = new Float32Array(SPLASH_N * 3);
  private sLife = new Float32Array(SPLASH_N);
  private sHead = 0;
  private fly: Fly[] = [];
  private pouch = 0;
  private soaked = 0;
  private firstSoakAt = -1;
  private lastSoakAt = new Map<object, number>();
  private throwCd = 0;
  private day = 0;
  private prevHour = -1;
  private hintEl: HTMLDivElement;
  private lastHint = '';
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3(1, 1, 1);
  private up = new THREE.Vector3(0, 1, 0);

  constructor(private game: Game) {
    (game as any).waterBalloons = this;
    this.group.name = 'water-balloons';
    this.group.visible = false;
    this.runGroup.name = 'water-balloons-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.hintEl = document.createElement('div');
    this.hintEl.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bfeaff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center;white-space:nowrap';
    try { game.hud.region('bc').appendChild(this.hintEl); } catch { (document.getElementById('ui') ?? document.body).appendChild(this.hintEl); }
    // At rest: only the BALLOON sign and a 2.5 m ring at 24, 12. The stall and
    // flying balloons live in runGroup, shown only while a pouch run is live.
    props.add(this.group, 'sign', { x: STALL_X[0], z: STALL_Z + 1.5, rotY: Math.PI, text: 'BALLOON', color: 0x3fa9f5 });
    this.frontRing = inst.add('ring', { x: STALL_X[0], y: 0.06, z: STALL_Z, scale: 2.5, color: 0x3fa9f5, owner: this.group });
    this.buildStalls();
    this.buildBalloons();
    this.buildSplash();
    for (let i = 0; i < MAX_FLY; i++) this.fly.push({ active: false, x: 0, y: -50, z: 0, vx: 0, vy: 0, vz: 0, spin: 0 });
  }

  dispose() {
    this.frontRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose(); });
    this.hintEl.remove();
    delete (this.game as any).waterBalloons;
  }

  debug() {
    return { active: this.inWindow(), visible: this.group.visible, pouch: this.pouch, soaked: this.soaked };
  }

  private inWindow() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }

  private buildStalls() {
    const parts: THREE.BufferGeometry[] = [];
    const rng = mulberry32(536);
    for (const cx of STALL_X) {
      const gy = 0.18;
      // counter, canopy posts + slanted canopy, buckets, crates, sign board
      part(parts, new THREE.BoxGeometry(4.2, 0.9, 1.4), 0xe84a4a, cx, gy + 0.45, STALL_Z);
      part(parts, new THREE.BoxGeometry(4.4, 0.12, 1.6), 0xffd23f, cx, gy + 0.96, STALL_Z);
      for (const dx of [-1.9, 1.9]) for (const dz of [-0.6, 0.6]) part(parts, new THREE.CylinderGeometry(0.06, 0.06, 2.6, 6), 0x8a6a42, cx + dx, gy + 1.3, STALL_Z + dz);
      part(parts, new THREE.BoxGeometry(5.2, 0.08, 2.2), 0x3fa9f5, cx, gy + 2.62, STALL_Z, 0, -0.16);
      part(parts, new THREE.BoxGeometry(1.8, 0.7, 0.12), 0xffd23f, cx, gy + 1.9, STALL_Z - 1.05);
      part(parts, new THREE.BoxGeometry(1.5, 0.5, 0.06), 0x222831, cx, gy + 1.9, STALL_Z - 0.97);
      part(parts, new THREE.CylinderGeometry(0.42, 0.36, 0.6, 10), 0x3fa9f5, cx - 1.2, gy + 1.3, STALL_Z + 0.3);
      part(parts, new THREE.CylinderGeometry(0.42, 0.36, 0.6, 10), 0xff4d6d, cx + 1.2, gy + 1.3, STALL_Z + 0.3);
      part(parts, new THREE.BoxGeometry(0.8, 0.6, 0.8), 0x8a6a42, cx - 2.4, gy + 0.3, STALL_Z + 0.4);
      part(parts, new THREE.BoxGeometry(0.8, 0.6, 0.8), 0xa87a3d, cx + 2.4, gy + 0.3, STALL_Z - 0.4);
      // balloon cluster bobbing on a string above the counter
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + rng() * 0.4;
        part(parts, new THREE.SphereGeometry(0.24, 10, 8), BALLOON_COLOURS[i], cx + Math.cos(a) * 0.9, gy + 1.65 + (i % 2) * 0.12, STALL_Z + Math.sin(a) * 0.35);
        part(parts, new THREE.CylinderGeometry(0.015, 0.015, 0.5, 4), 0xeeeeee, cx + Math.cos(a) * 0.9, gy + 1.25, STALL_Z + Math.sin(a) * 0.35);
      }
    }
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'water-balloon-stalls';
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    this.runGroup.add(mesh);
  }

  private buildBalloons() {
    const geo = new THREE.SphereGeometry(0.22, 10, 8);
    this.balloons = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.35 }), MAX_FLY);
    this.balloons.name = 'water-balloon-flyers';
    this.balloons.frustumCulled = false;
    this.balloons.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const c = new THREE.Color();
    for (let i = 0; i < MAX_FLY; i++) { c.setHex(BALLOON_COLOURS[i % BALLOON_COLOURS.length]); this.balloons.setColorAt(i, c); this.setBalloon(i, 0, -50, 0, 0); }
    if (this.balloons.instanceColor) this.balloons.instanceColor.needsUpdate = true;
    this.runGroup.add(this.balloons);
  }

  private buildSplash() {
    const geo = new THREE.BufferGeometry();
    const arr = new Float32Array(SPLASH_N * 3);
    for (let i = 0; i < SPLASH_N; i++) arr[i * 3 + 1] = -50;
    this.sPos = new THREE.BufferAttribute(arr, 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.sPos);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 900);
    this.splash = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xbfeaff, size: 0.16, transparent: true, opacity: 0.9, depthWrite: false }));
    this.splash.name = 'water-balloon-splash';
    this.splash.frustumCulled = false;
    this.splash.renderOrder = 5;
    this.splash.visible = false;
    this.group.add(this.splash);
  }

  private setBalloon(i: number, x: number, y: number, z: number, scale: number) {
    this.v.set(x, y, z); this.q.setFromAxisAngle(this.up, i * 1.7);
    this.m.compose(this.v, this.q, this.s.set(scale, scale, scale));
    this.balloons.setMatrixAt(i, this.m);
  }

  private burst(i: Fly) {
    i.active = false;
    this.splashAt(i.x, i.y, i.z);
    const g = this.game;
    const now = g.time;
    const peds: any[] = (g as any).pedestrians?.peds ?? [];
    let hitPed = false;
    for (const p of peds) {
      if (!p.alive) continue;
      const dx = p.position.x - i.x, dz = p.position.z - i.z;
      if (dx * dx + dz * dz > 2.25) continue;
      const last = this.lastSoakAt.get(p) ?? -99;
      if (now - last < 4) continue;
      this.lastSoakAt.set(p, now);
      hitPed = true;
      const len = Math.hypot(dx, dz) || 1;
      p.fx = dx / len; p.fz = dz / len; p.timer = 3.5; p.state = 'flee'; p.mode = 'ring';
      try { g.bus.emit('bark', { text: 'SPLASHED!', position: p.position.clone().setY(p.position.y + 1.8) }); } catch { /* bark optional */ }
    }
    if (hitPed) {
      if (this.firstSoakAt < 0) this.firstSoakAt = now;
      this.soaked++;
      g.bus.emit('toast', { big: 'SOAKED!', small: `${this.soaked}/${NEED_SOAKS} in ${CHALLENGE_TIME} s - click to throw` });
      if (this.soaked >= NEED_SOAKS && now - this.firstSoakAt <= CHALLENGE_TIME) {
        this.soaked = 0; this.firstSoakAt = -1;
        g.bus.emit('cash', { amount: PAY.job, reason: 'water-balloon ambush' });
        g.bus.emit('toast', { big: 'STREET SOAKED!', small: `+${PAY.job} dollars - the avenue is soaked` });
      }
    }
    // soaking a police car in the blast radius raises wanted by one star
    for (const veh of g.vehicles) {
      if (veh.kind !== 'police') continue;
      if (Math.hypot(veh.position.x - i.x, veh.position.z - i.z) < 12) {
        try { g.wanted?.addHeat?.(100); } catch { /* wanted optional */ }
        g.bus.emit('toast', { big: 'COP SOAKED!', small: 'Wanted +1 star' });
        break;
      }
    }
  }

  private splashAt(x: number, y: number, z: number) {
    for (let k = 0; k < 28; k++) {
      const i = this.sHead; this.sHead = (this.sHead + 1) % SPLASH_N;
      const a = Math.random() * Math.PI * 2, r = 1.2 + Math.random() * 2.6;
      this.sPos.setXYZ(i, x, y, z);
      this.sVel[i * 3] = Math.cos(a) * r; this.sVel[i * 3 + 1] = 2.5 + Math.random() * 3.5; this.sVel[i * 3 + 2] = Math.sin(a) * r;
      this.sLife[i] = 0.45 + Math.random() * 0.35;
    }
    this.sPos.needsUpdate = true;
    this.splash.visible = true;
  }

  private buy() {
    const g = this.game;
    if (g.player.cash < PAY.petty) { g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Pouch is ${PAY.petty} dollars` }); return; }
    g.bus.emit('cash', { amount: -PAY.petty, reason: 'water-balloon pouch' });
    this.pouch = POUCH_SIZE; this.soaked = 0; this.firstSoakAt = -1;
    g.bus.emit('toast', { big: 'POUCH READY!', small: `6 balloons - click or Q to throw, soak ${NEED_SOAKS} in ${CHALLENGE_TIME} s` });
  }

  private throwBalloon() {
    if (this.pouch <= 0 || this.throwCd > 0) return;
    const g = this.game;
    const p = g.player.position;
    const f = g.player.facing;
    const slot = this.fly.findIndex((b) => !b.active);
    if (slot < 0) return;
    const b = this.fly[slot];
    b.active = true;
    b.x = p.x + Math.sin(f) * 0.6; b.y = p.y + 1.6; b.z = p.z + Math.cos(f) * 0.6;
    b.vx = Math.sin(f) * 9; b.vz = Math.cos(f) * 9; b.vy = 6; b.spin = (Math.random() - 0.5) * 4;
    this.pouch--; this.throwCd = 0.35;
  }

  private showHint(s: string) {
    if (s !== this.lastHint) { this.lastHint = s; this.hintEl.textContent = s; this.hintEl.style.opacity = s ? '1' : ''; }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    const hour = g.gfx.timeOfDay;
    if (this.prevHour >= 0 && this.prevHour > 12 && hour < 12) { this.day++; this.pouch = 0; this.soaked = 0; this.firstSoakAt = -1; }
    this.prevHour = hour;
    if (this.throwCd > 0) this.throwCd -= dt;
    // distance to the z = 0 avenue segment (cheap: clamp x, z is 0)
    const cam = g.gfx.camera.position;
    const nearX = Math.max(STALL_X[0], Math.min(STALL_X[STALL_X.length - 1], cam.x));
    const distSeg = Math.hypot(cam.x - nearX, cam.z);
    const open = this.inWindow();
    this.group.visible = distSeg < MAX_DIST; // sign + ring stay up; hours gate the offers and throws
    this.runGroup.visible = open && this.pouch > 0; // stall / balloons only while a pouch run is live
    if (!this.group.visible) { this.runGroup.visible = false; this.showHint(''); return; }
    const p = g.player.position;
    const onFoot = !g.player.vehicle && !g.dead;

    // stall offers (one per nearby stall, only while open)
    if (onFoot) {
      for (const sx of STALL_X) {
        const dx = p.x - sx, dz = p.z - STALL_Z;
        if (dx * dx + dz * dz < 16) {
          const inter = (g as any).interact;
          if (inter && typeof inter.offer === 'function') {
            inter.offer(this.pouch > 0
              ? { id: 'balloon-pouch-full', x: sx, y: 1.2, z: STALL_Z, r: 4, priority: 2, label: `Pouch loaded - ${this.pouch} balloons`, act: () => {} }
              : { id: `balloon-pouch-${sx}`, x: sx, y: 1.2, z: STALL_Z, r: 4, priority: 4, label: `Water-balloon pouch - ${PAY.petty} dollars`, act: () => this.buy() });
          }
          break;
        }
      }
    }
    if (onFoot && open && (g.input.mousePressed[0] || g.input.pressed('KeyQ'))) this.throwBalloon();
    if (this.firstSoakAt >= 0 && g.time - this.firstSoakAt > CHALLENGE_TIME) { this.soaked = 0; this.firstSoakAt = -1; }

    // fly the balloons
    let anyFly = false;
    for (let i = 0; i < this.fly.length; i++) {
      const b = this.fly[i];
      if (!b.active) { this.setBalloon(i, 0, -50, 0, 0); continue; }
      anyFly = true;
      b.vy -= 9.8 * dt;
      b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
      this.setBalloon(i, b.x, b.y, b.z, 1);
      // burst on a nearby ped or when it hits the ground
      const peds: any[] = (g as any).pedestrians?.peds ?? [];
      let nearPed = false;
      for (const ped of peds) {
        if (!ped.alive) continue;
        const dx = ped.position.x - b.x, dz = ped.position.z - b.z;
        if (dx * dx + dz * dz < 1.0 && b.y < 2.2) { nearPed = true; break; }
      }
      if (nearPed || b.y <= 0.25) this.burst(b);
    }
    if (anyFly) this.balloons.instanceMatrix.needsUpdate = true;

    // splash droplets
    let splashAlive = false;
    for (let i = 0; i < SPLASH_N; i++) {
      if (this.sLife[i] <= 0) continue;
      splashAlive = true;
      this.sLife[i] -= dt;
      if (this.sLife[i] <= 0) { this.sPos.setXYZ(i, 0, -50, 0); continue; }
      this.sVel[i * 3 + 1] -= 9.8 * dt;
      this.sPos.setXYZ(i, this.sPos.getX(i) + this.sVel[i * 3] * dt, this.sPos.getY(i) + this.sVel[i * 3 + 1] * dt, this.sPos.getZ(i) + this.sVel[i * 3 + 2] * dt);
      if (this.sPos.getY(i) < 0.1) this.sLife[i] = 0;
    }
    if (splashAlive) this.sPos.needsUpdate = true;
    this.splash.visible = splashAlive;

    this.showHint(onFoot && this.pouch > 0
      ? `BALLOONS ${this.pouch} - click / Q to throw - SOAKED ${this.soaked}/${NEED_SOAKS}`
      : open ? 'Water-balloon stalls open 11:00-17:00' : '');
  }
}
