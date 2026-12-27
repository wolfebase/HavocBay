import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const CX = 1006;
const CZ = -420;
const START = 1;
const END = 3.5;
const MAX_DIST = 600;
const BEAM_RADIUS = 9;
const LIFT_HEIGHT = 6;
const LIFT_UP = 1.5;
const LIFT_HOLD = 0.4;
const LIFT_DOWN = 1.5;
const DUST_N = 220;

function groundY(game: Game, x: number, z: number, fallback: number): number {
  try {
    const y = game.city.heightAt(x, z);
    if (Number.isFinite(y)) return y;
  } catch {}
  return fallback;
}

function easeOutCubic(t: number): number {
  const u = 1 - t;
  return 1 - u * u * u;
}

function easeInOut(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

export class Ufo implements System {
  readonly position = new THREE.Vector3(CX, 30, CZ);
  private saucer!: THREE.Mesh;
  private saucerMat!: THREE.ShaderMaterial;
  private beam!: THREE.Mesh;
  private beamMat!: THREE.ShaderMaterial;
  private dust!: THREE.Points;
  private dustGeo!: THREE.BufferGeometry;
  private dustPos = new Float32Array(DUST_N * 3);
  private dustAlpha = new Float32Array(DUST_N);
  private dustAngle = new Float32Array(DUST_N);
  private dustRad = new Float32Array(DUST_N);
  private dustHeight = new Float32Array(DUST_N);
  private dustSpeed = new Float32Array(DUST_N);
  private dustPhase = new Float32Array(DUST_N);
  private light = new THREE.PointLight(0x4ff2d8, 0, 110, 1.8);
  private ground = 0;
  private hoverY = 30;
  private phase = 0;
  private fade = 0;
  private wasActive = false;
  private leaving = false;
  private leaveT = 0;
  private leaveX = CX;
  private leaveY = 30;
  private leaveZ = CZ;
  private announced = false;
  private paidThisNight = false;
  private dayCounter = 0;
  private prevTod = -1;
  private lifting = false;
  private liftT = 0;
  private liftFromY = 0;
  private liftStartX = CX;
  private liftStartZ = CZ;
  private abductions = 0;
  private yaw = 0;
  private liftVec = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).ufo = this;
    this.ground = groundY(game, CX, CZ, 0);
    this.hoverY = Math.max(30, this.ground + 20);
    this.position.set(CX, this.hoverY, CZ);
    for (let i = 0; i < DUST_N; i++) {
      this.dustAngle[i] = Math.random() * Math.PI * 2; this.dustRad[i] = 0.15 + Math.random() * 0.85;
      this.dustHeight[i] = Math.random(); this.dustSpeed[i] = 0.35 + Math.random() * 0.45;
      this.dustPhase[i] = Math.random() * Math.PI * 2; this.dustPos[i * 3 + 1] = -999;
    }
    this.buildSaucer();
    this.buildBeam();
    this.buildDust();
    this.light.castShadow = false;
    game.gfx.eventLights.register(this.light); // shared event light (render/EventLight): no extra per-pixel light
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.wasActive || this.leaving,
      leaving: this.leaving,
      visible: this.saucer.visible,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
      fade: +this.fade.toFixed(2),
      x: +this.position.x.toFixed(1),
      y: +this.position.y.toFixed(1),
      z: +this.position.z.toFixed(1),
      groundY: +this.ground.toFixed(1),
      hoverY: +this.hoverY.toFixed(1),
      beamOn: this.beam.visible,
      dust: this.dust.visible,
      lifting: this.lifting,
      paid: this.paidThisNight,
      abductions: this.abductions,
      day: this.dayCounter,
      playerDist: +Math.hypot(p.x - this.position.x, p.z - this.position.z).toFixed(1),
      draws: 3,
    };
  }

  private buildSaucer() {
    const lathes: [number[][], number][] = [
      [[[0, -0.9], [1.2, -0.85], [2.6, -0.55], [4.2, -0.15], [5.6, 0.15], [6.8, 0.35], [7.0, 0.55], [6.5, 0.65], [5.0, 0.85], [3.2, 1.25], [1.6, 1.7], [0, 1.85]], 48],
      [[[0, -1.35], [1.6, -1.2], [3.2, -0.95], [4.6, -0.55], [5.2, -0.2]], 40],
      [[[0, 1.98], [1.4, 2.08], [2.6, 1.82], [3.4, 1.36]], 32],
    ];
    const parts: THREE.BufferGeometry[] = lathes.map(([pts, seg]) => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), seg));
    parts.push(new THREE.CylinderGeometry(1.1, 1.35, 0.9, 20).translate(0, -1.15, 0));
    parts.push(new THREE.TorusGeometry(6.85, 0.22, 8, 48).rotateX(Math.PI / 2).translate(0, 0.35, 0));
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      parts.push(new THREE.BoxGeometry(0.18, 1.1, 2.6).rotateY(a).translate(Math.sin(a) * 6.3, 0.15, Math.cos(a) * 6.3));
    }
    this.saucerMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uFade: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec3 vLocalPos; varying vec3 vLocalNormal; varying vec3 vNormalView; varying vec3 vViewDir;
        void main() {
          vLocalPos = position; vLocalNormal = normal;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vNormalView = normalize(mat3(modelViewMatrix) * normal);
          vViewDir = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform float uFade;
        varying vec3 vLocalPos; varying vec3 vLocalNormal; varying vec3 vNormalView; varying vec3 vViewDir;
        void main() {
          float radius = length(vLocalPos.xz);
          float diff = max(dot(normalize(vLocalNormal), normalize(vec3(0.4, 0.85, 0.35))), 0.0);
          vec3 col = mix(vec3(0.07, 0.17, 0.19), vec3(0.55, 0.62, 0.68), smoothstep(-0.9, 0.6, vLocalPos.y));
          if (vLocalPos.y > 1.55 && radius < 3.6) col = vec3(0.25, 0.85, 0.95) * (0.65 + 0.7 * diff);
          float fres = pow(1.0 - abs(dot(normalize(vNormalView), normalize(vViewDir))), 2.0);
          col = col * (0.35 + 0.85 * diff) + vec3(0.25, 0.55, 0.6) * fres * 0.35;
          if (radius > 6.0) {
            float ang = atan(vLocalPos.z, vLocalPos.x);
            float ph = ang / 6.2831853 * 28.0 + uTime * 1.8;
            float pulse = smoothstep(0.42, 0.0, abs(fract(ph) - 0.5)) * (0.6 + 0.4 * sin(uTime * 3.0 + ang * 5.0));
            vec3 lightCol = mod(floor(ph), 2.0) < 0.5 ? vec3(0.2, 1.0, 0.95) : vec3(1.0, 0.35, 0.9);
            col += lightCol * pulse * 3.0 + vec3(0.1, 0.5, 0.55) * 0.6;
          }
          gl_FragColor = vec4(col, uFade);
        }`,
      transparent: true,
      depthWrite: true,
      fog: false,
    });
    this.saucer = new THREE.Mesh(mergeGeometries(parts, false)!, this.saucerMat);
    this.saucer.name = 'ufo-saucer';
    this.saucer.castShadow = false;
    this.saucer.visible = false;
    this.game.gfx.scene.add(this.saucer);
  }

  private buildBeam() {
    const geo = new THREE.ConeGeometry(1, 1, 28, 6, true);
    geo.translate(0, -0.5, 0);
    this.beamMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uFade: { value: 0 } },
      vertexShader: /* glsl */ `
        varying float vAxial; varying vec3 vNormalView; varying vec3 vViewDir;
        void main() {
          vAxial = -position.y;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vNormalView = normalize(mat3(modelViewMatrix) * normal);
          vViewDir = normalize(-mv.xyz);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime; uniform float uFade;
        varying float vAxial; varying vec3 vNormalView; varying vec3 vViewDir;
        void main() {
          float facing = abs(dot(normalize(vNormalView), normalize(vViewDir)));
          float edge = 0.25 + 0.75 * smoothstep(0.0, 0.6, facing);
          float bands = 0.55 + 0.45 * sin(vAxial * 28.0 - uTime * 6.0);
          float core = pow(1.0 - vAxial, 1.2) + 0.35 * pow(vAxial, 3.0);
          float a = (0.18 + 0.5 * core) * edge * bands * uFade;
          if (a < 0.004) discard;
          gl_FragColor = vec4(mix(vec3(0.35, 1.0, 0.9), vec3(0.1, 0.9, 0.65), vAxial) * a * 2.2, a);
        }`,
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.beam = new THREE.Mesh(geo, this.beamMat);
    this.beam.name = 'ufo-beam';
    this.beam.frustumCulled = false;
    this.beam.renderOrder = 7;
    this.beam.visible = false;
    this.game.gfx.scene.add(this.beam);
  }

  private buildDust() {
    this.dustGeo = new THREE.BufferGeometry();
    this.dustGeo.setAttribute('position', new THREE.BufferAttribute(this.dustPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.dustGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.dustAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPR: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute float aAlpha; uniform float uPR; varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(2.4 * uPR * 160.0 / max(1.0, -mv.z), 1.0, 30.0);
        }`,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        void main() {
          float a = smoothstep(1.0, 0.1, length(gl_PointCoord - 0.5) * 2.0) * vAlpha;
          if (a < 0.01) discard;
          gl_FragColor = vec4(mix(vec3(0.75, 0.7, 0.55), vec3(0.5, 1.0, 0.9), 0.45) * a * 1.6, a);
        }`,
      transparent: true,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
    });
    this.dust = new THREE.Points(this.dustGeo, mat);
    this.dust.name = 'ufo-dust';
    this.dust.frustumCulled = false;
    this.dust.renderOrder = 8;
    this.dust.visible = false;
    this.game.gfx.scene.add(this.dust);
  }

  private setVisible(on: boolean) {
    this.saucer.visible = on;
    this.beam.visible = on;
    this.dust.visible = on;
  }

  private updateDust(dt: number, beamFade: number, topY: number, baseY: number, cx: number, cz: number, t: number) {
    const mat = this.dust.material as THREE.ShaderMaterial;
    if (beamFade <= 0.02) {
      for (let i = 0; i < DUST_N; i++) if (this.dustAlpha[i] !== 0) { this.dustAlpha[i] = 0; this.dustPos[i * 3 + 1] = -999; }
      (this.dustGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.dustGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
      this.dust.visible = false;
      return;
    }
    for (let i = 0; i < DUST_N; i++) {
      this.dustHeight[i] += dt * this.dustSpeed[i];
      if (this.dustHeight[i] > 1) {
        this.dustHeight[i] = 0;
        this.dustAngle[i] = Math.random() * Math.PI * 2;
        this.dustRad[i] = 0.15 + Math.random() * 0.85;
      }
      const h = this.dustHeight[i];
      this.dustAngle[i] += dt * (1.2 + this.dustRad[i] * 1.5);
      const r = this.dustRad[i] * (1 - h * 0.55) * BEAM_RADIUS;
      const wob = Math.sin(t * 3 + this.dustPhase[i]) * 0.35;
      this.dustPos[i * 3] = cx + Math.cos(this.dustAngle[i]) * r + wob;
      this.dustPos[i * 3 + 1] = baseY + (topY - baseY) * h;
      this.dustPos[i * 3 + 2] = cz + Math.sin(this.dustAngle[i]) * r + wob * Math.cos(this.dustPhase[i]);
      this.dustAlpha[i] = beamFade * Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, h))), 0.7) * (0.55 + 0.45 * Math.sin(t * 4 + this.dustPhase[i]));
    }
    (this.dustGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.dustGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    mat.uniforms.uTime.value = t;
    mat.uniforms.uPR.value = this.game.gfx.renderer.getPixelRatio();
    this.dust.visible = true;
  }

  private startAbduction() {
    const p = this.game.player;
    this.lifting = true;
    this.liftT = 0;
    this.liftFromY = p.position.y;
    this.liftStartX = p.position.x;
    this.liftStartZ = p.position.z;
    this.paidThisNight = true;
    this.abductions++;
    this.game.shake += 0.06;
    this.game.bus.emit('toast', { big: 'ABDUCTION DECLINED', small: 'The beam lets go — $500 for your trouble' });
    this.game.bus.emit('cash', { amount: 500, reason: 'ABDUCTION DECLINED' });
  }

  private updateLift(dt: number) {
    const p = this.game.player;
    if (p.vehicle) {
      this.lifting = false;
      return;
    }
    this.liftT += dt;
    const total = LIFT_UP + LIFT_HOLD + LIFT_DOWN;
    if (this.liftT >= total) {
      this.lifting = false;
      const gy = groundY(this.game, p.position.x, p.position.z, this.liftFromY);
      p.teleport(this.liftVec.set(p.position.x, gy + 0.1, p.position.z));
      return;
    }
    let y: number, pull = 0;
    if (this.liftT < LIFT_UP) { const k = easeOutCubic(this.liftT / LIFT_UP); y = this.liftFromY + LIFT_HEIGHT * k; pull = 0.25 * k; }
    else if (this.liftT < LIFT_UP + LIFT_HOLD) { y = this.liftFromY + LIFT_HEIGHT; pull = 0.25; }
    else { const k = easeInOut((this.liftT - LIFT_UP - LIFT_HOLD) / LIFT_DOWN); y = groundY(this.game, p.position.x, p.position.z, this.liftFromY) + LIFT_HEIGHT * (1 - k); pull = 0.25 * (1 - k); }
    const x = this.liftStartX + (this.position.x - this.liftStartX) * pull;
    const z = this.liftStartZ + (this.position.z - this.liftStartZ) * pull;
    p.teleport(this.liftVec.set(x, Math.max(y, 0.1), z));
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    const tod = g.gfx.timeOfDay;
    if (this.prevTod >= 0 && tod < this.prevTod - 12) {
      this.dayCounter++;
      this.paidThisNight = false;
      this.announced = false;
    }
    this.prevTod = tod;
    const p = g.player.position;
    const playerDist = Math.hypot(p.x - this.position.x, p.z - this.position.z);
    const inWindow = tod >= START && tod < END;

    if (inWindow) {
      if (!this.wasActive) {
        this.wasActive = true;
        if (!this.announced && playerDist <= MAX_DIST) {
          this.announced = true;
          g.bus.emit('toast', { big: 'UNIDENTIFIED OBJECT', small: 'A saucer hovers over Larkin Farm until 03:30' });
        }
      }
      this.fade = Math.min(1, this.fade + dt / 2);
      this.phase += dt * ((Math.PI * 2) / 18);
      const nx = CX + 38 * Math.sin(this.phase);
      const nz = CZ + 24 * Math.sin(this.phase) * Math.cos(this.phase);
      const ny = this.hoverY + Math.sin(this.phase * 2) * 1.8 + Math.sin(g.time * 0.7) * 0.4;
      const dxd = 38 * Math.cos(this.phase);
      const dzd = 24 * Math.cos(2 * this.phase);
      const wantYaw = Math.atan2(dxd, dzd);
      let dyaw = wantYaw - this.yaw;
      dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
      this.yaw += dyaw * Math.min(1, 2 * dt);
      this.position.set(nx, ny, nz);
      this.saucer.position.copy(this.position);
      this.saucer.rotation.set(Math.sin(this.phase) * 0.05, this.yaw, Math.cos(this.phase * 2) * 0.04);
      this.saucerMat.uniforms.uTime.value = g.time;
      this.saucerMat.uniforms.uFade.value = this.fade;
      if (playerDist > MAX_DIST) {
        this.saucer.visible = this.fade > 0.01;
        this.beam.visible = false;
        this.dust.visible = false;
        this.light.intensity = 0;
        return;
      }
      const groundHere = groundY(g, nx, nz, this.ground);
      const beamTop = ny - 0.9;
      const beamLen = Math.max(6, beamTop - groundHere + 0.3);
      const beamFade = this.fade * (0.75 + 0.25 * Math.sin(g.time * 3.1));
      this.beam.position.set(nx, beamTop, nz);
      this.beam.scale.set(BEAM_RADIUS, beamLen, BEAM_RADIUS);
      this.beamMat.uniforms.uTime.value = g.time;
      this.beamMat.uniforms.uFade.value = beamFade;
      this.beam.visible = this.fade > 0.02;
      this.updateDust(dt, beamFade, ny - 1.2, groundHere + 0.2, nx, nz, g.time);
      this.light.position.set(nx, ny - 3, nz);
      this.light.intensity = this.fade * 450;
      this.saucer.visible = this.fade > 0.01;
      if (playerDist <= MAX_DIST) {
        g.frameBlips.push({ x: CX, z: CZ, color: '#5ff2d8', size: 10 + Math.sin(g.time * 4) * 3 });
      }
      if (!this.lifting && !this.paidThisNight && this.fade > 0.7 && !g.player.vehicle) {
        const under = Math.hypot(g.player.position.x - nx, g.player.position.z - nz) < 25;
        const nearGround = g.player.position.y - groundY(g, g.player.position.x, g.player.position.z, this.ground) <= 3;
        if (under && nearGround) this.startAbduction();
      }
      if (this.lifting) this.updateLift(dt);
      return;
    }

    if (this.lifting) {
      this.lifting = false;
      const gy = groundY(g, p.x, p.z, this.liftFromY);
      g.player.teleport(this.liftVec.set(p.x, gy + 0.1, p.z));
    }

    if (this.wasActive && !this.leaving) {
      this.leaving = true;
      this.leaveT = 0;
      this.leaveX = this.position.x;
      this.leaveY = this.position.y;
      this.leaveZ = this.position.z;
      this.wasActive = false;
    }

    if (this.leaving) {
      this.leaveT += dt;
      const k = this.leaveT / 4.5;
      if (k >= 1) {
        this.leaving = false;
        this.fade = 0;
        this.setVisible(false);
        this.light.intensity = 0;
        this.position.set(CX, this.hoverY, CZ);
        return;
      }
      const e = k * k;
      this.position.set(this.leaveX + 70 * e, this.leaveY + 40 * e, this.leaveZ - 45 * e);
      this.saucer.position.copy(this.position);
      this.saucer.rotation.set(0, Math.atan2(70, -45), 0);
      this.fade = 1 - k;
      this.saucerMat.uniforms.uTime.value = g.time; this.saucerMat.uniforms.uFade.value = this.fade;
      const beamFade = Math.max(0, this.fade - 0.5) * 2;
      this.beam.position.set(this.position.x, this.position.y - 0.9, this.position.z);
      this.beam.scale.set(BEAM_RADIUS, 8, BEAM_RADIUS);
      this.beamMat.uniforms.uTime.value = g.time; this.beamMat.uniforms.uFade.value = beamFade;
      this.beam.visible = beamFade > 0.02;
      this.updateDust(dt, beamFade, this.position.y - 1.2, this.position.y - 9, this.position.x, this.position.z, g.time);
      this.light.position.set(this.position.x, this.position.y - 3, this.position.z);
      this.light.intensity = this.fade * 450;
      this.saucer.visible = true;
      return;
    }

    if (this.fade > 0) {
      this.fade = Math.max(0, this.fade - dt / 1.5);
      this.saucerMat.uniforms.uFade.value = this.fade;
      if (this.fade <= 0.01) {
        this.setVisible(false);
        this.light.intensity = 0;
      } else {
        this.setVisible(true);
      }
    } else if (this.saucer.visible || this.beam.visible || this.dust.visible) {
      this.setVisible(false);
      this.light.intensity = 0;
    }
  }

  dispose() {
    const s = this.game.gfx.scene;
    for (const m of [this.saucer, this.beam, this.dust]) { s.remove(m); m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
    this.light.removeFromParent();
    delete (this.game as any).ufo;
  }
}
