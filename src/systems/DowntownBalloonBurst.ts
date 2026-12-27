import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

// S3869 - Downtown balloon burst. The fun is: the gasp is the pop - a balloon only pops
// fast while the kerb crowd gasps, so you pop on the gasp, not on a needle.
// Shifted 12 m west (70 -> 58) from the brief: near.mjs flagged 70,-235 crowded
// (NeonSignTower 7 m away); 58,-235 is clear pavement north of street z = -246.
const CX = 58, CZ = -235;
const NEAR = 300;
const POPS_NEEDED = 6;
const DURATION = 120;
const CROWD_N = 8;
const GASP_PERIOD = 4, GASP_LEN = 1.6; // gasp window every 4 s, checked at 10 Hz
const COLOURS = [0xff3b5c, 0xffd23f, 0x35e0ff, 0x3cdc5a, 0xff8a2a, 0xb45cff];
const _c = new THREE.Color();
const _popPos = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class DowntownBalloonBurst implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private folk: Crowd;
  private lampMat = mats.unique({ color: 0x442200, emissive: 0xffaa22, emissiveIntensity: 0.4, roughness: 0.5 });
  private lampGeo = new THREE.SphereGeometry(0.2, 12, 8);
  private lampMesh: THREE.Mesh;
  private stringMesh: THREE.Mesh | null = null;
  private alive = new Array<boolean>(POPS_NEEDED).fill(false);
  private live = false;
  private elapsed = 0;
  private duration = DURATION;
  private pops = 0;
  private clean = 0;
  private car: Vehicle | null = null;
  private gasping = false;
  private lastGasp = false;
  private gaspAcc = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b5c', size: 8, job: true };

  constructor(private game: Game) {
    (game as any).downtownBalloonBurst = this;
    this.group.name = 'downtown-balloon-burst';
    this.liveGroup.name = 'downtown-balloon-burst-live';
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    // At rest: only the POP sign and one ring (<= 3 m).
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ - 4.2, text: 'POP', color: 0xff3b5c });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xff3b5c, owner: this.group });
    // Live-only dressing (6 PropKit props total), all on the pavement, lanes stay free.
    props.add(this.liveGroup, 'lamp', { x: CX - 4.5, z: CZ + 2.5 });
    props.add(this.liveGroup, 'floodlight', { x: CX + 5.2, z: CZ + 2.2, rotY: Math.PI });
    props.add(this.liveGroup, 'stall', { x: CX + 6.2, z: CZ + 4.4, rotY: Math.PI, text: 'BALLOONS', color: 0xff8a2a });
    props.add(this.liveGroup, 'sign', { x: CX - 5.8, z: CZ + 4.2, rotY: Math.PI, text: 'POP ON\nTHE GASP', color: 0xffaa22 });
    props.add(this.liveGroup, 'cones', { x: CX + 3.2, z: CZ + 3.2, rotY: Math.PI / 2 });
    this.lampMesh = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampMesh.position.set(CX, 3.1, CZ - 1.2);
    this.lampMesh.castShadow = false;
    this.liveGroup.add(this.lampMesh);
    this.folk = crowd('casual', CROWD_N, { owner: this.group });
    for (let i = 0; i < CROWD_N; i++) this.placeCrowd(i);
    this.liveGroup.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private placeCrowd(i: number) {
    const x = CX - 4.4 + i * 1.3, z = CZ + 3.6 + (i % 2) * 0.7;
    this.folk.setAt(i, x, 0, z, Math.atan2(CX - x, CZ - 2 - z));
    this.folk.setVisible(i, this.live);
  }

  /** One merged mesh: amber pop front, balloon string and pop rail. Popped balloons are gone. */
  private buildString() {
    if (this.stringMesh) { this.liveGroup.remove(this.stringMesh); this.stringMesh.geometry.dispose(); this.stringMesh = null; }
    const parts: THREE.BufferGeometry[] = [];
    // Pop front facing the street (z = -246): steel posts, amber top beam and back panel.
    for (const sx of [-3.4, 3.4]) {
      const post = new THREE.BoxGeometry(0.22, 3.2, 0.22).toNonIndexed();
      post.translate(CX + sx, 1.6, CZ - 3.8);
      parts.push(tint(post, 0x5a5f66));
      const foot = new THREE.BoxGeometry(0.7, 0.16, 0.7).toNonIndexed();
      foot.translate(CX + sx, 0.08, CZ - 3.8);
      parts.push(tint(foot, 0x33383f));
    }
    const beam = new THREE.BoxGeometry(7.4, 0.42, 0.3).toNonIndexed();
    beam.translate(CX, 3.05, CZ - 3.8);
    parts.push(tint(beam, 0xffaa22));
    const panel = new THREE.BoxGeometry(6.6, 1.15, 0.08).toNonIndexed();
    panel.translate(CX, 2.3, CZ - 3.85);
    parts.push(tint(panel, 0xff8a2a));
    // Pop rail: the bar the balloons hang from, with brackets back to the front.
    const rail = new THREE.CylinderGeometry(0.05, 0.05, 7.2, 8).toNonIndexed();
    rail.rotateZ(Math.PI / 2);
    rail.translate(CX, 1.05, CZ - 1.6);
    parts.push(tint(rail, 0xd8dde2));
    for (const sx of [-2.6, 0, 2.6]) {
      const strut = new THREE.CylinderGeometry(0.035, 0.035, 2.3, 6).toNonIndexed();
      strut.rotateX(Math.PI / 2);
      strut.translate(CX + sx, 1.5, CZ - 2.7);
      parts.push(tint(strut, 0x5a5f66));
    }
    let prev: { x: number; y: number; z: number } | null = null;
    for (let i = 0; i < POPS_NEEDED; i++) {
      const bx = CX - 2.5 + i, bz = CZ - 2.2 + Math.sin(i * 1.3) * 0.4, by = 2.0 + Math.sin(i * 1.1) * 0.18;
      if (prev) {
        const dx = bx - prev.x, dy = by - prev.y, dz = bz - prev.z;
        const len = Math.hypot(dx, dy, dz);
        const seg = new THREE.CylinderGeometry(0.012, 0.012, len, 5).toNonIndexed();
        seg.rotateY(Math.atan2(dx, dz));
        seg.rotateX(Math.atan2(dy, Math.hypot(dx, dz)));
        seg.translate((bx + prev.x) / 2, (by + prev.y) / 2, (bz + prev.z) / 2);
        parts.push(tint(seg, 0xeeeeee));
      }
      if (this.alive[i]) {
        const b = new THREE.SphereGeometry(0.34, 12, 9).toNonIndexed();
        b.scale(1, 1.25, 1);
        b.translate(bx, by, bz);
        parts.push(tint(b, COLOURS[i]));
      }
      prev = { x: bx, y: by, z: bz };
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.stringMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35 }));
    this.stringMesh.castShadow = false;
    this.liveGroup.add(this.stringMesh);
  }

  private tryStart() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'balloon burst entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the burst`);
      return;
    }
    this.start();
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.elapsed = 0;
    this.pops = 0;
    this.clean = 0;
    this.gasping = false;
    this.lastGasp = false;
    this.gaspAcc = 0;
    this.duration = DURATION;
    this.alive.fill(true);
    this.buildString();
    this.liveGroup.visible = true;
    for (let i = 0; i < CROWD_N; i++) { this.placeCrowd(i); this.folk.act(i, 'stand'); }
    // One real parked car at the kerb (z -240.5 is the parking bay, lanes stay free).
    if (!this.car) {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 6, 0.9, CZ - 4.5), Math.PI / 2, 0xff8a2a);
      this.car.input.handbrake = true;
    }
    this.game.hud.toast('BALLOON BURST', `120 seconds - pop 6 balloons while the crowd gasps`);
  }

  private dropCar() {
    if (!this.car) return;
    const c = this.car;
    this.car = null;
    if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
  }

  stop() {
    if (!this.live && !this.stringMesh && !this.car) return;
    this.live = false;
    this.gasping = false;
    this.liveGroup.visible = false;
    if (this.stringMesh) { this.liveGroup.remove(this.stringMesh); this.stringMesh.geometry.dispose(); this.stringMesh = null; }
    for (let i = 0; i < CROWD_N; i++) this.folk.setVisible(i, false);
    this.dropCar();
    this.lampMat.emissiveIntensity = 0.4;
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  private pop() {
    if (!this.live) return;
    const i = this.alive.indexOf(true);
    if (i < 0) return;
    this.alive[i] = false;
    this.pops++;
    if (this.gasping) this.clean++;
    this.buildString();
    this.lampMat.emissiveIntensity = 3.2;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: { x: CX, y: 2, z: CZ } });
    (this.game as any).pedestrians?.scare?.(_popPos.set(CX, 1, CZ - 2), 12);
    if (this.pops >= POPS_NEEDED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'balloon burst' });
      this.game.hud.toast('BALLOON BURST!', `+${PAY.job} dollars - ${this.clean}/${POPS_NEEDED} on the gasp`);
      this.stop();
    } else {
      this.game.hud.toast('POP!', `${this.pops}/${POPS_NEEDED} balloons popped`);
    }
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
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (pd2 < 400) this.game.frameBlips.push(this.blip);
    const near = !this.game.player.vehicle && !this.game.dead && pd2 < 36;
    if (!this.live) {
      if (near) {
        (this.game as any).interact?.offer({
          id: 'downtown-balloon-burst-start', x: CX, y: 1, z: CZ, r: 6, priority: 6,
          label: `Start the balloon burst - ${PAY.petty} dollars, 120 seconds`,
          act: () => this.tryStart(),
        });
        this.setHud('Start the burst: pop 6 balloons on the gasp');
      } else this.setHud('');
      return;
    }
    this.elapsed += dt;
    if (this.elapsed >= this.duration) {
      this.game.hud.toast('TIME UP', `${this.pops}/${POPS_NEEDED} balloons popped`);
      this.stop();
      return;
    }
    // Gasp check at 10 Hz only while live: the whole crowd gasps together and the front lamp pulses.
    this.gaspAcc += dt;
    if (this.gaspAcc >= 0.1) {
      this.gaspAcc = 0;
      this.gasping = (this.elapsed % GASP_PERIOD) < GASP_LEN;
      if (this.gasping !== this.lastGasp) {
        this.lastGasp = this.gasping;
        this.folk.act(-1, this.gasping ? 'cheer' : 'stand');
      }
    }
    this.lampMat.emissiveIntensity = this.gasping ? 2.4 + Math.sin(this.elapsed * 12) * 0.9 : 0.35;
    if (this.stringMesh) this.stringMesh.position.y = Math.sin(this.elapsed * 2) * 0.08;
    if (near) {
      (this.game as any).interact?.offer({
        id: 'downtown-balloon-burst-pop', x: CX, y: 1, z: CZ, r: 6, priority: 6,
        hold: this.gasping ? undefined : 10,
        label: this.gasping ? `POP NOW - crowd gasps! ${this.pops}/${POPS_NEEDED}` : `Wait for the gasp - hold 10s, ${this.pops}/${POPS_NEEDED}`,
        act: () => this.pop(),
      });
      this.setHud(this.gasping ? `POP! The crowd is gasping - ${this.pops}/${POPS_NEEDED}` : `Wait for the gasp - ${this.pops}/${POPS_NEEDED}, ${Math.ceil(this.duration - this.elapsed)}s left`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.live, visible: this.group.visible, pops: this.pops, clean: this.clean, gasping: this.gasping, left: this.live ? Math.max(0, Math.ceil(this.duration - this.elapsed)) : 0 };
  }

  dispose() {
    this.disposed = true;
    if (this.stringMesh) { this.liveGroup.remove(this.stringMesh); this.stringMesh.geometry.dispose(); this.stringMesh = null; }
    this.dropCar();
    this.folk.dispose();
    this.ring.remove();
    this.lampGeo.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).downtownBalloonBurst;
  }
}
