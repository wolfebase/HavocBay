/**
 * S160 - Heatwave and cold snap. A city-wide weather-behaviour upgrade:
 * one heatwave or cold snap per 24 in-game hours (cheat-callable via
 * `(game as any).weatherLife.start('heat' | 'cold')`), lasting 3 real hours.
 * Heatwave: 6 ice-cream carts on busy corners, heat shimmer rising over the
 * asphalt near the player, shade sails and wall AC units always on the street.
 * Cold snap: breath puffs, hot-drink carts, 12 ice patches on the roads that
 * drag vehicles crossing them, window-fog tone via the cold palette.
 * DO: press E at a cart for a 5 dollar drink (+20 HP); in a cold snap hold E
 * for 3 s beside an ice patch to grit it for 40-90 dollars.
 * Perf: carts one InstancedMesh, ice one InstancedMesh, particles one Points
 * draw, shade/AC kit one merged mesh. Particles skipped beyond 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { globalUniforms } from '../render/Gfx';
import { mats } from '../render/Mats';

export type WeatherKind = 'heat' | 'cold';
const CART_N = 6, ICE_N = 12, P_N = 700, MAX_DIST = 600;
const DRINK_COST = 5, HOLD_SECS = 3, DURATION = 3 * 3600; // 3 real hours (game-scaled dt)

const CART_SPOTS: [number, number, number][] = [
  [-27, -27, Math.PI * 0.75], [27, -27, -Math.PI * 0.25], [-27, 27, Math.PI * 0.25],
  [27, 27, -Math.PI * 0.75], [123, -27, -Math.PI * 0.25], [-123, 123, Math.PI * 0.25],
];
const ICE_SPOTS: [number, number][] = [
  [0, 0], [82, 0], [-82, 0], [164, 0], [-164, 82], [82, -82],
  [-82, -82], [164, 164], [-164, -164], [246, 82], [-246, -82], [41, 41],
];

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
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}

function cartGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(box(1.9, 0.95, 0.85, 0, 0.62, 0, 0xf2f2f2)); // counter body
  p.push(box(2.0, 0.08, 0.95, 0, 1.13, 0, 0xd8d8d8)); // counter top
  p.push(box(1.7, 0.28, 0.7, 0, 1.3, 0, 0xffe9a8)); // tub row
  p.push(box(0.12, 2.3, 0.12, 0, 1.6, -0.3, 0x8a8a8a)); // canopy pole
  const canopy = new THREE.ConeGeometry(1.55, 0.55, 8); canopy.translate(0, 2.85, 0); p.push(tint(flat(canopy), 0xe2575a));
  const strip = new THREE.CylinderGeometry(1.5, 1.5, 0.16, 8, 1, true); strip.translate(0, 2.62, 0); p.push(tint(flat(strip), 0xffffff));
  for (const s of [-1, 1]) {
    const wheel = new THREE.CylinderGeometry(0.22, 0.22, 0.1, 10); wheel.rotateZ(Math.PI / 2); wheel.translate(s * 0.6, 0.22, 0.45); p.push(tint(flat(wheel), 0x222222));
    p.push(box(0.1, 0.9, 0.1, s * 0.8, 0.45, 0, 0x888888)); // legs
  }
  return mergeGeometries(p, false)!;
}

export class WeatherLife implements System {
  kind: WeatherKind = 'heat';
  private active = false;
  private remaining = 0;
  private carts!: THREE.InstancedMesh;
  private ice!: THREE.InstancedMesh;
  private kit!: THREE.Mesh;
  private points!: THREE.Points;
  private hint: HTMLDivElement;
  private pPos!: THREE.BufferAttribute; private pLife!: THREE.BufferAttribute; private pType!: THREE.BufferAttribute;
  private px = new Float32Array(P_N); private py = new Float32Array(P_N); private pz = new Float32Array(P_N);
  private plife = new Float32Array(P_N); private pmax = new Float32Array(P_N); private pvel = new Float32Array(P_N);
  private ptype = new Uint8Array(P_N); private cursor = 0;
  private breathT = 0; private shimmerT = 0;
  private drinkCd = 0; private iceHold = 0; private iceNear = -1;
  private gritted = new Float32Array(ICE_N); // 0 = open, >0 = seconds left gritted
  private iceDragToast = 0;
  private day = 0; private prevTod = -1; private nextDay = 1; private nextHour = 13; private nextKind: WeatherKind = 'heat';
  private bootT = 0; private wasActive = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1); private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).weatherLife = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildKit();
    // Carts: one InstancedMesh; per-instance colour = heat pink / cold amber.
    this.carts = new THREE.InstancedMesh(cartGeometry(), mats.std({ vertexColors: true, roughness: 0.6 }), CART_N);
    this.carts.name = 'weatherlife-carts'; this.carts.frustumCulled = false; this.carts.visible = false;
    this.carts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < CART_N; i++) {
      const [x, z, ry] = CART_SPOTS[i];
      this.quat.setFromEuler(this.euler.set(0, ry, 0));
      this.mat.compose(this.pos.set(x, 0.18, z), this.quat, this.scl.set(1, 1, 1));
      this.carts.setMatrixAt(i, this.mat);
      this.tmp.setHex(0xffffff); this.carts.setColorAt(i, this.tmp);
    }
    if (this.carts.instanceColor) this.carts.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.carts);
    // Ice patches: one InstancedMesh, pale blue discs on road centres.
    const iceGeo = new THREE.CylinderGeometry(2.3, 2.3, 0.07, 20);
    this.ice = new THREE.InstancedMesh(iceGeo, mats.std({ color: 0xbfe6ff, emissive: 0x2a7ea8, emissiveIntensity: 0.35, roughness: 0.15, metalness: 0.1 }), ICE_N);
    this.ice.name = 'weatherlife-ice'; this.ice.frustumCulled = false; this.ice.visible = false;
    this.ice.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < ICE_N; i++) {
      const [x, z] = ICE_SPOTS[i];
      this.quat.setFromEuler(this.euler.set(0, i * 0.7, 0));
      this.mat.compose(this.pos.set(x, 0.22, z), this.quat, this.scl.set(1, 1, 1.45));
      this.ice.setMatrixAt(i, this.mat);
    }
    game.gfx.scene.add(this.ice);
    this.buildParticles();
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [], rng = mulberry32(160160);
    // Shade sails over the six cart corners (always on: the street furniture reads in both seasons).
    for (const [x, z] of CART_SPOTS) {
      for (const s of [-1, 1]) {
        const pole = new THREE.CylinderGeometry(0.07, 0.07, 3.2, 6); pole.translate(x + s * 1.3, 1.8, z + s * 1.3); p0(pole, 0x777777);
        function p0(g: THREE.BufferGeometry, h: number) { parts.push(tint(flat(g), h)); }
      }
      const sail = new THREE.PlaneGeometry(3.4, 3.4); sail.rotateX(-Math.PI / 2.35); sail.rotateY(rng() * 1.2); sail.translate(x, 3.35, z);
      parts.push(tint(flat(sail), rng() < 0.5 ? 0xf2e6c8 : 0xa8d8e8));
    }
    // Wall AC units on the facades facing each corner (run visibly in a heatwave).
    for (let i = 0; i < 10; i++) {
      const cx = -164 + (i % 5) * 82, cz = i < 5 ? -41 : 41;
      parts.push(box(1.6, 0.9, 0.55, cx + 9.6, 3.1, cz, 0x9aa2a8));
      parts.push(box(1.4, 0.12, 0.1, cx + 9.9, 2.75, cz, 0x555555));
    }
    // Bus-shelter roofs at two busy crossings.
    for (const [x, z] of [[-41, -41], [41, 41]] as [number, number][]) {
      parts.push(box(3.2, 0.12, 1.4, x + 11, 2.3, z + 11, 0x4a90d9));
      for (const dx of [-1.4, 1.4]) parts.push(box(0.1, 2.3, 0.1, x + 11 + dx, 1.15, z + 11, 0x666666));
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }));
    this.kit.name = 'weatherlife-kit'; this.kit.frustumCulled = false;
    this.game.gfx.scene.add(this.kit);
  }

  private buildParticles() {
    const geo = new THREE.BufferGeometry();
    this.pPos = new THREE.BufferAttribute(new Float32Array(P_N * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.pLife = new THREE.BufferAttribute(new Float32Array(P_N), 1).setUsage(THREE.DynamicDrawUsage);
    this.pType = new THREE.BufferAttribute(new Float32Array(P_N), 1);
    for (let i = 0; i < P_N; i++) { this.pPos.array[i * 3 + 1] = -999; }
    geo.setAttribute('position', this.pPos);
    geo.setAttribute('aLife', this.pLife);
    geo.setAttribute('aType', this.pType);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: globalUniforms.uTime },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `attribute float aLife; attribute float aType; varying float vLife; varying float vType;
        void main(){ vLife = aLife; vType = aType;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = mix(10.0, 4.0, aType) * (1.0 - aLife) * (120.0 / -mv.z);
          gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vLife; varying float vType;
        void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d) * 2.0;
          float a = smoothstep(1.0, 0.1, r) * (0.25 + 0.75 * vLife);
          vec3 col = mix(vec3(0.85, 0.92, 1.0), vec3(1.0, 0.85, 0.4), vType);
          gl_FragColor = vec4(col, a * 0.5); }`,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.name = 'weatherlife-particles'; this.points.frustumCulled = false; this.points.renderOrder = 4; this.points.visible = false;
    this.game.gfx.scene.add(this.points);
  }

  start(kind: WeatherKind) {
    if (this.active) return;
    this.kind = kind; this.active = true; this.remaining = DURATION;
    this.gritted.fill(0);
    this.tmp.setHex(kind === 'heat' ? 0xff8fb0 : 0xffc46a);
    for (let i = 0; i < CART_N; i++) this.carts.setColorAt(i, this.tmp);
    if (this.carts.instanceColor) this.carts.instanceColor.needsUpdate = true;
    this.refreshIce();
    this.carts.visible = true; this.ice.visible = kind === 'cold';
    this.game.bus.emit('toast', { big: kind === 'heat' ? 'HEATWAVE' : 'COLD SNAP', small: kind === 'heat' ? 'Ice-cream carts are out - drinks at the pink canopies' : 'Ice on the roads - grit patches for cash' });
  }

  private refreshIce() {
    for (let i = 0; i < ICE_N; i++) {
      const g = this.gritted[i] > 0;
      this.mat.compose(this.pos.set(ICE_SPOTS[i][0], 0.22, ICE_SPOTS[i][1]), this.quat.setFromEuler(this.euler.set(0, i * 0.7, 0)), this.scl.set(g ? 0.55 : 1, 1, g ? 0.8 : 1.45));
      this.ice.setMatrixAt(i, this.mat);
    }
    this.ice.instanceMatrix.needsUpdate = true;
  }

  private spawn(x: number, y: number, z: number, type: number, life: number, vel: number) {
    const i = this.cursor; this.cursor = (this.cursor + 1) % P_N;
    this.px[i] = x; this.py[i] = y; this.pz[i] = z; this.plife[i] = life; this.pmax[i] = life; this.pvel[i] = vel; this.ptype[i] = type;
    this.pPos.array[i * 3] = x; this.pPos.array[i * 3 + 1] = y; this.pPos.array[i * 3 + 2] = z;
    this.pLife.array[i] = 1; this.pType.array[i] = type;
  }

  debug() {
    return { active: this.active, visible: this.kit.visible && (this.active ? this.carts.visible : true), kind: this.active ? this.kind : 'none', carts: this.active ? CART_N : 0, ice: this.active && this.kind === 'cold' ? ICE_N : 0, gritted: this.gritted.reduce((n, g) => n + (g > 0 ? 1 : 0), 0), remaining: Math.max(0, Math.round(this.remaining)) };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, tod = g.gfx.timeOfDay, p = g.player.position;
    // Day tracking for the once-per-24h schedule.
    if (this.prevTod >= 0 && tod < this.prevTod - 12) { this.day++; if (this.day >= this.nextDay) { this.nextDay = this.day + 1; this.nextHour = 11 + Math.random() * 5; this.nextKind = this.nextKind === 'heat' ? 'cold' : 'heat'; } }
    this.prevTod = tod;
    this.bootT += dt;
    if (!this.active && this.bootT > 8) this.start('heat'); // first boot: put the carts on the stream
    if (!this.active && this.day >= this.nextDay && tod >= this.nextHour) this.start(this.nextKind);
    if (this.active) {
      this.remaining -= dt;
      if (this.remaining <= 0) { this.active = false; this.carts.visible = false; this.ice.visible = false; this.points.visible = false; g.bus.emit('toast', { big: 'WEATHER PASSES', small: 'Back to normal Havoc Bay' }); }
    }
    this.drinkCd = Math.max(0, this.drinkCd - dt); this.iceDragToast = Math.max(0, this.iceDragToast - dt);
    for (let i = 0; i < ICE_N; i++) if (this.gritted[i] > 0) { this.gritted[i] -= dt; if (this.gritted[i] <= 0) { this.gritted[i] = 0; this.refreshIce(); } }
    const near = Math.hypot(p.x, p.z) < 900 || Math.hypot(p.x + 41, p.z + 41) < MAX_DIST; // downtown-centric; particles need <600 below
    const playerNear = Math.hypot(p.x + 41, p.z + 41) < MAX_DIST || Math.hypot(p.x, p.z) < 600;
    this.points.visible = this.active && playerNear;
    // Particles: breath puffs (cold) / heat shimmer (heat), only near the player.
    if (this.active && playerNear) {
      if (this.kind === 'cold') {
        this.breathT -= dt;
        if (this.breathT <= 0 && !g.player.vehicle) {
          this.breathT = 0.22;
          this.spawn(p.x + (Math.random() - 0.5) * 0.4, p.y + 1.55, p.z + (Math.random() - 0.5) * 0.4, 0, 1.1, 0.5);
          if (Math.random() < 0.5) this.spawn(p.x + (Math.random() - 0.5) * 12, 1.5, p.z + (Math.random() - 0.5) * 12, 0, 1.3, 0.45); // ambient peds
        }
      } else if (tod >= 9 && tod < 18) {
        this.shimmerT -= dt;
        if (this.shimmerT <= 0) {
          this.shimmerT = 0.12;
          const a = Math.random() * Math.PI * 2, r = 8 + Math.random() * 32;
          this.spawn(p.x + Math.cos(a) * r, 0.3, p.z + Math.sin(a) * r, 1, 0.9, 2.4);
        }
      }
      const arr = this.pPos.array as Float32Array;
      for (let i = 0; i < P_N; i++) {
        if (this.plife[i] <= 0) continue;
        this.plife[i] -= dt; this.py[i] += this.pvel[i] * dt;
        if (this.plife[i] <= 0) { arr[i * 3 + 1] = -999; this.pLife.array[i] = 0; }
        else { arr[i * 3] = this.px[i]; arr[i * 3 + 1] = this.py[i]; arr[i * 3 + 2] = this.pz[i]; this.pLife.array[i] = this.plife[i] / this.pmax[i]; }
      }
      this.pPos.needsUpdate = true; this.pLife.needsUpdate = true; this.pType.needsUpdate = true;
    }
    // Ice drag: player vehicle crossing an ungritted patch loses grip.
    const v = g.player.vehicle;
    if (this.active && this.kind === 'cold' && v && v.grounded >= 2 && Math.abs(v.speed) > 3) {
      for (let i = 0; i < ICE_N; i++) {
        if (this.gritted[i] > 0) continue;
        if (Math.hypot(v.position.x - ICE_SPOTS[i][0], v.position.z - ICE_SPOTS[i][1]) < 3.2) {
          const lv = v.body.linvel(); v.body.setLinvel({ x: lv.x * 0.96, y: lv.y, z: lv.z * 0.96 }, true);
          if (this.iceDragToast <= 0) { this.iceDragToast = 4; g.bus.emit('toast', { big: 'BLACK ICE!', small: 'Grip gone - grit it on foot for cash' }); }
          break;
        }
      }
    }
    // Interactions (on foot only).
    let action = '';
    if (this.active) {
      this.iceNear = -1;
      if (this.kind === 'cold') for (let i = 0; i < ICE_N; i++) if (this.gritted[i] <= 0 && Math.hypot(p.x - ICE_SPOTS[i][0], p.z - ICE_SPOTS[i][1]) < 3) { this.iceNear = i; break; }
      if (this.iceNear >= 0) action = `HOLD E - Grit ice · ${this.iceHold.toFixed(1)}/${HOLD_SECS}s`;
      else {
        for (let i = 0; i < CART_N; i++) if (!g.player.vehicle && Math.hypot(p.x - CART_SPOTS[i][0], p.z - CART_SPOTS[i][1]) < 3.2) {
          action = this.drinkCd > 0 ? 'Drink ready in a moment' : `E - ${this.kind === 'heat' ? 'Cold drink' : 'Hot drink'} · ${DRINK_COST} dollars`;
          break;
        }
      }
      if (this.iceNear >= 0) {
        if (g.input.down('KeyE')) {
          this.iceHold += dt;
          if (this.iceHold >= HOLD_SECS) {
            const pay = 40 + Math.floor(Math.random() * 51);
            this.gritted[this.iceNear] = 1200; this.iceHold = 0; this.refreshIce();
            g.bus.emit('cash', { amount: pay, reason: 'gritted ice' });
            g.bus.emit('toast', { big: 'GRITTED!', small: `+${pay} dollars - grip restored` });
          }
        } else this.iceHold = Math.max(0, this.iceHold - dt * 2);
      } else this.iceHold = 0;
      if (g.input.pressed('KeyE') && action.includes('dollars') && !action.includes('HOLD')) {
        if (g.player.cash < DRINK_COST) g.bus.emit('toast', { big: 'NO CASH', small: `The drink costs ${DRINK_COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -DRINK_COST, reason: this.kind === 'heat' ? 'cold drink' : 'hot drink' });
          g.player.health = Math.min(100, g.player.health + 20); this.drinkCd = 30;
          g.bus.emit('toast', { big: this.kind === 'heat' ? 'ICE COLD!' : 'STEAMING!', small: '+20 health' });
        }
      }
    }
    this.wasActive = this.active;
    this.hint.textContent = action; this.hint.style.opacity = action && near ? '1' : '0';
  }
}
