/**
 * S291 — The Bat Belfry. 60 low-poly bats roost in the Fortuna Bridge tower
 * caissons (z 880 / 1500) and the Fort Esperanza lookout. At dusk (19:00-06:00)
 * they pour out in swirling echolocation spirals (one InstancedMesh, wing-flap
 * in the vertex shader from a per-instance phase) and bed down at dawn, while a
 * Points pool of moths flares around the roost lamps. Press E at a roost lantern
 * to ring the belfry bell and scatter the colony; press E at a hanging fruit
 * basket (5 dollars) to feed it; hold E beside an injured bat (blip, every
 * ~20 min) to bandage it for 150 dollars (+25% if recently fed).
 * No per-frame allocations; skipped when the player is > 600 m from all roosts.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const N = 60;
const MAX_DIST = 600;
const NIGHT_START = 19, NIGHT_END = 6;
const FEED_COST = 5, BANDAGE_PAY = 150, HOLD_SECS = 3, INJURED_EVERY = 1200;
const MOTH_N = 120, SCATTER_SECS = 20;

interface Roost { x: number; y: number; z: number; lantern: [number, number, number]; fruit: [number, number, number]; }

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

interface BatShader { uniforms: Record<string, { value: number }>; vertexShader: string }
function batMaterial(): { mat: THREE.MeshStandardMaterial; shader: BatShader | null } {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, side: THREE.DoubleSide });
  const holder: { mat: THREE.MeshStandardMaterial; shader: BatShader | null } = { mat, shader: null };
  mat.onBeforeCompile = (shader) => {
    holder.shader = shader;
    shader.uniforms.uBatTime = { value: 0 };
    shader.vertexShader = 'attribute float aWing;\nattribute float aPhase;\nattribute float aFlapAmp;\nuniform float uBatTime;\n'
      + shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n'
        + 'float flapS = sin(uBatTime * 15.0 + aPhase * 6.28318);\n'
        + 'transformed.y += flapS * 0.55 * aWing * aFlapAmp;\n'
        + 'transformed.z -= flapS * 0.18 * aWing * aFlapAmp;');
  };
  return holder;
}

/** Low-poly bat, +Z forward: diamond body, ears, swept membrane wings. */
function batGeometry(n: number): { geo: THREE.BufferGeometry; flap: THREE.InstancedBufferAttribute } {
  const pos: number[] = [], col: number[] = [], wing: number[] = [];
  const BODY = new THREE.Color(0x2b2430), BELLY = new THREE.Color(0x4a3f52), WINGC = new THREE.Color(0x3a3040), PINK = new THREE.Color(0x8a6a72);
  const tri = (a: number[], b: number[], c: number[], ca: THREE.Color, cb: THREE.Color, cc: THREE.Color, wa: number, wb: number, wc: number) => {
    pos.push(...a, ...b, ...c); col.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b); wing.push(wa, wb, wc);
  };
  const nose = [0, 0.02, 0.42], tail = [0, 0.02, -0.42], l = [-0.13, 0, 0], r = [0.13, 0, 0], up = [0, 0.14, 0.02], dn = [0, -0.09, 0];
  tri(nose, up, l, BODY, BODY, BODY, 0, 0, 0); tri(nose, r, up, BODY, BODY, BODY, 0, 0, 0);
  tri(nose, l, dn, BELLY, BELLY, BELLY, 0, 0, 0); tri(nose, dn, r, BELLY, BODY, BELLY, 0, 0, 0);
  tri(l, dn, tail, BELLY, BELLY, BODY, 0, 0, 0); tri(r, tail, dn, BODY, BELLY, BELLY, 0, 0, 0);
  tri(l, up, tail, BODY, BODY, BODY, 0, 0, 0); tri(r, tail, up, BODY, BODY, BODY, 0, 0, 0);
  for (const s of [-1, 1]) {
    const ear = [s * 0.09, 0.26, 0.24], ear2 = [s * 0.15, 0.12, 0.22];
    tri([s * 0.02, 0.12, 0.3], ear, ear2, PINK, PINK, PINK, 0, 0, 0);
    const eye = [s * 0.07, 0.07, 0.36];
    tri([s * 0.03, 0.02, 0.38], eye, [s * 0.11, 0.02, 0.38], new THREE.Color(0x050505), new THREE.Color(0x050505), new THREE.Color(0x050505), 0, 0, 0);
    const rf = [s * 0.11, 0.03, 0.26], rb = [s * 0.11, 0.03, -0.26];
    const mid = [s * 0.72, 0.03, 0.1], tip = [s * 1.45, 0.03, -0.18], tip2 = [s * 1.28, 0.03, -0.55];
    tri(rf, mid, rb, WINGC, WINGC, WINGC, 0, 0.55, 0);
    tri(mid, tip, rb, WINGC, WINGC, WINGC, 0.55, 1, 0);
    tri(mid, tip2, tip, WINGC, WINGC, WINGC, 0.55, 0.95, 1);
    tri(mid, [s * 0.45, 0.03, -0.42], rb, WINGC, WINGC, WINGC, 0.55, 0.35, 0);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  const phase = new Float32Array(n); for (let i = 0; i < n; i++) phase[i] = (i * 0.6180339887) % 1;
  geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
  const flap = new THREE.InstancedBufferAttribute(new Float32Array(n), 1).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aFlapAmp', flap);
  geo.computeVertexNormals();
  return { geo, flap };
}

export class Bats implements System {
  readonly position = new THREE.Vector3(-410, 90, 1500);
  private mesh!: THREE.InstancedMesh;
  private kit!: THREE.Mesh;
  private moths!: THREE.Points;
  private mothPos = new Float32Array(MOTH_N * 3);
  private mothHome = new Float32Array(MOTH_N * 3);
  private mothPhase = new Float32Array(MOTH_N);
  private roosts: Roost[] = [];
  private col = new Uint8Array(N);          // colony 0,1,2
  private radius = new Float32Array(N);
  private angSpeed = new Float32Array(N);
  private phase = new Float32Array(N);
  private heightAmp = new Float32Array(N);
  private scale = new Float32Array(N);
  private perchA = new Float32Array(N);
  private scat = new Float32Array(N * 3);   // scatter offset, decays
  private scatterUntil = [0, 0, 0];
  private flying = false; private emerge = 0;
  private injured = -1; private injuredNext = 90; private hold = 0;
  private fedUntil = -1; private fedColony = -1;
  private bells = 0; private bandaged = 0; private feeds = 0;
  private hint: HTMLDivElement;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private batMat: ReturnType<typeof batMaterial>;
  private flapAttr!: THREE.InstancedBufferAttribute;

  constructor(private game: Game) {
    (game as any).bats = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    let fortY = 22;
    try { const y = game.city.heightAt(-726, 1812); if (Number.isFinite(y)) fortY = y + 20; } catch { /* fallback */ }
    this.roosts = [
      { x: -410, y: 88, z: 880, lantern: [-399.4, 16.5, 886], fruit: [-420.6, 16.5, 874] },
      { x: -410, y: 88, z: 1500, lantern: [-399.4, 16.5, 1506], fruit: [-420.6, 16.5, 1494] },
      { x: -726, y: fortY, z: 1812, lantern: [-720, fortY - 20, 1806], fruit: [-732, fortY - 20, 1818] },
    ];
    const rng = mulberry32(291291);
    this.batMat = batMaterial();
    const { geo, flap } = batGeometry(N);
    this.flapAttr = flap;
    this.mesh = new THREE.InstancedMesh(geo, this.batMat.mat, N);
    this.mesh.name = 'belfry-bats'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) {
      this.col[i] = i < 24 ? 0 : i < 48 ? 1 : 2;
      this.radius[i] = 11 + rng() * 27;
      this.angSpeed[i] = (0.22 + rng() * 0.22) * (rng() < 0.5 ? 1 : -1);
      this.phase[i] = rng() * Math.PI * 2;
      this.heightAmp[i] = 2.5 + rng() * 4.5;
      this.scale[i] = 0.85 + rng() * 0.35;
      this.perchA[i] = rng() * Math.PI * 2;
    }
    this.game.gfx.scene.add(this.mesh);
    this.buildKit();
    // moths: small additive points flaring around the lanterns
    const mg = new THREE.BufferGeometry();
    mg.setAttribute('position', new THREE.BufferAttribute(this.mothPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.moths = new THREE.Points(mg, new THREE.PointsMaterial({ color: 0xfff2b0, size: 0.45, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true }));
    this.moths.name = 'roost-moths'; this.moths.frustumCulled = false; this.moths.visible = false;
    for (let i = 0; i < MOTH_N; i++) {
      const r = this.roosts[i % 3].lantern, a = rng() * Math.PI * 2, rad = 1 + rng() * 4;
      this.mothHome[i * 3] = r[0] + Math.cos(a) * rad; this.mothHome[i * 3 + 1] = r[1] + 1.4 + rng() * 1.6; this.mothHome[i * 3 + 2] = r[2] + Math.sin(a) * rad;
      this.mothPhase[i] = rng() * Math.PI * 2;
    }
    this.game.gfx.scene.add(this.moths);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const r of this.roosts) {
      const spots: { p: [number, number, number]; fruit: boolean }[] = [{ p: r.lantern, fruit: false }, { p: r.fruit, fruit: true }];
      for (const spot of spots) { const lx = spot.p[0], ly = spot.p[1], lz = spot.p[2], fruit = spot.fruit;
        const pole = new THREE.CylinderGeometry(0.09, 0.12, 2.6, 7); pole.translate(lx, ly + 1.3, lz);
        parts.push(tint(flat(pole), 0x4a3826));
        const cap = new THREE.ConeGeometry(0.45, 0.35, 8); cap.translate(lx, ly + 2.85, lz);
        parts.push(tint(flat(cap), 0x6e5230));
        if (!fruit) {
          const lamp = new THREE.BoxGeometry(0.45, 0.55, 0.45); lamp.translate(lx, ly + 2.4, lz);
          parts.push(tint(flat(lamp), 0xffd34d));
          const bell = new THREE.CylinderGeometry(0.42, 0.6, 0.45, 10); bell.translate(lx + 0.7, ly + 2.2, lz);
          parts.push(tint(flat(bell), 0xc9a227));
        } else {
          const bowl = new THREE.CylinderGeometry(0.5, 0.32, 0.35, 9); bowl.translate(lx, ly + 2.4, lz);
          parts.push(tint(flat(bowl), 0x8a6a3a));
          const fruitCols = [0xd94f30, 0xe8b13a, 0x7ab648, 0x9a4a8a];
          for (let k = 0; k < 5; k++) {
            const f = new THREE.SphereGeometry(0.14, 8, 6);
            f.translate(lx + Math.cos(k * 1.3) * 0.22, ly + 2.68, lz + Math.sin(k * 1.3) * 0.22);
            parts.push(tint(flat(f), fruitCols[k % fruitCols.length]));
          }
        }
      }
      // perch beam under the colony anchor (visible from the show spot)
      const beam = new THREE.BoxGeometry(7, 0.5, 0.8); beam.translate(r.x, r.y - 1.2, r.z);
      parts.push(tint(flat(beam), 0x5a4632));
      const post = new THREE.BoxGeometry(0.6, 3.2, 0.6); post.translate(r.x + 3.2, r.y - 2.8, r.z);
      parts.push(tint(flat(post), 0x4a3826));
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }));
    this.kit.name = 'belfry-roost-kit'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.game.gfx.scene.add(this.kit);
  }

  debug() {
    let flyingCount = 0;
    if (this.flying) for (let i = 0; i < N; i++) if (this.emerge > 0) flyingCount++;
    return {
      active: this.flying, visible: this.mesh.visible, bats: N, flying: flyingCount,
      roosts: this.roosts.length, injured: this.injured, hold: +this.hold.toFixed(2),
      bells: this.bells, bandaged: this.bandaged, feeds: this.feeds,
      fed: this.fedUntil > this.game.time, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  /** Test hook: spawn an injured bat immediately. */
  spawnInjured(): boolean {
    if (this.injured >= 0) return false;
    const pool: number[] = [];
    for (let i = 0; i < N; i++) pool.push(i);
    this.injured = pool[Math.floor(Math.random() * pool.length)];
    this.hold = 0;
    return true;
  }

  private nearestRoost(p: THREE.Vector3): number {
    let best = Infinity;
    for (const r of this.roosts) best = Math.min(best, Math.hypot(p.x - r.x, p.z - r.z));
    return best;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time, tod = g.gfx.timeOfDay;
    const near = this.nearestRoost(p);
    this.kit.visible = near <= MAX_DIST;
    this.mesh.visible = this.moths.visible = near <= MAX_DIST && (tod >= NIGHT_START || tod < NIGHT_END);
    if (!this.mesh.visible) { this.flying = false; this.hint.style.opacity = '0'; return; }
    const night = this.flying;
    this.flying = true;
    if (!night) this.emerge = 0;
    this.emerge = Math.min(1, this.emerge + dt / 6);
    const sh = this.batMat.shader; if (sh) sh.uniforms.uBatTime.value = t;

    // injured-bat schedule (~20 real minutes)
    if (this.injured < 0) { this.injuredNext -= dt; if (this.injuredNext <= 0) { this.injuredNext = INJURED_EVERY + Math.random() * 120; this.spawnInjured(); } }
    if (this.injured >= 0) {
      const r = this.roosts[this.col[this.injured]];
      g.frameBlips.push({ x: r.x, z: r.z, color: '#ff6a5e', size: 2 });
      if (!g.player.vehicle && Math.hypot(p.x - r.x, p.z - r.z) < 6 && g.input.down('KeyE')) {
        this.hold += dt;
        if (this.hold >= HOLD_SECS) {
          const pay = this.fedUntil > t && this.fedColony === this.col[this.injured] ? Math.round(BANDAGE_PAY * 1.25) : BANDAGE_PAY;
          g.bus.emit('cash', { amount: pay, reason: 'bandaged bat' });
          g.bus.emit('toast', { big: 'BAT SAVED', small: `+${pay} dollars — the little fellow wobbles back into the swarm` });
          g.shake += 0.02; this.bandaged++; this.injured = -1; this.hold = 0;
        }
      } else this.hold = Math.max(0, this.hold - dt * 2);
    }

    // E interactions: injured > bell lantern > fruit basket
    let action = '';
    let bellCol = -1, fruitCol = -1;
    for (let c = 0; c < 3; c++) {
      const r = this.roosts[c];
      if (!g.player.vehicle && Math.hypot(p.x - r.lantern[0], p.z - r.lantern[2]) < 6) bellCol = c;
      if (!g.player.vehicle && Math.hypot(p.x - r.fruit[0], p.z - r.fruit[2]) < 3.5) fruitCol = c;
    }
    if (this.injured >= 0 && Math.hypot(p.x - this.roosts[this.col[this.injured]].x, p.z - this.roosts[this.col[this.injured]].z) < 6 && !g.player.vehicle)
      action = `HOLD E — Bandage the injured bat · ${this.hold.toFixed(1)}/${HOLD_SECS}s`;
    else if (bellCol >= 0) action = 'E — Ring the belfry bell, scatter the colony';
    else if (fruitCol >= 0) action = `E — Feed the colony · ${FEED_COST} dollars`;
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (g.input.pressed('KeyE') && !g.player.vehicle) {
      if (bellCol >= 0) {
        this.bells++; this.scatterUntil[bellCol] = t + SCATTER_SECS;
        const r = this.roosts[bellCol];
        for (let i = 0; i < N; i++) if (this.col[i] === bellCol) {
          const a = Math.random() * Math.PI * 2;
          this.scat[i * 3] = Math.cos(a) * (9 + Math.random() * 8);
          this.scat[i * 3 + 1] = 4 + Math.random() * 5;
          this.scat[i * 3 + 2] = Math.sin(a) * (9 + Math.random() * 8);
        }
        g.shake += 0.05;
        g.bus.emit('bark', { text: 'SQUEEEEEEEEEK!', position: new THREE.Vector3(r.x, r.y, r.z), kind: 'bat' });
        g.bus.emit('toast', { big: 'BELL RUNG', small: 'The colony erupts in echolocating spirals' });
      } else if (fruitCol >= 0) {
        if (g.player.cash < FEED_COST) g.bus.emit('toast', { big: 'NO FRUIT', small: `Feeding the colony costs ${FEED_COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -FEED_COST, reason: 'bat fruit' });
          this.fedUntil = t + 600; this.fedColony = fruitCol; this.feeds++;
          g.bus.emit('toast', { big: 'COLONY FED', small: 'The next bandage pays 25 percent more' });
        }
      }
    }

    // moths flare around the lamps
    for (let i = 0; i < MOTH_N; i++) {
      const ph = this.mothPhase[i];
      this.mothPos[i * 3] = this.mothHome[i * 3] + Math.sin(t * 3.1 + ph) * 1.1 + Math.sin(t * 7.3 + ph * 2) * 0.3;
      this.mothPos[i * 3 + 1] = this.mothHome[i * 3 + 1] + Math.sin(t * 4.3 + ph * 1.7) * 0.45;
      this.mothPos[i * 3 + 2] = this.mothHome[i * 3 + 2] + Math.cos(t * 2.7 + ph) * 1.1;
    }
    (this.moths.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;

    for (let i = 0; i < N; i++) {
      const r = this.roosts[this.col[i]];
      const k = Math.min(1, this.emerge * 1.4 - (i % 7) * 0.1); // staggered emergence
      if (k <= 0.02) {
        // perched on the beam
        const px = r.x + Math.cos(this.perchA[i]) * 2.6, pz = r.z + Math.sin(this.perchA[i]) * 2.6;
        this.euler.set(0.15, Math.atan2(r.x - px, r.z - pz), 0, 'YXZ');
        this.quat.setFromEuler(this.euler);
        this.pos.set(px, r.y - 0.95 + Math.sin(t * 1.4 + this.phase[i]) * 0.02, pz);
        this.flapAttr.setX(i, 0);
      } else if (i === this.injured) {
        // limping circle, low and slow
        const a = this.phase[i] + t * 0.35;
        const px = r.x + Math.cos(a) * 5, pz = r.z + Math.sin(a) * 5;
        this.euler.set(0.1, -a + Math.PI / 2, Math.sin(t * 2 + this.phase[i]) * 0.12, 'YXZ');
        this.quat.setFromEuler(this.euler);
        this.pos.set(px, r.y + 2.4 + Math.sin(t * 2.2 + this.phase[i]) * 0.5, pz);
        this.flapAttr.setX(i, 0.55);
      } else {
        const scattered = t < this.scatterUntil[this.col[i]];
        const a = this.phase[i] + t * this.angSpeed[i] * (scattered ? 2.2 : 1);
        const rad = this.radius[i] * (0.25 + 0.75 * k);
        const cx = r.x + Math.sin(t * 0.13 + this.phase[i]) * 9;
        const cz = r.z + Math.cos(t * 0.11 + this.phase[i] * 1.3) * 9;
        const dec = Math.exp(-dt * 0.35);
        this.scat[i * 3] *= dec; this.scat[i * 3 + 1] *= dec; this.scat[i * 3 + 2] *= dec;
        const px = cx + Math.cos(a) * rad + this.scat[i * 3];
        const pz = cz + Math.sin(a) * rad + this.scat[i * 3 + 2];
        const py = r.y + 3 + Math.sin(t * 0.7 + this.phase[i]) * this.heightAmp[i] + this.scat[i * 3 + 1];
        const yaw = Math.atan2(-Math.sin(a) * this.angSpeed[i], Math.cos(a) * this.angSpeed[i]) + (this.angSpeed[i] > 0 ? Math.PI / 2 : -Math.PI / 2);
        this.euler.set(0.12, yaw, Math.sin(t * 1.8 + this.phase[i]) * 0.14, 'YXZ');
        this.quat.setFromEuler(this.euler);
        this.pos.set(px, py, pz);
        this.flapAttr.setX(i, scattered ? 1 : 0.85);
      }
      this.scl.setScalar(this.scale[i]);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.mesh.setMatrixAt(i, this.mat);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.flapAttr.needsUpdate = true;
    this.position.set(this.roosts[1].x, this.roosts[1].y, this.roosts[1].z);
  }
}
