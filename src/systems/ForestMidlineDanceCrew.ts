// clearing: 50
/**
 * S4152 - Forest midline dance crew at x 100, z -1374 (ground y 44.6).
 * The Beat Chain: one dancer pulls every dancer tied to his beat. Paying
 * PAY.petty starts a 150 s set and the leader starts dancing; tap the next
 * dancer only while his neighbour is already moving, or the cold start
 * costs 10 s off the floor. Six linked dancers bank PAY.job, and a chain
 * of four pushes the crowd into the lane for heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 100, CZ = -1374, GY = 44.6;
const NEAR = 300;
const SET_S = 150;
const NEED = 6;
const GOLD = 0xffc53d;
const RUST = 0xb0512a;
const TIMBER = 0x7a5230;
const _v = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class ForestMidlineDanceCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private disc: InstHandle;
  private nextRing: InstHandle;
  private lampMat = mats.unique({ color: 0xffe9b0, emissive: GOLD, emissiveIntensity: 0.15 });
  private lampHead!: THREE.Mesh;
  private frontGeo: THREE.BufferGeometry | null = null;
  private folk: Crowd;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffc53d', size: 9 };
  private live = false;
  private setStart = 0;
  private moving = [false, false, false, false, false, false];
  private chain = 0;
  private coldUntil = 0;
  private crowdPushed = false;
  private shownNext = -1;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).forestMidlineDanceCrew = this;
    this.group.name = 'forest-midline-dance-crew';
    this.group.add(this.liveGroup);
    this.ring = inst.add('ring', { x: CX, y: GY + 0.05, z: CZ, scale: 3, color: 0x8a8fa0, owner: this.group });
    this.disc = inst.add('disc', { x: CX, y: GY + 0.06, z: CZ + 1.5, scale: 4.5, color: GOLD, owner: this.group });
    this.disc.setVisible(false);
    this.nextRing = inst.add('ringThin', { x: CX, y: GY + 0.08, z: CZ, scale: 1.4, color: GOLD, owner: this.group });
    this.nextRing.setVisible(false);
    props.add(this.group, 'sign', { x: CX, y: GY + 3.4, z: CZ - 8.2, text: 'DANCE', color: GOLD });
    this.buildFront();
    this.liveGroup.visible = false;
    props.add(this.liveGroup, 'stall', { x: CX + 7, y: GY, z: CZ + 4, rotY: -Math.PI / 2, text: 'BEATS', color: GOLD });
    props.add(this.liveGroup, 'desk', { x: CX - 8, y: GY, z: CZ + 5, rotY: 0.3, text: 'CHAINS', color: RUST });
    props.add(this.liveGroup, 'lamp', { x: CX - 6, y: GY, z: CZ - 3, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: CX - 6.5, y: GY, z: CZ + 4, rotY: Math.PI / 2, color: GOLD });
    props.add(this.liveGroup, 'cones', { x: CX + 9.5, y: GY, z: CZ + 6, rotY: 0.4, color: RUST });
    this.folk = crowd('casual', NEED, { owner: this.group, act: 'stand', women: 0.5 });
    for (let i = 0; i < NEED; i++) { this.place(i); this.folk.setVisible(i, false); }
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: the chain still dances */ }
  }

  private place(i: number) {
    this.folk.setAt(i, CX - 7.5 + i * 3, GY, CZ + 2 - Math.abs(i - 2.5) * 0.3, Math.PI);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0) => {
      const t = g.toNonIndexed();
      if (ry) t.rotateY(ry);
      t.translate(x, y, z);
      parts.push(tint(t, hex));
    };
    // Timber dance front: posts, planks, top beam and gold trim.
    add(new THREE.BoxGeometry(0.35, 2.6, 0.35), CX - 9, GY + 1.3, CZ - 5.5, TIMBER);
    add(new THREE.BoxGeometry(0.35, 2.6, 0.35), CX + 9, GY + 1.3, CZ - 5.5, TIMBER);
    add(new THREE.BoxGeometry(18.6, 0.35, 0.35), CX, GY + 2.55, CZ - 5.5, 0x8a5f38);
    add(new THREE.BoxGeometry(18.2, 0.28, 0.12), CX, GY + 1.9, CZ - 5.5, TIMBER);
    add(new THREE.BoxGeometry(18.2, 0.28, 0.12), CX, GY + 1.15, CZ - 5.5, TIMBER);
    add(new THREE.BoxGeometry(18.2, 0.28, 0.12), CX, GY + 0.4, CZ - 5.5, TIMBER);
    add(new THREE.BoxGeometry(18.6, 0.12, 0.4), CX, GY + 2.78, CZ - 5.5, GOLD);
    // Speaker stacks, one each side.
    for (const sx of [-5.2, 5.2]) {
      add(new THREE.BoxGeometry(1.6, 1.15, 0.9), CX + sx, GY + 0.58, CZ - 7, 0x23262e);
      add(new THREE.BoxGeometry(1.45, 1.15, 0.9), CX + sx, GY + 1.73, CZ - 7, 0x2c3038);
      add(new THREE.BoxGeometry(1.3, 0.9, 0.12), CX + sx, GY + 0.58, CZ - 6.5, 0x14161b);
      add(new THREE.BoxGeometry(1.15, 0.8, 0.12), CX + sx, GY + 1.73, CZ - 6.5, 0x14161b);
      add(new THREE.BoxGeometry(1.62, 0.1, 0.92), CX + sx, GY + 1.2, CZ - 7, RUST);
      add(new THREE.BoxGeometry(1.47, 0.08, 0.92), CX + sx, GY + 2.34, CZ - 7, GOLD);
    }
    // Drums between the stacks.
    add(new THREE.CylinderGeometry(0.85, 0.85, 0.55, 16), CX - 1.4, GY + 0.28, CZ - 6.4, RUST);
    add(new THREE.CylinderGeometry(0.9, 0.9, 0.08, 16), CX - 1.4, GY + 0.6, CZ - 6.4, GOLD);
    add(new THREE.CylinderGeometry(0.65, 0.65, 0.5, 16), CX + 1.4, GY + 0.25, CZ - 6.4, 0x8a4630);
    add(new THREE.CylinderGeometry(0.7, 0.7, 0.08, 16), CX + 1.4, GY + 0.53, CZ - 6.4, GOLD);
    add(new THREE.BoxGeometry(2.2, 0.5, 0.6), CX, GY + 0.25, CZ - 7.6, 0x3a3f4a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    this.lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.38, 0.6), this.lampMat);
    this.lampHead.position.set(CX, GY + 3.25, CZ - 5.5);
    this.lampHead.castShadow = false;
    this.group.add(this.lampHead);
  }

  start() { if (!this.live && !this.disposed) this.beginSet(); }
  stop() { if (this.live) this.endSet(false); }
  busy() { return this.live; }

  private beginSet() {
    if (!charge(this.game, PAY.petty, 'forest midline dance set')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start a set`);
      return;
    }
    this.live = true;
    this.setStart = this.game.time;
    this.coldUntil = 0;
    this.crowdPushed = false;
    this.shownNext = -1;
    this.moving.fill(false);
    this.moving[0] = true;
    this.chain = 1;
    this.liveGroup.visible = true;
    this.disc.setVisible(true);
    this.ring.setColor(GOLD);
    for (let i = 0; i < NEED; i++) { this.place(i); this.folk.setVisible(i, true); this.folk.act(i, i === 0 ? 'dance' : 'stand'); }
    this.spawnCar();
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    this.game.hud.toast('SET STARTED', `Leader is dancing - tap dancer 2, then 3, then 4 - ${SET_S} seconds`);
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 13, GY + 0.9, CZ + 9), -0.6, RUST);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private endSet(banked: boolean) {
    this.live = false;
    this.liveGroup.visible = false;
    this.disc.setVisible(false);
    this.nextRing.setVisible(false);
    this.shownNext = -1;
    for (let i = 0; i < NEED; i++) { this.folk.act(i, 'stand'); this.folk.setVisible(i, false); }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.ring.setColor(0x8a8fa0);
    this.lampMat.emissiveIntensity = 0.15;
    this.setHud('');
    if (!banked) this.game.hud.toast('SET OVER', `${this.chain}/${NEED} dancers in the chain`);
  }

  private startDancer(i: number) {
    if (!this.live || this.disposed || this.moving[i] || this.game.time < this.coldUntil) return;
    if (i > 0 && !this.moving[i - 1]) {
      this.coldUntil = this.game.time + 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('COLD START', 'His neighbour is not moving - 10 seconds off the floor');
      return;
    }
    this.moving[i] = true;
    this.chain++;
    this.folk.act(i, 'dance');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45 });
    if (this.chain >= 4 && !this.crowdPushed) {
      this.crowdPushed = true;
      try { (this.game as any).pedestrians?.scare?.(_v.set(CX, GY, CZ + 2), 22); } catch { /* crowd optional */ }
      try { this.game.wanted.addHeat(25); } catch { /* heat optional */ }
      this.game.hud.toast('CROWD SPILLS', 'The lane is dancing - heat is rising');
    }
    if (this.chain >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'forest midline beat chain' });
      this.game.hud.toast('CHAIN COMPLETE', `+${PAY.job} dollars - the whole floor follows`);
      this.endSet(true);
      return;
    }
    this.game.hud.toast(`CHAIN x${this.chain}`, `Dancer ${i + 1} follows - start dancer ${this.chain + 1}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.live && this.game.time - this.setStart >= SET_S) this.endSet(false);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      this.setHud('');
      if (near && onFoot) {
        (this.game as any).interact?.offer({
          id: 'forest-midline-set', x: CX, y: GY + 1, z: CZ, r: 6, priority: 4,
          label: `Start the beat chain - ${PAY.petty} dollars`,
          act: () => { if (!this.live && !this.disposed) this.beginSet(); },
        });
      }
      return;
    }
    this.game.frameBlips.push(this.blip);
    const left = Math.max(0, Math.ceil(SET_S - (this.game.time - this.setStart)));
    if (this.game.time < this.coldUntil) this.setHud(`COLD START - ${Math.ceil(this.coldUntil - this.game.time)}s off the floor - ${left}s left`);
    else this.setHud(`BEAT CHAIN ${this.chain}/${NEED} - next: dancer ${this.chain + 1} - ${left}s left`);
    for (let i = 0; i < NEED; i++) {
      this.place(i);
      if (this.moving[i]) this.folk.beat(i, this.game.time * 1.2 + i * 0.17);
    }
    const next = this.chain < NEED ? this.chain : -1;
    if (next !== this.shownNext) {
      this.shownNext = next;
      if (next >= 0) this.nextRing.set(CX - 7.5 + next * 3, GY + 0.08, CZ + 2 - Math.abs(next - 2.5) * 0.3, 1.4).setVisible(true);
      else this.nextRing.setVisible(false);
    }
    this.lampMat.emissiveIntensity = 0.6 + this.chain * 0.3 + Math.sin(this.game.time * 6) * 0.35;
    if (!near || !onFoot) return;
    for (let i = 1; i < NEED; i++) {
      if (this.moving[i]) continue;
      const dx = CX - 7.5 + i * 3, dz = CZ + 2 - Math.abs(i - 2.5) * 0.3;
      (this.game as any).interact?.offer({
        id: `forest-midline-dancer-${i}`, x: dx, y: GY + 1, z: dz, r: 3.2, priority: 5,
        label: this.moving[i - 1] ? `Start dancer ${i + 1} - neighbour moving` : `Start dancer ${i + 1} - cold start costs 10 s`,
        act: () => this.startDancer(i),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.live) this.endSet(false);
    this.folk.dispose();
    this.ring.remove();
    this.disc.remove();
    this.nextRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.frontGeo?.dispose();
    this.lampHead.geometry.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).forestMidlineDanceCrew;
  }
}
