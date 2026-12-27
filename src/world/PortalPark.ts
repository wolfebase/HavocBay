/**
 * S238 - Portal Park. Six standing portal rings in three pairs, each coloured
 * by the district it drops you in. Press E within 2 m of a ring for a
 * 5-dollar toll: a 1 s swirl, a camera shake and a `portal` bus event, then
 * you arrive 2.6 m in front of the paired ring facing out. 30 s cooldown per
 * pair; taking a ring while wanted flashes the exit red for 10 s and drops a
 * cop blip 200 m out. Rings pulse when the player is within 20 m and glow
 * harder at night. Draws: ring frames + swirl discs + one merged plaza kit +
 * idle peds = 4. All work skips when the player is > 600 m from every ring.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const MAX_DIST = 600;
const TOLL = 5;
const SWIRL_TIME = 1;
const PAIR_CD = 30;
const FLASH_TIME = 10;

interface RingDef { x: number; z: number; pair: number; partner: number; yaw?: number }

// Pavement corners 12.5 m diagonally off each crossing (old: (0,0), (-82,82),
// (82,-82), (164,164), (-164,-164) stood in the carriageway). Each ring faces
// back toward its crossing, so the 2.6 m exit lands 10.7 m off both road
// lines, facing open street. Ring 5 (262,640) was never on a road.
const RINGS: RingDef[] = [
  { x: 12.5, z: 12.5, pair: 0, partner: 4, yaw: -Math.PI * 0.75 },
  { x: -69.5, z: 94.5, pair: 1, partner: 2, yaw: -Math.PI * 0.75 },
  { x: 69.5, z: -94.5, pair: 1, partner: 1, yaw: Math.PI * 0.25 },
  { x: 176.5, z: 176.5, pair: 2, partner: 5, yaw: -Math.PI * 0.75 },
  { x: -151.5, z: -151.5, pair: 0, partner: 0, yaw: -Math.PI * 0.75 },
  { x: 262, z: 640, pair: 2, partner: 3 },
];

const PALETTE: Record<string, number> = {
  downtown: 0xffd34d, midtown: 0x36d8ff, neon: 0xff3aa8,
  docks: 0xff8c3a, suburbs: 0x7ee87a, beach: 0x6ff2e0,
};

interface Ring {
  def: RingDef; gy: number; yaw: number; destName: string; destHex: number;
  pulse: number; flash: number;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function pedGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(tint(new THREE.BoxGeometry(0.42, 0.75, 0.26).translate(0, 1.05, 0), 0x3a6ea8)); // torso
  parts.push(tint(new THREE.BoxGeometry(0.22, 0.7, 0.22).translate(-0.13, 0.35, 0), 0x22262e)); // legs
  parts.push(tint(new THREE.BoxGeometry(0.22, 0.7, 0.22).translate(0.13, 0.35, 0), 0x22262e));
  parts.push(tint(new THREE.BoxGeometry(0.16, 0.55, 0.16).translate(-0.32, 1.1, 0), 0x3a6ea8)); // arms
  parts.push(tint(new THREE.BoxGeometry(0.16, 0.55, 0.16).translate(0.32, 1.1, 0), 0x3a6ea8));
  parts.push(tint(new THREE.BoxGeometry(0.3, 0.34, 0.3).translate(0, 1.65, 0), 0xd9b08c)); // head
  parts.push(tint(new THREE.BoxGeometry(0.32, 0.14, 0.32).translate(0, 1.86, 0), 0x1c1c20)); // cap
  return mergeGeometries(parts, false)!;
}

export class PortalPark implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private rings: Ring[] = [];
  private frames!: THREE.InstancedMesh;
  private discs!: THREE.InstancedMesh;
  private discMat!: THREE.ShaderMaterial;
  private pulseAttr!: THREE.InstancedBufferAttribute;
  private flashAttr!: THREE.InstancedBufferAttribute;
  private peds!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private dummy = new THREE.Object3D();
  private tmp = new THREE.Color();
  private t = 0;
  private visible = false;
  private swirlFrom = -1;
  private swirlT = 0;
  private swirlDest = -1;
  private cdUntil = new Float32Array(3);
  private trips = 0;
  private exitBlip: { x: number; z: number; color: string } | null = null;
  private exitBlipUntil = 0;
  private copBlip: any = null;
  private copBlipUntil = 0;
  private pedBase = new Float32Array(4 * 3); // x, y, z of each idle ped
  private pedYaw = new Float32Array(4);

  constructor(private game: Game) {
    (game as any).portals = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    for (const def of RINGS) {
      const dest = RINGS[def.partner];
      let d = 'midtown';
      try { d = game.city.districtAt(dest.x, dest.z).key; } catch { /* fallback */ }
      this.rings.push({
        def, gy: this.groundY(def.x, def.z),
        yaw: def.yaw ?? Math.atan2(dest.x - def.x, dest.z - def.z),
        destName: this.districtName(dest.x, dest.z), destHex: PALETTE[d] ?? 0x36d8ff,
        pulse: 0, flash: 0,
      });
    }
    this.buildFrames();
    this.buildDiscs();
    this.buildPlaza();
    this.buildPeds();
  }

  debug() {
    const p = this.game.player.position;
    let nearest = Infinity;
    for (const r of this.rings) nearest = Math.min(nearest, Math.hypot(p.x - r.def.x, p.z - r.def.z));
    return {
      active: this.visible, visible: this.visible, rings: this.rings.length,
      trips: this.trips, swirling: this.swirlFrom >= 0, swirlDest: this.swirlDest,
      nearest: +nearest.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2),
      list: this.rings.map((r) => ({ x: r.def.x, z: r.def.z, pair: r.def.pair, to: r.destName, pulse: +r.pulse.toFixed(2), flash: +r.flash.toFixed(2) })),
    };
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return Math.max(Math.abs(x), Math.abs(z)) < 505 ? 0.18 : 0;
  }

  private districtName(x: number, z: number): string {
    try { return this.game.city.districtAt(x, z).name; } catch { return 'the bay'; }
  }

  private buildFrames() {
    const geo = new THREE.TorusGeometry(2, 0.16, 10, 40);
    this.frames = new THREE.InstancedMesh(geo, mats.basic({
      color: 0xffffff, toneMapped: false, transparent: true, opacity: 0.95,
    }), this.rings.length);
    this.frames.name = 'portal-frames';
    this.frames.frustumCulled = false;
    this.frames.renderOrder = 6;
    this.rings.forEach((r, i) => {
      this.dummy.position.set(r.def.x, r.gy + 2.2, r.def.z);
      this.dummy.rotation.set(0, r.yaw, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.frames.setMatrixAt(i, this.dummy.matrix);
      this.frames.setColorAt(i, this.tmp.setHex(r.destHex));
    });
    if (this.frames.instanceColor) this.frames.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.frames);
  }

  private buildDiscs() {
    const geo = new THREE.CircleGeometry(1.85, 32);
    const pulses = new Float32Array(this.rings.length);
    const flashes = new Float32Array(this.rings.length);
    const phases = new Float32Array(this.rings.length);
    const cols = new Float32Array(this.rings.length * 3);
    this.rings.forEach((r, i) => {
      phases[i] = i * 0.71;
      const c = new THREE.Color(r.destHex);
      cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
    });
    this.pulseAttr = new THREE.InstancedBufferAttribute(pulses, 1).setUsage(THREE.DynamicDrawUsage);
    this.flashAttr = new THREE.InstancedBufferAttribute(flashes, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aPulse', this.pulseAttr);
    geo.setAttribute('aFlash', this.flashAttr);
    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phases, 1));
    geo.setAttribute('aCol', new THREE.InstancedBufferAttribute(cols, 3));
    this.discMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uNight: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute float aPulse; attribute float aFlash; attribute float aPhase; attribute vec3 aCol;
        varying vec2 vUv; varying float vPulse; varying float vFlash; varying float vPhase; varying vec3 vCol;
        void main(){
          vUv = uv; vPulse = aPulse; vFlash = aFlash; vPhase = aPhase; vCol = aCol;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform float uNight;
        varying vec2 vUv; varying float vPulse; varying float vFlash; varying float vPhase; varying vec3 vCol;
        void main(){
          vec2 p = vUv - 0.5;
          float r = length(p) * 2.0;
          float ang = atan(p.y, p.x);
          float swirl = 0.5 + 0.5 * sin(ang * 3.0 + r * 9.0 - uTime * (2.4 + vPulse * 3.0) + vPhase * 9.0);
          float ring = smoothstep(0.55, 0.95, abs(r - (0.35 + 0.45 * fract(uTime * 0.18 + vPhase)))) ;
          float edge = smoothstep(1.0, 0.82, r);
          vec3 col = mix(vCol, vec3(1.0, 0.15, 0.12), vFlash);
          float a = (0.14 + 0.38 * swirl + 0.35 * ring) * edge * (0.65 + 0.55 * uNight + vPulse * 0.9);
          a += vFlash * 0.45 * edge;
          if (a < 0.004) discard;
          gl_FragColor = vec4(col * (1.3 + swirl + vPulse), a);
        }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.discs = new THREE.InstancedMesh(geo, this.discMat, this.rings.length);
    this.discs.name = 'portal-discs';
    this.discs.frustumCulled = false;
    this.discs.renderOrder = 7;
    this.rings.forEach((r, i) => {
      this.dummy.position.set(r.def.x, r.gy + 2.2, r.def.z);
      this.dummy.rotation.set(0, r.yaw, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.discs.setMatrixAt(i, this.dummy.matrix);
    });
    this.discs.instanceMatrix.needsUpdate = true;
    this.game.gfx.scene.add(this.discs);
  }

  // First spot on the preferred ray (then fanning out) at >= 13 m from the ring
  // whose distance to the nearest road centre (x or z, multiples of 82) is
  // >= 10.5 m on both axes, i.e. on a sidewalk corner, never in a lane.
  private offRoadSpot(x: number, z: number, prefX: number, prefZ: number): [number, number] {
    const base = Math.atan2(prefX, prefZ);
    for (const d of [13, 15, 17, 19, 21, 24]) {
      for (let k = 0; k < 16; k++) {
        const a = base + (k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI / 8);
        const px = x + Math.sin(a) * d, pz = z + Math.cos(a) * d;
        if (Math.abs(px - Math.round(px / 82) * 82) >= 10.5 && Math.abs(pz - Math.round(pz / 82) * 82) >= 10.5) return [px, pz];
      }
    }
    return [x + prefX * 24, z + prefZ * 24];
  }

  private buildPlaza() {
    const parts: THREE.BufferGeometry[] = [];
    this.rings.forEach((r, i) => {
      const { x, z } = r.def, gy = r.gy;
      const fx = Math.sin(r.yaw), fz = Math.cos(r.yaw); // ring normal
      const sx = fz, sz = -fx; // sideways
      parts.push(tint(new THREE.CylinderGeometry(3.1, 3.3, 0.18, 24).translate(x, gy + 0.09, z), 0x39434e));
      parts.push(tint(new THREE.CylinderGeometry(0.32, 0.38, 1.1, 10).translate(x + sx * 2.7, gy + 0.55, z + sz * 2.7), 0x2b3340));
      parts.push(tint(new THREE.CylinderGeometry(0.32, 0.38, 1.1, 10).translate(x - sx * 2.7, gy + 0.55, z - sz * 2.7), 0x2b3340));
      parts.push(tint(new THREE.SphereGeometry(0.24, 10, 8).translate(x + sx * 2.7, gy + 1.22, z + sz * 2.7), r.destHex));
      parts.push(tint(new THREE.SphereGeometry(0.24, 10, 8).translate(x - sx * 2.7, gy + 1.22, z - sz * 2.7), r.destHex));
      // sign post + board on a sidewalk corner, off the asphalt, collider included
      const [px, pz] = this.offRoadSpot(x, z, fx, fz);
      const pgy = this.groundY(px, pz);
      parts.push(tint(new THREE.BoxGeometry(0.18, 2.2, 0.18).translate(px, pgy + 1.1, pz), 0x2b3340));
      parts.push(tint(new THREE.BoxGeometry(1.9, 0.95, 0.12).rotateY(r.yaw).translate(px, pgy + 1.85, pz), r.destHex));
      this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.12, 1.1, 0.12).setTranslation(px, pgy + 1.1, pz));
      if (i === 0 || i === 5) { // bench at the two busiest rings, on a sidewalk corner
        const [bx, bz] = this.offRoadSpot(x, z, -fx, -fz);
        const bgy = this.groundY(bx, bz);
        parts.push(tint(new THREE.BoxGeometry(2.2, 0.12, 0.6).rotateY(r.yaw).translate(bx, bgy + 0.48, bz), 0x8a5a2b));
        parts.push(tint(new THREE.BoxGeometry(2.2, 0.6, 0.12).rotateY(r.yaw).translate(bx - sx * 0.28, bgy + 0.85, bz - sz * 0.28), 0x8a5a2b));
        parts.push(tint(new THREE.BoxGeometry(0.12, 0.48, 0.5).translate(bx - sx * 1.0, bgy + 0.24, bz - sz * 1.0), 0x2b3340));
        parts.push(tint(new THREE.BoxGeometry(0.12, 0.48, 0.5).translate(bx + sx * 1.0, bgy + 0.24, bz + sz * 1.0), 0x2b3340));
        this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(1.1, 0.4, 0.35).setTranslation(bx, bgy + 0.4, bz));
      }
    });
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({
      vertexColors: true, roughness: 0.6, metalness: 0.4,
    }));
    mesh.name = 'portal-plaza';
    mesh.receiveShadow = true;
    this.game.gfx.scene.add(mesh);
  }

  private buildPeds() {
    this.peds = new THREE.InstancedMesh(pedGeometry(), mats.std({
      vertexColors: true, roughness: 0.85, metalness: 0,
    }), 4);
    this.peds.name = 'portal-peds';
    this.peds.frustumCulled = false;
    const spots: [number, number][] = [[this.rings[0].def.x, this.rings[0].def.z], [this.rings[5].def.x, this.rings[5].def.z]];
    spots.forEach((s, k) => {
      const r = this.rings[k === 0 ? 0 : 5];
      const fx = Math.sin(r.yaw), fz = Math.cos(r.yaw);
      for (let j = 0; j < 2; j++) {
        const idx = k * 2 + j;
        const off = (j === 0 ? -1.6 : 1.6);
        this.pedBase[idx * 3] = s[0] - fx * 2.4 + fz * off;
        this.pedBase[idx * 3 + 1] = r.gy;
        this.pedBase[idx * 3 + 2] = s[1] - fz * 2.4 - fx * off;
        this.pedYaw[idx] = Math.atan2(fx, fz) + Math.PI; // face the ring
        this.tmp.setHSL(0.6 + (idx % 3) * 0.25, 0.4, 0.55 + idx * 0.08);
        this.peds.setColorAt(idx, this.tmp);
      }
    });
    if (this.peds.instanceColor) this.peds.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.peds);
    this.folk = dressPeople(this.peds, 'casual', { owner: this.peds, yaw: Math.PI });
  }

  private setHint(s: string) { this.hint.style.opacity = s ? '1' : '0'; if (s) this.hint.textContent = s; }

  update(dt: number) {
    const g = this.game;
    const p = g.player.position;
    let nearestIdx = -1, nearest = Infinity;
    for (let i = 0; i < this.rings.length; i++) {
      const d = Math.hypot(p.x - this.rings[i].def.x, p.z - this.rings[i].def.z);
      if (d < nearest) { nearest = d; nearestIdx = i; }
    }
    this.visible = nearest <= MAX_DIST;
    this.frames.visible = this.discs.visible = this.peds.visible = this.visible;
    if (!this.visible) { this.setHint(''); return; }
    this.t += dt;
    const now = g.time;
    const night = g.gfx.night ?? 0;
    if (this.discMat) { this.discMat.uniforms.uTime.value = this.t; this.discMat.uniforms.uNight.value = night; }

    // swirl in progress: lock interaction, then teleport at the end
    if (this.swirlFrom >= 0) {
      this.swirlT += dt;
      const r = this.rings[this.swirlFrom];
      r.pulse = 1.4;
      if (this.swirlT >= SWIRL_TIME) this.arrive();
    } else {
      for (let i = 0; i < this.rings.length; i++) {
        const r = this.rings[i];
        const d = Math.hypot(p.x - r.def.x, p.z - r.def.z);
        r.pulse = d < 20 ? (1 - d / 20) * (0.6 + 0.4 * night) : 0;
        if (r.flash > 0) r.flash = Math.max(0, r.flash - dt);
      }
      // prompt / trigger
      if (nearestIdx >= 0 && nearest <= 2.2 && !g.player.vehicle && !g.dead) {
        const r = this.rings[nearestIdx];
        if (now < this.cdUntil[r.def.pair]) this.setHint('PORTAL COOLING DOWN - ' + Math.ceil(this.cdUntil[r.def.pair] - now) + 's');
        else if (g.player.cash < TOLL) this.setHint('PORTAL TO ' + r.destName.toUpperCase() + ' - ' + TOLL + ' dollars (not enough cash)');
        else {
          this.setHint('E - PORTAL TO ' + r.destName.toUpperCase() + ' - ' + TOLL + ' dollars');
          if (g.input.pressed('KeyE')) this.startSwirl(nearestIdx);
        }
      } else this.setHint('');
    }

    // per-instance pulse / flash attributes
    for (let i = 0; i < this.rings.length; i++) {
      this.pulseAttr.setX(i, this.rings[i].pulse);
      this.flashAttr.setX(i, Math.min(1, this.rings[i].flash / FLASH_TIME));
    }
    this.pulseAttr.needsUpdate = true;
    this.flashAttr.needsUpdate = true;

    // idle peds: sway and bob, facing their ring
    for (let i = 0; i < 4; i++) {
      this.dummy.position.set(this.pedBase[i * 3], this.pedBase[i * 3 + 1] + Math.abs(Math.sin(this.t * 1.3 + i * 1.7)) * 0.03, this.pedBase[i * 3 + 2]);
      this.dummy.rotation.set(0, this.pedYaw[i] + Math.sin(this.t * 0.7 + i * 2.1) * 0.12, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.peds.setMatrixAt(i, this.dummy.matrix);
    }
    this.peds.instanceMatrix.needsUpdate = true;

    // expiring minimap blips
    if (this.exitBlip && now >= this.exitBlipUntil) {
      const ix = g.blips.indexOf(this.exitBlip); if (ix >= 0) g.blips.splice(ix, 1);
      this.exitBlip = null;
    }
    if (this.copBlip && now >= this.copBlipUntil) {
      const ix = g.blips.indexOf(this.copBlip); if (ix >= 0) g.blips.splice(ix, 1);
      this.copBlip = null;
    }
  }

  private startSwirl(idx: number) {
    const g = this.game;
    const r = this.rings[idx];
    if (nowCd(this.cdUntil, r.def.pair, g.time)) return;
    g.bus.emit('cash', { amount: -TOLL, reason: 'Portal toll' });
    this.swirlFrom = idx;
    this.swirlDest = r.def.partner;
    this.swirlT = 0;
    g.shake += 0.35;
    (g.bus as any).emit('portal', {
      from: { x: r.def.x, y: r.gy + 2.2, z: r.def.z }, to: this.rings[this.swirlDest].def,
      pair: r.def.pair, wanted: g.wanted.level > 0,
    });
  }

  private arrive() {
    const g = this.game;
    const dest = this.rings[this.swirlDest];
    const from = this.rings[this.swirlFrom];
    this.cdUntil[from.def.pair] = g.time + PAIR_CD;
    const fx = Math.sin(dest.yaw), fz = Math.cos(dest.yaw);
    g.player.teleport(new THREE.Vector3(dest.def.x + fx * 2.6, dest.gy + 0.1, dest.def.z + fz * 2.6));
    g.player.facing = dest.yaw;
    g.shake += 0.5;
    this.trips++;
    g.bus.emit('toast', { big: 'PORTAL: ' + dest.destName.toUpperCase(), small: from.destName + ' via the ring network' });
    if (this.exitBlip) { const ix = g.blips.indexOf(this.exitBlip); if (ix >= 0) g.blips.splice(ix, 1); }
    this.exitBlip = { x: dest.def.x, z: dest.def.z, color: '#' + dest.destHex.toString(16).padStart(6, '0') };
    g.blips.push(this.exitBlip);
    this.exitBlipUntil = g.time + 5;
    if (g.wanted.level > 0) {
      dest.flash = FLASH_TIME;
      if (this.copBlip) { const ix = g.blips.indexOf(this.copBlip); if (ix >= 0) g.blips.splice(ix, 1); }
      this.copBlip = { x: dest.def.x + 200, z: dest.def.z, color: '#ff2222', size: 1.4 } as any;
      g.blips.push(this.copBlip);
      this.copBlipUntil = g.time + FLASH_TIME;
    }
    this.swirlFrom = -1;
    this.swirlDest = -1;
  }
}

function nowCd(cd: Float32Array, pair: number, now: number) { return now < cd[pair]; }
