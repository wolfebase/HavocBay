import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { charge } from '../core/Wallet';
import { PAY } from './Bank';

const CX = -630, CZ = -390;
const POST_X = -626, POST_Z = -390, POST_TOP = 3.2;
const WATER_X = -638, WATER_Z = -392;
const NEED = 6, STORM_LEN = 180, GUST_ON = 5, CALM_ON = 6;
const _v = new THREE.Vector3(), _top = new THREE.Vector3(), _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0), _dir = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const c = new THREE.Color(hex), n = g.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], hex: number, geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class QuaywallAnchorStorm implements System {
  static anchor = { x: -630, z: -390, r: 50 };
  private group = new THREE.Group();
  private disposed = false;
  private storm = false;
  private stormT = 0;
  private gustPhase = 0; // 0..GUST_ON gusting, then calm
  private gustCheck = 0;
  private gusting = false;
  private holds = 0;
  private calmMisses = 0;
  private holdCd = 0;
  private anchorX = WATER_X;
  private anchorMesh!: THREE.Mesh;
  private anchorMat!: THREE.MeshStandardMaterial;
  private chainMesh!: THREE.Mesh;
  private postGeo: THREE.BufferGeometry | null = null;
  private anchorGeo: THREE.BufferGeometry | null = null;
  private chainGeo: THREE.BufferGeometry | null = null;
  private ring!: InstHandle;
  private ped: CharacterModel | null = null;
  private car: { destroyed?: boolean } | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private weatherHeld = false;
  private prevWeather: string | null = null;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).quaywallAnchorStorm = this;
    this.group.name = 'quaywall-anchor-storm';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: POST_X, y: 0.06, z: POST_Z, scale: 3, color: 0x2fd8ff, owner: this.group, visible: false });
    props.add(this.group, 'sign', { x: -623.5, z: -387.5, rotY: -Math.PI / 2, text: 'ANCHOR\nSTORM', color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: -622.5, z: -393.5 });
    props.add(this.group, 'floodlight', { x: -624.5, z: -386.5, rotY: Math.PI });
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.47));
    m.object.position.set(-625, 0, -387.5);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.ped = m;
    const v = this.game.spawnVehicle('truck-flat', new THREE.Vector3(-620.5, 0.9, -383.5), Math.PI / 2, 0x2a6f7a);
    v.input.handbrake = true;
    this.car = v;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, 0x6b4a32, new THREE.BoxGeometry(3.4, 0.5, 2.8), POST_X, 0.25, POST_Z);
    part(parts, 0x7a5230, new THREE.BoxGeometry(0.55, 3.2, 0.55), POST_X - 1.25, 1.85, POST_Z - 0.85);
    part(parts, 0x7a5230, new THREE.BoxGeometry(0.55, 3.2, 0.55), POST_X + 1.25, 1.85, POST_Z + 0.85);
    part(parts, 0x5a3d26, new THREE.BoxGeometry(3.6, 0.45, 1.2), POST_X, POST_TOP, POST_Z);
    part(parts, 0x8a9096, new THREE.CylinderGeometry(0.42, 0.42, 2.6, 12), POST_X, 2.75, POST_Z, 0, 0, Math.PI / 2);
    part(parts, 0x3a3d42, new THREE.CylinderGeometry(0.3, 0.3, 2.8, 10), POST_X, 2.75, POST_Z + 0.18, 0, 0, Math.PI / 2);
    part(parts, 0x2f8f8f, new THREE.BoxGeometry(0.35, 9, 0.35), POST_X + 1.5, 4.5, POST_Z - 1.1);
    part(parts, 0x2f8f8f, new THREE.BoxGeometry(2.2, 0.18, 0.18), POST_X + 1.5, 8.6, POST_Z - 1.1);
    part(parts, 0x9aa0a6, new THREE.CylinderGeometry(0.14, 0.14, 0.7, 8), POST_X + 0.6, 8.6, POST_Z - 1.1, 0, 0, Math.PI / 2);
    part(parts, 0x9aa0a6, new THREE.CylinderGeometry(0.14, 0.14, 0.7, 8), POST_X + 2.4, 8.6, POST_Z - 1.1, 0, 0, Math.PI / 2);
    part(parts, 0x1a1c1e, new THREE.CylinderGeometry(0.22, 0.22, 0.5, 8), POST_X + 1.5, 9.05, POST_Z - 1.1);
    for (let i = 0; i < 3; i++) part(parts, 0x555b61, new THREE.TorusGeometry(0.55 - i * 0.08, 0.09, 6, 14), POST_X - 0.9, 0.75 + i * 0.22, POST_Z - 1.05, Math.PI / 2, 0, 0);
    part(parts, 0xffb340, new THREE.BoxGeometry(0.7, 0.14, 0.7), POST_X, POST_TOP + 0.28, POST_Z);
    part(parts, 0x2f8f8f, new THREE.BoxGeometry(0.9, 0.5, 0.1), POST_X, 1.6, POST_Z - 1.42);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.postGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const ap: THREE.BufferGeometry[] = [];
    part(ap, 0, new THREE.BoxGeometry(0.28, 2.2, 0.28), 0, 0, 0);
    part(ap, 0, new THREE.CylinderGeometry(0.14, 0.14, 1.6, 8), 0, 0.7, 0, Math.PI / 2, 0, 0);
    part(ap, 0, new THREE.BoxGeometry(2.4, 0.24, 0.24), 0, -0.9, 0);
    part(ap, 0, new THREE.BoxGeometry(1.3, 0.24, 0.24), -0.55, -1.35, 0, 0, 0, 0.5);
    part(ap, 0, new THREE.BoxGeometry(1.3, 0.24, 0.24), 0.55, -1.35, 0, 0, 0, -0.5);
    part(ap, 0, new THREE.BoxGeometry(0.7, 0.7, 0.1), -1.15, -1.75, 0, 0, 0, 0.4);
    part(ap, 0, new THREE.BoxGeometry(0.7, 0.7, 0.1), 1.15, -1.75, 0, 0, 0, -0.4);
    part(ap, 0, new THREE.CylinderGeometry(0.22, 0.22, 0.3, 8), 0, 1.15, 0);
    const ageo = mergeGeometries(ap, false);
    ap.forEach((g) => g.dispose());
    if (ageo) {
      this.anchorGeo = ageo;
      this.anchorMat = mats.unique({ color: 0x8a5a2a, roughness: 0.55, metalness: 0.8, emissive: 0xffaa33, emissiveIntensity: 0 });
      this.anchorMesh = new THREE.Mesh(ageo, this.anchorMat);
      this.anchorMesh.castShadow = false;
      this.anchorMesh.rotation.y = -0.4;
      this.anchorMesh.position.set(this.anchorX, 0.4, WATER_Z);
      this.group.add(this.anchorMesh);
    }
    this.chainGeo = new THREE.CylinderGeometry(0.07, 0.07, 1, 6);
    this.chainMesh = new THREE.Mesh(this.chainGeo, mats.std({ color: 0x3a3e44, roughness: 0.45, metalness: 0.85 }));
    this.chainMesh.castShadow = false;
    this.chainMesh.visible = true;
    this.group.add(this.chainMesh);
  }

  start() {
    if (this.disposed || this.storm) return;
    this.beginStorm();
  }

  stop() {
    if (this.disposed || !this.storm) return;
    this.endStorm(false, false);
  }

  busy() { return this.storm; }

  debug() {
    return { active: this.storm, visible: this.group.visible, holds: this.holds, gusting: this.gusting, stormT: this.stormT, calmMisses: this.calmMisses, x: CX, z: CZ };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private weather(name: string | null) {
    const w = (this.game as any).weather as { name?: string; auto?: boolean; setWeather?: (n: string, i?: boolean) => void } | undefined;
    if (!w?.setWeather) return;
    if (name) {
      this.prevWeather = typeof w.name === 'string' && w.name !== 'storm' ? w.name : 'clear';
      w.auto = false; this.weatherHeld = true;
      try { w.setWeather('storm', true); } catch { this.weatherHeld = false; }
    } else if (this.weatherHeld) {
      this.weatherHeld = false;
      try { if (!w.name || w.name === 'storm') w.setWeather(this.prevWeather ?? 'clear'); } catch { /* weather optional */ }
      w.auto = true; this.prevWeather = null;
    }
  }

  private beginStorm() {
    this.storm = true; this.stormT = 0; this.gustPhase = 0; this.gustCheck = 0;
    this.gusting = true; this.holds = 0; this.calmMisses = 0; this.holdCd = 0;
    this.weather('storm');
    this.game.hud.toast('ANCHOR STORM', `Hold the chain on the gusts - ${NEED} holds pay ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5, position: _v.set(POST_X, 2, POST_Z) }); } catch { /* optional */ }
  }

  private endStorm(won: boolean, clean: boolean) {
    this.storm = false; this.gusting = false; this.setHud('');
    this.ring.setVisible(false);
    if (this.anchorMat) this.anchorMat.emissiveIntensity = 0;
    this.weather(null);
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'anchor storm held' });
      if (clean) {
        try { this.game.wanted.addHeat(-25); } catch { /* heat optional */ }
        this.game.hud.toast('CLEAN STORM', `+${PAY.gig} dollars - 25 heat cleared`);
      } else {
        this.game.hud.toast('STORM BANKED', `+${PAY.gig} dollars`);
      }
    } else {
      this.game.hud.toast('STORM PASSES', 'The anchor drags - hold on the gusts next time');
    }
  }

  private holdLink() {
    if (!this.storm || this.holdCd > 0) return;
    if (this.gusting) {
      this.holds++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'anchor hold on the gust' });
      this.game.hud.toast('GUST HELD', `+${PAY.petty} dollars - ${this.holds}/${NEED} links`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: _v.set(POST_X, 2, POST_Z) }); } catch { /* optional */ }
      if (this.holds >= NEED) this.endStorm(true, this.calmMisses === 0);
    } else {
      this.holdCd = 10; this.calmMisses++;
      this.game.hud.toast('CALM HOLD', 'No gust to haul on - 10 seconds lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(POST_X, 2, POST_Z) }); } catch { /* optional */ }
    }
  }

  private updateChain() {
    if (!this.chainMesh || !this.anchorMesh) return;
    const a = this.anchorMesh.position;
    _top.set(POST_X, POST_TOP, POST_Z);
    _dir.subVectors(_top, _v.set(a.x, a.y + 1.1, a.z));
    const len = _dir.length();
    if (len < 0.01) { this.chainMesh.visible = false; return; }
    _dir.divideScalar(len);
    this.chainMesh.position.set((POST_X + a.x) / 2, (POST_TOP + a.y + 1.1) / 2, (POST_Z + a.z) / 2);
    _q.setFromUnitVectors(_up, _dir);
    this.chainMesh.quaternion.copy(_q);
    this.chainMesh.scale.set(1, len, 1);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < 300 * 300;
    this.group.visible = near;
    if (!near) return;
    if (this.holdCd > 0) this.holdCd -= d;
    if (this.storm) {
      this.stormT += d;
      this.gustCheck += d;
      if (this.gustCheck >= 0.1) {
        this.gustCheck = 0;
        this.gustPhase += 0.1;
        const cycle = GUST_ON + CALM_ON;
        this.gusting = (this.gustPhase % cycle) < GUST_ON;
      }
      const target = (this.gusting ? WATER_X - 2.2 : WATER_X - 0.4) + this.holds * 0.25;
      this.anchorX += (target - this.anchorX) * Math.min(1, d * 2.5);
      if (this.anchorMesh) {
        this.anchorMesh.position.set(this.anchorX, 0.4 + Math.sin(this.game.time * 1.8) * 0.12, WATER_Z);
        this.anchorMesh.rotation.y = -0.4 + Math.sin(this.game.time * 0.7) * 0.08;
      }
      if (this.anchorMat) this.anchorMat.emissiveIntensity = this.gusting ? 0.6 + Math.sin(this.game.time * 9) * 0.2 : 0;
      this.ring.setVisible(true);
      this.ring.setColor(this.gusting ? 0xffd23f : 0x445566);
      this.ring.set(POST_X, 0.06, POST_Z, this.gusting ? 3 + Math.sin(this.game.time * 9) * 0.35 : 3);
      const left = Math.max(0, Math.ceil(STORM_LEN - this.stormT));
      this.setHud(`ANCHOR STORM ${this.holds}/${NEED} - ${this.gusting ? 'GUST - HOLD THE CHAIN!' : 'calm - wait'} - ${left}s`);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && this.holdCd <= 0 && (p.x - POST_X) ** 2 + (p.z - POST_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'quaywall-anchor-storm-hold', x: POST_X, y: 1, z: POST_Z, r: 6, priority: 6, hold: 1,
          label: this.gusting ? `Hold a chain link on the gust - +${PAY.petty} dollars` : 'Calm - a hold wastes 10 seconds',
          act: () => this.holdLink(),
        });
      }
      this.game.frameBlips.push(this.blip);
      if (this.stormT >= STORM_LEN) this.endStorm(false, false);
    } else {
      if (this.anchorMesh && Math.abs(this.anchorX - WATER_X) > 0.01) {
        this.anchorX += (WATER_X - this.anchorX) * Math.min(1, d * 2);
        this.anchorMesh.position.set(this.anchorX, 0.4 + Math.sin(this.game.time * 1.2) * 0.08, WATER_Z);
      }
      this.ring.setVisible(false);
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - POST_X) ** 2 + (p.z - POST_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'quaywall-anchor-storm-start', x: POST_X, y: 1, z: POST_Z, r: 6, priority: 6,
          label: `Start the anchor storm - ${PAY.petty} dollars`,
          act: () => {
            if (!charge(this.game, PAY.petty, 'anchor storm')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
            this.beginStorm();
          },
        });
      }
    }
    this.updateChain();
    if (this.ped && dx * dx + dz * dz < 120 * 120) {
      this.ped.object.rotation.y = this.storm ? -Math.PI / 2 : Math.PI;
      try { this.ped.update(d); } catch { /* ped not ready */ }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.storm) { this.storm = false; this.weather(null); }
    if (this.car && !(this.car as any).destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car as any); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.postGeo?.dispose(); this.anchorGeo?.dispose(); this.chainGeo?.dispose();
    this.anchorMat?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).quaywallAnchorStorm;
  }
}
