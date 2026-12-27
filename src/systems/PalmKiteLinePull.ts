import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 480, CZ = -228;
const LAMP_X = 482, LAMP_Z = -228, KITER_X = 480, KITER_Z = -228;
const SIGN_X = 480, SIGN_Z = -231.5;
const NEAR = 300;
const NEED_PULLS = 6;

const _dir = new THREE.Vector3();
const _mid = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();

function coloredBox(w: number, h: number, d: number, x: number, y: number, z: number, rotZ: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  const r = ((color >> 16) & 255) / 255, gr = ((color >> 8) & 255) / 255, b = (color & 255) / 255;
  for (let i = 0; i < n; i++) { c[i * 3] = r; c[i * 3 + 1] = gr; c[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  if (rotZ) g.applyMatrix4(_m.makeRotationZ(rotZ));
  g.translate(x, y, z);
  return g;
}

function coloredQuad(w: number, h: number, x: number, y: number, z: number, rotZ: number, color: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(w, h).toNonIndexed();
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  const r = ((color >> 16) & 255) / 255, gr = ((color >> 8) & 255) / 255, b = (color & 255) / 255;
  for (let i = 0; i < n; i++) { c[i * 3] = r; c[i * 3 + 1] = gr; c[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  if (rotZ) g.applyMatrix4(_m.makeRotationZ(rotZ));
  g.translate(x, y, z);
  return g;
}

export class PalmKiteLinePull implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private kite = new THREE.Group();
  private kiteMesh: THREE.Mesh | null = null;
  private lineMesh: THREE.Mesh | null = null;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private state: 'idle' | 'live' | 'free' = 'idle';
  private pulls = 0;
  private timeLeft = 0;
  private gust = false;
  private gustAcc = 0;
  private gustPhase = 0;
  private freeT = 0;
  private t = 0;
  private ringColor = -1;
  private disposed = false;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8, job: true };

  constructor(private game: Game) {
    (game as any).palmKiteLinePull = this;
    this.group.name = 'palm-kite-line-pull';
    this.game.gfx.scene.add(this.group);
    // At rest only the KITE sign and one 3 m ring (scale 1.5 = 3 m across) show; kite, line, kiter and car are run-only.
    props.add(this.group, 'sign', { x: SIGN_X, z: SIGN_Z, rotY: Math.PI / 2, text: 'KITE', color: 0xff9d2e });
    this.buildKite();
    this.buildPed();
    if (this.ped) this.ped.object.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildKite() {
    const parts: THREE.BufferGeometry[] = [
      coloredQuad(1.7, 1.5, 0, 0.55, 0, 0.32, 0xffd23f),
      coloredQuad(1.7, 1.5, 0, 0.55, 0.02, -0.32, 0xe8a13a),
      coloredBox(0.06, 2.1, 0.06, 0, 0.55, 0, 0, 0x8a5a2a),
      coloredBox(1.8, 0.06, 0.06, 0, 0.95, 0, 0, 0x8a5a2a),
      coloredBox(0.28, 0.28, 0.04, -0.35, -0.35, 0.03, 0.4, 0x35b6e0),
      coloredBox(0.28, 0.28, 0.04, 0.35, -0.55, 0.03, -0.3, 0xff5a7a),
      coloredBox(0.22, 0.22, 0.04, 0, -0.8, 0.03, 0.2, 0x3cdc5a),
      coloredBox(0.05, 0.9, 0.05, 0, -0.4, 0, 0, 0xcccccc),
    ];
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }));
    mesh.castShadow = false;
    this.kiteMesh = mesh;
    this.kite.add(mesh);
    const lineGeo = new THREE.CylinderGeometry(0.02, 0.02, 1, 5, 1);
    lineGeo.translate(0, 0.5, 0);
    const line = new THREE.Mesh(lineGeo, mats.std({ color: 0xf0e8d0, roughness: 0.9 }));
    line.castShadow = false;
    line.matrixAutoUpdate = false;
    this.lineMesh = line;
    this.kite.position.set(LAMP_X, 3.3, LAMP_Z);
    this.kite.visible = false;
    this.group.add(this.kite);
    line.visible = false;
    this.group.add(line);
  }

  private buildPed() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('casual', false, () => 0.35));
    m.object.position.set(KITER_X, 0, KITER_Z);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.ped = m;
    this.group.add(m.object);
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(479.5, 0.9, -242), 0, 0x2a6fd8);
    this.car.input.handbrake = true;
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  start() {
    if (this.disposed || this.state === 'live') return;
    this.state = 'live';
    this.pulls = 0;
    this.timeLeft = 60 + Math.random() * 30;
    this.gustPhase = Math.random() * 9;
    this.gustAcc = 0;
    this.gust = false;
    this.spawnCar();
    this.kite.visible = true;
    if (this.lineMesh) this.lineMesh.visible = true;
    if (this.ped) this.ped.object.visible = true;
    this.kite.position.set(LAMP_X, 3.3, LAMP_Z);
    this.game.hud.toast('KITE TANGLED', 'Pull only when the wind streams the line');
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-kite-line-pull', text: 'Free the kite on the lamp' });
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(LAMP_X, 2, LAMP_Z) });
  }

  stop() { this.end(false); }
  cancel() { this.end(false); }
  abort() { this.end(false); }

  private end(ok: boolean) {
    if (this.state === 'idle') return;
    if (ok) {
      this.state = 'free';
      this.freeT = 3;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'kite freed' });
      this.game.hud.toast('KITE FREED', `+${PAY.job} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-kite-line-pull' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(LAMP_X, 2, LAMP_Z) });
    } else {
      this.state = 'idle';
      this.kite.visible = false;
      if (this.lineMesh) this.lineMesh.visible = false;
      if (this.ped) this.ped.object.visible = false;
      this.game.bus.emit('mission', { kind: 'fail', id: 'palm-kite-line-pull' });
      this.game.hud.toast('THE WIND DIED', 'The kite stays tangled');
    }
    this.setHud('');
    this.removeCar();
  }

  busy() { return this.state === 'live' || this.state === 'free'; }

  private checkGust() {
    const cycle = (this.game.time + this.gustPhase) % 9;
    const weatherWind = (this.game as any).weather?.wind?.length?.() ?? 0;
    this.gust = cycle < 4 || weatherWind > 6;
  }

  private pull() {
    if (this.state !== 'live') return;
    if (this.gust) {
      this.pulls++;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/whoosh_001.ogg', { volume: 0.45, position: new THREE.Vector3(LAMP_X, 2, LAMP_Z) });
      if (this.pulls >= NEED_PULLS) { this.end(true); return; }
      this.game.hud.toast('LINE STREAMING', `${this.pulls}/${NEED_PULLS} pulls - pull again on the gust`);
    } else {
      this.timeLeft -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(LAMP_X, 2, LAMP_Z) });
      this.game.hud.toast('CALM WIND', 'Pulling in calm air costs 10 seconds');
      if (this.timeLeft <= 0) this.end(false);
    }
  }

  private setRingColor(c: number) {
    if (c === this.ringColor) return;
    this.ringColor = c; this.ring.setColor(c);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    this.t += dt;
    if (this.state === 'live') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) this.end(false);
    } else if (this.state === 'free') {
      this.freeT -= dt;
      if (this.freeT <= 0) {
        this.state = 'idle';
        this.kite.visible = false;
        if (this.lineMesh) this.lineMesh.visible = false;
        if (this.ped) this.ped.object.visible = false;
      }
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < 400 * 400;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.setHud(''); return; }
    if (this.state === 'live') {
      this.gustAcc += dt;
      if (this.gustAcc >= 0.1) { this.gustAcc = 0; this.checkGust(); }
      this.game.frameBlips.push(this.blip);
    }
    if (this.state === 'live' || this.state === 'free') {
      const sway = this.gust ? 0.35 : 0.12;
      const drop = this.state === 'free' ? (3 - Math.max(0, this.freeT)) * 1.6 : 0;
      const loosen = this.state === 'live' ? this.pulls * 0.09 : 0;
      this.kite.position.set(
        LAMP_X + Math.sin(this.t * (this.gust ? 3.2 : 1.1)) * sway * 0.4,
        3.3 + Math.sin(this.t * (this.gust ? 2.4 : 0.8)) * sway * 0.25 + drop,
        LAMP_Z + Math.cos(this.t * (this.gust ? 2.7 : 0.9)) * sway * 0.4 - loosen * 0.4,
      );
      this.kite.rotation.set(Math.sin(this.t * 1.3) * (this.gust ? 0.5 : 0.15), this.t * (this.gust ? 0.9 : 0.25), Math.cos(this.t * 1.1) * (this.gust ? 0.4 : 0.12));
      if (this.state === 'free') this.kite.position.y += (3 - Math.max(0, this.freeT)) * 1.2;
      this.setRingColor(this.gust ? 0x3cdc5a : 0xffd23f);
    } else {
      this.setRingColor(0xffd23f);
    }
    if (this.state !== 'idle' && this.lineMesh && this.kiteMesh) {
      const handY = 1.15;
      _dir.set(this.kite.position.x - KITER_X, this.kite.position.y - handY, this.kite.position.z - KITER_Z);
      const len = _dir.length();
      if (len > 0.01) {
        _mid.set(KITER_X, handY, KITER_Z);
        _dir.normalize();
        _q.setFromUnitVectors(_up, _dir);
        _s.set(1, len, 1);
        this.lineMesh.matrix.compose(_mid, _q, _s);
        this.lineMesh.matrixWorldNeedsUpdate = true;
      }
    }
    if (this.ped && this.ped.object.visible && dx * dx + dz * dz < 14400) this.ped.update(dt);
    const p = this.game.player.position;
    const nearPlayer = !this.game.player.vehicle && !this.game.dead && (p.x - KITER_X) ** 2 + (p.z - KITER_Z) ** 2 < 49;
    if (nearPlayer) {
      if (this.state === 'idle') {
        (this.game as any).interact?.offer({ id: 'palm-kite-join', x: KITER_X, y: 1, z: KITER_Z, r: 7, priority: 3, hold: 1, label: 'Kite tangled on the lamp - join the pull', act: () => this.start() });
      } else if (this.state === 'live') {
        (this.game as any).interact?.offer({
          id: 'palm-kite-pull', x: KITER_X, y: 1, z: KITER_Z, r: 7, priority: 4, hold: 1,
          label: this.gust ? `GUST! Pull the line - ${this.pulls}/${NEED_PULLS}` : `Wait for a gust - ${this.pulls}/${NEED_PULLS}`,
          act: () => this.pull(),
        });
      }
    }
    this.setHud(this.state === 'live' && nearPlayer
      ? `${this.gust ? 'GUST!' : 'WAIT'} Kite ${this.pulls}/${NEED_PULLS} - ${Math.ceil(Math.max(0, this.timeLeft))}s left`
      : '');
  }

  debug() {
    return { active: this.state !== 'idle', visible: this.group.visible, state: this.state, pulls: this.pulls, gust: this.gust, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.ring.remove();
    this.hud?.remove();
    this.removeCar();
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).palmKiteLinePull;
  }
}
