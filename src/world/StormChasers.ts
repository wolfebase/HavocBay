/**
 * S340 — Storm Chasers: ride the tornado alley. A funnel vortex rides a
 * wind path across the north/east outskirts (x 850-1400, z -1000..-500)
 * under storm weather, 11:00-19:00, or via (game as any).stormChasers.start().
 * Two observation towers, 800-particle debris spiral and a dust ring.
 * Press E at a tower for a 15 dollar chase: drive within 120 m but outside
 * the 35 m debris core, take 3 photos inside the gold ring (one every 30 s)
 * for 200-450 dollars scaled by closest approach. Core contact costs 20
 * vehicle health and resets the photo timer. Six stranded peds at shelters
 * pay 75 dollars each when guided (hold E 3 s) to a tower.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const TOWERS: [number, number][] = [[1000, -520], [1200, -700]];
const SHELTERS: [number, number][] = [[960, -560], [1060, -600], [1140, -640], [1030, -720], [1240, -660], [950, -680]];
const N_DEBRIS = 800;
const ENTRY_COST = 15, CHASE_TIME = 180, PHOTO_GAP = 30, CORE_R = 35, SAFE_R = 120;
const START_H = 11, END_H = 19, MAX_DIST = 700;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class StormChasers implements System {
  private towers!: THREE.Mesh;
  private funnel!: THREE.Mesh;
  private funnelMat!: THREE.ShaderMaterial;
  private dustRing!: THREE.Mesh;
  private debris!: THREE.Points;
  private debrisGeo!: THREE.BufferGeometry;
  private debrisPos = new Float32Array(N_DEBRIS * 3);
  private debrisA = new Float32Array(N_DEBRIS); // angle
  private debrisH = new Float32Array(N_DEBRIS); // 0..1 height fraction
  private debrisR = new Float32Array(N_DEBRIS); // radius fraction
  private debrisSpin = new Float32Array(N_DEBRIS);
  private debrisSize = new Float32Array(N_DEBRIS);
  private ring!: THREE.Mesh;
  private ringMat!: THREE.MeshBasicMaterial;
  private peds!: THREE.InstancedMesh;
  private light = new THREE.PointLight(0xffa040, 0, 180, 1.6);
  private hint: HTMLDivElement;
  private dummy = new THREE.Object3D();
  private fx = 1100; private fz = -620; private fgy = 0; private speed = 10; private dir = 1;
  private active = false; private chasing = false; private ambient = false;
  private chaseLeft = 0; private photos = 0; private nextPhotoIn = 0; private closest = 9999;
  private coreCd = 0; private ambientDelay = 20; private announced = false;
  private ringX = 0; private ringZ = 0;
  private pedState = new Uint8Array(6); // 0 waiting, 1 guiding, 2 done
  private pedX = new Float32Array(6); private pedZ = new Float32Array(6);
  private pedHold = 0; private pedNear = -1;
  private mat4 = new THREE.Matrix4(); private q = new THREE.Quaternion(); private eul = new THREE.Euler();
  private tmpV = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).stormChasers = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildTowers(); this.buildFunnel(); this.buildDebris(); this.buildRing(); this.buildPeds();
    this.light.castShadow = false;
    game.gfx.eventLights.register(this.light);
    for (let i = 0; i < 6; i++) { this.pedX[i] = SHELTERS[i][0]; this.pedZ[i] = SHELTERS[i][1]; }
    this.fgy = this.heightAt(this.fx, this.fz);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.active, visible: this.funnel.visible, chasing: this.chasing, ambient: this.ambient,
      funnel: { x: +this.fx.toFixed(1), y: +this.fgy.toFixed(1), z: +this.fz.toFixed(1) },
      photos: this.photos, chaseLeft: +Math.max(0, this.chaseLeft).toFixed(1), closest: this.closest >= 9999 ? -1 : +this.closest.toFixed(1),
      nextPhotoIn: +Math.max(0, this.nextPhotoIn).toFixed(1), ring: { x: +this.ringX.toFixed(1), z: +this.ringZ.toFixed(1) },
      shelters: this.pedState.filter((s) => s === 2).length, tod: +this.game.gfx.timeOfDay.toFixed(2),
      playerDist: +Math.hypot(p.x - this.fx, p.z - this.fz).toFixed(1), draws: 5,
    };
  }

  /** Cheat / QA hook: force a storm cell and a chase entry, weather or not. */
  start(): void {
    if (!this.active) this.spawn(true);
    if (!this.chasing) this.beginChase(true);
  }

  /** End any chase / storm cell at once, paying nothing. Safe when nothing runs. */
  stop() {
    if (!this.active && !this.chasing) { this.setHint(''); return; }
    if (this.chasing) this.endChase(false, 'Chase ended');
    this.active = false; this.chasing = false; this.ambient = false;
    this.chaseLeft = 0; this.photos = 0; this.nextPhotoIn = 0; this.closest = 9999;
    this.coreCd = 0; this.pedHold = 0; this.pedNear = -1; this.announced = false;
    this.ambientDelay = 60;
    this.funnel.visible = false; this.dustRing.visible = false;
    this.debris.visible = false; this.ring.visible = false;
    this.funnelMat.uniforms.uFade.value = 0;
    (this.debris.material as THREE.ShaderMaterial).uniforms.uFade.value = 0;
    this.light.intensity = 0;
    this.setHint('');
  }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch {}
    return 0;
  }
  private stormy(): boolean {
    const wx: any = (this.game as any).weather;
    if (!wx?.cur) return false;
    return wx.cur.rain > 0.3 || wx.cur.storm > 0.15;
  }
  private setHint(s: string) { this.hint.textContent = s; this.hint.style.opacity = s ? '1' : '0'; }

  private buildTowers() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of TOWERS) {
      const gy = this.heightAt(x, z);
      for (const [lx, lz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]] as const)
        part(parts, new THREE.CylinderGeometry(0.16, 0.22, 16, 6), x + lx, gy + 8, z + lz, 0x8a9098);
      for (const y of [4, 8, 12]) for (const [dx, dz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]] as const)
        part(parts, new THREE.BoxGeometry(0.22, 1.1, 0.22), x + dx, gy + y, z + dz, 0x6a7078);
      part(parts, new THREE.BoxGeometry(6.4, 0.5, 6.4), x, gy + 16.2, z, 0xb8b0a0);
      part(parts, new THREE.BoxGeometry(4.6, 2.2, 4.6), x, gy + 17.9, z, 0xd8d2c4);
      part(parts, new THREE.CylinderGeometry(0.5, 0.5, 1.6, 8), x + 2.6, gy + 18.4, z + 2.6, 0xffc040, 0, 0, 0.6);
      part(parts, new THREE.ConeGeometry(0.9, 1.4, 8), x, gy + 20.6, z, 0xff5040);
      part(parts, new THREE.CylinderGeometry(0.08, 0.08, 3, 6), x, gy + 21.4, z, 0x444444);
      // windsock + flag
      part(parts, new THREE.CylinderGeometry(0.06, 0.06, 4.5, 5), x - 2.6, gy + 18.4, z - 2.6, 0x555555);
      part(parts, new THREE.ConeGeometry(0.42, 1.6, 7), x - 3.6, gy + 19.6, z - 2.6, 0xff7040, 0, 0, -Math.PI / 2);
    }
    this.towers = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.25 }));
    this.towers.name = 'stormchasers-towers'; this.towers.castShadow = false;
    this.game.gfx.scene.add(this.towers);
  }

  private buildFunnel() {
    const geo = new THREE.ConeGeometry(34, 85, 28, 10, true);
    geo.translate(0, 42.5, 0); // base at origin, top at 85
    this.funnelMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uFade: { value: 0 } },
      vertexShader: `varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform float uTime; uniform float uFade; varying vec3 vP;
        void main(){
          float h = clamp(vP.y / 85.0, 0.0, 1.0);
          float ang = atan(vP.z, vP.x);
          float swirl = 0.5 + 0.5 * sin(ang * 3.0 + uTime * 5.0 - h * 9.0);
          float edge = smoothstep(0.0, 0.12, h) * smoothstep(1.0, 0.86, h);
          float a = (0.10 + 0.34 * swirl) * edge * uFade;
          if (a < 0.004) discard;
          vec3 col = mix(vec3(0.75, 0.68, 0.55), vec3(0.55, 0.55, 0.6), h);
          gl_FragColor = vec4(col * a * 1.8, a);
        }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false, blending: THREE.AdditiveBlending,
    });
    this.funnel = new THREE.Mesh(geo, this.funnelMat);
    this.funnel.name = 'stormchasers-funnel'; this.funnel.frustumCulled = false; this.funnel.visible = false; this.funnel.renderOrder = 6;
    this.game.gfx.scene.add(this.funnel);
    // dust ring: flat annulus hugging the ground
    const ringGeo = new THREE.RingGeometry(30, 48, 36, 1);
    ringGeo.rotateX(-Math.PI / 2);
    this.dustRing = new THREE.Mesh(ringGeo, mats.uniqueBasic({ color: 0xb99a6a, transparent: true, opacity: 0.35, depthWrite: false }));
    this.dustRing.name = 'stormchasers-dustring'; this.dustRing.frustumCulled = false; this.dustRing.visible = false;
    this.game.gfx.scene.add(this.dustRing);
  }

  private buildDebris() {
    for (let i = 0; i < N_DEBRIS; i++) {
      this.debrisA[i] = Math.random() * Math.PI * 2;
      this.debrisH[i] = Math.random();
      this.debrisR[i] = 0.25 + Math.random() * 0.75;
      this.debrisSpin[i] = 1.2 + Math.random() * 2.2;
      this.debrisSize[i] = 0.5 + Math.random() * 1.6;
      this.debrisPos[i * 3 + 1] = -999;
    }
    this.debrisGeo = new THREE.BufferGeometry();
    this.debrisGeo.setAttribute('position', new THREE.BufferAttribute(this.debrisPos, 3).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPR: { value: 1 }, uFade: { value: 0 } },
      vertexShader: `uniform float uPR; attribute float aSize; varying float vA;
        void main(){ vA = aSize; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(aSize * uPR * 140.0 / max(1.0, -mv.z), 1.0, 22.0); }`,
      fragmentShader: `uniform float uFade; varying float vA;
        void main(){ float a = smoothstep(1.0, 0.2, length(gl_PointCoord - 0.5) * 2.0) * 0.85 * uFade;
        if (a < 0.01) discard; gl_FragColor = vec4(vec3(0.78, 0.68, 0.5) * a * 1.4, a); }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    const sizes = new Float32Array(N_DEBRIS);
    for (let i = 0; i < N_DEBRIS; i++) sizes[i] = this.debrisSize[i];
    this.debrisGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    this.debris = new THREE.Points(this.debrisGeo, mat);
    this.debris.name = 'stormchasers-debris'; this.debris.frustumCulled = false; this.debris.visible = false; this.debris.renderOrder = 7;
    this.game.gfx.scene.add(this.debris);
  }

  private buildRing() {
    const geo = new THREE.RingGeometry(9, 11.5, 32); geo.rotateX(-Math.PI / 2);
    this.ringMat = mats.uniqueBasic({ color: 0xffd23e, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide });
    this.ring = new THREE.Mesh(geo, this.ringMat);
    this.ring.name = 'stormchasers-goldring'; this.ring.frustumCulled = false; this.ring.visible = false;
    this.game.gfx.scene.add(this.ring);
  }

  private buildPeds() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.CapsuleGeometry(0.32, 0.9, 3, 8), 0, 0.95, 0, 0xffffff);
    part(parts, new THREE.SphereGeometry(0.24, 8, 6), 0, 1.72, 0, 0xf0c8a0);
    part(parts, new THREE.ConeGeometry(0.4, 0.35, 8), 0, 1.95, 0, 0xff5040);
    const geo = mergeGeometries(parts, false)!;
    this.peds = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }), 6);
    this.peds.name = 'stormchasers-peds'; this.peds.frustumCulled = false;
    const cols = [0x3a7bd5, 0xd54848, 0x48a85a, 0xd5a43a, 0x8a5ac8, 0x3ac8c0];
    const c = new THREE.Color();
    for (let i = 0; i < 6; i++) { c.setHex(cols[i]); this.peds.setColorAt(i, c); }
    if (this.peds.instanceColor) this.peds.instanceColor.needsUpdate = true;
    this.game.gfx.scene.add(this.peds);
  }

  private spawn(force: boolean) {
    this.active = true; this.ambient = !force;
    this.fx = this.dir > 0 ? 880 : 1380;
    this.fz = -620 + (Math.random() - 0.5) * 120;
    this.speed = 8 + Math.random() * 6;
    this.fgy = this.heightAt(this.fx, this.fz);
    this.announced = true;
    this.game.bus.emit('toast', { big: 'STORM CELL', small: force ? 'Funnel spotted - chase it!' : 'A funnel is moving across the outskirts' });
    this.game.shake += 0.1;
  }
  private beginChase(force: boolean) {
    this.chasing = true; this.chaseLeft = CHASE_TIME; this.photos = 0; this.nextPhotoIn = 0; this.closest = 9999;
    if (!force) this.game.bus.emit('cash', { amount: -ENTRY_COST, reason: 'CHASE ENTRY' });
    this.game.bus.emit('toast', { big: 'CHASE ON', small: 'Stay 35-120 m out. Photo in the gold ring every 30 s.' });
  }
  private endChase(paid: boolean, why: string) {
    this.chasing = false;
    if (paid && this.photos >= 3) {
      const scale = this.closest < 50 ? 1.4 : this.closest < 80 ? 1.15 : 1.0;
      const pay = Math.round(200 + Math.random() * 150 * scale + this.photos * 25);
      this.game.bus.emit('cash', { amount: pay, reason: 'STORM PHOTOS' });
      this.game.bus.emit('toast', { big: 'FUNNEL SHOOT SOLD', small: `${pay} dollars for ${this.photos} photos` });
    } else {
      this.game.bus.emit('toast', { big: 'CHASE OVER', small: why });
    }
    this.setHint('');
  }

  private updateDebris(dt: number, t: number) {
    for (let i = 0; i < N_DEBRIS; i++) {
      this.debrisH[i] += dt * 0.16 * (0.6 + this.debrisR[i]);
      if (this.debrisH[i] > 1) this.debrisH[i] = 0;
      this.debrisA[i] += dt * this.debrisSpin[i] * (1.6 - this.debrisH[i]);
      const h = this.debrisH[i];
      const r = this.debrisR[i] * (38 - h * 32) + 2;
      this.debrisPos[i * 3] = this.fx + Math.cos(this.debrisA[i]) * r;
      this.debrisPos[i * 3 + 1] = this.fgy + 1 + h * 55 + Math.sin(t * 3 + i) * 0.4;
      this.debrisPos[i * 3 + 2] = this.fz + Math.sin(this.debrisA[i]) * r;
    }
    (this.debrisGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.debris.material as THREE.ShaderMaterial).uniforms.uTime.value = t;
    (this.debris.material as THREE.ShaderMaterial).uniforms.uPR.value = this.game.gfx.renderer.getPixelRatio();
    (this.debris.material as THREE.ShaderMaterial).uniforms.uFade.value = 1;
  }

  private updatePeds(dt: number) {
    const p = this.game.player.position;
    this.pedNear = -1;
    for (let i = 0; i < 6; i++) {
      if (this.pedState[i] === 2) continue;
      const d = Math.hypot(p.x - this.pedX[i], p.z - this.pedZ[i]);
      if (d < 4 && this.pedState[i] === 0) this.pedNear = i;
      // guided ped walks to nearest tower
      if (this.pedState[i] === 1) {
        let best = 0, bd = Infinity;
        for (let t = 0; t < 2; t++) { const d2 = Math.hypot(this.pedX[i] - TOWERS[t][0], this.pedZ[i] - TOWERS[t][1]); if (d2 < bd) { bd = d2; best = t; } }
        const dx = TOWERS[best][0] - this.pedX[i], dz = TOWERS[best][1] - this.pedZ[i];
        const len = Math.hypot(dx, dz);
        if (len < 2) { this.pedState[i] = 2; continue; }
        this.pedX[i] += (dx / len) * dt * 2.2; this.pedZ[i] += (dz / len) * dt * 2.2;
      }
    }
    // hold-E rescue
    if (this.pedNear >= 0 && !this.game.player.vehicle) (this.game as any).interact?.line?.('Help this person to the shelter', 3);
    if (this.pedNear >= 0 && !this.game.player.vehicle && this.game.input.down('KeyE')) {
      this.pedHold += dt;
      if (this.pedHold >= 3) {
        this.pedState[this.pedNear] = 1; this.pedHold = 0;
        this.game.bus.emit('cash', { amount: 75, reason: 'STRANDED PED GUIDED' });
        this.game.bus.emit('toast', { big: 'PED SAFE', small: 'Guided to the tower. +75 dollars' });
      }
    } else this.pedHold = Math.max(0, this.pedHold - dt * 3);
    for (let i = 0; i < 6; i++) {
      if (this.pedState[i] === 2) { this.dummy.position.set(0, -999, 0); this.dummy.rotation.set(0, 0, 0); }
      else {
        this.dummy.position.set(this.pedX[i], this.heightAt(this.pedX[i], this.pedZ[i]), this.pedZ[i]);
        this.dummy.rotation.set(Math.sin(this.game.time * 2 + i) * 0.04, this.game.time * 0.3 + i, 0);
      }
      this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix();
      this.peds.setMatrixAt(i, this.dummy.matrix);
    }
    this.peds.instanceMatrix.needsUpdate = true;
    this.peds.visible = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay;
    const nearArea = Math.hypot(p.x - 1100, p.z + 620) < MAX_DIST;
    if (this.coreCd > 0) this.coreCd -= dt;
    if (this.chasing) { this.chaseLeft -= dt; if (this.nextPhotoIn > 0) this.nextPhotoIn -= dt; }

    // ambient spawn / despawn
    if (!this.active && !this.chasing) {
      if (tod >= START_H && tod < END_H && this.stormy() && nearArea) {
        this.ambientDelay -= dt;
        if (this.ambientDelay <= 0) { this.spawn(false); this.ambientDelay = 60 + Math.random() * 40; }
      } else { this.ambientDelay = Math.max(this.ambientDelay, 10); }
    }
    if (this.active && !this.chasing && (tod < START_H - 1 || tod >= END_H + 1)) this.active = false;

    if (this.active) {
      this.fx += this.dir * this.speed * dt;
      this.fz += Math.sin(g.time * 0.14) * dt * 6;
      if (this.fx > 1380 || this.fx < 850) { this.dir *= -1; this.fx = Math.min(1380, Math.max(850, this.fx)); }
      this.fz = Math.min(-500, Math.max(-1000, this.fz));
      this.fgy = this.heightAt(this.fx, this.fz);
      const dist = Math.hypot(p.x - this.fx, p.z - this.fz);
      if (dist > MAX_DIST) {
        this.funnel.visible = false; this.dustRing.visible = false; this.debris.visible = false; this.ring.visible = false;
        this.light.intensity = 0;
        if (!this.chasing) { /* keep funnel alive off-screen for re-entry */ }
      } else {
        this.funnel.visible = true; this.dustRing.visible = true; this.debris.visible = true;
        this.funnel.position.set(this.fx, this.fgy - 1, this.fz);
        this.funnel.rotation.set(Math.sin(g.time * 0.8) * 0.06, g.time * 0.9, Math.cos(g.time * 0.7) * 0.06);
        this.funnelMat.uniforms.uTime.value = g.time; this.funnelMat.uniforms.uFade.value = 1;
        this.dustRing.position.set(this.fx, this.fgy + 0.4, this.fz);
        this.dustRing.rotation.y = g.time * 0.4;
        (this.dustRing.material as THREE.MeshBasicMaterial).opacity = 0.25 + 0.15 * Math.sin(g.time * 2);
        this.updateDebris(dt, g.time);
        this.light.position.set(this.fx, this.fgy + 20, this.fz);
        this.light.intensity = 600;
        if (nearArea) g.frameBlips.push({ x: this.fx, z: this.fz, color: '#ff9040', size: 14 });
      }
      // gold photo ring: 70 m downwind-side of the funnel, inside the safe band
      const perp = Math.atan2(this.fz - (-620), this.fx - 1100) + Math.PI / 2;
      this.ringX = this.fx + Math.cos(perp) * 70; this.ringZ = this.fz + Math.sin(perp) * 70;
      this.ring.position.set(this.ringX, this.heightAt(this.ringX, this.ringZ) + 0.3, this.ringZ);
      this.ring.visible = this.chasing && dist <= MAX_DIST;
      this.ringMat.opacity = 0.6 + 0.35 * Math.sin(g.time * 4);
      this.ring.rotation.y = g.time * 1.2;
      if (this.announced && nearArea && this.funnel.visible) this.setHint(this.chasing ? `CHASE ${Math.max(0, Math.ceil(this.chaseLeft))}s - PHOTOS ${this.photos}/3 - NEXT ${Math.max(0, Math.ceil(this.nextPhotoIn))}s` : 'FUNNEL ACTIVE - PRESS E AT A TOWER');
    } else {
      this.funnel.visible = false; this.dustRing.visible = false; this.debris.visible = false; this.ring.visible = false;
      this.light.intensity = 0;
    }

    // chase logic
    if (this.chasing) {
      const veh = g.player.vehicle;
      if (!veh || g.dead || g.player.health <= 0) { this.endChase(false, 'Chase cut short'); }
      else {
        const d = Math.hypot(veh.position.x - this.fx, veh.position.z - this.fz);
        if (d < this.closest) this.closest = d;
        if (d < CORE_R && this.coreCd <= 0) {
          this.coreCd = 3; this.nextPhotoIn = PHOTO_GAP; g.shake += 0.25;
          veh.health = Math.max(1, veh.health - 20);
          g.bus.emit('toast', { big: 'DEBRIS CORE!', small: 'Vehicle -20 health, photo timer reset' });
        }
        if (d < SAFE_R && d >= CORE_R) {
          const rd = Math.hypot(veh.position.x - this.ringX, veh.position.z - this.ringZ);
          if (rd < 12 && this.nextPhotoIn <= 0) (this.game as any).interact?.line?.('Photograph the funnel');
          if (rd < 12 && this.nextPhotoIn <= 0 && g.input.pressed('KeyE')) {
            this.photos++; this.nextPhotoIn = PHOTO_GAP;
            g.bus.emit('toast', { big: 'PHOTO TAKEN', small: `${this.photos}/3 - funnel shot sold later` });
            g.shake += 0.05;
          }
        }
        if (this.chaseLeft <= 0) this.endChase(true, 'Time up');
      }
    }

    // tower entry (E, on foot or in vehicle, near a tower)
    if (this.active && !this.chasing && !g.dead && TOWERS.some(([tx, tz]) => Math.hypot(p.x - tx, p.z - tz) < 5)) (this.game as any).interact?.line?.('Join the storm chase');
    if (this.active && !this.chasing && !g.dead && g.input.pressed('KeyE')) {
      for (const [tx, tz] of TOWERS) {
        if (Math.hypot(p.x - tx, p.z - tz) < 5) { this.beginChase(false); break; }
      }
    }

    this.updatePeds(dt);
    if (!this.active && !this.chasing) this.setHint('');
  }
}
