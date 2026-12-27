import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 468, CZ = -112;          // mirrored case, on a park (roads at 410/492, -164/-82)
const NEAR = 300;
const OPEN_H = 18, CLOSE_H = 23;
const RUN_SECS = 240;
const VIEW = 10, HALF = 0.6;        // shopkeeper sight cone
const ITEMS = 4;
const NAMES = ['Gold watch', 'Silver chain', 'Ruby ring', 'Vintage camera'];
const ITEM_COLS = [0xffd23f, 0xd8dee6, 0xff3355, 0x35e0ff];
const _m = new THREE.Matrix4();
const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();
const _col = new THREE.Color();

function flatTint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  const c = new THREE.Color(hex);
  const a = new Float32Array(n.getAttribute('position').count * 3);
  for (let i = 0; i < a.length; i += 3) { a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  n.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n;
}

export class PawnMirrorHeist implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private swapped = 0;
  private runT = 0;
  private lockout = 0;              // seconds after a spotted / dropped swap
  private seen = false;
  private seeAcc = 0;
  private keeper!: CharacterModel;
  private yaw = Math.PI;           // starts watching the door
  private yawTarget = Math.PI;
  private dwell = 2.0;             // time left at current watch post
  private cone!: THREE.Mesh;
  private coneMat: THREE.MeshBasicMaterial;
  private glassMat: THREE.MeshBasicMaterial;
  private alarmMat: THREE.MeshStandardMaterial;
  private items!: InstBatch;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ - 3, color: '#ffcf3f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geos: THREE.BufferGeometry[] = [];
  private lastSwapped = -1;

  constructor(private game: Game) {
    (game as any).pawnMirrorHeist = this;
    this.group.name = 'pawn-mirror-heist';
    this.game.gfx.scene.add(this.group);
    this.coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
    this.glassMat = mats.uniqueBasic({ color: 0x9fd8ff, transparent: true, opacity: 0.28, depthWrite: false });
    this.alarmMat = mats.unique({ color: 0x550000, emissive: 0xff2211, emissiveIntensity: 0 });
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ - 3, scale: 3, color: 0xffcf3f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      flatTint(g, hex); g.translate(x, y, z); parts.push(g);
    };
    // one merged kit: shop back wall, counter, mirrored case frame, foot, trim
    add(new THREE.BoxGeometry(6, 3.4, 0.4), 0x3a3540, CX, 1.7, CZ - 4.6);
    add(new THREE.BoxGeometry(6.4, 0.25, 0.8), 0xffcf3f, CX, 3.5, CZ - 4.6);
    add(new THREE.BoxGeometry(4.6, 1.05, 1.3), 0x2a2e36, CX, 0.53, CZ);          // case base
    add(new THREE.BoxGeometry(4.6, 0.12, 1.3), 0xd8b23a, CX, 1.12, CZ);          // brass lip
    add(new THREE.BoxGeometry(4.6, 0.55, 0.12), 0x4a5560, CX, 1.42, CZ - 0.62);  // glass posts (back)
    add(new THREE.BoxGeometry(4.6, 0.55, 0.12), 0x4a5560, CX, 1.42, CZ + 0.62);  // glass posts (front)
    add(new THREE.BoxGeometry(0.12, 0.55, 1.3), 0x4a5560, CX - 2.24, 1.42, CZ);
    add(new THREE.BoxGeometry(0.12, 0.55, 1.3), 0x4a5560, CX + 2.24, 1.42, CZ);
    add(new THREE.BoxGeometry(4.7, 0.1, 1.4), 0x22262b, CX, 1.72, CZ);          // case lid
    add(new THREE.BoxGeometry(3.4, 0.9, 0.9), 0x5a4632, CX, 0.45, CZ + 2.4);     // counter stool block
    add(new THREE.BoxGeometry(0.5, 1.1, 0.5), 0x6b1f1f, CX - 2.6, 0.55, CZ - 1.4); // mirror stand
    add(new THREE.BoxGeometry(0.06, 1.0, 0.4), 0xcfe8ff, CX - 2.6, 1.35, CZ - 1.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
      kit.castShadow = false; kit.receiveShadow = true; kit.matrixAutoUpdate = false; kit.updateMatrix();
      kit.userData.noBatch = true; this.group.add(kit);
    }
    // mirrored glass: one mesh over the case
    const glassGeo = new THREE.BoxGeometry(4.44, 0.45, 1.14); this.geos.push(glassGeo);
    const glass = new THREE.Mesh(glassGeo, this.glassMat);
    glass.position.set(CX, 1.42, CZ); glass.castShadow = false; glass.userData.noBatch = true;
    this.group.add(glass);
    // alarm lamp above the case
    const lampGeo = new THREE.SphereGeometry(0.16, 8, 6); this.geos.push(lampGeo);
    const alarm = new THREE.Mesh(lampGeo, this.alarmMat);
    alarm.position.set(CX + 1.9, 2.6, CZ); alarm.castShadow = false; alarm.userData.noBatch = true;
    this.group.add(alarm);
    // dressing: stall + lamp + PAWN neon on the sidewalk side of the case
    props.add(this.group, 'stall', { x: CX - 4.2, z: CZ + 4.6, rotY: 0.15, text: 'PAWN\nEXCHANGE', color: 0xffcf3f });
    props.add(this.group, 'lamp', { x: CX + 4.4, z: CZ + 4.2 });
    props.add(this.group, 'neon', { x: CX, y: 4.3, z: CZ - 4.3, text: 'PAWN', color: 0xffcf3f });
    props.add(this.group, 'crates', { x: CX + 4.6, z: CZ - 3.6, rotY: -0.2, color: 0xd8b23a });
    props.add(this.group, 'bench', { x: CX - 4.6, z: CZ + 1.2, rotY: 0.1 });
    // sight cone (G4): keeper watches door (-z) or counter (+z)
    const coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    this.geos.push(coneGeo);
    this.cone = new THREE.Mesh(coneGeo, this.coneMat);
    this.cone.position.set(CX, 0.08, CZ - 2.5); this.cone.rotation.y = this.yaw;
    this.cone.renderOrder = 2; this.cone.castShadow = false; this.cone.userData.noBatch = true;
    this.group.add(this.cone);
    // shopkeeper: local ped (works even if game.pedestrians is absent)
    this.keeper = new CharacterModel(MODELS.man);
    this.keeper.applyLook(randomLook('worker', false, () => 0.31));
    this.keeper.object.position.set(CX, 0, CZ - 2.5);
    this.keeper.object.rotation.y = this.yaw;
    this.keeper.whenReady.then(() => this.keeper.play('idle', 0)).catch(() => {});
    this.group.add(this.keeper.object);
    // 4 pawned items in one batch on the case
    this.items = inst.batch('orb', ITEMS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.22, 0.22) });
    this.refreshItems();
  }

  private refreshItems() {
    if (!this.items) return;
    for (let i = 0; i < ITEMS; i++) {
      _m.makeTranslation(CX - 1.35 + i * 0.9, 1.32, CZ);
      this.items.setMatrixAt(i, _m);
      this.items.setColorAt(i, _col.setHex(i < this.swapped ? 0x333333 : ITEM_COLS[i]));
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start() {
    if (this.active) return;
    this.active = true; this.swapped = 0; this.runT = RUN_SECS; this.lockout = 0; this.seen = false;
    this.refreshItems();
    this.game.bus.emit('mission', { kind: 'start', id: 'pawn-mirror-heist', text: 'Swap 4 pawn items unseen, then bank' });
    this.game.hud.toast('MIRROR HEIST', 'Swap 4 items while he looks at the door');
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.lockout = 0;
    this.game.bus.emit('mission', { kind: 'fail', id: 'pawn-mirror-heist', text: 'Heist aborted' });
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private caught() {
    this.lockout = 10;
    this.game.wanted?.addHeat(20);
    this.alarmMat.emissiveIntensity = 2.2;
    this.game.hud.toast('SPOTTED!', 'Alarm tripped - +20 heat, 10 s freeze');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private dropped() {
    this.lockout = 10;
    this.game.hud.toast('ITEM DROPPED', 'Too rushed - the swap fell back. 10 s');
  }

  private trySwap() {
    if (!this.active || this.lockout > 0) return;
    if (this.game.player.vehicle || this.game.dead) return;
    if (this.seen) { this.caught(); return; }
    if (this.game.player.moveSpeed > 1.6) { this.dropped(); return; }
    const name = NAMES[this.swapped] ?? 'item';
    this.swapped++;
    this.refreshItems();
    this.game.hud.toast(`SWAPPED ${this.swapped}/4`, `${name} - unseen`);
    if (this.swapped >= ITEMS) {
      this.game.hud.toast('CASE CLEARED', 'Bank the heist at the case');
    }
  }

  private bank() {
    if (!this.active || this.swapped < ITEMS) return;
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'pawn mirror heist' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'pawn-mirror-heist', text: `Banked +${PAY.heist} dollars` });
    this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - 4 swaps unseen`);
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.alarmMat.emissiveIntensity = Math.max(0, this.alarmMat.emissiveIntensity - d * 2.2);
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    // keeper glances: counter (+z, yaw 0) <-> door (-z, yaw PI), hands-free turn
    this.dwell -= d;
    if (this.dwell <= 0) {
      this.yawTarget = this.yawTarget === 0 ? Math.PI : 0;
      this.dwell = this.yawTarget === 0 ? 2.4 : 1.7;
    }
    let off = this.yawTarget - this.yaw;
    off = Math.atan2(Math.sin(off), Math.cos(off));
    this.yaw += off * Math.min(1, d * 3.2);
    this.keeper.object.rotation.y = this.yaw;
    if (pd2 < 120 * 120) this.keeper.update(d);
    this.cone.position.set(CX, 0.08, CZ - 2.5);
    this.cone.rotation.y = this.yaw;
    // sight check 10 Hz, only near the case
    this.seeAcc -= d;
    if (this.seeAcc <= 0 && pd2 < 22 * 22) {
      this.seeAcc = 0.1;
      const ddx = p.x - CX, ddz = p.z - (CZ - 2.5);
      const dist = Math.hypot(ddx, ddz);
      const ang = Math.atan2(Math.sin(Math.atan2(ddx, ddz) - this.yaw), Math.cos(Math.atan2(ddx, ddz) - this.yaw));
      this.seen = dist < VIEW && Math.abs(ang) < HALF &&
        los(this.game, _eye.set(CX, 1.6, CZ - 2.5), _you.set(p.x, p.y + 0.6, p.z));
    } else if (pd2 >= 22 * 22) {
      this.seen = false;
    }
    this.coneMat.color.setHex(this.seen ? 0xff4433 : 0x66ff99);
    if (this.active) this.frameBlipsSafe();
    else this.game.frameBlips.push(this.blip);
    if (this.active) {
      this.runT -= d;
      if (this.lockout > 0) this.lockout -= d;
      if (this.runT <= 0) { this.stop(); return; }
      const left = Math.ceil(this.runT);
      this.setHud(this.lockout > 0 ? `SWAP ${this.swapped}/4 - frozen ${Math.ceil(this.lockout)}s - ${left}s left`
        : this.seen ? `SWAP ${this.swapped}/4 - HE SEES YOU - ${left}s left`
        : `SWAP ${this.swapped}/4 - ${this.swapped >= ITEMS ? 'BANK IT' : 'he is looking away...'} - ${left}s left`);
      if (this.lockout <= 0 && !this.game.player.vehicle && !this.game.dead && pd2 < 20) {
        const interact = (this.game as any).interact;
        if (this.swapped >= ITEMS) {
          interact?.offer({ id: 'pawn-mirror-bank', x: CX, y: 1, z: CZ - 3, r: 4, priority: 5,
            label: `Bank the heist - ${PAY.heist} dollars`, act: () => this.bank() });
        } else {
          interact?.offer({ id: 'pawn-mirror-swap', x: CX, y: 1, z: CZ - 3, r: 4, priority: 5, hold: 1.2,
            label: `Swap ${NAMES[this.swapped]} ${this.swapped + 1}/4 - hold, unseen`, act: () => this.trySwap() });
        }
      }
    } else {
      this.setHud('');
      if (this.open() && !this.game.player.vehicle && !this.game.dead && pd2 < 20) {
        (this.game as any).interact?.offer({ id: 'pawn-mirror-start', x: CX, y: 1, z: CZ - 3, r: 4, priority: 4,
          label: `Start mirror heist - swap 4, bank ${PAY.heist} dollars`, act: () => this.start() });
      }
    }
  }

  private frameBlipsSafe() { this.game.frameBlips.push(this.blip); }

  debug() {
    return { active: this.active, visible: this.group.visible, swapped: this.swapped, open: this.open(), seen: this.seen, lockout: Math.ceil(Math.max(0, this.lockout)) };
  }

  dispose() {
    this.disposed = true;
    this.hud?.remove();
    this.ring?.remove();
    this.items?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.coneMat.dispose(); this.glassMat.dispose(); this.alarmMat.dispose();
    delete (this.game as any).pawnMirrorHeist;
  }
}
