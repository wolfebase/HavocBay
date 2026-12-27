// clearing: 60
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -464, CZ = -1183, NEAR = 300;
const RUN_TIME = 180, GOAL = 6, TAUT_COST = 10, HEAT_CLEAR = 25;
const _q = new THREE.Quaternion(), _v = new THREE.Vector3(), _u = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function box(hex: number, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
  const g = tint(new THREE.BoxGeometry(w, h, d), hex);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return g;
}
function cyl(hex: number, rT: number, rB: number, h: number, x: number, y: number, z: number, seg = 10): THREE.BufferGeometry {
  const g = tint(new THREE.CylinderGeometry(rT, rB, h, seg), hex);
  g.translate(x, y, z);
  return g;
}
function sph(hex: number, r: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = tint(new THREE.SphereGeometry(r, 12, 9), hex);
  g.translate(x, y, z);
  return g;
}

export class ForestCloudAnchor implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private disposed = false;
  private gy = 120;
  private mast: THREE.Mesh | null = null;
  private cloud: THREE.Mesh | null = null;
  private line: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x333333, emissive: 0xffc94d, emissiveIntensity: 1.2, roughness: 0.4 });
  private lampOrb: THREE.Mesh | null = null;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private live = false;
  private timeLeft = 0;
  private landings = 0;
  private clean = 0;
  private tension = 0.8;
  private slack = false;
  private slackAcc = 0;
  private slackPhase = 0;
  private cx = CX + 6;
  private cz = CZ - 4;
  private cy = 0;
  private descending = 0;
  private lastLampState = -1;

  constructor(private game: Game) {
    (game as any).forestCloudAnchor = this;
    this.group.name = 'forest-cloud-anchor';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback 120 */ }
    this.cy = this.gy + 16;
    this.buildMast();
    this.buildCloud();
    this.buildLamp();
    this.buildPed();
    this.buildCar();
    props.add(this.group, 'neon', { x: CX + 1, y: this.gy + 3.6, z: CZ + 4.6, rotY: Math.PI, text: 'ANCHOR', color: 0xffc94d });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 5, rotY: 0.4, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 7, z: CZ + 6, rotY: -0.5, color: 0xfff2c0 });
    props.add(this.group, 'cones', { x: CX - 8, z: CZ - 6, rotY: 0.3, color: 0xff7722 });
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ, scale: 5, color: 0xffc94d, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private buildMast() {
    const parts: THREE.BufferGeometry[] = [
      cyl(0x8d8578, 1.5, 1.8, 0.7, 0, 0.35, 0, 12),
      cyl(0x7a7263, 1.1, 1.3, 0.7, 0, 1.0, 0, 12),
      cyl(0x9a5a2e, 0.22, 0.3, 4.6, 0, 3.3, 0, 8),
      box(0x9a5a2e, 2.6, 0.22, 0.22, 0, 5.4, 0),
      box(0xc9a227, 0.5, 0.5, 0.5, -1.1, 5.55, 0),
      box(0xc9a227, 0.5, 0.5, 0.5, 1.1, 5.55, 0),
      cyl(0xc9a227, 0.12, 0.12, 0.8, 0, 5.9, 0, 8),
      box(0x6e3f1f, 1.2, 0.35, 1.2, 1.6, 0.18, 0.8, 0.3),
      box(0x6e3f1f, 1.2, 0.35, 1.2, -1.6, 0.18, -0.8, -0.2),
      cyl(0x8d8578, 0.5, 0.55, 0.5, 2.2, 0.25, 1.6, 8),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.mast = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    this.mast.position.set(CX, this.gy, CZ);
    this.mast.castShadow = false; this.mast.receiveShadow = true;
    this.mast.matrixAutoUpdate = false; this.mast.updateMatrix();
    this.group.add(this.mast);
  }

  private buildCloud() {
    const parts: THREE.BufferGeometry[] = [
      sph(0xf4f7f8, 2.4, 0, 0, 0),
      sph(0xe8eef2, 1.8, -2.2, -0.3, 0.4),
      sph(0xffffff, 1.7, 2.1, -0.2, -0.3),
      sph(0xdfe7ec, 1.4, 0.6, 1.1, 0.8),
      sph(0xeef3f5, 1.3, -1.2, 0.9, -0.9),
      sph(0xc9d6de, 1.6, 0.3, -0.8, -0.6),
      sph(0xc9a227, 0.32, 0, -2.4, 0),
      cyl(0x9a5a2e, 0.06, 0.06, 1.2, 0, -2.9, 0, 6),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.cloud = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
    this.cloud.castShadow = false;
    this.cloud.position.set(this.cx, this.cy, this.cz);
    this.group.add(this.cloud);
    const lg = new THREE.CylinderGeometry(0.05, 0.05, 1, 6);
    this.line = new THREE.Mesh(lg, mats.std({ color: 0xc9a227, roughness: 0.6, metalness: 0.4 }));
    this.line.castShadow = false;
    this.group.add(this.line);
  }

  private buildLamp() {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 2.6, 8), mats.std({ color: 0x4a4a4e, roughness: 0.5, metalness: 0.6 }));
    pole.position.set(CX - 3.4, this.gy + 1.3, CZ + 3.4);
    this.group.add(pole);
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 9), this.lampMat);
    orb.position.set(CX - 3.4, this.gy + 2.75, CZ + 3.4);
    this.group.add(orb);
    this.lampOrb = orb;
  }

  private buildPed() {
    try {
      const m = new CharacterModel(MODELS['man'] ?? MODELS[Object.keys(MODELS)[0]]);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(CX - 2.2, this.gy, CZ + 2.4);
      m.object.rotation.y = 0.6;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private buildCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 11, this.gy + 0.9, CZ + 8), -0.6, 0xc9a227);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  busy(): boolean { return this.live; }

  private start() {
    if (this.live) return;
    if (!charge(this.game, PAY.petty, 'cloud anchor')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.live = true; this.timeLeft = RUN_TIME; this.landings = 0; this.clean = 0; this.descending = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'forest-cloud-anchor', text: 'Anchor the cloud: land it only on slack' });
    this.game.hud.toast('CLOUD ANCHOR', `Land ${GOAL} times on slack - ${RUN_TIME} seconds`);
    this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private stop(ok: boolean) {
    if (!this.live) return;
    this.live = false; this.descending = 0;
    if (this.landings >= GOAL) this.game.bus.emit('mission', { kind: 'pass', id: 'forest-cloud-anchor' });
    else if (ok) this.game.bus.emit('mission', { kind: 'fail', id: 'forest-cloud-anchor' });
    this.setHud('');
  }

  private finish() {
    if (this.landings < GOAL) { this.game.hud.toast('ANCHOR FAILED', `${this.landings}/${GOAL} landings - try again`); this.stop(true); return; }
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cloud anchor' });
    if (this.clean >= GOAL) {
      this.game.wanted.heat = Math.max(0, this.game.wanted.heat - HEAT_CLEAR);
      this.game.hud.toast('CLEAN ANCHOR', `+${PAY.gig} dollars, ${HEAT_CLEAR} heat cleared`);
    } else {
      this.game.hud.toast('CLOUD ANCHORED', `+${PAY.gig} dollars - ${this.clean}/${GOAL} clean`);
    }
    this.audio('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.stop(false);
  }

  private land() {
    if (!this.live || this.descending > 0) return;
    this.descending = 1.6;
    if (this.slack) {
      this.landings++; this.clean++;
      this.game.hud.toast('LANDED ON SLACK', `${this.landings}/${GOAL}`);
    } else {
      this.landings++; this.timeLeft -= TAUT_COST;
      this.game.hud.toast('TAUT LINE!', `-${TAUT_COST} seconds, ${this.landings}/${GOAL}`);
      this.audio('/assets/audio/kenney-interface-sounds/error_004.ogg');
    }
    if (this.landings >= GOAL) { this.pendingFinish = true; }
  }

  private pendingFinish = false;

  private audio(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private slackCheck() {
    const w = (this.game as any).weather;
    const wx = w?.wind?.x ?? 1.5, wz = w?.wind?.z ?? 0.8;
    const windSpeed = Math.hypot(wx, wz);
    this.slackPhase += 0.1 * (1 + Math.min(1, windSpeed * 0.08));
    const gust = 0.5 + 0.5 * Math.sin(this.slackPhase * 2.1) + 0.25 * Math.sin(this.slackPhase * 5.3 + 1.7);
    this.tension = Math.max(0, Math.min(1, gust * 0.75 + Math.min(0.45, windSpeed * 0.04) - 0.15));
    this.slack = this.tension < 0.38;
    const st = this.slack ? 1 : 0;
    if (st !== this.lastLampState) {
      this.lastLampState = st;
      this.lampMat.emissive.setHex(this.slack ? 0x51ff7a : 0xff4433);
      this.lampMat.emissiveIntensity = this.slack ? 1.8 : 0.9;
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const nearPlayer = pd2 < 36 && !this.game.player.vehicle && !this.game.dead;

    if (this.live) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(); }
      else {
        this.slackAcc += d;
        if (this.slackAcc >= 0.1) { this.slackAcc = 0; this.slackCheck(); }
        const w = (this.game as any).weather;
        const wx = w?.wind?.x ?? 1.5, wz = w?.wind?.z ?? 0.8;
        const drift = 1.4 + this.tension * 2.2;
        this.cx += wx * 0.35 * drift * d + Math.sin(this.game.time * 0.7) * 0.4 * d;
        this.cz += wz * 0.35 * drift * d + Math.cos(this.game.time * 0.55) * 0.4 * d;
        const ox = this.cx - CX, oz = this.cz - CZ;
        if (ox * ox + oz * oz > 90 * 90) { this.cx = CX - ox * 0.85; this.cz = CZ - oz * 0.85; }
        if (this.descending > 0) {
          this.descending -= d;
          const k = 1 - Math.max(0, this.descending) / 1.6;
          this.cy = this.gy + 16 - k * 10;
          if (this.descending <= 0) { this.cy = this.gy + 16; if (this.pendingFinish) { this.pendingFinish = false; this.finish(); } }
        } else {
          this.cy = this.gy + 16 + Math.sin(this.game.time * 0.9) * 0.5;
        }
        if (this.cloud) {
          this.cloud.position.set(this.cx, this.cy, this.cz);
          this.cloud.rotation.y += d * 0.08;
        }
        if (nearPlayer) {
          (this.game as any).interact?.offer({
            id: 'forest-cloud-anchor-land', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
            label: this.slack ? 'Land the cloud - SLACK LINE' : 'Land the cloud - taut line, -10 seconds',
            act: () => this.land(),
          });
        }
        this.setHud(this.slack ? `SLACK! Land now - ${this.landings}/${GOAL}, ${Math.ceil(this.timeLeft)}s` : `CLOUD ANCHOR - wait for slack - ${this.landings}/${GOAL}, ${Math.ceil(this.timeLeft)}s`);
        this.game.frameBlips.push(this.blip);
      }
    } else {
      if (this.cloud && this.cloud.visible) {
        this.cloud.position.set(CX + 6 + Math.sin(this.game.time * 0.25) * 4, this.gy + 16, CZ - 4 + Math.cos(this.game.time * 0.2) * 3);
        this.cloud.rotation.y += d * 0.03;
      }
      if (nearPlayer) {
        (this.game as any).interact?.offer({
          id: 'forest-cloud-anchor-start', x: CX, y: this.gy + 1, z: CZ, r: 5, priority: 3,
          label: `Start cloud anchor - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
    }

    if (this.cloud && this.line) {
      _v.set(CX, this.gy + 6.3, CZ);
      _u.set(this.cx, this.cy - 2.9, this.cz);
      const len = _v.distanceTo(_u);
      _u.sub(_v).normalize();
      _q.setFromUnitVectors(_up, _u);
      this.line.position.set((CX + this.cx) * 0.5, (this.gy + 6.3 + this.cy - 2.9) * 0.5, (CZ + this.cz) * 0.5);
      this.line.quaternion.copy(_q);
      this.line.scale.set(1, len, 1);
    }
    if (this.ped && pd2 < 144 * 144) this.ped.update(d);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, slack: this.slack, tension: Math.round(this.tension * 100) / 100, landings: this.landings, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry) m.geometry.dispose();
    });
    this.lampMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).forestCloudAnchor;
  }
}
