/**
 * The Havoc Bay Air Show - three stunt biplanes weave aerobatic loops over the bay
 * south of the pier every evening (18:00-20:30, or game.airShow.start()), laying
 * fading smoke trails. A grandstand on the pier holds a crowd and an announcer's
 * booth: press E there to take a 5-minute calling shift - hit E in the green zone
 * of a sweeping timing bar 8 times to pay the pilots.
 * Draws: 1 InstancedMesh (planes) + 1 Points pool (smoke) + 1 merged kit mesh.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const CX = 262, CZ = 760; // show centre, open water south of the pier
const PLAT = { x: 289.2, z: 629 }; // where one takes the announcer shift: in front of the stand
const STAND = { x: 284.7, z: 629, y: 2 }; // the stand on the east side of the carnival deck, facing the water
const PLANES = [
  { r: 118, speed: 0.155, phase: 0.0, col: 0xd83a32 },
  { r: 96, speed: 0.135, phase: 2.1, col: 0xf2b705 },
  { r: 132, speed: 0.185, phase: 4.3, col: 0x22b8c8 },
];
const SMOKE_MAX = 1200, SMOKE_LIFE = 6;
const SHIFT_TIME = 300, CALLS_NEEDED = 8;

function colGeo(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, color: number, yaw = 0): THREE.BufferGeometry {
  const g = colGeo(new THREE.BoxGeometry(w, h, d), color);
  g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z));
  return g;
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, color: number, seg = 10, rotX = 0): THREE.BufferGeometry {
  const g = colGeo(new THREE.CylinderGeometry(rt, rb, h, seg), color);
  if (rotX) g.rotateX(rotX);
  g.translate(x, y, z);
  return g;
}

export class AirShow implements System {
  private root = new THREE.Group();
  private planes!: THREE.InstancedMesh;
  private smoke!: THREE.Points;
  private smokePos!: THREE.BufferAttribute;
  private smokeAge!: THREE.BufferAttribute;
  private smokeX = new Float32Array(SMOKE_MAX);
  private smokeY = new Float32Array(SMOKE_MAX);
  private smokeZ = new Float32Array(SMOKE_MAX);
  private smokeAgeArr = new Float32Array(SMOKE_MAX).fill(99);
  private smokeHead = 0;
  private active = false;
  private forcedUntil = 0;
  private frame = 0;
  private hint = document.createElement('div');
  private bar = document.createElement('div');
  private barFill = document.createElement('div');
  private shift = false;
  private shiftLeft = 0;
  private good = 0;
  private misses = 0;
  private cooldownUntil = 0;
  private sweep = 0;
  private readonly dummy = new THREE.Object3D();
  private readonly tmp = new THREE.Color();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).airShow = this;
    this.root.name = 'havoc-bay-air-show';
    this.root.visible = false;
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    this.bar.style.cssText = 'position:fixed;left:50%;bottom:70px;transform:translateX(-50%);width:320px;height:14px;border:2px solid #ffe9b0;background:linear-gradient(90deg,#5a3a3a 0%,#5a3a3a 44%,#3ad85a 44%,#3ad85a 62%,#5a3a3a 62%,#5a3a3a 100%);opacity:0;pointer-events:none;z-index:30';
    this.barFill.style.cssText = 'position:absolute;top:0;bottom:0;left:0;width:50%;background:rgba(255,255,255,.75)';
    this.bar.appendChild(this.barFill);
    const ui = document.getElementById('ui') ?? document.body;
    ui.appendChild(this.hint);
    ui.appendChild(this.bar);
    this.buildKit();
    this.buildPlanes();
    this.buildSmoke();
  }

  start() {
    this.forcedUntil = this.game.time + 240;
    this.game.bus.emit('toast', { big: 'AIR SHOW!', small: 'Three biplanes over the bay - head to the pier booth' });
  }

  debug() {
    return {
      active: this.active, visible: this.root.visible, planes: PLANES.length,
      smoke: this.aliveSmoke(), calls: this.good, shift: this.shift,
      hour: this.game.gfx.timeOfDay, forced: this.game.time < this.forcedUntil,
    };
  }

  private aliveSmoke(): number {
    let n = 0;
    for (let i = 0; i < SMOKE_MAX; i++) if (this.smokeAgeArr[i] < SMOKE_LIFE) n++;
    return n;
  }

  private buildPlanes() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(cyl(0.55, 0.35, 6.4, 0, 0, 0, 0xffffff, 12, Math.PI / 2)); // fuselage, nose +Z
    parts.push(box(9.6, 0.12, 1.15, 0, 0.55, 0.6, 0xd83a32)); // main wing
    parts.push(box(8.2, 0.12, 0.95, 0, 0.25, -1.5, 0xffffff)); // lower wing
    parts.push(box(3.4, 0.12, 1.0, 0, 0.35, -2.85, 0xd83a32)); // tailplane
    parts.push(box(0.12, 1.5, 1.1, 0, 0.75, -2.95, 0xffffff)); // fin
    parts.push(cyl(0.95, 0.95, 0.08, 0, 0, 3.35, 0x222222, 16, Math.PI / 2)); // prop disc
    parts.push(box(1.0, 0.7, 1.2, 0, 0.75, 1.1, 0x333333)); // cockpit
    const geo = mergeGeometries(parts)!;
    parts.forEach((g) => g.dispose());
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.35 });
    this.planes = new THREE.InstancedMesh(geo, mat, PLANES.length);
    this.planes.name = 'air-show-planes';
    this.planes.frustumCulled = false;
    PLANES.forEach((p, i) => { this.tmp.setHex(p.col); this.planes.setColorAt(i, this.tmp); });
    this.root.add(this.planes);
  }

  private buildSmoke() {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(SMOKE_MAX * 3).fill(0);
    const age = new Float32Array(SMOKE_MAX).fill(99);
    for (let i = 0; i < SMOKE_MAX; i++) pos[i * 3 + 1] = -999;
    this.smokePos = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
    this.smokeAge = new THREE.BufferAttribute(age, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.smokePos);
    geo.setAttribute('aAge', this.smokeAge);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uLife: { value: SMOKE_LIFE } },
      vertexShader: `
        attribute float aAge;
        varying float vFade;
        void main() {
          float life = ${SMOKE_LIFE.toFixed(1)};
          float f = clamp(1.0 - aAge / life, 0.0, 1.0);
          vFade = f * 0.42;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp((14.0 + aAge * 26.0) * (140.0 / max(1.0, -mv.z)), 1.0, 90.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying float vFade;
        void main() {
          float d = length(gl_PointCoord - vec2(0.5));
          float a = smoothstep(0.5, 0.12, d) * vFade;
          if (a < 0.01) discard;
          gl_FragColor = vec4(0.92, 0.92, 0.95, a);
        }`,
    });
    this.smoke = new THREE.Points(geo, mat);
    this.smoke.name = 'air-show-smoke';
    this.smoke.frustumCulled = false;
    this.smoke.renderOrder = 5;
    this.root.add(this.smoke);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // Grandstand deck + bleacher steps + canopy on the pier.
    parts.push(box(30, 1.0, 10, 0, 0.5, 0, 0x8a7a5e));
    parts.push(box(30, 0.35, 8, 0, 1.15, 1, 0xb8a888));
    for (let i = 0; i < 4; i++) parts.push(box(30, 0.4, 1.6, 0, 1.55 + i * 0.45, 3.2 + i * 1.15, 0xa89878));
    for (const dx of [-14, -5, 5, 14]) parts.push(cyl(0.14, 0.14, 4.6, dx, 3.3, -3.4, 0x5a5148, 6));
    parts.push(box(30, 0.25, 9, 0, 5.7, -1, 0xc8323a));
    parts.push(box(8, 2.6, 3, -9, 2.3, -2.5, 0x3a4a5e)); // announcer booth
    parts.push(box(8.4, 0.3, 3.4, -9, 3.75, -2.5, 0xd83a32));
    parts.push(box(3.2, 1.4, 0.4, -9, 2.4, -1.05, 0xffe9b0)); // booth window glow
    // Speaker stacks + static crowd silhouettes on the bleachers.
    for (const dx of [-15.5, 15.5]) {
      parts.push(box(1.2, 2.4, 1.2, dx, 2.2, -3.4, 0x222222));
      parts.push(box(0.9, 0.9, 0.2, dx, 3.1, -2.75, 0x111111));
    }
    const crowdCols = [0xe8b84a, 0x4a9ad8, 0xd86a8a, 0x6ad87a, 0xf2f2f2, 0x8a6ad8];
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 42; i++) {
      const x = -13.5 + rnd() * 27, row = Math.floor(rnd() * 4);
      const y = 1.85 + row * 0.45 + 0.55, z = 3.2 + row * 1.15 + (rnd() - 0.5) * 0.6;
      const c = crowdCols[i % crowdCols.length];
      parts.push(box(0.5, 0.9, 0.35, x, y, z, c));
      parts.push(cyl(0.16, 0.16, 0.35, x, y + 0.62, z, 0xe8c8a0, 6));
    }
    const geo = mergeGeometries(parts)!;
    parts.forEach((g) => g.dispose());
    // drawn round the origin, then made to fit between the midway and the rail
    geo.scale(0.8, 0.85, 0.68); geo.rotateY(-Math.PI / 2); geo.translate(STAND.x, STAND.y, STAND.z);
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.1 }));
    mesh.name = 'air-show-grandstand';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.root.add(mesh);
  }

  private posAt(i: number, t: number, out: THREE.Vector3, ahead = 0): THREE.Vector3 {
    const p = PLANES[i];
    const a = t * p.speed + p.phase + ahead;
    out.set(CX + Math.cos(a) * p.r, 88 + Math.sin(a * 2 + p.phase) * 13 + Math.sin(t * 0.7 + i * 2.1) * 4, CZ + Math.sin(a) * p.r * 0.72);
    return out;
  }

  private emitSmoke(x: number, y: number, z: number) {
    const i = this.smokeHead;
    this.smokeHead = (this.smokeHead + 1) % SMOKE_MAX;
    this.smokeX[i] = x; this.smokeY[i] = y; this.smokeZ[i] = z;
    this.smokeAgeArr[i] = 0;
  }

  private endShift(win: boolean, pay: number) {
    this.shift = false;
    this.cooldownUntil = this.game.time + 60;
    if (win) {
      this.game.bus.emit('cash', { amount: pay, reason: 'air show announcer' });
      this.game.bus.emit('toast', { big: 'SHOW CALLED!', small: `8 clean calls, +${pay} dollars from the pilots` });
      this.game.shake += 0.03;
    } else {
      this.game.bus.emit('toast', { big: 'SHOW FUMBLED', small: 'Too many missed calls - the pilots fly on without you' });
    }
    this.good = 0; this.misses = 0;
  }

  update(dt: number) {
    this.frame++;
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    this.active = (hour >= 18 && hour < 20.5) || this.game.time < this.forcedUntil;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    if (!this.active) {
      if (this.root.visible) this.root.visible = false;
      if (this.shift) { this.shift = false; this.good = 0; this.misses = 0; }
      if (this.hint.style.opacity !== '0') this.hint.style.opacity = '0';
      this.bar.style.opacity = '0';
      return;
    }
    if (dist > 650) {
      if (this.root.visible) this.root.visible = false;
      if (this.shift) { this.shift = false; this.good = 0; this.misses = 0; }
      this.hint.style.opacity = '0';
      this.bar.style.opacity = '0';
      return;
    }
    this.root.visible = true;
    // Planes on parametric loops, banked into their turns.
    const t = this.game.time;
    for (let i = 0; i < PLANES.length; i++) {
      this.posAt(i, t, this.a);
      this.posAt(i, t + 0.35, this.b);
      const dx = this.b.x - this.a.x, dz = this.b.z - this.a.z, dy = this.b.y - this.a.y;
      const bank = Math.sin(t * PLANES[i].speed + PLANES[i].phase) * 0.55 + (i % 2 ? 0.25 : -0.25);
      this.dummy.position.copy(this.a);
      this.dummy.rotation.order = 'YXZ';
      this.dummy.rotation.set(-Math.atan2(dy, Math.hypot(dx, dz)), Math.atan2(dx, dz), bank);
      this.dummy.updateMatrix();
      this.planes.setMatrixAt(i, this.dummy.matrix);
      if ((this.frame + i) % 2 === 0 && Math.abs(bank) > 0.3) {
        const fwd = Math.hypot(dx, dz) || 1;
        this.emitSmoke(this.a.x - (dx / fwd) * 3.4, this.a.y - 0.35, this.a.z - (dz / fwd) * 3.4);
      }
    }
    this.planes.instanceMatrix.needsUpdate = true;
    // Smoke drift + ageing (pool, no allocation).
    for (let i = 0; i < SMOKE_MAX; i++) {
      const age = this.smokeAgeArr[i];
      if (age >= SMOKE_LIFE) { this.smokePos.setXYZ(i, 0, -999, 0); this.smokeAge.setX(i, 99); continue; }
      const na = age + dt;
      this.smokeAgeArr[i] = na;
      this.smokeX[i] += -1.6 * dt; this.smokeY[i] += 1.1 * dt; this.smokeZ[i] += 0.8 * dt;
      this.smokePos.setXYZ(i, this.smokeX[i], this.smokeY[i], this.smokeZ[i]);
      this.smokeAge.setX(i, na);
    }
    this.smokePos.needsUpdate = true;
    this.smokeAge.needsUpdate = true;
    if (dist < 150) this.game.frameBlips.push({ x: PLAT.x, z: PLAT.z, color: '#ffd23e', size: 1.6 });
    // Announcer shift.
    let hint = '';
    if (this.shift) {
      this.shiftLeft -= dt;
      this.sweep = 1 - Math.abs(1 - 2 * ((t * 0.55) % 1));
      hint = `AIR SHOW CALLER - calls ${this.good}/${CALLS_NEEDED}, misses ${this.misses}/3 - press E in the GREEN`;
      this.barFill.style.width = `${(this.sweep * 100).toFixed(1)}%`;
      if (this.game.input.pressed('KeyE')) {
        if (this.sweep >= 0.44 && this.sweep <= 0.62) {
          this.good++;
          if (this.good >= CALLS_NEEDED) {
            const pay = 180 + Math.min(120, Math.floor(this.shiftLeft) * 2);
            this.endShift(true, pay);
            hint = '';
          }
        } else {
          this.misses++;
          if (this.misses >= 3) { this.endShift(false, 0); hint = ''; }
        }
      }
      if (this.shift && (this.shiftLeft <= 0 || Math.hypot(p.x - PLAT.x, p.z - PLAT.z) > 30)) {
        this.endShift(false, 0);
        hint = '';
      }
      this.bar.style.opacity = this.shift ? '1' : '0';
    } else {
      this.bar.style.opacity = '0';
      if (!this.game.player.vehicle && Math.hypot(p.x - PLAT.x, p.z - PLAT.z) < 4.2) {
        if (this.game.time < this.cooldownUntil) hint = 'Air show booth - announcer shift on a short break';
        else hint = 'Press E - take the announcer shift (5 min, call 8 manoeuvres)';
      }
      if (hint && this.game.input.pressed('KeyE') && this.game.time >= this.cooldownUntil) {
        this.shift = true;
        this.shiftLeft = SHIFT_TIME;
        this.good = 0; this.misses = 0;
        hint = 'AIR SHOW CALLER - press E in the GREEN when the bar sweeps through';
        this.game.bus.emit('toast', { big: 'ON AIR!', small: 'Call 8 manoeuvres in the green - 3 misses ends the shift' });
      }
    }
    if (this.hint.textContent !== hint) this.hint.textContent = hint;
    this.hint.style.opacity = hint ? '1' : '0';
  }
}
