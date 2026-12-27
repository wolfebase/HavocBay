/**
 * S221 - The Great Duck Flotilla. 08:00-19:00, 12 giant rubber ducks
 * (5-8 m) bob and drift in the bay south of the pier (x 200-380,
 * z 560-820) with 3 duckling followers, a start ring on the rail of
 * the carnival deck at (262, 688) and 5 air gates. Press E at a duck for a 10 dollar ride: W/S
 * throttle, A/D steer, hold E to quack (splash burst + `quack` bus
 * event). Thread all 5 gates in order within 5 real minutes for
 * 100-250 dollars; a fast gate hit pays a 25 dollar bonus, a steep
 * roll held 3 s capsizes you back on the sand. Ducks bed down at
 * night. Ducks/ducklings/gates are one InstancedMesh each, splash
 * one Points pool: 4 draws, skipped when the player is > 600 m away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';

const N_DUCKS = 12, N_DUCKLINGS = 3, SPLASH_N = 500;
const START_H = 8, END_H = 19, RENT = 10, LIMIT = 300, MAX_D = 600;
const CX = 290, CZ = 690, START_X = 262, START_Z = 688, DECK_Y = 2, SAND_X = 262, SAND_Z = 530;
const GATES: [number, number][] = [[228, 612], [302, 622], [362, 700], [300, 772], [230, 702]];
const DUCK_COLOURS = [0xffd23e, 0xff8c1a, 0xff5a7a, 0x35e08a, 0x2ec4ff, 0xb45cff, 0xff6b35, 0xffe066];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number,
  x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}

/** Rubber duck facing +Z, ~3 m long before instance scaling. Body white so instanceColor tints the coat. */
function duckGeo(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.SphereGeometry(1, 14, 10).scale(0.85, 0.62, 1.45), 0xffffff, 0, 0.1, 0);
  part(p, new THREE.SphereGeometry(0.55, 10, 8).scale(0.85, 0.7, 1.1), 0xffffff, 0, 0.62, 0.85, 0.25);
  part(p, new THREE.SphereGeometry(0.42, 12, 9), 0xffffff, 0, 1.28, 1.05);
  part(p, new THREE.BoxGeometry(0.55, 0.16, 0.62), 0xff8c1a, 0, 1.2, 1.55);
  for (const s of [-1, 1]) {
    part(p, new THREE.SphereGeometry(0.07, 8, 6), 0x111111, s * 0.17, 1.38, 1.38);
    part(p, new THREE.SphereGeometry(0.34, 9, 7).scale(1, 0.45, 0.7), 0xffffff, s * 0.95, 0.02, -0.1);
  }
  part(p, new THREE.ConeGeometry(0.5, 1.1, 8).rotateX(-Math.PI / 2.4), 0xffffff, 0, 0.28, -1.55);
  part(p, new THREE.SphereGeometry(0.3, 8, 6).scale(1, 0.35, 1), 0xffffff, 0, -0.28, 0.5);
  return mergeGeometries(p, false)!;
}
function gateGeo(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    part(p, new THREE.CylinderGeometry(0.3, 0.36, 6.5, 8), 0xffd23e, s * 5.5, 3.2, 0);
    part(p, new THREE.SphereGeometry(0.55, 10, 8), s < 0 ? 0xff4040 : 0x35e08a, s * 5.5, 6.6, 0);
    part(p, new THREE.BoxGeometry(1.2, 0.7, 0.15), 0xff8c1a, s * 5.5, 5.4, 0);
  }
  part(p, new THREE.CylinderGeometry(0.22, 0.22, 11.4, 8), 0xffd23e, 0, 6.6, 0, 0, 0, Math.PI / 2);
  return mergeGeometries(p, false)!;
}
export class DuckFlotilla implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  readonly position = new THREE.Vector3(START_X, DECK_Y, START_Z);
  private ducks!: THREE.InstancedMesh;
  private ducklings!: THREE.InstancedMesh;
  private gates!: THREE.InstancedMesh;
  private startMark = new THREE.Group();
  private startRing!: InstHandle;
  private splashGeo: THREE.BufferGeometry;
  private splash: THREE.Points;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private homeX = new Float32Array(N_DUCKS);
  private homeZ = new Float32Array(N_DUCKS);
  private phase = new Float32Array(N_DUCKS);
  private scale = new Float32Array(N_DUCKS);
  private yaw = new Float32Array(N_DUCKS);
  private duckX = new Float32Array(N_DUCKS);
  private duckZ = new Float32Array(N_DUCKS);
  private duckY = new Float32Array(N_DUCKS);
  private dTarget = new Int32Array(N_DUCKLINGS);
  private dX = new Float32Array(N_DUCKLINGS);
  private dZ = new Float32Array(N_DUCKLINGS);
  private dPhase = new Float32Array(N_DUCKLINGS);
  private sPos = new Float32Array(SPLASH_N * 3);
  private sVel = new Float32Array(SPLASH_N * 3);
  private sLife = new Float32Array(SPLASH_N);
  private sMax = new Float32Array(SPLASH_N);
  private sSize = new Float32Array(SPLASH_N);
  private sCol = new Float32Array(SPLASH_N * 3);
  private sDat = new Float32Array(SPLASH_N * 2);
  private sFree = new Int32Array(SPLASH_N);
  private sFreeTop = SPLASH_N;
  private sAlive = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3();
  private scl = new THREE.Vector3(); private tmpCol = new THREE.Color();
  private visible = false;
  private riding = false; private rideIdx = -1;
  private rx = 0; private rz = 0; private rYaw = 0; private rSpeed = 0; private rRoll = 0;
  private nextGate = 0; private elapsed = 0; private rollT = 0;
  private quackCd = 0; private splashAcc = 0; private hudT = 0; private lastHint = '';
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).ducks = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;top:64px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;color:#fff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    this.hud.innerHTML = '<div style="font-size:24px;font-weight:800;letter-spacing:3px;color:#ffd23e">THE GREAT DUCK FLOTILLA</div>' +
      '<div id="hb-duck-line" style="font-size:18px;font-weight:700;letter-spacing:1px">Gate 1 of 5 &middot; 5:00</div>';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);

    for (let i = 0; i < SPLASH_N; i++) { this.sFree[i] = SPLASH_N - 1 - i; this.sPos[i * 3 + 1] = -999; }
    for (let i = 0; i < N_DUCKS; i++) {
      // Two tight rafts (west/east) instead of a grid across the whole bay,
      // so the water between them stays open at sunset.
      const raft = i < 6 ? 0 : 1;
      const k = i % 6;
      this.homeX[i] = (raft ? 332 : 190) + (k % 3) * 9 + (k >= 3 ? 4 : 0);
      this.homeZ[i] = (raft ? 696 : 656) + Math.floor(k / 3) * 9 + (k % 3) * 2;
      this.phase[i] = i * 1.37;
      this.scale[i] = 1.7 + (i % 3) * 0.45;
      this.yaw[i] = i * 0.7;
      this.duckX[i] = this.homeX[i]; this.duckZ[i] = this.homeZ[i];
      this.dTarget[i] = i % N_DUCKS; this.dPhase[i] = i * 2.1;
      this.dX[i] = this.homeX[i] + 4; this.dZ[i] = this.homeZ[i] + 4;
    }

    const duckMat = mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.02, flatShading: true });
    this.ducks = new THREE.InstancedMesh(duckGeo(), duckMat, N_DUCKS);
    this.ducks.name = 'duck-flotilla-ducks';
    this.ducks.frustumCulled = false; this.ducks.visible = false;
    this.ducks.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_DUCKS; i++) { this.tmpCol.setHex(DUCK_COLOURS[i % DUCK_COLOURS.length]); this.ducks.setColorAt(i, this.tmpCol); }
    if (this.ducks.instanceColor) this.ducks.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.ducks);

    this.ducklings = new THREE.InstancedMesh(duckGeo(), duckMat, N_DUCKLINGS);
    this.ducklings.name = 'duck-flotilla-ducklings';
    this.ducklings.frustumCulled = false; this.ducklings.visible = false;
    this.ducklings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_DUCKLINGS; i++) { this.tmpCol.setHex(0xffe066); this.ducklings.setColorAt(i, this.tmpCol); }
    if (this.ducklings.instanceColor) this.ducklings.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.ducklings);

    this.gates = new THREE.InstancedMesh(gateGeo(),
      mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.1, flatShading: true }), GATES.length);
    this.gates.name = 'duck-flotilla-gates';
    this.gates.frustumCulled = false; this.gates.visible = false;
    for (let i = 0; i < GATES.length; i++) {
      this.mat.compose(this.pos.set(GATES[i][0], this.waterY(GATES[i][0], GATES[i][1]) - 0.4, GATES[i][1]),
        this.quat.setFromEuler(this.euler.set(0, i * 0.6, 0)), this.scl.set(1, 1, 1));
      this.gates.setMatrixAt(i, this.mat);
    }
    game.gfx.scene.add(this.gates);

    // No start buoy in the water: the start mark is a 3 m ring on the
    // carnival deck's south rail (deck floor y = 2), just inside the rail.
    this.startMark.name = 'duck-flotilla-start';
    game.gfx.scene.add(this.startMark);
    this.startRing = inst.add('ring', { x: START_X, y: DECK_Y + 0.06, z: START_Z, scale: 3, color: 0xffd23e, owner: this.startMark, visible: false });

    this.splashGeo = new THREE.BufferGeometry();
    this.splashGeo.setAttribute('position', new THREE.BufferAttribute(this.sPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.splashGeo.setAttribute('aCol', new THREE.BufferAttribute(this.sCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.splashGeo.setAttribute('aDat', new THREE.BufferAttribute(this.sDat, 2).setUsage(THREE.DynamicDrawUsage));
    const splashMat = new THREE.ShaderMaterial({
      uniforms: { uPR: { value: 1 } },
      vertexShader: `
        attribute vec3 aCol; attribute vec2 aDat; uniform float uPR;
        varying vec3 vCol; varying float vLife;
        void main(){ vCol = aCol; vLife = aDat.x;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(aDat.y * uPR * 240.0 / max(1.0, -mv.z), 1.0, 40.0); }`,
      fragmentShader: `
        varying vec3 vCol; varying float vLife;
        void main(){
          if (vLife < 0.02) discard;
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.1, d) * smoothstep(0.0, 0.15, vLife);
          gl_FragColor = vec4(vCol * (0.85 + 0.5 * vLife) * a, a); }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    this.splash = new THREE.Points(this.splashGeo, splashMat);
    this.splash.name = 'duck-flotilla-splash';
    this.splash.frustumCulled = false; this.splash.renderOrder = 8; this.splash.visible = false;
    game.gfx.scene.add(this.splash);
  }

  debug() {
    return {
      active: this.isOpen(), visible: this.visible, ducks: N_DUCKS, ducklings: N_DUCKLINGS,
      gates: GATES.length, nextGate: this.nextGate, riding: this.riding, rideIdx: this.rideIdx,
      elapsed: +this.elapsed.toFixed(1), speed: +this.rSpeed.toFixed(1), roll: +this.rRoll.toFixed(2),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch {}
    return -0.6;
  }
  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch {}
    return 0;
  }
  private setHint(s: string) {
    if (s === this.lastHint) return;
    this.lastHint = s;
    this.hint.textContent = s;
    this.hint.style.opacity = s ? '1' : '0';
  }
  private setHud(s: string) {
    if (s === this.lastHud) return;
    this.lastHud = s;
    const el = document.getElementById('hb-duck-line');
    if (el) el.innerHTML = s;
  }

  private spawnSplash(x: number, y: number, z: number, count: number, spread: number, up: number, size: number) {
    for (let n = 0; n < count; n++) {
      if (this.sFreeTop <= 0) return;
      const i = this.sFree[--this.sFreeTop];
      const a = Math.random() * Math.PI * 2, r = Math.random() * spread;
      this.sPos[i * 3] = x + Math.cos(a) * r;
      this.sPos[i * 3 + 1] = y;
      this.sPos[i * 3 + 2] = z + Math.sin(a) * r;
      const sp = 1.5 + Math.random() * 3.5;
      this.sVel[i * 3] = Math.cos(a) * sp; this.sVel[i * 3 + 1] = up * (0.5 + Math.random() * 0.8); this.sVel[i * 3 + 2] = Math.sin(a) * sp;
      this.sLife[i] = this.sMax[i] = 0.8 + Math.random() * 1.1;
      this.sSize[i] = size * (0.6 + Math.random() * 0.9);
      const v = 0.8 + Math.random() * 0.2;
      this.sCol[i * 3] = v * 0.8; this.sCol[i * 3 + 1] = v * 0.95; this.sCol[i * 3 + 2] = v;
      this.sDat[i * 2] = 1; this.sDat[i * 2 + 1] = this.sSize[i];
    }
  }

  private updateSplash(dt: number) {
    let alive = 0;
    for (let i = 0; i < SPLASH_N; i++) {
      if (this.sLife[i] <= 0) continue;
      this.sLife[i] -= dt;
      if (this.sLife[i] <= 0) {
        this.sPos[i * 3 + 1] = -999; this.sDat[i * 2] = 0;
        if (this.sFreeTop < SPLASH_N) this.sFree[this.sFreeTop++] = i;
        continue;
      }
      alive++;
      this.sVel[i * 3 + 1] -= 9.5 * dt;
      const damp = Math.max(0, 1 - 1.3 * dt);
      this.sVel[i * 3] *= damp; this.sVel[i * 3 + 1] *= damp; this.sVel[i * 3 + 2] *= damp;
      this.sPos[i * 3] += this.sVel[i * 3] * dt;
      this.sPos[i * 3 + 1] += this.sVel[i * 3 + 1] * dt;
      this.sPos[i * 3 + 2] += this.sVel[i * 3 + 2] * dt;
      if (this.sPos[i * 3 + 1] < this.waterY(this.sPos[i * 3], this.sPos[i * 3 + 2]) + 0.1 && this.sVel[i * 3 + 1] < 0) {
        this.sPos[i * 3 + 1] = this.waterY(this.sPos[i * 3], this.sPos[i * 3 + 2]) + 0.1;
        this.sVel[i * 3 + 1] *= -0.25;
      }
      this.sDat[i * 2] = this.sLife[i] / this.sMax[i];
      this.sDat[i * 2 + 1] = this.sSize[i];
    }
    this.sAlive = alive;
    (this.splashGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.splashGeo.getAttribute('aCol') as THREE.BufferAttribute).needsUpdate = true;
    (this.splashGeo.getAttribute('aDat') as THREE.BufferAttribute).needsUpdate = true;
    this.splash.visible = alive > 0;
  }

  private startRide(idx: number) {
    const g = this.game;
    if (g.player.cash < RENT) { g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `The duck ride costs ${RENT} dollars` }); return; }
    g.bus.emit('cash', { amount: -RENT, reason: 'Duck flotilla ride' });
    this.riding = true; this.rideIdx = idx;
    this.rx = this.duckX[idx]; this.rz = this.duckZ[idx]; this.rYaw = this.yaw[idx];
    this.rSpeed = 0; this.rRoll = 0; this.nextGate = 0; this.elapsed = 0; this.rollT = 0; this.quackCd = 0;
    g.player.frozen = true; g.player.velocity.set(0, 0, 0);
    g.bus.emit('toast', { big: 'DUCK RIDE!', small: 'W/S throttle, A/D steer, hold E to quack - thread 5 gates' });
    this.hud.style.opacity = '1';
  }

  private endRide(win: boolean, reason: string) {
    const g = this.game;
    this.riding = false; this.rideIdx = -1; this.rSpeed = 0;
    g.player.frozen = false; g.player.velocity.set(0, 0, 0);
    this.hud.style.opacity = '0';
    if (win) {
      const pay = Math.round(100 + 150 * Math.max(0, LIMIT - this.elapsed) / LIMIT);
      g.bus.emit('cash', { amount: pay, reason: 'Duck flotilla course' });
      g.bus.emit('toast', { big: 'FLOTILLA CHAMPION!', small: `All 5 gates - ${pay} dollars` });
    } else {
      g.player.teleport(new THREE.Vector3(SAND_X, this.groundY(SAND_X, SAND_Z), SAND_Z));
      g.bus.emit('toast', { big: 'DUCK RIDE OVER', small: reason });
    }
  }

  private updateRide(dt: number) {
    const g = this.game, inp = g.input;
    this.elapsed += dt;
    if (this.elapsed >= LIMIT) { this.endRide(false, 'Time up - the ducks drift on without you'); return; }
    const steer = inp.axis('KeyA', 'KeyD');
    const thrust = inp.axis('KeyW', 'KeyS');
    this.rSpeed = THREE.MathUtils.clamp(this.rSpeed + thrust * 6 * dt, -2, 9);
    this.rYaw += steer * (0.4 + 0.25 * Math.abs(this.rSpeed) / 9) * dt * (this.rSpeed < 0 ? -1 : 1);
    this.rx += Math.sin(this.rYaw) * this.rSpeed * dt;
    this.rz += Math.cos(this.rYaw) * this.rSpeed * dt;
    this.rx = THREE.MathUtils.clamp(this.rx, 195, 385);
    this.rz = THREE.MathUtils.clamp(this.rz, 555, 825);
    const targetRoll = -steer * 0.38 * (Math.abs(this.rSpeed) / 9) + Math.sin(g.time * 1.3 + this.rideIdx) * 0.06;
    this.rRoll += (targetRoll - this.rRoll) * Math.min(1, 5 * dt);
    if (Math.abs(this.rRoll) > 0.5) {
      this.rollT += dt;
      if (this.rollT > 3) { this.spawnSplash(this.rx, this.waterY(this.rx, this.rz) + 0.4, this.rz, 60, 3, 5, 1.6); this.endRide(false, 'Capsized! The duck rights itself'); return; }
    } else this.rollT = 0;

    const wy = this.waterY(this.rx, this.rz);
    this.duckX[this.rideIdx] = this.rx; this.duckZ[this.rideIdx] = this.rz; this.duckY[this.rideIdx] = wy + 0.15;
    this.yaw[this.rideIdx] = this.rYaw;
    g.player.teleport(new THREE.Vector3(this.rx, wy + 0.9, this.rz));
    g.player.facing = this.rYaw;
    this.splashAcc += dt;
    if (Math.abs(this.rSpeed) > 3 && this.splashAcc > 0.25) {
      this.splashAcc = 0;
      this.spawnSplash(this.rx - Math.sin(this.rYaw) * 2.2, wy + 0.3, this.rz - Math.cos(this.rYaw) * 2.2, 5, 1.2, 2.2, 1.1);
    }
    this.quackCd -= dt;
    if (inp.down('KeyE') && this.quackCd <= 0) {
      this.quackCd = 0.6;
      this.spawnSplash(this.rx + Math.sin(this.rYaw) * 2.5, wy + 1.2, this.rz + Math.cos(this.rYaw) * 2.5, 22, 1.6, 4, 1.3);
      (g.bus as any).emit('quack', { position: { x: this.rx, y: wy + 1.2, z: this.rz }, duck: this.rideIdx });
      g.shake += 0.015;
    }
    if (this.nextGate < GATES.length) {
      const gt = GATES[this.nextGate];
      if (Math.hypot(this.rx - gt[0], this.rz - gt[1]) < 8) {
        const fast = this.rSpeed > 6.5;
        if (fast) g.bus.emit('cash', { amount: 25, reason: 'Duck gate speed bonus' });
        g.bus.emit('toast', { big: `GATE ${this.nextGate + 1} OF 5`, small: fast ? 'Full speed bonus - 25 dollars' : 'Clean through' });
        this.spawnSplash(gt[0], this.waterY(gt[0], gt[1]) + 0.4, gt[1], 30, 3, 5, 1.5);
        this.nextGate++;
        if (this.nextGate >= GATES.length) { this.endRide(true, ''); return; }
      }
      g.frameBlips.push({ x: gt[0], z: gt[1], color: '#ffd23e' });
    }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.25;
      const rem = Math.max(0, Math.ceil(LIMIT - this.elapsed));
      this.setHud(`Gate ${Math.min(this.nextGate + 1, GATES.length)} of 5 &middot; ${Math.floor(rem / 60)}:${String(rem % 60).padStart(2, '0')} &middot; ${Math.round(this.rSpeed * 3.6)} km/h`);
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const open = this.isOpen();
    const near = Math.hypot(p.x - CX, p.z - CZ) <= MAX_D;
    if (!open && this.riding) this.endRide(false, 'The ducks bed down for the night');
    if (!open || (!near && !this.riding)) {
      if (this.visible) {
        this.visible = false;
        this.ducks.visible = false; this.ducklings.visible = false;
        this.gates.visible = false;
        this.setHint('');
      }
      this.startRing.setVisible(false);
      if (!this.riding) this.updateSplash(dt);
      return;
    }
    if (!this.visible) { this.visible = true; this.ducks.visible = true; this.ducklings.visible = true; }
    this.startRing.set(START_X, DECK_Y + 0.06, START_Z, 3 + Math.sin(g.time * 3) * 0.3);
    this.startRing.setVisible(true);
    this.gates.visible = this.riding; // gates are run only (like KayakRace); ducks stay
    const t = g.time;

    for (let i = 0; i < N_DUCKS; i++) {
      if (this.riding && i === this.rideIdx) continue;
      this.duckX[i] = this.homeX[i] + Math.sin(t * 0.11 + this.phase[i]) * 3;
      this.duckZ[i] = this.homeZ[i] + Math.cos(t * 0.09 + this.phase[i] * 1.3) * 2.5;
      this.duckY[i] = this.waterY(this.duckX[i], this.duckZ[i]) + 0.15;
      this.yaw[i] += Math.sin(t * 0.07 + this.phase[i]) * 0.12 * dt;
    }
    for (let i = 0; i < N_DUCKS; i++) {
      const bob = Math.sin(t * 1.4 + this.phase[i] * 2.2) * 0.18;
      const pitch = Math.sin(t * 1.1 + this.phase[i]) * 0.06;
      const roll = this.riding && i === this.rideIdx ? this.rRoll : Math.sin(t * 0.9 + this.phase[i] * 1.7) * 0.05;
      this.euler.set(pitch, this.yaw[i], roll, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.duckX[i], this.duckY[i] + bob, this.duckZ[i]);
      this.scl.setScalar(this.scale[i]);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.ducks.setMatrixAt(i, this.mat);
    }
    this.ducks.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < N_DUCKLINGS; i++) {
      if (Math.hypot(this.dX[i] - this.duckX[this.dTarget[i]], this.dZ[i] - this.duckZ[this.dTarget[i]]) > 14 && Math.random() < dt * 0.2)
        this.dTarget[i] = (this.dTarget[i] + 1 + Math.floor(Math.random() * 3)) % N_DUCKS;
      const ax = this.duckX[this.dTarget[i]] + Math.sin(t * 0.7 + this.dPhase[i]) * 3.5;
      const az = this.duckZ[this.dTarget[i]] + Math.cos(t * 0.6 + this.dPhase[i]) * 3.5;
      const dx = ax - this.dX[i], dz = az - this.dZ[i], d = Math.hypot(dx, dz) || 1;
      const sp = Math.min(2.2, d * 0.8);
      this.dX[i] += (dx / d) * sp * dt; this.dZ[i] += (dz / d) * sp * dt;
      const hop = Math.abs(Math.sin(t * 7 + this.dPhase[i])) * 0.25;
      this.euler.set(0, Math.atan2(dx, dz), Math.sin(t * 7 + this.dPhase[i]) * 0.12, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.dX[i], this.waterY(this.dX[i], this.dZ[i]) + 0.1 + hop, this.dZ[i]);
      this.scl.setScalar(0.5);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.ducklings.setMatrixAt(i, this.mat);
    }
    this.ducklings.instanceMatrix.needsUpdate = true;

    if (this.riding) {
      this.updateRide(dt);
    } else if (!g.player.vehicle && !g.dead) {
      let nearest = -1, bd = 7;
      for (let i = 0; i < N_DUCKS; i++) {
        const d = Math.hypot(p.x - this.duckX[i], p.z - this.duckZ[i]);
        if (d < bd) { bd = d; nearest = i; }
      }
      this.setHint(nearest >= 0 ? `E - Ride duck ${nearest + 1} - ${RENT} dollars` : '');
      if (nearest >= 0 && g.input.pressed('KeyE')) this.startRide(nearest);
    } else this.setHint('');
    this.updateSplash(dt);
  }

  dispose() {
    try { this.startRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.startMark);
    for (const m of [this.ducks, this.ducklings, this.gates]) {
      if (!m) continue;
      this.game.gfx.scene.remove(m);
      m.geometry?.dispose();
    }
    this.game.gfx.scene.remove(this.splash);
    this.splashGeo.dispose();
    (this.splash.material as THREE.Material)?.dispose();
    this.hint.remove(); this.hud.remove();
    delete (this.game as any).ducks;
  }
}
