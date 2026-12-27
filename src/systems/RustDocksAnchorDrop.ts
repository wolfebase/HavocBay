import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -630, CZ = 180;
const FRONT_X = -637, HOOK_X = -634, TOP_Y = 3.2;
const NEED = 6, RUN_TIME = 120, TOLL_ON = 2.0, TOLL_CYCLE = 4.4;
const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0), _dir = new THREE.Vector3();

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
function bellSound(game: Game, x: number, y: number, z: number, vol: number) {
  try { (game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: vol, position: _v.set(x, y, z) }); } catch { /* optional */ }
}

export class RustDocksAnchorDrop implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private disposed = false;
  private running = false;
  private left = 0;
  private drops = 0;
  private dropCd = 0;
  private dropAnim = -1;
  private bellAmp = 0;
  private bellSndT = 0;
  private tolling = false;
  private bellPivot!: THREE.Group;
  private hook!: THREE.Mesh;
  private chain!: THREE.Mesh;
  private lampMat!: THREE.MeshStandardMaterial;
  private rustMat = mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.8 });
  private mergedGeo: THREE.BufferGeometry | null = null;
  private bellGeo: THREE.BufferGeometry | null = null;
  private hookGeo: THREE.BufferGeometry | null = null;
  private ring!: InstHandle;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#2fd8c8', size: 9 };

  constructor(private game: Game) {
    (game as any).rustDocksAnchorDrop = this;
    this.group.name = 'rust-docks-anchor-drop';
    this.liveGroup.name = 'rust-docks-anchor-drop-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.6, color: 0x2fd8c8, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 4.7, z: CZ, rotY: -Math.PI / 2, text: 'ANCHOR', color: 0x2fd8c8 });
    props.add(this.liveGroup, 'lamp', { x: -631, z: 173.5 });
    props.add(this.liveGroup, 'floodlight', { x: -631, z: 186.5, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'cones', { x: -634, z: 173.8, rotY: Math.PI / 2, color: 0xd8622a });
    props.add(this.liveGroup, 'crates', { x: -628.5, z: 187.5, rotY: -0.4 });
    props.add(this.liveGroup, 'barrier', { x: -633, z: 187, rotY: Math.PI / 2, color: 0x2fd8c8 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.hook.position.set(HOOK_X, TOP_Y, CZ);
    this.chain.visible = false;
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, 0x5a4a38, new THREE.BoxGeometry(1.4, 0.4, 15), -635.5, 0.2, CZ);
    part(parts, 0x6e4a2a, new THREE.BoxGeometry(0.45, 5.2, 0.45), FRONT_X, 2.6, CZ - 5.5);
    part(parts, 0x6e4a2a, new THREE.BoxGeometry(0.45, 5.2, 0.45), FRONT_X, 2.6, CZ + 5.5);
    part(parts, 0x4a3a28, new THREE.BoxGeometry(0.5, 0.5, 11.6), FRONT_X, 5.2, CZ);
    part(parts, 0x8a9096, new THREE.CylinderGeometry(0.16, 0.16, 11.6, 8), FRONT_X, 4.75, CZ, Math.PI / 2, 0, 0);
    part(parts, 0x3a3d42, new THREE.BoxGeometry(0.7, 0.7, 11.6), FRONT_X, 4.35, CZ);
    part(parts, 0x7a4a2a, new THREE.BoxGeometry(0.35, 4.4, 0.35), -636.5, 2.2, CZ);
    part(parts, 0x7a4a2a, new THREE.BoxGeometry(0.3, 0.3, 3.6), -636.5, 4.3, CZ);
    part(parts, 0x8a5a30, new THREE.TorusGeometry(0.42, 0.12, 8, 16), -636.5, 4.6, CZ, 0, Math.PI / 2, 0);
    part(parts, 0x6e4a2a, new THREE.BoxGeometry(0.28, 1.5, 0.28), -636.5, 0.75, CZ - 1.4, 0, 0, 0.55);
    part(parts, 0x6e4a2a, new THREE.BoxGeometry(0.28, 1.5, 0.28), -636.5, 0.75, CZ + 1.4, 0, 0, -0.55);
    part(parts, 0x5a3a22, new THREE.BoxGeometry(0.22, 0.9, 0.22), -636.5, 0.45, CZ - 2.2, 0, 0, 1.1);
    part(parts, 0x5a3a22, new THREE.BoxGeometry(0.22, 0.9, 0.22), -636.5, 0.45, CZ + 2.2, 0, 0, -1.1);
    part(parts, 0x9aa0a6, new THREE.BoxGeometry(0.35, 0.35, 0.35), HOOK_X, TOP_Y + 0.35, CZ);
    part(parts, 0x8a9096, new THREE.BoxGeometry(0.18, 0.18, 12), HOOK_X, TOP_Y, CZ);
    for (let i = 0; i < 5; i++) part(parts, 0x555b61, new THREE.BoxGeometry(0.16, 0.5, 0.16), HOOK_X, TOP_Y - 0.25, CZ - 5 + i * 2.5);
    part(parts, 0x6e4a2a, new THREE.BoxGeometry(0.5, 1.2, 0.5), HOOK_X - 1.2, 0.6, CZ - 5.5);
    part(parts, 0x6e4a2a, new THREE.BoxGeometry(0.5, 1.2, 0.5), HOOK_X - 1.2, 0.6, CZ + 5.5);
    part(parts, 0x4a3a28, new THREE.BoxGeometry(0.4, 0.4, 12), HOOK_X - 1.2, 1.25, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.mergedGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    const bp: THREE.BufferGeometry[] = [];
    part(bp, 0x8a6a30, new THREE.CylinderGeometry(0.09, 0.09, 0.5, 8), 0, -0.25, 0);
    part(bp, 0x9a7a3a, new THREE.CylinderGeometry(0.28, 0.5, 0.75, 12), 0, -0.75, 0);
    part(bp, 0x6e5526, new THREE.TorusGeometry(0.5, 0.08, 8, 14), 0, -1.15, 0, Math.PI / 2, 0, 0);
    part(bp, 0xd8a03c, new THREE.SphereGeometry(0.14, 8, 6), 0, -1.2, 0);
    const bgeo = mergeGeometries(bp, false);
    bp.forEach((g) => g.dispose());
    if (bgeo) {
      this.bellGeo = bgeo;
      this.bellPivot = new THREE.Group();
      this.bellPivot.position.set(FRONT_X, 5.0, CZ);
      const bell = new THREE.Mesh(bgeo, this.rustMat);
      bell.castShadow = false;
      this.bellPivot.add(bell);
      this.liveGroup.add(this.bellPivot);
    }
    const hp: THREE.BufferGeometry[] = [];
    part(hp, 0x7a4a2a, new THREE.BoxGeometry(0.22, 1.0, 0.22), 0, -0.5, 0);
    part(hp, 0x8a9096, new THREE.TorusGeometry(0.28, 0.09, 8, 14), 0, 0.15, 0, 0, Math.PI / 2, 0);
    part(hp, 0x8a9096, new THREE.BoxGeometry(0.2, 0.7, 0.2), -0.3, -1.1, 0, 0, 0, 0.6);
    part(hp, 0x8a9096, new THREE.BoxGeometry(0.2, 0.7, 0.2), 0.3, -1.1, 0, 0, 0, -0.6);
    const hgeo = mergeGeometries(hp, false);
    hp.forEach((g) => g.dispose());
    if (hgeo) {
      this.hookGeo = hgeo;
      this.hook = new THREE.Mesh(hgeo, this.rustMat);
      this.hook.castShadow = false;
      this.liveGroup.add(this.hook);
    }
    this.chain = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 1, 6), mats.std({ color: 0x3a3e44, roughness: 0.45, metalness: 0.85 }));
    this.chain.castShadow = false; this.chain.visible = false;
    this.liveGroup.add(this.chain);
    this.lampMat = mats.unique({ color: 0x332211, emissive: 0xffb84d, emissiveIntensity: 0.4, roughness: 0.4, metalness: 0.3 });
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.35, 0.35), this.lampMat);
    lamp.position.set(-636.5, 3.4, CZ);
    lamp.castShadow = false;
    this.liveGroup.add(lamp);
  }

  start() { this.startRun(); }
  stop() { this.endRun(); }

  private ensureLiveCrew() {
    if (!this.car || this.car.destroyed) {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-649.5, 0.9, 188), Math.PI, 0x3a6a78);
      this.car.input.handbrake = true;
    }
    if (!this.ped) {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(-635.5, 0, 176.5);
      m.object.rotation.y = -Math.PI / 2 + 0.3;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.ped = m;
    }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private startRun() {
    if (this.disposed || this.running) return;
    this.liveGroup.visible = true;
    this.ensureLiveCrew();
    this.running = true; this.left = RUN_TIME; this.drops = 0; this.dropCd = 0; this.dropAnim = -1;
    this.game.hud.toast('TIDE BELL DROP', 'Drop the hook only while the bell tolls');
    bellSound(this.game, FRONT_X, 5, CZ, 0.5);
  }

  private endRun() {
    if (!this.running) return;
    this.running = false; this.dropAnim = -1;
    this.liveGroup.visible = false;
    this.removeCar();
    if (this.hook) this.hook.position.set(HOOK_X, TOP_Y, CZ);
    if (this.chain) this.chain.visible = false;
    this.setHud('');
  }

  private dropHook() {
    if (!this.running || this.dropCd > 0 || this.dropAnim >= 0) return;
    this.dropCd = 1.3; this.dropAnim = 0;
    if (this.tolling) {
      this.drops++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'tide bell drop on the toll' });
      this.game.hud.toast('BELL BITE', `+${PAY.petty} dollars - ${this.drops}/${NEED} drops`);
      bellSound(this.game, HOOK_X, 2, CZ, 0.6);
      if (this.drops >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six tide bell drops' });
        this.game.hud.toast('TIDE BELL BANKED', `+${PAY.job} dollars bonus`);
        this.endRun();
      }
    } else {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('SILENT DROP', 'The bell was silent - 10 seconds lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _v.set(HOOK_X, 2, CZ) }); } catch { /* optional */ }
    }
  }

  busy() { return this.running; }
  debug() { return { active: this.running, visible: this.group.visible, drops: this.drops, tolling: this.tolling, left: Math.ceil(this.left) }; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < 300 * 300;
    this.group.visible = near;
    if (!near) return;
    this.tolling = this.running && (this.game.time % TOLL_CYCLE) < TOLL_ON;
    if (this.running) {
      this.bellAmp += ((this.tolling ? 1 : 0) - this.bellAmp) * Math.min(1, d * 6);
      if (this.bellPivot) this.bellPivot.rotation.z = Math.sin(this.game.time * 9.5) * 0.32 * this.bellAmp;
      if (this.lampMat) this.lampMat.emissiveIntensity = this.tolling ? 2.4 + Math.sin(this.game.time * 9.5) * 0.8 : 0.3;
      if (this.tolling) {
        this.bellSndT -= d;
        if (this.bellSndT <= 0) { this.bellSndT = 0.55; bellSound(this.game, FRONT_X, 5, CZ, 0.28); }
      }
      this.ring.setColor(this.tolling ? 0xffd23f : 0x2fd8c8);
      this.ring.set(CX, 0.06, CZ, this.tolling ? 2.6 + Math.sin(this.game.time * 9.5) * 0.3 : 2.6);
    } else {
      this.bellAmp = 0;
      if (this.lampMat) this.lampMat.emissiveIntensity = 0.3;
    }
    const p = this.game.player.position;
    const nearFront = !this.game.player.vehicle && !this.game.dead && (p.x - FRONT_X) ** 2 + (p.z - CZ) ** 2 < 49;
    if (this.running) {
      this.left -= d; this.dropCd -= d;
      if (this.left <= 0) { this.game.hud.toast('TIME UP', 'The tide bell waits for another drop'); this.endRun(); }
      else {
        this.setHud(`TIDE BELL ${this.drops}/${NEED} drops - ${this.tolling ? 'TOLLING - DROP!' : 'silent - wait'} - ${Math.ceil(this.left)}s`);
        if (nearFront && this.dropCd <= 0 && this.dropAnim < 0) {
          (this.game as any).interact?.offer({
            id: 'rust-docks-anchor-drop', x: FRONT_X, y: 1, z: CZ, r: 7, priority: 6,
            label: this.tolling ? `Drop the hook on the toll - +${PAY.petty} dollars` : 'Bell silent - drop anyway and lose 10 s',
            act: () => this.dropHook(),
          });
        }
        this.game.frameBlips.push(this.blip);
      }
    } else {
      this.setHud('');
      if (nearFront) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-anchor-start', x: FRONT_X, y: 1, z: CZ, r: 7, priority: 4,
          label: `Start tide bell drop - 6 drops pay ${PAY.job} dollars`,
          act: () => this.startRun(),
        });
      }
    }
    if (this.dropAnim >= 0) {
      this.dropAnim += d / 1.1;
      const k = this.dropAnim >= 1 ? 1 : this.dropAnim;
      const y = TOP_Y - Math.sin(k * Math.PI) * 2.6;
      this.hook.position.set(HOOK_X, y, CZ);
      this.chain.visible = k < 1 && y < TOP_Y - 0.05;
      if (k >= 1) { this.dropAnim = -1; this.hook.position.set(HOOK_X, TOP_Y, CZ); this.chain.visible = false; }
      else {
        const len = TOP_Y - y;
        _dir.set(0, -1, 0);
        this.chain.position.set(HOOK_X, (TOP_Y + y) / 2, CZ);
        _q.setFromUnitVectors(_up, _dir);
        this.chain.quaternion.copy(_q);
        this.chain.scale.set(1, len, 1);
      }
    }
    if (this.running && this.ped && dx * dx + dz * dz < 120 * 120) {
      this.ped.object.rotation.y = -Math.PI / 2 + 0.3;
      try { this.ped.update(d); } catch { /* ped not ready */ }
    }
  }

  dispose() {
    this.disposed = true; this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.mergedGeo?.dispose(); this.bellGeo?.dispose(); this.hookGeo?.dispose();
    this.chain.geometry.dispose();
    this.lampMat?.dispose();
    this.removeCar();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).rustDocksAnchorDrop;
  }
}
