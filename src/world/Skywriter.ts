/**
 * S15 — Skywriter. A small original biplane writes messages in smoke above the
 * bay at noon (11:00–13:00): it flies the serpentine dot paths of a 5×7 dot
 * font (pitch 5.5 m, letters 36.5 m wide) over (260, 160, 760), spelling the
 * newest local-model shipped feed line's first 14 letters, else `HAVOC BAY`.
 * Smoke is one InstancedMesh of billboard puffs (900 max, ring pool): a
 * thin soft ribbon — emitted every 0.055 s, starting ~2 m wide (lit dots
 * ~2.5 m), widening to under 6 m and fading out, so a trail can be followed
 * behind the plane but no puff is ever bigger than the plane. The plane then banks back on a wide
 * return loop and rewrites (fetching a fresh message each cycle).
 * Two draws (merged plane + prop) plus one smoke draw. Hidden when the player
 * is > 600 m away or the window is closed. No per-frame allocations.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const START = 11, END = 13;
const CX = 260, CY = 160, CZ = 760;
const PITCH = 5.5;          // m between dots
const COLS = 5, ROWS = 7;
const ADV = 6;              // dot columns per letter (5 glyph + 1 gap)
const SPEED = 30;          // m/s
const MAX_DIST = 600;
const MAX_PUFFS = 900;
const FETCH_EVERY = 20;     // s
const WIND_X = 3.2, WIND_Z = 1.6;
const FALLBACK = 'HAVOC BAY';

/** 5×7 dot font: 7 rows of 5, '1' = lit dot. */
const FONT: Record<string, string[]> = {
  A: ['01110','10001','10001','11111','10001','10001','10001'],
  B: ['11110','10001','10001','11110','10001','10001','11110'],
  C: ['01110','10001','10000','10000','10000','10001','01110'],
  D: ['11100','10010','10001','10001','10001','10010','11100'],
  E: ['11111','10000','10000','11110','10000','10000','11111'],
  F: ['11111','10000','10000','11110','10000','10000','10000'],
  G: ['01110','10001','10000','10111','10001','10001','01110'],
  H: ['10001','10001','10001','11111','10001','10001','10001'],
  I: ['01110','00100','00100','00100','00100','00100','01110'],
  J: ['00111','00010','00010','00010','00010','10010','01100'],
  K: ['10001','10010','10100','11000','10100','10010','10001'],
  L: ['10000','10000','10000','10000','10000','10000','11111'],
  M: ['10001','11011','10101','10101','10001','10001','10001'],
  N: ['10001','11001','10101','10011','10001','10001','10001'],
  O: ['01110','10001','10001','10001','10001','10001','01110'],
  P: ['11110','10001','10001','11110','10000','10000','10000'],
  Q: ['01110','10001','10001','10001','10101','10010','01101'],
  R: ['11110','10001','10001','11110','10100','10010','10001'],
  S: ['01111','10000','10000','01110','00001','00001','11110'],
  T: ['11111','00100','00100','00100','00100','00100','00100'],
  U: ['10001','10001','10001','10001','10001','10001','01110'],
  V: ['10001','10001','10001','10001','10001','01010','00100'],
  W: ['10001','10001','10001','10101','10101','10101','01010'],
  X: ['10001','01010','00100','00100','00100','01010','10001'],
  Y: ['10001','10001','01010','00100','00100','00100','00100'],
  Z: ['11111','00001','00010','00100','01000','10000','11111'],
  '0': ['01110','10001','10011','10101','11001','10001','01110'],
  '1': ['00100','01100','00100','00100','00100','00100','01110'],
  '2': ['01110','10001','00001','00010','00100','01000','11111'],
  '3': ['01110','10001','00001','01110','00001','10001','01110'],
  '4': ['00010','00110','01010','10010','11111','00010','00010'],
  '5': ['11111','10000','11110','00001','00001','10001','01110'],
  '6': ['01110','10000','10000','11110','10001','10001','01110'],
  '7': ['11111','00001','00010','00100','01000','01000','01000'],
  '8': ['01110','10001','10001','01110','10001','10001','01110'],
  '9': ['01110','10001','10001','01111','00001','00000','01110'],
  ' ': ['00000','00000','00000','00000','00000','00000','00000'],
};

interface FeedItem { kind?: string; by?: string; text?: string; at?: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class Skywriter implements System {
  private group = new THREE.Group();
  private prop: THREE.Mesh;
  private smoke!: THREE.InstancedMesh;
  private smokeFade!: THREE.InstancedBufferAttribute;
  private mats = new THREE.Matrix4();
  private pos = new THREE.Vector3(CX - 180, CY, CZ);
  private prevYaw = 0;
  private bank = 0;
  private wp = new Float32Array(0);   // x,y,z per waypoint
  private wpLit: Uint8Array = new Uint8Array(0);
  private wpIdx = 0;
  private message = FALLBACK;
  private pendingMessage = FALLBACK;
  private fetchT = 0;
  private fetching = false;
  private emitT = 0;
  private active = false;
  private announced = false;
  private wasActive = false;
  // smoke pool (ring buffer)
  private sPos = new Float32Array(MAX_PUFFS * 3);
  private sVel = new Float32Array(MAX_PUFFS * 3);
  private sAge = new Float32Array(MAX_PUFFS);
  private sLife = new Float32Array(MAX_PUFFS);
  private sSize = new Float32Array(MAX_PUFFS);
  private sPeak = new Float32Array(MAX_PUFFS);
  private _sv = new THREE.Vector3();
  private head = 0;
  private seed = 1;

  constructor(private game: Game) {
    (game as any).skywriter = this;
    this.prop = new THREE.Mesh(
      new THREE.CylinderGeometry(2.1, 2.1, 0.14, 20).rotateX(Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.6 }),
    );
    this.prop.position.set(0, 0.25, 3.9);
    this.prop.frustumCulled = false;
    this.group.add(new THREE.Mesh(this.buildPlane(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.15 })));
    this.group.add(this.prop);
    this.group.rotation.order = 'YXZ';
    this.group.visible = false;
    this.buildSmoke();
    this.group.add(this.smoke);
    this.game.gfx.scene.add(this.group);
    this.buildPath(this.message);
    this.poll();
  }

  debug() {
    const p = this.game.player.position;
    let alive = 0;
    for (let i = 0; i < MAX_PUFFS; i++) if (this.sAge[i] < this.sLife[i]) alive++;
    return {
      active: this.active, message: this.message, wp: `${this.wpIdx}/${this.wp.length / 3}`,
      puffs: alive, maxPuffs: MAX_PUFFS,
      x: +this.pos.x.toFixed(1), y: +this.pos.y.toFixed(1), z: +this.pos.z.toFixed(1),
      playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2), visible: this.group.visible,
    };
  }

  /** One merged mesh: cream fuselage, red wings, dark cockpit, tail. Forward +Z. */
  private buildPlane(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.CylinderGeometry(1.05, 0.62, 7.4, 10).rotateX(Math.PI / 2), 0xf2ead8)); // fuselage
    parts.push(tint(new THREE.SphereGeometry(0.85, 10, 8).scale(1, 0.9, 1.15).translate(0, 0.1, 3.6), 0xd83a2e)); // nose cap
    parts.push(tint(new THREE.BoxGeometry(11.4, 0.18, 1.7).translate(0, 1.7, 0.2), 0xd83a2e)); // upper wing
    parts.push(tint(new THREE.BoxGeometry(9.4, 0.18, 1.5).translate(0, -0.7, 0.2), 0xc8372a)); // lower wing
    for (const sx of [-3.6, 3.6]) parts.push(tint(new THREE.CylinderGeometry(0.09, 0.09, 2.4, 6).translate(sx, 0.5, 0.2), 0x39434e));
    parts.push(tint(new THREE.BoxGeometry(1.5, 0.95, 2.0).translate(0, 1.15, -0.7), 0x24313d)); // cockpit
    parts.push(tint(new THREE.BoxGeometry(4.6, 0.15, 1.2).translate(0, 0.35, -3.5), 0xd83a2e)); // tailplane
    parts.push(tint(new THREE.BoxGeometry(0.16, 2.3, 1.3).translate(0, 1.0, -3.5), 0xc8372a)); // fin
    parts.push(tint(new THREE.CylinderGeometry(0.55, 0.55, 0.3, 10).rotateZ(Math.PI / 2).translate(-0.9, -1.2, 0.6), 0x1c1c1c)); // wheel L
    parts.push(tint(new THREE.CylinderGeometry(0.55, 0.55, 0.3, 10).rotateZ(Math.PI / 2).translate(0.9, -1.2, 0.6), 0x1c1c1c)); // wheel R
    return mergeGeometries(parts, false)!;
  }

  private buildSmoke() {
    const geo = new THREE.PlaneGeometry(2, 2);
    geo.setAttribute('aFade', new THREE.InstancedBufferAttribute(new Float32Array(MAX_PUFFS), 1));
    this.smokeFade = geo.getAttribute('aFade') as THREE.InstancedBufferAttribute;
    this.smokeFade.setUsage(THREE.DynamicDrawUsage);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      vertexShader: `
        attribute float aFade;
        varying float vFade;
        varying vec2 vUv;
        void main() {
          vFade = aFade;
          vUv = uv;
          mat4 im = instanceMatrix;
          vec3 center = vec3(im[3][0], im[3][1], im[3][2]);
          float s = length(im[0].xyz);
          vec4 mv = modelViewMatrix * vec4(center, 1.0);
          vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
          vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
          mv.xyz += (right * position.x + up * position.y) * s;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying float vFade;
        varying vec2 vUv;
        void main() {
          float d = length(vUv - 0.5) * 2.0;
          float disc = smoothstep(1.0, 0.35, d);
          gl_FragColor = vec4(0.92, 0.95, 1.0, vFade * disc);
        }`,
    });
    this.smoke = new THREE.InstancedMesh(geo, mat, MAX_PUFFS);
    this.smoke.name = 'skywriter-smoke';
    this.smoke.frustumCulled = false;
    this.smoke.renderOrder = 3;
    this.smoke.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < MAX_PUFFS; i++) { this.mats.makeScale(0, 0, 0); this.smoke.setMatrixAt(i, this.mats); }
    this.smoke.instanceMatrix.needsUpdate = true;
  }

  /** First 14 alphanumerics of a ship line (digits kept), else the fallback. */
  private static extract(text: string): string {
    const m = String(text).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14);
    return m.length >= 3 ? m : FALLBACK;
  }

  private async poll() {
    if (this.fetching) return;
    this.fetching = true;
    try {
      const r = await fetch('/__devfeed', { cache: 'no-store' });
      const d = (await r.json()) as { items?: FeedItem[] };
      const items = Array.isArray(d?.items) ? d.items : [];
      let best: FeedItem | null = null;
      for (const it of items) {
        if (!it || it.kind !== 'ship' || it.by !== 'local' || !it.text) continue;
        if (!best || (it.at ?? 0) > (best.at ?? 0)) best = it;
      }
      if (best?.text) this.pendingMessage = Skywriter.extract(best.text);
    } catch { /* dev feed absent: keep the fallback message */ }
    finally { this.fetching = false; }
  }

  /**
   * Serpentine dot path over the text: rows top→bottom, each row swept across
   * all 6*letters columns (lit or not — smoke only fires near a lit dot).
   * Appends a wide return loop (south, west, north) so the next pass is a
   * continuous flight, not a teleport.
   */
  private buildPath(msg: string) {
    const letters = msg.split('');
    const totalCols = letters.length * ADV;
    const width = (totalCols - 1) * PITCH;
    const x0 = CX - width / 2;
    const topY = CY + (ROWS - 1) * PITCH * 0.5;
    const pts: number[] = [];
    const lit: number[] = [];
    for (let row = 0; row < ROWS; row++) {
      const ltr = row % 2 === 0;
      for (let c = 0; c < totalCols; c++) {
        const cc = ltr ? c : totalCols - 1 - c;
        const li = Math.floor(cc / ADV), col = cc % ADV;
        const glyph = FONT[letters[li] ?? ' '];
        const on = col < COLS && (glyph?.[row]?.[col] === '1') ? 1 : 0;
        pts.push(x0 + cc * PITCH, topY - row * PITCH, CZ);
        lit.push(on);
      }
    }
    const ex = x0 + width, y = topY - (ROWS - 1) * PITCH;
    const seg = (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay, bz - az) / 12));
      for (let i = 1; i <= n; i++) {
        pts.push(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n, az + ((bz - az) * i) / n);
        lit.push(0);
      }
    };
    seg(ex, y, CZ, ex, y, CZ + 150); // south
    seg(ex, y, CZ + 150, x0, y, CZ + 150); // west
    seg(x0, y, CZ + 150, x0, topY, CZ); // north to the first dot
    this.wp = Float32Array.from(pts);
    this.wpLit = Uint8Array.from(lit);
    this.wpIdx = 0;
    this.pos.set(x0, topY, CZ);
  }

  private spawnPuff(x: number, y: number, z: number, vx: number, vz: number, lit: boolean) {
    const i = this.head;
    this.head = (this.head + 1) % MAX_PUFFS;
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    const j = ((this.seed >>> 8) % 1000) / 1000 - 0.5;
    this.sPos[i * 3] = x; this.sPos[i * 3 + 1] = y; this.sPos[i * 3 + 2] = z;
    this.sVel[i * 3] = WIND_X * 0.6 + vx * 0.08 + j * 0.9;
    this.sVel[i * 3 + 1] = -0.15 + j * 0.3;
    this.sVel[i * 3 + 2] = WIND_Z * 0.6 + vz * 0.08 + j * 0.9;
    this.sAge[i] = 0;
    // Lit dots: brighter, slightly wider, long-lived (the letter). Between dots:
    // a faint, short-lived ribbon so the trail stays followable, never a blob.
    this.sLife[i] = lit ? 32 + ((this.seed >>> 4) % 100) / 10 : 10 + ((this.seed >>> 4) % 40) / 10; // 32–42 / 10–14 s
    this.sSize[i] = lit ? 1.0 + ((this.seed >>> 16) % 35) / 100 : 0.55 + ((this.seed >>> 16) % 20) / 100; // half-width: plane is 2 m wide in this geometry, so 2.2–2.7 / 1.1–1.5 m wide
    this.sPeak[i] = lit ? 0.34 : 0.15;
  }

  private updateSmoke(dt: number) {
    let any = false;
    for (let i = 0; i < MAX_PUFFS; i++) {
      this.sAge[i] += dt;
      const age = this.sAge[i], life = this.sLife[i];
      if (age >= life) {
        if (this.sSize[i] !== 0) { this.mats.makeScale(0, 0, 0); this.smoke.setMatrixAt(i, this.mats); this.smokeFade.setX(i, 0); this.sSize[i] = 0; }
        continue;
      }
      any = true;
      const k = age / life;
      this.sPos[i * 3] += this.sVel[i * 3] * dt;
      this.sPos[i * 3 + 1] += this.sVel[i * 3 + 1] * dt;
      this.sPos[i * 3 + 2] += this.sVel[i * 3 + 2] * dt;
      const size = this.sSize[i] * (1 + k * 1.15); // widen ~2.15x over its life: max ~5.8 m, under the plane's 7.4 m length
      this.mats.makeTranslation(this.sPos[i * 3], this.sPos[i * 3 + 1], this.sPos[i * 3 + 2]);
      this.mats.scale(this._sv.set(size, size, 1));
      this.smoke.setMatrixAt(i, this.mats);
      const fadeIn = Math.min(1, age / 0.8);
      const fadeOut = Math.min(1, (life - age) / 8);
      this.smokeFade.setX(i, this.sPeak[i] * fadeIn * fadeOut);
    }
    if (any) { this.smoke.instanceMatrix.needsUpdate = true; this.smokeFade.needsUpdate = true; }
  }

  update(dt: number) {
    if (dt <= 0) return;
    this.fetchT += dt;
    if (this.fetchT >= FETCH_EVERY) { this.fetchT = 0; this.poll(); }
    const tod = this.game.gfx.timeOfDay;
    const p = this.game.player.position;
    const inWindow = tod >= START && tod < END;
    if (!inWindow || Math.hypot(p.x - CX, p.z - CZ) > MAX_DIST) {
      if (this.wasActive) { this.wasActive = false; this.active = false; this.announced = false; this.group.visible = false; this.buildPath(this.pendingMessage); }
      if (!this.wasActive && !inWindow) { /* keep the smoke mesh hidden between shows */ }
      this.wasActive = false;
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      this.active = true;
      this.group.visible = true;
      if (this.pendingMessage !== this.message) { this.message = this.pendingMessage; this.buildPath(this.message); }
      if (!this.announced) {
        this.announced = true;
        this.game.bus.emit('toast', { big: 'SKYWRITER', small: `writing "${this.message}" over the bay` });
      }
    }
    // Follow the waypoint path at constant speed.
    const wp = this.wp, lit = this.wpLit;
    if (this.wpIdx >= wp.length / 3) { // loop closed: rewrite (fresh message)
      if (this.pendingMessage !== this.message) this.message = this.pendingMessage;
      this.buildPath(this.message);
    }
    const ti = this.wpIdx * 3;
    let dx = wp[ti] - this.pos.x, dy = wp[ti + 1] - this.pos.y, dz = wp[ti + 2] - this.pos.z;
    const dist = Math.hypot(dx, dy, dz);
    const step = SPEED * dt;
    if (dist <= Math.max(3.5, step)) {
      this.pos.set(wp[ti], wp[ti + 1], wp[ti + 2]);
      this.wpIdx++;
    } else {
      dx /= dist; dy /= dist; dz /= dist;
      this.pos.x += dx * step; this.pos.y += dy * step; this.pos.z += dz * step;
      // Continuous thin ribbon from the exhaust, just behind the nose: brighter
      // and longer-lived on lit dots (the letter), faint between them (the trail).
      this.emitT += dt;
      if (this.emitT >= 0.055) {
        this.emitT = 0;
        const ex = this.pos.x - dx * 4.2, ey = this.pos.y - dy * 4.2, ez = this.pos.z - dz * 4.2;
        this.spawnPuff(ex, ey, ez, dx * SPEED, dz * SPEED, lit[this.wpIdx] === 1);
      }
    }
    // Heading / bank / pitch from the velocity direction, smoothed.
    const yaw = Math.atan2(dx || 0, dz || 0);
    let dyaw = yaw - this.prevYaw;
    while (dyaw > Math.PI) dyaw -= Math.PI * 2;
    while (dyaw < -Math.PI) dyaw += Math.PI * 2;
    this.prevYaw = yaw;
    const targetBank = THREE.MathUtils.clamp(-dyaw * 6, -0.85, 0.85);
    this.bank += (targetBank - this.bank) * Math.min(1, dt * 5);
    const t = this.game.time;
    this.group.position.set(this.pos.x, this.pos.y + Math.sin(t * 0.6) * 0.8, this.pos.z);
    this.group.rotation.set(Math.sin(t * 0.4) * 0.02, yaw, this.bank);
    this.prop.rotation.z -= dt * 38;
    this.updateSmoke(dt);
  }
}
