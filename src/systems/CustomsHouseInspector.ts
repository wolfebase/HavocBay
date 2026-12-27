import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -480, CZ = -20; // front on the pavement east of street x = -492, ground y 0
const NEAR = 300;
const DURATION = 120;
const GOAL = 6;
const VIEW = 13, HALF = 0.55;
const TORCH = { x: -478, z: -20 };
const DESK = { x: -479.5, z: -20 };
const CRATE_Z = [-26, -22.5, -19, -15.5];
const STAGE_X = [-479.5, -477.5, -475.5];

export class CustomsHouseInspector implements System {
  static anchor = { x: CX, z: CZ, r: 35 };
  private group = new THREE.Group();
  private cratesBatch!: ReturnType<typeof inst.batch>;
  private ring: ReturnType<typeof inst.add>;
  private lampOrb: ReturnType<typeof inst.add>;
  private coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.25, depthWrite: false });
  private cone: THREE.Mesh;
  private torchHead!: THREE.Mesh;
  private headMat = mats.unique({ color: 0x222222, emissive: 0xffd27a, emissiveIntensity: 1.2, roughness: 0.4 });
  private ped: CharacterModel;
  private van: ReturnType<Game['spawnVehicle']> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 10 };
  private active = false;
  private disposed = false;
  private endsAt = 0;
  private moves = 0;
  private activeIdx = 0;
  private stage: number[] = [0, 0, 0, 0];
  private torchYaw = -Math.PI / 2;
  private lastConeCol = -1;
  private dummy = new THREE.Matrix4();
  private col = new THREE.Color();
  private cols: RAPIER.Collider[] = [];

  constructor(private game: Game) {
    (game as any).customsInspector = this;
    this.group.name = 'customs-house-inspector';
    game.gfx.scene.add(this.group);
    this.build();
    this.cratesBatch = inst.batch(prop('crateUnit'), CRATE_Z.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 1.0, 1.3) });
    this.placeCrates();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x2fd8ff, owner: this.group });
    this.lampOrb = inst.add('orb', { x: CRATE_Z[0], y: 2.2, z: CRATE_Z[0], scale: 0.4, color: 0x66ff99, owner: this.group });
    this.lampOrb.setVisible(false);
    this.cone = new THREE.Mesh(new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), this.coneMat);
    this.cone.position.set(TORCH.x, 0.08, TORCH.z);
    this.cone.visible = false;
    this.cone.castShadow = false;
    this.group.add(this.cone);
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.31));
    this.ped.object.position.set(DESK.x, 0, DESK.z + 1.8);
    this.ped.object.rotation.y = Math.PI / 2;
    this.ped.object.visible = false;
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.van = game.spawnVehicle('van', new THREE.Vector3(-487.5, 0.9, CZ), Math.PI / 2, 0x2f8f7a);
    this.van.input.handbrake = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c8ffe0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'customsinspector', name: 'CUSTOMS', glyph: 'C', bg: '#1a4a5a',
        rows: () => [
          { t: 'Rust Docks Customs', s: this.active ? `${this.moves} of ${GOAL} moves - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : `Front at -480, -20 - ${PAY.petty} dollars to inspect`, c: '#2fd8ff' },
          { t: this.active ? 'Inspection running' : 'Start inspection', s: this.active ? 'Move crates in the torch blind side' : `120 seconds, ${GOAL} moves pay ${PAY.heist} dollars`, act: () => this.start() },
        ],
      });
    }
  }

  busy() { return this.active; }

  private placeCrates() {
    for (let i = 0; i < CRATE_Z.length; i++) {
      this.dummy.makeRotationY((i % 3 - 1) * 0.08);
      this.dummy.setPosition(STAGE_X[this.stage[i]], 0.55, CRATE_Z[i]);
      this.cratesBatch.setMatrixAt(i, this.dummy);
      this.cratesBatch.setColorAt(i, this.col.setHex(0x9a6a3e));
    }
    this.cratesBatch.instanceMatrix.needsUpdate = true;
    this.cratesBatch.instanceColor!.needsUpdate = true;
  }

  private build() {
    const rust: THREE.BufferGeometry[] = [];
    const steel: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z);
      list.push(g);
    };
    // customs house front: wall facing west (-x), on the pavement east of x = -492
    add(rust, -480.5, 2.5, CZ, 4, 5, 14);
    add(rust, -481.2, 0.35, CZ, 5.2, 0.7, 15.4);
    add(rust, -481, 5.1, CZ, 4.6, 0.2, 14.6);
    add(steel, -482.3, 2.1, CZ, 0.2, 4.2, 0.3);
    add(steel, -482.3, 4.6, CZ, 0.2, 0.3, 14);
    add(steel, -482.4, 1.1, CZ - 3.2, 0.3, 2.2, 1.4); // door, facing the street
    add(steel, -482.4, 3.9, CZ - 6, 0.25, 1.1, 2.2); // windows
    add(steel, -482.4, 3.9, CZ + 6, 0.25, 1.1, 2.2);
    add(steel, -482.4, 4.5, CZ - 6, 0.3, 0.12, 2.6);
    add(steel, -482.4, 4.5, CZ + 6, 0.3, 0.12, 2.6);
    add(steel, TORCH.x, 2.1, TORCH.z, 0.22, 4.2, 0.22); // torch post
    add(steel, TORCH.x, 4.35, TORCH.z, 0.5, 0.35, 0.5);
    for (const [list, mat] of [[rust, mats.std({ color: 0x7a4632, roughness: 0.85 })], [steel, mats.std({ color: 0x2f6f6a, roughness: 0.45, metalness: 0.6 })]] as const) {
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.torchHead = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.22, 0.34), this.headMat);
    this.torchHead.position.set(TORCH.x, 4.6, TORCH.z);
    this.torchHead.castShadow = false;
    this.group.add(this.torchHead);
    // at most 6 PropKit props: neon, floodlight, lamp, desk, crates, sign
    props.add(this.group, 'neon', { x: -482.6, y: 4.6, z: CZ, rotY: -Math.PI / 2, text: 'CUSTOMS', color: 0x2fd8ff });
    props.add(this.group, 'sign', { x: -481, y: 0, z: CZ + 8.2, rotY: -Math.PI / 2, text: 'CUSTOMS\nHOUSE', color: 0x2f8f7a });
    props.add(this.group, 'desk', { x: DESK.x, z: DESK.z, rotY: -Math.PI / 2, text: 'CUSTOMS' });
    props.add(this.group, 'crates', { x: -481.5, z: CZ - 8.8, rotY: -Math.PI / 2, color: 0x9a6a3e });
    props.add(this.group, 'lamp', { x: -481.5, z: CZ + 7.4 });
    props.add(this.group, 'floodlight', { x: -481.5, z: CZ - 7.4, rotY: Math.PI / 2, color: 0xffc94d });
    try {
      this.cols.push(this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(2, 2.5, 7).setTranslation(-480.5, 2.5, CZ)));
    } catch { /* collider optional */ }
  }

  private playerBlind(): boolean {
    const p = this.game.player.position;
    const dx = p.x - TORCH.x, dz = p.z - TORCH.z;
    if (dx * dx + dz * dz > VIEW * VIEW) return true;
    const off = Math.atan2(dx, dz) - this.torchYaw;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) > HALF;
  }

  private nextActive(): number {
    for (let i = 0; i < CRATE_Z.length; i++) if (this.stage[i] < STAGE_X.length - 1) return i;
    return -1;
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!charge(this.game, PAY.petty, 'customs inspection')) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${PAY.petty} dollars to start the inspection` });
      return;
    }
    this.active = true;
    this.moves = 0;
    this.stage = [0, 0, 0, 0];
    this.placeCrates();
    this.activeIdx = this.nextActive();
    this.endsAt = this.game.time + DURATION;
    this.ped.object.visible = true;
    this.cone.visible = true;
    this.lampOrb.setVisible(true);
    this.blip.x = CX; this.blip.z = CZ;
    this.game.bus.emit('mission', { kind: 'start', id: 'customs-house-inspector', text: `Move ${GOAL} crates in the torch blind side` });
    this.game.bus.emit('toast', { big: 'INSPECTION LIVE', small: `120 seconds - ${GOAL} blind-side moves pay ${PAY.heist} dollars` });
    this.playSound();
  }

  private moveCrate() {
    if (!this.active || this.activeIdx < 0) return;
    const i = this.activeIdx;
    this.stage[i] = Math.min(STAGE_X.length - 1, this.stage[i] + 1);
    this.placeCrates();
    const blind = this.playerBlind();
    this.moves++;
    if (blind) {
      this.game.bus.emit('toast', { big: 'BLIND-SIDE MOVE', small: `Crate ${i + 1} shifted unseen - ${this.moves} of ${GOAL}` });
      this.playSound();
    } else {
      this.endsAt -= 10;
      this.game.wanted?.addHeat(60);
      this.game.bus.emit('toast', { big: 'SPOTTED IN THE LIGHT', small: 'Lit move: -10 seconds and heat rises' });
    }
    if (this.moves >= GOAL) this.finish(true);
    else {
      this.activeIdx = this.nextActive();
      if (this.activeIdx < 0) this.finish(false);
    }
  }

  private finish(won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.cone.visible = false;
    this.lampOrb.setVisible(false);
    this.ped.object.visible = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'customs blind-side inspection' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'customs-house-inspector' });
      this.game.bus.emit('toast', { big: 'INSPECTION BANKED', small: `${GOAL} moves unseen - +${PAY.heist} dollars` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'customs-house-inspector' });
      this.game.bus.emit('toast', { big: 'INSPECTION OVER', small: `${this.moves} of ${GOAL} moves - no payout` });
    }
    this.playSound();
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const t = this.game.time;
    if (this.active) {
      this.torchYaw = -Math.PI / 2 + Math.sin(t * 0.55) * 1.05;
      this.cone.rotation.y = this.torchYaw;
      this.torchHead.rotation.y = this.torchYaw;
      const blind = this.playerBlind();
      const col = blind ? 0x66ff99 : 0xff4433;
      if (col !== this.lastConeCol) {
        this.lastConeCol = col;
        this.coneMat.color.setHex(col);
        this.coneMat.opacity = blind ? 0.22 : 0.35;
      }
      if (this.activeIdx >= 0) {
        this.lampOrb.set(STAGE_X[this.stage[this.activeIdx]], 2.2 + Math.sin(t * 3) * 0.15, CRATE_Z[this.activeIdx], 0.4);
        this.lampOrb.setColor(col);
        this.ring.set(STAGE_X[this.stage[this.activeIdx]], 0.06, CRATE_Z[this.activeIdx], 3);
        this.ring.setColor(col);
        this.blip.x = STAGE_X[this.stage[this.activeIdx]]; this.blip.z = CRATE_Z[this.activeIdx];
        this.game.frameBlips.push(this.blip);
      }
      const left = Math.max(0, Math.ceil(this.endsAt - t));
      this.setHud(`CUSTOMS ${this.moves}/${GOAL} moves - ${blind ? 'BLIND SIDE - hold to move' : 'IN THE LIGHT - move away'} - ${left}s`);
      if (t >= this.endsAt) { this.finish(false); return; }
      const p = this.game.player.position;
      if (this.activeIdx >= 0 && !this.game.player.vehicle && !this.game.dead
        && (p.x - STAGE_X[this.stage[this.activeIdx]]) ** 2 + (p.z - CRATE_Z[this.activeIdx]) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'customs-blind-move', x: STAGE_X[this.stage[this.activeIdx]], y: 1, z: CRATE_Z[this.activeIdx], r: 4, priority: 5, hold: 1,
          label: blind ? `Move crate in the blind side - hold - ${this.moves + 1} of ${GOAL}` : `Move crate IN THE LIGHT - hold - -10s, heat`,
          act: () => this.moveCrate(),
        });
      }
      if (Math.abs(dx) < 130 && Math.abs(dz) < 130) {
        this.ped.object.rotation.y = this.torchYaw + Math.PI / 2;
        this.ped.update(dt);
      }
      return;
    }
    this.torchYaw = -Math.PI / 2;
    this.setHud('');
    this.ring.set(CX, 0.06, CZ, 3);
    this.ring.setColor(0x2fd8ff);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - DESK.x) ** 2 + (p.z - DESK.z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'customs-start', x: DESK.x, y: 1, z: DESK.z, r: 6, priority: 3,
        label: `Start customs inspection - ${PAY.petty} dollars, 120s, ${GOAL} moves pay ${PAY.heist} dollars`,
        act: () => this.start(),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, moves: this.moves, blind: this.active ? this.playerBlind() : false, torchYaw: this.torchYaw, left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    this.cratesBatch.dispose();
    this.ring.remove();
    this.lampOrb.remove();
    this.cone.geometry.dispose();
    this.coneMat.dispose();
    this.headMat.dispose();
    if (this.van && !this.van.destroyed && this.game.player?.vehicle !== this.van) { try { this.game.removeVehicle(this.van); } catch { /* already gone */ } }
    this.van = null;
    if (this.ped.object.parent) this.ped.object.parent.remove(this.ped.object);
    this.ped.object.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry?.dispose(); });
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !('isInstancedMesh' in m && (m as THREE.InstancedMesh).isInstancedMesh)) m.geometry?.dispose(); });
    delete (this.game as any).customsInspector;
  }
}
