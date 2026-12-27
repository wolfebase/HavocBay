/**
 * S189 — The Shark Cage Dive. A steel cage hangs from a buoy off the beach
 * at (320, 780), beside the sunken wreck. Press E at the pier gantry
 * (414, 662) for 25 dollars (08:00–20:00, clear water only) and steer the
 * cage with W/S/A/D, Space up / C down. Air lasts 4 real minutes.
 * Press E to start a bait feed: 3 presses in the green zone of the sweep
 * bar bring a shark to the window for 50 dollars. Press E while a shark
 * is within 4 m of the window to photograph it (+25 dollars, 3 per dive).
 * Surface shallow at the gantry to bank the haul; running dry loses it.
 * Draws: static kit, cage, sharks, kelp (4 draws). Procedural shark/cage.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Assets } from '../render/Assets';

const GANTRY = { x: 414, z: 662 }; // own berth: (262, 640) is the ferry's
const HOME = { x: 414, z: 676 };
const CAGE = { x: 320, z: 780 };
const SEA = -0.6;
const START = 8, END = 20, COST = 25, AIR_MAX = 240, MAX_DEPTH = 14;
const N_SHARKS = 3, N_KELP = 48, RANGE = 115;
const GREEN_LO = 0.45, GREEN_HI = 0.62, BAIT_HITS = 3, BAIT_TIME = 20, MAX_PHOTOS = 3;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function mergeSafe(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const valid = parts.filter((g) => !!g && g.attributes.position && g.attributes.position.count > 0);
  if (!valid.length) return new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  try {
    const merged = mergeGeometries(valid.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    if (merged && merged.attributes.position) return merged;
  } catch { /* fall through */ }
  return valid[0];
}

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function box(x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0, rx = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return paint(g, hex);
}

function cyl(x: number, y: number, z: number, r0: number, r1: number, h: number, hex: number, seg = 10, axis: 'x' | 'y' | 'z' = 'y'): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r0, h, seg);
  if (axis === 'z') g.rotateX(Math.PI / 2);
  if (axis === 'x') g.rotateZ(Math.PI / 2);
  g.translate(x, y, z);
  return paint(g, hex);
}

export class SharkCage implements System {
  private root = new THREE.Group();
  private cage = new THREE.Group();
  private cageLight!: THREE.PointLight;
  private sharks!: THREE.InstancedMesh;
  private kelp!: THREE.InstancedMesh;
  private panel: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private hint: HTMLDivElement;
  private bar: HTMLDivElement;
  private barMarker: HTMLDivElement;
  private lastBody = '';
  private lastHint = '';
  private diving = false;
  private pos = new THREE.Vector3(CAGE.x, SEA - 7.4, CAGE.z);
  private yaw = Math.atan2(CAGE.x - HOME.x, CAGE.z - HOME.z);
  private air = AIR_MAX;
  private haul = 0;
  private fed = 0;
  private photos = 0;
  private diveNo = 0;
  private t = 0;
  private baiting = false;
  private baitHits = 0;
  private baitTime = 0;
  private sweep = 0;
  private sweepDir = 1;
  private photoCd = 0;
  private attractIdx = -1;
  private attractT = 0;
  private kelpX = new Float32Array(N_KELP);
  private kelpZ = new Float32Array(N_KELP);
  private kelpY = new Float32Array(N_KELP);
  private kelpH = new Float32Array(N_KELP);
  private kelpPh = new Float32Array(N_KELP);
  private shCX = new Float32Array(N_SHARKS);
  private shCZ = new Float32Array(N_SHARKS);
  private shR = new Float32Array(N_SHARKS);
  private shA = new Float32Array(N_SHARKS);
  private shSp = new Float32Array(N_SHARKS);
  private shDepth = new Float32Array(N_SHARKS);
  private shPh = new Float32Array(N_SHARKS);
  private shPX = new Float32Array(N_SHARKS);
  private shPZ = new Float32Array(N_SHARKS);
  private shPY = new Float32Array(N_SHARKS);
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).sharkCage = this;
    this.buildStaticKit();
    this.buildCage();
    this.buildLife();
    this.root.add(this.cage);
    this.game.gfx.scene.add(this.root);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:18px;top:96px;z-index:40;pointer-events:none;font-family:"Bebas Neue",sans-serif;color:#dff4ff;text-shadow:0 2px 8px #000;background:rgba(2,24,38,.55);border:1px solid rgba(120,220,255,.5);border-radius:8px;padding:8px 12px;display:none;min-width:240px';
    this.panel.innerHTML = '<div style="font-size:20px;letter-spacing:2px;color:#7fe3ff">SHARK CAGE</div><div id="sc-body" style="font-size:16px;letter-spacing:1px"></div><div style="height:8px;background:rgba(255,255,255,.15);border-radius:4px;margin-top:6px;overflow:hidden"><div id="sc-fill" style="height:100%;width:100%;background:linear-gradient(90deg,#39d0ff,#7ff5c8);transition:width .2s"></div></div>';
    document.body.appendChild(this.panel);
    this.pBody = this.panel.querySelector('#sc-body')!;
    this.pFill = this.panel.querySelector('#sc-fill')!;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:118px;transform:translateX(-50%);z-index:40;pointer-events:none;font-family:"Bebas Neue",sans-serif;font-size:20px;letter-spacing:2px;color:#ffe9a8;text-shadow:0 2px 8px #000;opacity:0;transition:opacity .2s';
    document.body.appendChild(this.hint);
    this.bar = document.createElement('div');
    this.bar.style.cssText = 'position:fixed;left:50%;bottom:152px;transform:translateX(-50%);z-index:40;pointer-events:none;width:320px;height:16px;background:rgba(2,24,38,.7);border:1px solid rgba(120,220,255,.6);border-radius:8px;opacity:0;transition:opacity .2s';
    this.bar.innerHTML = `<div style="position:absolute;left:${GREEN_LO * 100}%;width:${(GREEN_HI - GREEN_LO) * 100}%;top:0;bottom:0;background:#3ddc68;border-radius:4px"></div>`;
    this.barMarker = document.createElement('div');
    this.barMarker.style.cssText = 'position:absolute;top:-4px;bottom:-4px;width:4px;background:#ffe9a8;border-radius:2px;box-shadow:0 0 8px #ffe9a8';
    this.bar.appendChild(this.barMarker);
    document.body.appendChild(this.bar);
    this.tryAssets();
  }

  private async tryAssets() {
    try {
      const loaded = await Assets.clone('assets/models/sharkcage/shark.glb');
      if (!loaded || !loaded.scene) return;
      loaded.scene.visible = false;
      this.root.add(loaded.scene);
    } catch { /* procedural shark is the ship */ }
  }

  debug() {
    return {
      active: this.diving, visible: this.root.visible,
      depth: +(Math.max(0, SEA - this.pos.y)).toFixed(1),
      sharks: N_SHARKS, fed: this.fed, photos: this.photos, haul: this.haul,
      air: Math.max(0, Math.round(this.air)), x: +this.pos.x.toFixed(1), y: +this.pos.y.toFixed(1), z: +this.pos.z.toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2), open: this.open(), baiting: this.baiting,
    };
  }

  private groundY(x: number, z: number) {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return -12;
  }

  private open() {
    const tod = this.game.gfx.timeOfDay;
    const wx = (this.game as any).weather?.name as string | undefined;
    return tod >= START && tod < END && wx !== 'rain' && wx !== 'storm';
  }

  private buildStaticKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const sx of [-4.5, 4.5]) {
      parts.push(cyl(GANTRY.x + sx, 2.2, GANTRY.z, 0.35, 0.45, 8.4, 0x8a97a5, 8));
      parts.push(cyl(GANTRY.x + sx * 0.55, 4.6, GANTRY.z, 0.18, 0.18, 7.6, 0x6b7a88, 6, 'x'));
    }
    parts.push(box(GANTRY.x, 6.4, GANTRY.z, 11.5, 0.6, 1.1, 0xd86a2a));
    parts.push(box(GANTRY.x, 5.6, GANTRY.z, 3.2, 0.8, 1.6, 0x39434e));
    parts.push(cyl(GANTRY.x, 5.2, GANTRY.z, 0.55, 0.55, 1.0, 0xc9d2da, 10, 'z'));
    parts.push(box(GANTRY.x, -0.4, GANTRY.z, 10.5, 0.8, 3.4, 0x51606c));
    parts.push(box(GANTRY.x, 0.9, GANTRY.z, 10.5, 0.25, 0.5, 0xffd23f));
    const buoy = (bx: number, bz: number, hex: number) => {
      parts.push(cyl(bx, SEA + 0.35, bz, 1.15, 1.35, 1.1, hex, 12));
      parts.push(cyl(bx, SEA + 1.4, bz, 0.16, 0.16, 1.5, 0x39434e, 6));
      parts.push(box(bx, SEA + 2.2, bz, 0.9, 0.35, 0.35, 0xff5544));
    };
    buoy(CAGE.x, CAGE.z, 0xd86a2a);
    buoy(342, 758, 0x2e7ab8);
    const mesh = new THREE.Mesh(mergeSafe(parts), mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
    mesh.name = 'shark-cage-static-kit';
    mesh.castShadow = true;
    this.root.add(mesh);
  }

  private buildCage() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(cyl(0, 1.6, 0, 1.95, 1.95, 0.22, 0xc9d2da, 14));
    parts.push(cyl(0, -1.6, 0, 1.95, 1.95, 0.22, 0x8a97a5, 14));
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      parts.push(box(Math.sin(a) * 1.95, 0, Math.cos(a) * 1.95, 0.12, 3.2, 0.12, 0xb8c2cc, a));
    }
    parts.push(box(0, 0.4, 2.05, 2.3, 1.3, 0.1, 0x9fe8ff));
    parts.push(box(-1.1, 0.4, 2.15, 0.14, 1.5, 0.14, 0x39434e));
    parts.push(box(1.1, 0.4, 2.15, 0.14, 1.5, 0.14, 0x39434e));
    parts.push(box(0, 1.2, 2.15, 2.4, 0.14, 0.14, 0x39434e));
    parts.push(cyl(0.7, 2.4, 0, 0.3, 0.3, 0.9, 0x39434e, 10, 'x'));
    parts.push(box(-1.4, 2.0, 0, 0.7, 0.5, 0.7, 0x39434e));
    parts.push(box(-1.4, 1.55, 0, 0.12, 0.5, 0.12, 0xd86a2a));
    parts.push(cyl(1.4, 2.0, 0, 0.28, 0.28, 0.5, 0x222222, 8, 'x'));
    parts.push(cyl(0, 4.4, 0, 0.07, 0.07, 5.2, 0x6b7a88, 6));
    parts.push(box(0, -1.15, 0, 1.2, 0.3, 1.2, 0x51606c));
    const mesh = new THREE.Mesh(mergeSafe(parts), mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.6 }));
    mesh.name = 'shark-cage';
    mesh.castShadow = true;
    this.cage.add(mesh);
    this.cageLight = new THREE.PointLight(0x9fd8ff, 1.2, 20, 1.8);
    this.cageLight.position.set(0, 1.2, 1.4);
    this.cage.add(this.cageLight);
    this.cage.position.copy(this.pos);
    this.cage.rotation.y = this.yaw;
  }

  private buildLife() {
    const rng = mulberry32(189);
    const body = paint(new THREE.SphereGeometry(0.75, 12, 9).scale(0.72, 0.55, 2.1), 0x5a7a8a);
    const tail = box(0, 0, -1.85, 0.14, 1.25, 0.55, 0x3d5a6a, 0, 0.5);
    const dorsal = box(0, 0.78, -0.2, 0.1, 0.7, 0.6, 0x3d5a6a);
    const finL = box(-0.85, -0.3, 0.35, 0.85, 0.1, 0.45, 0x3d5a6a, 0.5);
    const finR = box(0.85, -0.3, 0.35, 0.85, 0.1, 0.45, 0x3d5a6a, -0.5);
    const sharkGeo = mergeSafe([body, tail, dorsal, finL, finR]);
    this.sharks = new THREE.InstancedMesh(sharkGeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.2 }), N_SHARKS);
    this.sharks.name = 'shark-cage-sharks';
    this.sharks.frustumCulled = false;
    this.sharks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_SHARKS; i++) {
      this.shCX[i] = CAGE.x + (i - 1) * 14;
      this.shCZ[i] = CAGE.z + (i % 2 ? 10 : -10);
      this.shR[i] = 16 + i * 9;
      this.shA[i] = rng() * Math.PI * 2;
      this.shSp[i] = (i % 2 ? -1 : 1) * (0.09 + rng() * 0.05);
      this.shDepth[i] = -4 - rng() * 4;
      this.shPh[i] = rng() * 6.28;
      this.shPX[i] = this.shCX[i] + Math.cos(this.shA[i]) * this.shR[i];
      this.shPZ[i] = this.shCZ[i] + Math.sin(this.shA[i]) * this.shR[i];
      this.shPY[i] = this.shDepth[i];
      this.e.set(0, Math.atan2(-Math.sin(this.shA[i]) * Math.sign(this.shSp[i]), Math.cos(this.shA[i]) * Math.sign(this.shSp[i])), 0);
      this.q.setFromEuler(this.e);
      this.m4.compose(this.v.set(this.shPX[i], this.shPY[i], this.shPZ[i]), this.q, this.s.set(1.35, 1.35, 1.35));
      this.sharks.setMatrixAt(i, this.m4);
    }
    this.sharks.instanceMatrix.needsUpdate = true;
    this.root.add(this.sharks);
    const geo = new THREE.ConeGeometry(0.42, 2.6, 6).translate(0, 1.3, 0);
    this.kelp = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.85 }), N_KELP);
    this.kelp.name = 'shark-cage-kelp';
    this.kelp.frustumCulled = false;
    this.kelp.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const col = new THREE.Color();
    for (let i = 0; i < N_KELP; i++) {
      const a = rng() * Math.PI * 2, r = 8 + rng() * 48;
      this.kelpX[i] = CAGE.x + Math.cos(a) * r;
      this.kelpZ[i] = CAGE.z + Math.sin(a) * r;
      this.kelpY[i] = this.groundY(this.kelpX[i], this.kelpZ[i]) + 0.1;
      this.kelpH[i] = 0.7 + rng() * 1.5;
      this.kelpPh[i] = rng() * 6.28;
      const coral = rng() < 0.35;
      this.kelp.setColorAt(i, coral ? col.setHSL(0.02 + rng() * 0.12, 0.85, 0.55) : col.setHSL(0.32 + rng() * 0.08, 0.65, 0.3));
    }
    if (this.kelp.instanceColor) this.kelp.instanceColor.needsUpdate = true;
    for (let i = 0; i < N_KELP; i++) {
      this.e.set(0, this.kelpPh[i], 0);
      this.q.setFromEuler(this.e);
      this.m4.compose(this.v.set(this.kelpX[i], this.kelpY[i], this.kelpZ[i]), this.q, this.s.set(1, this.kelpH[i], 1));
      this.kelp.setMatrixAt(i, this.m4);
    }
    this.kelp.instanceMatrix.needsUpdate = true;
    this.root.add(this.kelp);
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private windowPos(out: THREE.Vector3) {
    return out.set(this.pos.x + Math.sin(this.yaw) * 4.6, this.pos.y + 0.4, this.pos.z + Math.cos(this.yaw) * 4.6);
  }

  private sharkAtWindow() {
    if (this.attractIdx < 0) return -1;
    const wp = this.windowPos(this.v);
    const dx = this.shPX[this.attractIdx] - wp.x, dz = this.shPZ[this.attractIdx] - wp.z;
    return Math.hypot(dx, dz) < 4.2 && Math.abs(this.shPY[this.attractIdx] - wp.y) < 4 ? this.attractIdx : -1;
  }

  private startDive() {
    if (this.game.player.cash < COST) {
      this.game.bus.emit('toast', { big: 'NEED 25 DOLLARS', small: 'The gantry operator waves you off' });
      return;
    }
    this.game.bus.emit('cash', { amount: -COST, reason: 'shark cage charter' });
    this.diveNo++;
    this.diving = true;
    this.pos.set(HOME.x, SEA - 1.2, HOME.z);
    this.yaw = Math.atan2(CAGE.x - HOME.x, CAGE.z - HOME.z);
    this.air = AIR_MAX; this.haul = 0; this.fed = 0; this.photos = 0;
    this.baiting = false; this.baitHits = 0; this.attractIdx = -1; this.photoCd = 0;
    this.game.player.frozen = true;
    this.game.player.teleport(this.pos.clone());
    this.cageLight.intensity = 8;
    this.panel.style.display = 'block';
    this.bar.style.opacity = '0';
    this.game.bus.emit('toast', { big: 'IN THE CAGE!', small: 'W/S drive - A/D turn - Space up / C down - E to bait' });
  }

  private endDive(success: boolean) {
    this.diving = false;
    this.baiting = false;
    this.attractIdx = -1;
    this.bar.style.opacity = '0';
    this.game.player.frozen = false;
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(GANTRY.x, this.groundY(GANTRY.x, GANTRY.z - 6), GANTRY.z - 6));
    this.pos.set(CAGE.x, SEA - 7.4, CAGE.z);
    this.cage.position.copy(this.pos);
    this.cage.rotation.y = this.yaw;
    this.cageLight.intensity = 1.2;
    this.panel.style.display = 'none';
    this.setHint('');
    if (success) {
      if (this.haul > 0) this.game.bus.emit('cash', { amount: this.haul, reason: 'shark cage haul' });
      this.game.bus.emit('toast', { big: 'SURFACED!', small: this.haul > 0 ? `Haul banked: ${this.haul} dollars from ${this.fed} feeds and ${this.photos} photos` : 'Clean dive - the sharks keep their distance' });
    } else {
      this.game.bus.emit('toast', { big: 'AIR OUT!', small: 'The dive ends - the haul is lost with the tide' });
    }
  }

  private updateSharks(dt: number) {
    const wp = this.windowPos(this.v);
    for (let i = 0; i < N_SHARKS; i++) {
      let x: number, z: number, y: number, yaw: number;
      if (i === this.attractIdx) {
        const dx = wp.x - this.shPX[i], dz = wp.z - this.shPZ[i];
        const d = Math.hypot(dx, dz) || 1;
        const step = Math.min(d, 4.5 * dt);
        this.shPX[i] += (dx / d) * step;
        this.shPZ[i] += (dz / d) * step;
        this.shPY[i] += (wp.y - this.shPY[i]) * Math.min(1, dt * 1.2);
        x = this.shPX[i]; z = this.shPZ[i]; y = this.shPY[i];
        yaw = Math.atan2(dx, dz);
        this.attractT -= dt;
        if (this.attractT <= 0) this.attractIdx = -1;
      } else {
        this.shA[i] += this.shSp[i] * dt;
        x = this.shCX[i] + Math.cos(this.shA[i]) * this.shR[i];
        z = this.shCZ[i] + Math.sin(this.shA[i]) * this.shR[i];
        y = Math.max(this.groundY(x, z) + 1.2, Math.min(SEA - 1.5, this.shDepth[i] + Math.sin(this.t * 0.4 + this.shPh[i]) * 1.2));
        this.shPX[i] = x; this.shPZ[i] = z; this.shPY[i] = y;
        const sgn = Math.sign(this.shSp[i]) || 1;
        yaw = Math.atan2(-Math.sin(this.shA[i]) * sgn, Math.cos(this.shA[i]) * sgn);
      }
      const roll = Math.sin(this.t * 1.6 + this.shPh[i]) * 0.08;
      this.e.set(roll, yaw, 0);
      this.q.setFromEuler(this.e);
      this.m4.compose(this.v.set(x, y, z), this.q, this.s.set(1.35, 1.35, 1.35));
      this.sharks.setMatrixAt(i, this.m4);
    }
    this.sharks.instanceMatrix.needsUpdate = true;
  }

  private updateKelp() {
    for (let i = 0; i < N_KELP; i++) {
      const sway = Math.sin(this.t * 0.9 + this.kelpPh[i]) * 0.12;
      this.e.set(0, this.kelpPh[i], sway);
      this.q.setFromEuler(this.e);
      this.m4.compose(this.v.set(this.kelpX[i], this.kelpY[i], this.kelpZ[i]), this.q, this.s.set(1, this.kelpH[i], 1));
      this.kelp.setMatrixAt(i, this.m4);
    }
    this.kelp.instanceMatrix.needsUpdate = true;
  }

  private updateDive(dt: number) {
    const inp = this.game.input;
    if (inp.down('KeyA')) this.yaw += 1.7 * dt;
    if (inp.down('KeyD')) this.yaw -= 1.7 * dt;
    const fwd = inp.down('KeyW') ? 6 : inp.down('KeyS') ? -3.5 : 0;
    const up = (inp.down('Space') || inp.down('KeyR')) ? 2.6 : (inp.down('KeyC') || inp.down('ShiftLeft') || inp.down('KeyF')) ? -2.6 : 0;
    this.pos.x += Math.sin(this.yaw) * fwd * dt;
    this.pos.z += Math.cos(this.yaw) * fwd * dt;
    this.pos.y += up * dt + Math.sin(this.t * 1.4) * 0.06 * dt;
    const dx = this.pos.x - CAGE.x, dz = this.pos.z - CAGE.z;
    const d = Math.hypot(dx, dz);
    if (d > RANGE) { this.pos.x = CAGE.x - (dx / d) * RANGE; this.pos.z = CAGE.z - (dz / d) * RANGE; }
    const floorY = Math.max(this.groundY(this.pos.x, this.pos.z) + 1.2, SEA - MAX_DEPTH);
    this.pos.y = Math.min(Math.max(this.pos.y, floorY), SEA - 0.8);
    this.cage.position.copy(this.pos);
    this.cage.rotation.y = this.yaw;
    this.game.player.body.setTranslation({ x: this.pos.x, y: this.pos.y + 0.89, z: this.pos.z }, true);
    this.game.player.position.set(this.pos.x, this.pos.y, this.pos.z);
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.facing = this.yaw;
    this.air -= dt;
    if (this.photoCd > 0) this.photoCd -= dt;
    this.updateSharks(dt);
    this.updateKelp();
    const depth = Math.max(0, SEA - this.pos.y);
    const atDock = depth <= 1.6 && Math.hypot(this.pos.x - HOME.x, this.pos.z - HOME.z) < 8;
    if (this.baiting) {
      if (atDock && inp.pressed('KeyE')) { this.endDive(true); return; }
      this.sweep += this.sweepDir * dt * 1.1;
      if (this.sweep > 1) { this.sweep = 1; this.sweepDir = -1; }
      else if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
      this.barMarker.style.left = `${this.sweep * 100}%`;
      this.baitTime -= dt;
      if (inp.pressed('KeyE')) {
        if (this.sweep >= GREEN_LO && this.sweep <= GREEN_HI) {
          this.baitHits++;
          if (this.baitHits >= BAIT_HITS) {
            this.baiting = false;
            this.bar.style.opacity = '0';
            let best = Infinity;
            for (let i = 0; i < N_SHARKS; i++) {
              const dd = Math.hypot(this.shCX[i] - this.pos.x, this.shCZ[i] - this.pos.z);
              if (dd < best) { best = dd; this.attractIdx = i; }
            }
            this.attractT = 14;
            this.haul += 50; this.fed++;
            this.game.bus.emit('toast', { big: 'SHARK AT THE WINDOW!', small: '50 dollars banked - press E to photograph it' });
            this.game.shake = Math.max(this.game.shake, 0.004);
          } else {
            this.game.bus.emit('toast', { big: `BAIT HIT ${this.baitHits}/${BAIT_HITS}`, small: 'Press E in the green again' });
          }
        } else {
          this.game.bus.emit('toast', { big: 'MISSED THE GREEN', small: 'The bait drifts - try again' });
        }
      }
      if (this.baitTime <= 0 && this.baiting) {
        this.baiting = false;
        this.bar.style.opacity = '0';
        this.game.bus.emit('toast', { big: 'BAIT LOST', small: 'The sharks lose interest' });
      }
      this.setHint(atDock ? 'E — SURFACE AT THE GANTRY' : `BAIT ${this.baitHits}/${BAIT_HITS} — press E in the green`);
    } else if (inp.pressed('KeyE')) {
      if (atDock) { this.endDive(true); return; }
      if (this.sharkAtWindow() >= 0 && this.photos < MAX_PHOTOS && this.photoCd <= 0) {
        this.photos++;
        this.photoCd = 2;
        this.haul += 25;
        this.game.bus.emit('toast', { big: 'PHOTO TAKEN!', small: '25 dollars - shark framed at the window' });
        (this.game as any).fx?.emit?.('sparks', this.pos.clone(), { count: 8, intensity: 0.5 });
      } else if (this.sharkAtWindow() >= 0) {
        this.game.bus.emit('toast', { big: 'PHOTO LIMIT', small: '3 photos per dive - surface to bank it' });
      } else {
        this.baiting = true;
        this.baitHits = 0;
        this.baitTime = BAIT_TIME;
        this.sweep = 0; this.sweepDir = 1;
        this.bar.style.opacity = '1';
        this.game.bus.emit('toast', { big: 'BAIT OUT', small: 'Press E in the green zone x3 to draw a shark' });
      }
    } else {
      this.setHint(atDock ? 'E — SURFACE AT THE GANTRY' : this.sharkAtWindow() >= 0 ? 'E — PHOTO THE SHARK AT THE WINDOW' : 'E — BAIT A SHARK · W/S drive · A/D turn · Space up · C down');
    }
    if (this.air <= 0) { this.endDive(false); return; }
    const body = `DEPTH ${depth.toFixed(1)} m  -  FEEDS ${this.fed}  -  PHOTOS ${this.photos}/${MAX_PHOTOS}  -  HAUL $${this.haul}  -  AIR ${Math.max(0, Math.ceil(this.air))} s`;
    if (body !== this.lastBody) { this.lastBody = body; this.pBody.textContent = body; }
    this.pFill.style.width = `${(Math.max(0, this.air) / AIR_MAX) * 100}%`;
    this.pFill.style.background = this.air < 45 ? '#ff6b5e' : 'linear-gradient(90deg,#39d0ff,#7ff5c8)';
  }

  update(dt: number) {
    if (dt <= 0) return;
    this.t += dt;
    const p = this.game.player.position;
    const nearSite = Math.hypot(p.x - CAGE.x, p.z - CAGE.z) < 600 || Math.hypot(p.x - HOME.x, p.z - HOME.z) < 600;
    if (nearSite) this.updateKelp();
    if (this.diving) { this.updateDive(dt); return; }
    if (Math.hypot(p.x - HOME.x, p.z - HOME.z) < 150) this.game.frameBlips.push({ x: HOME.x, z: HOME.z, color: '#57e6ff' });
    const near = !this.game.player.vehicle && Math.hypot(p.x - GANTRY.x, p.z - GANTRY.z) < 4.5;
    if (!near) { this.setHint(''); return; }
    if (!this.open()) {
      this.setHint(this.game.gfx.timeOfDay < START || this.game.gfx.timeOfDay >= END ? 'SHARK CAGE — OPEN 08:00-20:00' : 'SHARK CAGE — BAD WEATHER, CLEAR WATER ONLY');
      return;
    }
    this.setHint(`E — BOARD THE SHARK CAGE · ${COST} dollars · 4 min air`);
    if (this.game.input.pressed('KeyE')) this.startDive();
  }
}
