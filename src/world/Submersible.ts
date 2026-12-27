/**
 * S56 — The Midnight Dive: a one-person submersible berthed at the pier
 * gantry (373, 646) for a sunken wreck at (320, -10, 780). Press E at the
 * gantry for 25 dollars (08:00–20:00, clear water only) and steer with
 * W/S/A/D, Space up / C down. Sonar pings every 4 s, six salvage crates
 * ring the wreck (150–600 dollars each); air lasts 5 real minutes and
 * surfacing back at the gantry banks the haul, running dry loses it.
 * Draws: gantry kit, sub, wreck+seabed kit, crates, kelp/coral,
 * jellyfish, sonar ring, beacon, marker light. Procedural hull/wreck
 * The procedural hull is the ship (no external GLB).
 */
import { mats } from '../render/Mats';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const GANTRY = { x: 373, z: 646 }; // own berth: (262, 640) is the ferry's
const HOME = { x: 373, z: 660 };
const WRECK = { x: 320, z: 780 };
const SEA = -0.6;
const START = 8, END = 20, COST = 25, AIR_MAX = 300, MAX_DEPTH = 25;
const N_CRATES = 6, N_KELP = 56, N_JELLY = 10;
const RANGE = 115;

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
  } catch { /* fall through to a safe single-part fallback */ }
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

function cyl(x: number, y: number, z: number, r0: number, r1: number, h: number, hex: number, seg = 10, axis: 'x' | 'y' | 'z' = 'y', tilt = 0): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r0, h, seg);
  if (axis === 'z') g.rotateX(Math.PI / 2);
  if (axis === 'x') g.rotateZ(Math.PI / 2);
  if (tilt) g.rotateX(tilt);
  g.translate(x, y, z);
  return paint(g, hex);
}

export class Submersible implements System {
  private root = new THREE.Group();
  private sub = new THREE.Group();
  private subLight!: THREE.PointLight;
  private beaconMat!: THREE.MeshStandardMaterial;
  private markerMat!: THREE.MeshStandardMaterial;
  private gantryRing!: THREE.Mesh;
  private kelp!: THREE.InstancedMesh;
  private crates!: THREE.InstancedMesh;
  private jelly!: THREE.InstancedMesh;
  private sonar!: THREE.Mesh;
  private panel: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private hint: HTMLDivElement;
  private lastBody = '';
  private lastHint = '';
  private diving = false;
  private pos = new THREE.Vector3(HOME.x, SEA - 1.4, HOME.z);
  private yaw = Math.atan2(WRECK.x - HOME.x, WRECK.z - HOME.z);
  private air = AIR_MAX;
  private haul = 0;
  private collected = 0;
  private diveNo = 0;
  private sonarT = 0;
  private sonarAge = 99;
  private dockCd = 0;
  private t = 0;
  private crateX = new Float32Array(N_CRATES);
  private crateZ = new Float32Array(N_CRATES);
  private crateY = new Float32Array(N_CRATES);
  private crateVal = new Float32Array(N_CRATES);
  private crateTaken = new Uint8Array(N_CRATES);
  private kelpX = new Float32Array(N_KELP);
  private kelpZ = new Float32Array(N_KELP);
  private kelpY = new Float32Array(N_KELP);
  private kelpH = new Float32Array(N_KELP);
  private kelpPh = new Float32Array(N_KELP);
  private jellyR = new Float32Array(N_JELLY);
  private jellyA = new Float32Array(N_JELLY);
  private jellyY = new Float32Array(N_JELLY);
  private jellySp = new Float32Array(N_JELLY);
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private e = new THREE.Euler();
  private v = new THREE.Vector3();
  private s = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).submersible = this;
    this.buildGantry();
    this.buildSub();
    this.buildWreck();
    this.buildLife();
    this.root.add(this.sub);
    this.game.gfx.scene.add(this.root);
    this.resetCrates(1);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:18px;top:96px;z-index:40;pointer-events:none;font-family:"Bebas Neue",sans-serif;color:#dff4ff;text-shadow:0 2px 8px #000;background:rgba(2,24,38,.55);border:1px solid rgba(120,220,255,.5);border-radius:8px;padding:8px 12px;display:none;min-width:220px';
    this.panel.innerHTML = '<div style="font-size:20px;letter-spacing:2px;color:#7fe3ff">MIDNIGHT DIVE</div><div id="sub-body" style="font-size:16px;letter-spacing:1px"></div><div style="height:8px;background:rgba(255,255,255,.15);border-radius:4px;margin-top:6px;overflow:hidden"><div id="sub-fill" style="height:100%;width:100%;background:linear-gradient(90deg,#39d0ff,#7ff5c8);transition:width .2s"></div></div>';
    document.body.appendChild(this.panel);
    this.pBody = this.panel.querySelector('#sub-body')!;
    this.pFill = this.panel.querySelector('#sub-fill')!;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:118px;transform:translateX(-50%);z-index:40;pointer-events:none;font-family:"Bebas Neue",sans-serif;font-size:20px;letter-spacing:2px;color:#ffe9a8;text-shadow:0 2px 8px #000;opacity:0;transition:opacity .2s';
    document.body.appendChild(this.hint);
  }

  get position() { return this.pos; }

  debug() {
    return {
      active: this.diving, visible: this.root.visible,
      depth: +(Math.max(0, SEA - this.pos.y)).toFixed(1),
      crates: N_CRATES - this.collected, collected: this.collected, haul: this.haul,
      air: Math.max(0, Math.round(this.air)), x: +this.pos.x.toFixed(1), y: +this.pos.y.toFixed(1), z: +this.pos.z.toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2), open: this.open(),
    };
  }

  private groundY(x: number, z: number) {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  private open() {
    const tod = this.game.gfx.timeOfDay;
    const wx = (this.game as any).weather?.name as string | undefined;
    return tod >= START && tod < END && wx !== 'rain' && wx !== 'storm';
  }

  private buildGantry() {
    const parts: THREE.BufferGeometry[] = [];
    for (const sx of [-4.5, 4.5]) {
      parts.push(cyl(sx, 2.2, 0, 0.35, 0.45, 8.4, 0x8a97a5, 8));
      parts.push(cyl(sx * 0.55, 4.6, 0, 0.18, 0.18, 7.6, 0x6b7a88, 6, 'x'));
    }
    parts.push(box(0, 6.4, 0, 11.5, 0.6, 1.1, 0xd86a2a));
    parts.push(box(0, 5.6, 0, 3.2, 0.8, 1.6, 0x39434e));
    parts.push(cyl(0, 5.2, 0, 0.55, 0.55, 1.0, 0xc9d2da, 10, 'z'));
    parts.push(box(0, -0.4, 0, 10.5, 0.8, 3.4, 0x51606c));
    parts.push(box(0, 0.9, 0, 10.5, 0.25, 0.5, 0xffd23f));
    const mesh = new THREE.Mesh(mergeSafe(parts), mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
    mesh.name = 'submersible-gantry';
    mesh.position.set(GANTRY.x, 0, GANTRY.z);
    mesh.castShadow = true;
    this.root.add(mesh);
    this.beaconMat = mats.unique({ color: 0xff5544, emissive: 0xff2211, emissiveIntensity: 2 });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), this.beaconMat);
    beacon.position.set(GANTRY.x, 7.1, GANTRY.z);
    this.root.add(beacon);
    this.gantryRing = new THREE.Mesh(
      new THREE.RingGeometry(3.4, 3.9, 36).rotateX(-Math.PI / 2),
      mats.basic({ color: 0x57e6ff, transparent: true, opacity: 0.65, side: THREE.DoubleSide, depthWrite: false }),
    );
    this.gantryRing.position.set(HOME.x, SEA + 0.15, HOME.z);
    this.root.add(this.gantryRing);
  }

  private buildSub() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(cyl(0, 0, 0, 1.05, 1.05, 4.6, 0xd8dee4, 14, 'z'));
    parts.push(paint(new THREE.SphereGeometry(1.05, 14, 10).scale(1, 1, 1.1).translate(0, 0, 2.3), 0xe8eef2));
    parts.push(cyl(0, 0.55, 0.9, 0.62, 0.62, 1.1, 0x14202c, 12));
    parts.push(cyl(0, 0.72, 0.9, 0.42, 0.42, 0.35, 0x9fe8ff, 12));
    parts.push(box(0, 0.15, -2.7, 0.5, 0.5, 1.1, 0x39434e));
    parts.push(box(-1.15, 0, -2.1, 0.28, 1.5, 1.0, 0xd86a2a));
    parts.push(box(1.15, 0, -2.1, 0.28, 1.5, 1.0, 0xd86a2a));
    parts.push(box(0, 0, -2.9, 2.3, 0.22, 0.9, 0xd86a2a));
    parts.push(cyl(-0.85, 0, 1.7, 0.3, 0.3, 0.5, 0x222222, 8, 'x'));
    parts.push(cyl(0.85, 0, 1.7, 0.3, 0.3, 0.5, 0x222222, 8, 'x'));
    parts.push(box(0, -0.55, 2.9, 0.7, 0.3, 0.3, 0xffd23f));
    const mesh = new THREE.Mesh(mergeSafe(parts), mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.55 }));
    mesh.name = 'midnight-dive-sub';
    mesh.castShadow = true;
    this.sub.add(mesh);
    this.subLight = new THREE.PointLight(0x9fd8ff, 1.4, 22, 1.8);
    this.subLight.position.set(0, 0.4, 3.4);
    this.sub.add(this.subLight);
    this.sub.position.copy(this.pos);
    this.sub.rotation.y = this.yaw;
    this.sonar = new THREE.Mesh(
      new THREE.RingGeometry(0.92, 1.0, 40).rotateX(-Math.PI / 2),
      mats.uniqueBasic({ color: 0x6fe8ff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.sonar.frustumCulled = false;
    this.root.add(this.sonar);
  }

  private buildWreck() {
    const by = this.groundY(WRECK.x, WRECK.z) - 0.3;
    const wy = Math.min(by + 2.2, -8.2);
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(0, 0, 0, 17, 2.6, 6.2, 0x6e4a2e, 0.35));
    parts.push(box(-9.5, 0.8, 0, 6, 1.8, 5.4, 0x7d5636, 0.35));
    parts.push(box(7, 1.6, 0, 5.5, 1.6, 5.6, 0x8a5f38, 0.35));
    parts.push(cyl(-4, 3.6, 0.4, 0.28, 0.34, 6.5, 0x4a4038, 8, 'y', 0.18));
    parts.push(cyl(4.5, 2.6, -1, 0.22, 0.26, 4.2, 0x4a4038, 8, 'y', -0.22));
    parts.push(box(-2, 2.9, 0, 3.4, 1.3, 2.4, 0x2e7a6e));
    parts.push(box(2.2, 2.7, 0.4, 2.6, 1.2, 2.2, 0xb08a3a));
    parts.push(box(-6.5, 2.5, 0, 2.2, 1.1, 2.2, 0x7a4a2a));
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      const r = 14 + ((i * 37) % 11);
      parts.push(paint(new THREE.IcosahedronGeometry(0.8 + ((i * 29) % 10) / 8, 0).translate(Math.cos(a) * r, 0.3, Math.sin(a) * r), i % 2 ? 0x7a6a55 : 0x5d5245));
    }
    const merged = mergeSafe(parts);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.15 }));
    mesh.name = 'wreck-kit';
    mesh.position.set(WRECK.x, wy, WRECK.z);
    this.root.add(mesh);
    const sand = new THREE.Mesh(
      new THREE.CircleGeometry(42, 28).rotateX(-Math.PI / 2),
      mats.std({ color: 0x8a7a5c, roughness: 1 }),
    );
    sand.position.set(WRECK.x, by + 0.06, WRECK.z);
    this.root.add(sand);
    this.markerMat = mats.unique({ color: 0xff5544, emissive: 0xff2211, emissiveIntensity: 2 });
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 13, 6), mats.std({ color: 0xd83a2e, roughness: 0.6 }));
    pole.position.set(WRECK.x + 6, by + 6.5, WRECK.z - 4);
    this.root.add(pole);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.4, 10, 8), this.markerMat);
    lamp.position.set(WRECK.x + 6, by + 13.2, WRECK.z - 4);
    this.root.add(lamp);
    this.crates = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1.7, 1.25, 1.25).translate(0, 0.62, 0),
      mats.std({ color: 0xd8a83c, emissive: 0x664400, emissiveIntensity: 0.7, roughness: 0.55, metalness: 0.4 }),
      N_CRATES,
    );
    this.crates.name = 'salvage-crates';
    this.crates.frustumCulled = false;
    this.crates.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.root.add(this.crates);
  }

  private buildLife() {
    const rng = mulberry32(56);
    const geo = new THREE.ConeGeometry(0.42, 2.6, 6).translate(0, 1.3, 0);
    this.kelp = new THREE.InstancedMesh(geo, mats.std({ vertexColors: false, roughness: 0.8 }), N_KELP);
    this.kelp.name = 'kelp-coral';
    this.kelp.frustumCulled = false;
    this.kelp.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const col = new THREE.Color();
    for (let i = 0; i < N_KELP; i++) {
      const a = rng() * Math.PI * 2, r = 5 + rng() * 30;
      this.kelpX[i] = WRECK.x + Math.cos(a) * r;
      this.kelpZ[i] = WRECK.z + Math.sin(a) * r;
      this.kelpY[i] = this.groundY(this.kelpX[i], this.kelpZ[i]) + 0.1;
      this.kelpH[i] = 0.7 + rng() * 1.5;
      this.kelpPh[i] = rng() * 6.28;
      const coral = rng() < 0.35;
      this.kelp.setColorAt(i, coral ? col.setHSL(0.02 + rng() * 0.12, 0.85, 0.55) : col.setHSL(0.32 + rng() * 0.08, 0.65, 0.3));
    }
    if (this.kelp.instanceColor) this.kelp.instanceColor.needsUpdate = true;
    for (let i = 0; i < N_KELP; i++) {
      this.m4.compose(this.v.set(this.kelpX[i], this.kelpY[i], this.kelpZ[i]), this.q.identity(), this.s.set(1, this.kelpH[i], 1));
      this.kelp.setMatrixAt(i, this.m4);
    }
    this.kelp.instanceMatrix.needsUpdate = true;
    this.root.add(this.kelp);
    this.jelly = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.7, 10, 7, 0, Math.PI * 2, 0, Math.PI * 0.62),
      mats.std({ color: 0xffb8e8, emissive: 0xcc44aa, emissiveIntensity: 0.8, transparent: true, opacity: 0.75, roughness: 0.4 }),
      N_JELLY,
    );
    this.jelly.name = 'jellyfish';
    this.jelly.frustumCulled = false;
    this.jelly.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_JELLY; i++) {
      this.jellyR[i] = 10 + rng() * 22;
      this.jellyA[i] = rng() * Math.PI * 2;
      this.jellyY[i] = -4 - rng() * 6;
      this.jellySp[i] = 0.08 + rng() * 0.14;
      this.m4.makeTranslation(WRECK.x + Math.cos(this.jellyA[i]) * this.jellyR[i], this.jellyY[i], WRECK.z + Math.sin(this.jellyA[i]) * this.jellyR[i]);
      this.jelly.setMatrixAt(i, this.m4);
    }
    this.jelly.instanceMatrix.needsUpdate = true;
    this.root.add(this.jelly);
  }

  private resetCrates(seed: number) {
    const rng = mulberry32(seed);
    for (let i = 0; i < N_CRATES; i++) {
      const a = (i / N_CRATES) * Math.PI * 2 + rng() * 0.7;
      const r = 7 + rng() * 11;
      this.crateX[i] = WRECK.x + Math.cos(a) * r;
      this.crateZ[i] = WRECK.z + Math.sin(a) * r;
      this.crateY[i] = Math.max(this.groundY(this.crateX[i], this.crateZ[i]) + 0.15, -11.5);
      this.crateVal[i] = 150 + Math.round(rng() * 45) * 10;
      this.crateTaken[i] = 0;
    }
    this.haul = 0; this.collected = 0;
    this.syncCrates();
  }

  private syncCrates() {
    for (let i = 0; i < N_CRATES; i++) {
      if (this.crateTaken[i]) this.m4.makeScale(0, 0, 0);
      else this.m4.makeTranslation(this.crateX[i], this.crateY[i], this.crateZ[i]);
      this.crates.setMatrixAt(i, this.m4);
    }
    this.crates.instanceMatrix.needsUpdate = true;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private startDive() {
    if (this.game.player.cash < COST) {
      this.game.bus.emit('toast', { big: 'NEED 25 DOLLARS', small: 'The gantry operator waves you off' });
      return;
    }
    this.game.bus.emit('cash', { amount: -COST, reason: 'submersible charter' });
    this.diveNo++;
    this.diving = true;
    this.pos.set(HOME.x, SEA - 1.4, HOME.z);
    this.yaw = Math.atan2(WRECK.x - HOME.x, WRECK.z - HOME.z);
    this.air = AIR_MAX;
    this.sonarT = 0; this.sonarAge = 99; this.dockCd = 0;
    this.resetCrates(1000 + this.diveNo * 7919);
    this.game.player.frozen = true;
    this.game.player.teleport(this.pos.clone());
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'DIVE!', small: 'W/S drive - A/D turn - Space up / C down - bank at the gantry' });
  }

  private endDive(success: boolean) {
    this.diving = false;
    this.game.player.frozen = false;
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(GANTRY.x, this.groundY(GANTRY.x, GANTRY.z - 6), GANTRY.z - 6));
    this.pos.set(HOME.x, SEA - 1.4, HOME.z);
    this.yaw = Math.atan2(WRECK.x - HOME.x, WRECK.z - HOME.z);
    this.subLight.intensity = 1.4;
    this.panel.style.display = 'none';
    this.setHint('');
    if (success) {
      if (this.haul > 0) this.game.bus.emit('cash', { amount: this.haul, reason: 'wreck salvage' });
      this.game.bus.emit('toast', { big: 'SURFACED!', small: this.haul > 0 ? `Haul banked: ${this.haul} dollars from ${this.collected} crates` : 'Clean dive - the wreck keeps its secrets' });
    } else {
      this.game.bus.emit('toast', { big: 'AIR OUT!', small: 'The dive ends - the haul is lost with the tide' });
    }
  }

  private updateLife(dt: number) {
    for (let i = 0; i < N_KELP; i++) {
      const sway = Math.sin(this.t * 0.9 + this.kelpPh[i]) * 0.12;
      this.e.set(0, this.kelpPh[i], sway);
      this.q.setFromEuler(this.e);
      this.v.set(this.kelpX[i], this.kelpY[i], this.kelpZ[i]);
      this.s.set(1, this.kelpH[i], 1);
      this.m4.compose(this.v, this.q, this.s);
      this.kelp.setMatrixAt(i, this.m4);
    }
    this.kelp.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < N_JELLY; i++) {
      this.jellyA[i] += this.jellySp[i] * dt;
      const pulse = 1 + Math.sin(this.t * 2.2 + i * 1.7) * 0.14;
      this.e.set(0, this.jellyA[i], 0);
      this.q.setFromEuler(this.e);
      this.v.set(WRECK.x + Math.cos(this.jellyA[i]) * this.jellyR[i], this.jellyY[i] + Math.sin(this.t * 0.6 + i) * 0.5, WRECK.z + Math.sin(this.jellyA[i]) * this.jellyR[i]);
      this.s.set(pulse, 1 / pulse, pulse);
      this.m4.compose(this.v, this.q, this.s);
      this.jelly.setMatrixAt(i, this.m4);
    }
    this.jelly.instanceMatrix.needsUpdate = true;
  }

  private updateDive(dt: number) {
    const inp = this.game.input;
    if (inp.pressed('KeyA')) this.yaw += 1.6 * dt * 2.2;
    if (inp.pressed('KeyD')) this.yaw -= 1.6 * dt * 2.2;
    if (inp.down('KeyA')) this.yaw += 1.7 * dt;
    if (inp.down('KeyD')) this.yaw -= 1.7 * dt;
    const fwd = inp.down('KeyW') ? 6.5 : inp.down('KeyS') ? -3.5 : 0;
    const up = (inp.down('Space') || inp.down('KeyR')) ? 2.6 : (inp.down('KeyC') || inp.down('ShiftLeft') || inp.down('KeyF')) ? -2.6 : 0;
    this.pos.x += Math.sin(this.yaw) * fwd * dt;
    this.pos.z += Math.cos(this.yaw) * fwd * dt;
    this.pos.y += up * dt + Math.sin(this.t * 1.4) * 0.06 * dt;
    const dx = this.pos.x - WRECK.x, dz = this.pos.z - WRECK.z;
    const d = Math.hypot(dx, dz);
    if (d > RANGE) { this.pos.x = WRECK.x - (dx / d) * RANGE; this.pos.z = WRECK.z - (dz / d) * RANGE; }
    const floorY = Math.max(this.groundY(this.pos.x, this.pos.z) + 1.1, SEA - MAX_DEPTH);
    this.pos.y = Math.min(Math.max(this.pos.y, floorY), SEA - 0.8);
    this.sub.position.copy(this.pos);
    this.sub.rotation.y = this.yaw;
    this.subLight.intensity = 8;
    this.game.player.body.setTranslation({ x: this.pos.x, y: this.pos.y + 0.89, z: this.pos.z }, true);
    this.game.player.position.set(this.pos.x, this.pos.y, this.pos.z);
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.facing = this.yaw;
    this.air -= dt;
    this.sonarT += dt;
    if (this.sonarT >= 4) {
      this.sonarT = 0; this.sonarAge = 0;
      (this.game as any).fx?.emit?.('sparks', this.pos.clone(), { count: 6, intensity: 0.4 });
    }
    if (this.sonarAge < 2.4) {
      this.sonarAge += dt;
      const k = Math.min(1, this.sonarAge / 2.4);
      this.sonar.position.set(this.pos.x, this.pos.y + 0.35, this.pos.z);
      this.sonar.scale.setScalar(1 + k * 26);
      (this.sonar.material as THREE.MeshBasicMaterial).opacity = 0.7 * (1 - k);
    } else (this.sonar.material as THREE.MeshBasicMaterial).opacity = 0;
    this.dockCd -= dt;
    for (let i = 0; i < N_CRATES; i++) {
      if (this.crateTaken[i]) continue;
      const ddx = this.pos.x - this.crateX[i], ddy = this.pos.y - this.crateY[i], ddz = this.pos.z - this.crateZ[i];
      if (ddx * ddx + ddy * ddy + ddz * ddz < 14) {
        this.crateTaken[i] = 1;
        this.haul += this.crateVal[i];
        this.collected++;
        this.syncCrates();
        (this.game as any).floaters?.spawn(`SALVAGE $${this.crateVal[i]}`, new THREE.Vector3(this.crateX[i], this.crateY[i] + 2, this.crateZ[i]), '#ffd23f');
        this.game.shake = Math.max(this.game.shake, 0.006);
      }
    }
    if (inp.pressed('KeyE')) {
      const depth = SEA - this.pos.y;
      if (depth <= 1.6 && Math.hypot(this.pos.x - HOME.x, this.pos.z - HOME.z) < 8) this.endDive(true);
      else if (this.dockCd <= 0) {
        this.dockCd = 2.5;
        this.game.bus.emit('toast', { big: 'SURFACE AT THE GANTRY', small: 'Shallow water, within 8 m of the dock, then E' });
      }
    }
    if (this.air <= 0) { this.endDive(false); return; }
    const depth = Math.max(0, SEA - this.pos.y);
    const body = `DEPTH ${depth.toFixed(1)} m  -  CRATES ${this.collected}/${N_CRATES}  -  HAUL $${this.haul}  -  AIR ${Math.max(0, Math.ceil(this.air))} s`;
    if (body !== this.lastBody) { this.lastBody = body; this.pBody.textContent = body; }
    this.pFill.style.width = `${(Math.max(0, this.air) / AIR_MAX) * 100}%`;
    this.pFill.style.background = this.air < 45 ? '#ff6b5e' : 'linear-gradient(90deg,#39d0ff,#7ff5c8)';
  }

  update(dt: number) {
    if (dt <= 0) return;
    this.t += dt;
    const p = this.game.player.position;
    const nearSite = Math.hypot(p.x - WRECK.x, p.z - WRECK.z) < 600 || Math.hypot(p.x - HOME.x, p.z - HOME.z) < 600;
    if (nearSite) {
      this.updateLife(dt);
      const blink = Math.sin(this.t * 4) > 0.2 ? 2.4 : 0.15;
      this.beaconMat.emissiveIntensity = blink;
      this.markerMat.emissiveIntensity = blink;
      const r = 1 + Math.sin(this.t * 2.2) * 0.12;
      this.gantryRing.scale.set(r, 1, r);
    }
    if (this.diving) { this.updateDive(dt); return; }
    if (Math.hypot(p.x - HOME.x, p.z - HOME.z) < 150) this.game.frameBlips.push({ x: HOME.x, z: HOME.z, color: '#57e6ff' });
    const near = !this.game.player.vehicle && Math.hypot(p.x - GANTRY.x, p.z - GANTRY.z) < 4.5;
    if (!near) { this.setHint(''); return; }
    if (!this.open()) {
      this.setHint(this.game.gfx.timeOfDay < START || this.game.gfx.timeOfDay >= END ? 'MIDNIGHT DIVE — OPEN 08:00-20:00' : 'MIDNIGHT DIVE — BAD WEATHER, CLEAR WATER ONLY');
      return;
    }
    this.setHint(`E — BOARD THE SUBMERSIBLE · ${COST} dollars · 5 min air`);
    if (this.game.input.pressed('KeyE')) this.startDive();
  }
}
