import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import type { Plane } from '../entities/Plane';
import { SEA_Y } from '../entities/Boat';
import { RUNWAY } from '../world/Layout';

const clamp = THREE.MathUtils.clamp;
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const CAP = 240;
/** PlayerHeli Craft has no def/vmax: fallback top speed so helis get speed feel too. */
const HELI_VMAX = 60;
const _q = new THREE.Quaternion();
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _up = new THREE.Vector3();
const _tip = new THREE.Vector3(), _off = new THREE.Vector3(), _camDir = new THREE.Vector3();


interface Puff { x: number; y: number; z: number; vx: number; vy: number; vz: number; age: number; life: number; s0: number; s1: number; r: number; g: number; b: number; a: number; rot: number; rv: number; }

function radialTexture(): THREE.CanvasTexture {
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const ctx = cv.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.7, 'rgba(255,255,255,0.14)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/**
 * Flight feel (S1400): makes speed readable in the air. One instanced soft-sprite
 * pool (wingtip vapour, sea spray, ground dust, cloud mist) + a lens-mist quad +
 * a sun-flash quad = 3 draw calls. FOV and camera shake scale with speed and low
 * height; everything stays subtle at cruise and grows at the edge. Worldwide:
 * only the flown plane (game.flying) is driven, idle cost is a few field reads.
 */
export class FlightFeel implements System {
  private group = new THREE.Group();
  private puffs: Puff[] = [];
  private mesh!: THREE.Mesh;
  private geo!: THREE.InstancedBufferGeometry;
  private aData!: THREE.InstancedBufferAttribute;
  private aCol!: THREE.InstancedBufferAttribute;
  private aPos!: THREE.InstancedBufferAttribute;
  private pMat!: THREE.ShaderMaterial;
  private mistQuad!: THREE.Mesh;
  private mistMat: THREE.MeshBasicMaterial;
  private flashQuad!: THREE.Mesh;
  private flashMat: THREE.MeshBasicMaterial;
  private tex: THREE.CanvasTexture;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private disposed = false;
  private fovCur = 62;
  private mist = 0;
  private inCloud = false;
  private cloudCheck = 0;
  private emitT = 0;
  private sprayT = 0;
  private washT = 0;
  private lastKmh = 0;
  private lastAgl = 0;
  private lastSpeed = 0;

  constructor(private game: Game) {
    (game as any).flightFeel = this;
    this.group.name = 'flight-feel';
    this.game.gfx.scene.add(this.group);
    this.tex = radialTexture();
    this.buildPool();
    this.mistMat = mats.uniqueBasic({ color: 0xeaf3ff, map: this.tex, transparent: true, opacity: 0, depthWrite: false, fog: false });
    this.mistQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mistMat);
    this.mistQuad.name = 'flight-feel-mist';
    this.mistQuad.frustumCulled = false; this.mistQuad.renderOrder = 20; this.mistQuad.visible = false;
    this.group.add(this.mistQuad);
    this.flashMat = mats.uniqueBasic({ color: 0xffdd88, map: this.tex, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false });
    this.flashQuad = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.flashMat);
    this.flashQuad.name = 'flight-feel-sunflash';
    this.flashQuad.frustumCulled = false; this.flashQuad.renderOrder = 19; this.flashQuad.visible = false;
    this.group.add(this.flashQuad);
    // start marker on the runway (south end): always visible, so the feature has air time on the ground too
    this.ring = inst.add('ring', { x: RUNWAY.x, y: 0.08, z: RUNWAY.z1 - 40, scale: 3.5, color: 0x7fd4ff, owner: this.group });
    this.beam = inst.add('beam', { x: RUNWAY.x, y: 0, z: RUNWAY.z1 - 40, sy: 12, color: 0x7fd4ff, owner: this.group });
  }

  private buildPool() {
    const base = new THREE.PlaneGeometry(1, 1);
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = base.index;
    this.geo.setAttribute('position', base.getAttribute('position'));
    this.aData = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 4), 4); this.aData.setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3), 3); this.aCol.setUsage(THREE.DynamicDrawUsage);
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 3), 3);
    this.aPos.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('aPos', this.aPos);
    this.geo.setAttribute('aData', this.aData);
    this.geo.setAttribute('aCol', this.aCol);
    this.geo.instanceCount = 0;
    this.pMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, depthTest: true, fog: false,
      vertexShader: `
        attribute vec3 aPos; attribute vec4 aData; attribute vec3 aCol;
        varying vec2 vUv; varying vec3 vCol; varying float vA;
        void main(){
          float c = cos(aData.z), s = sin(aData.z);
          vec2 r = vec2(c * position.x - s * position.y, s * position.x + c * position.y);
          vec4 mv = viewMatrix * vec4(aPos, 1.0);
          mv.xy += r * aData.x;
          gl_Position = projectionMatrix * mv;
          vUv = uv; vCol = aCol; vA = aData.y;
        }`,
      fragmentShader: `
        varying vec2 vUv; varying vec3 vCol; varying float vA;
        void main(){
          float d = length(vUv - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.12, d) * vA;
          if (a < 0.004) discard;
          gl_FragColor = vec4(vCol, a);
        }`,
    });
    this.mesh = new THREE.Mesh(this.geo, this.pMat);
    this.mesh.name = 'flight-feel-particles';
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 4; this.mesh.visible = false;
    this.group.add(this.mesh);
  }

  private spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, s0: number, s1: number, r: number, g: number, b: number, a: number) {
    if (this.puffs.length >= CAP) return;
    this.puffs.push({ x, y, z, vx, vy, vz, age: 0, life, s0, s1, r, g, b, a, rot: Math.random() * 6.283, rv: (Math.random() - 0.5) * 1.4 });
  }

  start() {
    try {
      const planes = (this.game as any).planes;
      if (!planes?.debugPlace || (this.game as any).flying) return;
      planes.debugPlace('kestrel', RUNWAY.x, 42, 120, 0, 48);
    } catch { /* planes not ready yet */ }
  }

  stop() {
    try {
      const planes = (this.game as any).planes;
      const c = (this.game as any).flying;
      if (c && planes?.exit) planes.exit(c, true);
    } catch { /* already out */ }
  }

  busy(): boolean { return !!(this.game as any).flying; }

  private halfSpan(id: string): number { return id === 'pelican' ? 7.6 : id === 'arrow' ? 4.1 : 4.3; }

  private idleStep(d: number) {
    this.stepPuffs(d); this.setLens(0, d); this.flashQuad.visible = false; this.lastSpeed = 0;
    this.fovCur += (62 - this.fovCur) * Math.min(1, 3 * d);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const c = (this.game as any).flying as Plane | undefined;
    // Planes carry def.vmax; the player heli (Craft) has no def at all, only a rotor
    // spool. Discriminate on spool so boats/bikes keep the old skip, and fall back
    // to HELI_VMAX for helis instead of dropping them from every effect.
    const raw = c as any;
    const isHeli = !!raw && typeof raw.spool === 'number';
    const vmax = raw?.def?.vmax || (isHeli ? HELI_VMAX : 0);
    // Helis have no def and use HELI_VMAX above; any other craft without a
    // definition (or with a non-positive vmax) degrades to no effect here
    // instead of throwing on the c.def reads below and switching the system off.
    if (!isHeli && (!c?.def || !(c.def.vmax > 0))) { this.idleStep(d); return; }
    if (!c || !vmax || c.state !== 'parked' || !c.model?.group) { this.idleStep(d); return; }

    const g = this.game, cam = g.gfx.camera;
    const speed = c.speed || 0, airspeed = isHeli ? speed : (c.airspeed || 0);
    let ground = 0, water = false;
    try { ground = g.city.heightAt(c.position.x, c.position.z); water = g.city.isWater(c.position.x, c.position.z); } catch { /* city streaming */ }
    const surface = water ? SEA_Y : ground;
    const agl = Math.max(0, c.position.y - surface);
    const grounded = isHeli ? agl < 2.5 : c.grounded;
    const onWater = isHeli ? water : c.onWater;
    const stall = isHeli ? 0 : (c.stall || 0);
    this.lastSpeed = speed; this.lastKmh = speed * 3.6; this.lastAgl = agl;

    const speedNorm = clamp((airspeed - (isHeli ? 12 : 26)) / Math.max(10, vmax - (isHeli ? 12 : 26)), 0, 1);
    const low = 1 - clamp(agl / 25, 0, 1);
    // FOV: subtle at cruise, opens at the edge. updateCamera runs after us and
    // lerps 4*dt toward its own 62, so setting the target here still lands ~94% there.
    const fovT = 62 + speedNorm * 14 + low * speedNorm * 3;
    this.fovCur += (fovT - this.fovCur) * Math.min(1, 3.2 * d);
    if (Math.abs(cam.fov - this.fovCur) > 0.05) { cam.fov = this.fovCur; cam.updateProjectionMatrix(); }
    // shake: speed rumble + low-height buzz + stall + cloud turbulence (game.shake decays in updateCamera)
    const sh = 0.012 * speedNorm + 0.018 * low * speedNorm + 0.03 * stall + 0.02 * this.mist;
    if (sh > 0.004) g.shake = Math.max(g.shake, Math.min(0.08, sh));

    c.model.group.getWorldQuaternion(_q);
    _fwd.set(0, 0, 1).applyQuaternion(_q);
    _right.set(1, 0, 0).applyQuaternion(_q);
    _up.set(0, 1, 0).applyQuaternion(_q);
    let lvx = 0, lvy = 0, lvz = 0;
    try { const lv = c.body.linvel(); lvx = lv.x; lvy = lv.y; lvz = lv.z; } catch { /* body gone */ }

    // ---- wingtip vapour: hard bank / roll / yaw at speed, airborne only (planes)
    const bank = isHeli ? 0 : Math.abs(c.euler.bank);
    const hard = !isHeli && (bank > 0.55 || Math.abs(c.wLocal.y) > 0.55 || Math.abs(c.wLocal.z) > 1.1);
    if (!grounded && hard && airspeed > vmax * 0.5) {
      const strength = clamp((bank - 0.4) * 1.4 + Math.abs(c.wLocal.y) * 0.5, 0.15, 1);
      this.emitT -= d;
      if (this.emitT <= 0) {
        this.emitT = 0.055 - strength * 0.02;
        const hs = this.halfSpan(c.def?.id ?? '');
        for (const s of [-1, 1]) {
          _tip.copy(c.position).addScaledVector(_right, s * hs).addScaledVector(_up, -0.2).addScaledVector(_fwd, -0.6);
          this.spawn(_tip.x, _tip.y, _tip.z, lvx * 0.22 + _right.x * s * 1.2, lvy * 0.22, lvz * 0.22,
            1.1 + strength * 0.3, 1.1 + strength * 0.4, 4.5 + strength * 1.5, 0.96, 0.98, 1.0, 0.32 + strength * 0.2);
        }
      }
    } else this.emitT = 0;

    // ---- rotor wash: dust kicked in a ring on the surface below a spooled heli.
    // Low + fast throws it wider and denser; hovering low still churns it.
    if (isHeli && raw.spool > 0.3 && agl < 12) {
      this.washT -= d;
      if (this.washT <= 0) {
        this.washT = Math.max(0.03, 0.09 - raw.spool * 0.03 - speedNorm * 0.02);
        const spread = 1 + speedNorm * 1.4;
        const n = speedNorm > 0.35 ? 3 : 2;
        for (let i = 0; i < n; i++) {
          const a = Math.random() * 6.283;
          const r = (2.5 + agl * 0.55 + Math.random() * 3) * spread;
          _off.set(c.position.x + Math.cos(a) * r, surface + 0.4 + Math.random() * 0.3, c.position.z + Math.sin(a) * r);
          const out = 6 + speedNorm * 7 + raw.spool * 3;
          if (water) this.spawn(_off.x, _off.y, _off.z, Math.cos(a) * out, 1.5 + Math.random() * 2, Math.sin(a) * out,
            0.9, 1.1, 3.6, 0.85, 0.93, 1.0, 0.35 + speedNorm * 0.15);
          else this.spawn(_off.x, _off.y, _off.z, Math.cos(a) * out, 1.2 + Math.random() * 1.8, Math.sin(a) * out,
            1.3, 1.4, 4.8, 0.72, 0.62, 0.46, 0.36 + speedNorm * 0.16);
        }
      }
    } else this.washT = 0;

    // ---- low over water / land: spray and dust behind the aircraft
    this.sprayT -= d;
    if (!grounded && airspeed > 20 && agl < 4 && this.sprayT <= 0) {
      this.sprayT = water ? 0.03 : 0.045;
      const gy = surface + (water ? 0.35 : 0.45);
      _off.copy(c.position).addScaledVector(_fwd, -2.5).addScaledVector(_right, (Math.random() - 0.5) * 3);
      _off.y = gy + Math.random() * 0.4;
      if (water) this.spawn(_off.x, _off.y, _off.z, lvx * 0.3 + (Math.random() - 0.5) * 3, 2 + Math.random() * 3, lvz * 0.3 + (Math.random() - 0.5) * 3,
        0.9, 1.1, 3.6, 0.85, 0.93, 1.0, 0.5);
      else this.spawn(_off.x, _off.y, _off.z, lvx * 0.3 + (Math.random() - 0.5) * 3, 1.2 + Math.random() * 1.6, lvz * 0.3 + (Math.random() - 0.5) * 3,
        1.3, 1.4, 4.6, 0.72, 0.6, 0.45, 0.42);
    } else if (onWater && speed > 8 && this.sprayT <= 0) {
      this.sprayT = 0.05;
      _off.copy(c.position).addScaledVector(_fwd, -3).addScaledVector(_right, (Math.random() - 0.5) * 5);
      _off.y = SEA_Y + 0.3;
      this.spawn(_off.x, _off.y, _off.z, lvx * 0.3, 1.5 + Math.random() * 2, lvz * 0.3, 0.8, 0.9, 3.0, 0.85, 0.93, 1.0, 0.45);
    }

    // ---- cloud deck: mist when actually inside a CloudDeck puff
    this.cloudCheck -= d;
    if (this.cloudCheck <= 0) {
      this.cloudCheck = 0.12;
      this.inCloud = this.insideCloud(c.position.x, c.position.y, c.position.z);
    }
    const mistT = this.inCloud ? clamp(0.35 + airspeed / 45, 0.4, 1) : 0;
    this.mist += (mistT - this.mist) * Math.min(1, (mistT > this.mist ? 2.6 : 1.4) * d);
    if (this.mist > 0.05 && !grounded) {
      for (let i = 0; i < 2; i++) {
        _off.copy(c.position).addScaledVector(_right, (Math.random() - 0.5) * 12).addScaledVector(_up, (Math.random() - 0.5) * 5).addScaledVector(_fwd, (Math.random() - 0.5) * 8);
        this.spawn(_off.x, _off.y, _off.z, lvx * 0.15, 0.4, lvz * 0.15, 1.3, 3.5, 9.5, 0.97, 0.99, 1.0, 0.35);
      }
    }
    this.setLens(this.mist, d);
    if (!isHeli) this.updateFlash(c, _tip, speed, d);
    this.stepPuffs(d);
  }

  private insideCloud(x: number, y: number, z: number): boolean {
    const cd: any = (this.game as any).cloudDeck;
    if (!cd || !cd.cx || !cd.cy || !cd.cr) return false;
    try {
      for (let i = 0; i < cd.cx.length; i++) {
        if (Math.abs(y - cd.cy[i]) > 24) continue;
        const dx = x - cd.cx[i], dz = z - cd.cz[i];
        const r = cd.cr[i] * 1.7;
        if (dx * dx + dz * dz < r * r) return true;
      }
    } catch { /* deck streamed out mid-frame */ }
    return false;
  }

  private setLens(mist: number, _d: number) {
    if (mist < 0.015) { if (this.mistQuad.visible) { this.mistQuad.visible = false; this.mistMat.opacity = 0; } return; }
    const cam = this.game.gfx.camera;
    cam.getWorldDirection(_camDir);
    this.mistQuad.position.copy(cam.position).addScaledVector(_camDir, 1.6);
    this.mistQuad.lookAt(cam.position);
    const w = 2 * 1.6 * Math.tan((cam.fov * Math.PI / 360)) * cam.aspect;
    const s = w / 2;
    this.mistQuad.scale.set(s, s, 1);
    this.mistMat.opacity = mist * 0.5;
    this.mistQuad.visible = true;
  }

  private updateFlash(c: Plane, _tip: THREE.Vector3, speed: number, _d: number) {
    if (!c?.def || !(c.def.vmax > 0)) return;
    const g = this.game;
    const sun = g.gfx.sunDir;
    const show = speed > 15 && sun.y > 0.06 && g.gfx.night < 0.65;
    if (!show) { if (this.flashQuad.visible) { this.flashQuad.visible = false; this.flashMat.opacity = 0; } return; }
    const cam = g.gfx.camera.position;
    const hs = this.halfSpan(c.def?.id ?? '');
    let best = 0, bestStr = 0;
    for (const s of [-1, 1]) {
      _off.copy(c.position).addScaledVector(_right, s * hs).addScaledVector(_up, -0.2);
      _tip.subVectors(cam, _off).normalize();
      const str = _tip.dot(sun);
      if (str > bestStr) { bestStr = str; best = s; }
    }
    const str = clamp((bestStr - 0.82) / 0.18, 0, 1) * clamp(speed / (c.def?.vmax ?? 1), 0.3, 1);
    if (str < 0.08) { if (this.flashQuad.visible) { this.flashQuad.visible = false; this.flashMat.opacity = 0; } return; }
    _off.copy(c.position).addScaledVector(_right, best * hs).addScaledVector(_up, -0.2);
    this.flashQuad.position.copy(_off);
    this.flashQuad.lookAt(cam);
    const sc = 3 + str * 3.5;
    this.flashQuad.scale.set(sc, sc, 1);
    this.flashMat.opacity = str * 0.85;
    this.flashQuad.visible = true;
  }

  private stepPuffs(dt: number) {
    const arr = this.puffs;
    for (let i = arr.length - 1; i >= 0; i--) {
      const p = arr[i]; p.age += dt;
      if (p.age >= p.life) { arr[i] = arr[arr.length - 1]; arr.pop(); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      p.vx *= (1 - 0.6 * dt); p.vy *= (1 - 0.6 * dt); p.vz *= (1 - 0.6 * dt);
    }
    const n = arr.length;
    this.mesh.visible = n > 0;
    if (!n) { this.geo.instanceCount = 0; return; }
    const A = this.aData.array as Float32Array, C = this.aCol.array as Float32Array, P = this.aPos.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const p = arr[i], t = p.age / p.life, e = 1 - (1 - t) * (1 - t);
      P[i * 3] = p.x; P[i * 3 + 1] = p.y; P[i * 3 + 2] = p.z;
      A[i * 4] = p.s0 + (p.s1 - p.s0) * e;
      A[i * 4 + 1] = p.a * Math.min(1, t * 8) * (1 - t);
      A[i * 4 + 2] = p.rot + p.rv * p.age;
      A[i * 4 + 3] = 0;
      C[i * 3] = p.r; C[i * 3 + 1] = p.g; C[i * 3 + 2] = p.b;
    }
    this.geo.instanceCount = n;
    this.aPos.needsUpdate = true; this.aData.needsUpdate = true; this.aCol.needsUpdate = true;
  }

  debug() {
    return {
      active: !!(this.game as any).flying, visible: true,
      speedKmh: Math.round(this.lastKmh), agl: Math.round(this.lastAgl),
      inCloud: this.inCloud, mist: +this.mist.toFixed(2),
      particles: this.puffs.length, fov: +this.fovCur.toFixed(1),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.ring?.remove(); this.beam?.remove();
    this.game.gfx.scene.remove(this.group);
    this.geo.dispose(); this.pMat.dispose();
    this.mistQuad.geometry.dispose(); this.flashQuad.geometry.dispose();
    this.mistMat.dispose(); this.flashMat.dispose(); this.tex.dispose();
    delete (this.game as any).flightFeel;
  }
}
