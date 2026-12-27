/**
 * S4084 Crown Heights Lantern Parade - a lantern only joins while the gold
 * glow sweeps the kerb. Pavement east of street x = -164 at -152, 30 (y 0,
 * flat). The glow is the parade: a lantern only joins cleanly while the
 * parade lamp's gold sweep passes its kerb mark, so you join on the sweep,
 * not on a lantern list. A dark join costs 10 s. 6 clean joins pay PAY.job
 * and a clean parade clears 25 heat. Auto-starts every 6 real minutes at
 * 16:00-22:00, lasts 60-90 s. At rest only one LANTERN sign and one ring;
 * lantern line, lamp, stall and car are live-only (this.live) and hidden on finish.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = -152, CZ = 30;
const NEAR = 300, PED_NEAR = 120;
const N = 8, PENALTY_S = 10, SWEEP_SPEED = 6, GLOW_HALF = 2.2, AUTO_EVERY = 360;
const GOLD = 0xffd24a;
const COLS = [0xffd24a, 0xffb02e, 0xffe89a, 0xffc23a, 0xffd24a, 0xffb02e, 0xffe89a, 0xffc23a];
const _c = new THREE.Color();
const _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _m = new THREE.Matrix4();

function tinted(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(color);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class CrownLanternParade implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private live = new THREE.Group();
  private ring!: InstHandle;
  private sweepBeam!: InstHandle;
  private orbs!: InstBatch;
  private orbCols: THREE.Color[] = [];
  private joined: boolean[] = [];
  private lanternMesh: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x222222, emissive: GOLD, emissiveIntensity: 0.7 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd24a', size: 9 };
  private marshal: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private active = false;
  private timeLeft = 0;
  private cleanJoins = 0;
  private joinedCount = 0;
  private dirty = false;
  private sweepZ = CZ - 16;
  private sweepDir = 1;
  private sweepT = 0;
  private tickAcc = 0;
  private lastAuto = -AUTO_EVERY;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).crownLanternParade = this;
    this.group.name = 'crown-lantern-parade';
    this.live.name = 'crown-lantern-parade-live';
    this.live.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.live);
    this.buildLanterns();
    this.buildLamp();
    this.buildOrbs();
    // At rest only this front: one LANTERN sign 9 m along the pavement from one 2.5 m ring.
    props.add(this.group, 'neon', { x: CX - 1, y: 4.2, z: CZ + 9, rotY: -Math.PI / 2, text: 'LANTERN', color: GOLD });
    props.add(this.live, 'lamp', { x: CX - 2, z: CZ + 6 });
    props.add(this.live, 'floodlight', { x: CX - 2, z: CZ + 10, rotY: Math.PI / 2 });
    props.add(this.live, 'stall', { x: CX - 3, z: CZ + 14, rotY: Math.PI / 2, text: 'LANTERNS', color: GOLD });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: GOLD, owner: this.group });
    this.sweepBeam = inst.add('beam', { x: CX, y: 1.7, z: CZ, sx: 1.4, sy: 3.4, sz: 1.4, color: GOLD, visible: false, owner: this.live });
    this.buildPed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private lanternZ(i: number) { return CZ + (i - (N - 1) / 2) * 4.4; }

  private buildLanterns() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < N; i++) {
      const z = this.lanternZ(i);
      const pole = new THREE.CylinderGeometry(0.08, 0.11, 3.6, 8); pole.translate(CX - 1.2, 1.8, z);
      parts.push(tinted(pole, 0x3a3f47));
      const arm = new THREE.BoxGeometry(1.3, 0.07, 0.07); arm.translate(CX - 0.6, 3.55, z);
      parts.push(tinted(arm, 0x2a2e35));
      const stringG = new THREE.CylinderGeometry(0.015, 0.015, 0.55, 5); stringG.translate(CX, 3.28, z);
      parts.push(tinted(stringG, 0x111111));
      const body = new THREE.SphereGeometry(0.42, 12, 9); body.scale(1, 0.85, 1); body.translate(CX, 2.72, z);
      parts.push(tinted(body, 0x3a3040));
      const cap = new THREE.CylinderGeometry(0.16, 0.2, 0.12, 8); cap.translate(CX, 3.12, z);
      parts.push(tinted(cap, 0x22242a));
      const foot = new THREE.BoxGeometry(0.6, 0.12, 0.6); foot.translate(CX - 1.2, 0.06, z);
      parts.push(tinted(foot, 0x2a2e35));
      this.joined.push(false);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.lanternMesh = mesh;
    this.live.add(mesh);
  }

  private buildLamp() {
    const parts: THREE.BufferGeometry[] = [];
    const pole = new THREE.CylinderGeometry(0.07, 0.1, 3.8, 8); pole.translate(CX - 2.5, 1.9, CZ + 2);
    parts.push(pole);
    const arm = new THREE.BoxGeometry(1.1, 0.09, 0.09); arm.translate(CX - 2, 3.75, CZ + 2);
    parts.push(arm);
    const geo = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2e333c, roughness: 0.6, metalness: 0.4 }));
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.live.add(mesh);
    }
    const headGeo = new THREE.BoxGeometry(0.7, 0.22, 0.35);
    this.myGeos.push(headGeo);
    const head = new THREE.Mesh(headGeo, this.lampMat);
    head.position.set(CX - 1.5, 3.7, CZ + 2);
    head.matrixAutoUpdate = false; head.updateMatrix();
    this.live.add(head);
  }

  private buildOrbs() {
    this.orbs = inst.batch('orb', N, { owner: this.live });
    for (let i = 0; i < N; i++) {
      _p.set(CX, 2.72, this.lanternZ(i)); _q.identity(); _s.set(0.85, 0.85, 0.85);
      _m.compose(_p, _q, _s);
      this.orbs.setMatrixAt(i, _m);
      this.orbCols.push(new THREE.Color(0x1a1620));
      this.orbs.setColorAt(i, this.orbCols[i]);
    }
  }

  private buildPed() {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('worker', true, () => 0.41));
    m.object.position.set(CX - 1, 0, CZ);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.live.add(m.object);
    this.marshal = m;
  }

  private buildCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 6.5, 0.9, CZ + 6), 0, GOLD);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = 60 + Math.random() * 30;
    this.cleanJoins = 0; this.joinedCount = 0; this.dirty = false;
    this.sweepZ = CZ - 16; this.sweepDir = 1; this.sweepT = 0; this.tickAcc = 0;
    this.lastAuto = this.game.time;
    for (let i = 0; i < N; i++) {
      this.joined[i] = false;
      this.orbCols[i].setHex(0x1a1620);
      this.orbs.setColorAt(i, this.orbCols[i]);
    }
    this.live.visible = true;
    this.buildCar();
    this.ring.set(CX, 0.06, this.sweepZ, 2.4); this.ring.setColor(GOLD);
    this.sweepBeam.setVisible(true);
    this.game.hud.toast('LANTERN PARADE', 'Join a lantern only while the gold glow sweeps its kerb');
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-lantern-parade', text: 'Join lanterns on the gold glow sweep' });
  }

  private inGlow(i: number) { return Math.abs(this.sweepZ - this.lanternZ(i)) < GLOW_HALF; }

  private joinLantern(i: number) {
    if (!this.active || this.joined[i]) return;
    const clean = this.inGlow(i);
    this.joined[i] = true;
    this.joinedCount++;
    this.orbCols[i].setHex(COLS[i]);
    this.orbs.setColorAt(i, this.orbCols[i]);
    if (clean) {
      this.cleanJoins++;
      this.game.hud.toast('LANTERN JOINED', `${this.cleanJoins}/6 clean joins - keep riding the sweep`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2.7, this.lanternZ(i)) });
    } else {
      this.dirty = true;
      this.timeLeft -= PENALTY_S;
      this.game.hud.toast('DARK JOIN', `The gold glow had passed - ${PENALTY_S} seconds lost`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    }
    if (this.cleanJoins >= 6) this.finish(true);
    else if (this.joinedCount >= N) this.finish(false);
    else if (this.timeLeft <= 0) this.finish(false);
  }

  private finish(won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.live.visible = false;
    this.sweepBeam.setVisible(false);
    this.removeCar();
    this.ring.set(CX, 0.06, CZ, 2.5);
    this.lampMat.emissiveIntensity = 0.7;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'crown lantern parade' });
      if (!this.dirty) {
        try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ }
        this.game.hud.toast('CLEAN PARADE', `${PAY.job} dollars and 25 heat cleared`);
      } else {
        this.game.hud.toast('PARADE DONE', `${PAY.job} dollars - a clean run clears 25 heat`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'crown-lantern-parade' });
    } else {
      this.game.hud.toast('PARADE FADED', `${this.cleanJoins}/6 clean joins - ride the gold glow next time`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'crown-lantern-parade' });
    }
    this.setHud('');
  }

  stop() { if (this.active) this.finish(false); }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (this.marshal && this.active && dx * dx + dz * dz < PED_NEAR * PED_NEAR) this.marshal.update(dt);
    if (!this.active) {
      this.lampMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 2) * 0.15;
      const p = this.game.player.position;
      const h = this.game.gfx.timeOfDay;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        this.setHud(h >= 16 && h < 22 ? 'LANTERN PARADE - the gold sweep comes every 6 minutes' : 'LANTERN PARADE - evenings only, 16:00 to 22:00');
      } else this.setHud('');
      if (h >= 16 && h < 22 && this.game.time - this.lastAuto >= AUTO_EVERY) this.start();
      return;
    }
    this.game.frameBlips.push(this.blip);
    // 10 Hz sweep logic only while live
    this.tickAcc += dt;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.timeLeft -= 0.1;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      this.sweepT += 0.1;
      if (this.sweepT >= 1) { // pause at each end of the kerb
        this.sweepDir *= -1; this.sweepT = 0;
      } else {
        this.sweepZ += this.sweepDir * SWEEP_SPEED * 0.1;
        if (this.sweepZ > CZ + 16) { this.sweepZ = CZ + 16; this.sweepDir = -1; this.sweepT = 0; }
        if (this.sweepZ < CZ - 16) { this.sweepZ = CZ - 16; this.sweepDir = 1; this.sweepT = 0; }
      }
      this.sweepBeam.set(CX, 1.7, this.sweepZ, 1.4);
      this.sweepBeam.setColor(GOLD);
      this.ring.set(CX, 0.06, this.sweepZ, 2.4);
      this.lampMat.emissiveIntensity = this.sweepT < 1 ? 1.8 : 0.6;
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
      const secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`PARADE ${this.cleanJoins}/6 clean - ${mins}:${String(secs).padStart(2, '0')} left - join on the gold glow`);
    }
    // One offer: the nearest unjoined lantern the player stands by.
    if (!this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      let best = -1, bestD = 16;
      for (let i = 0; i < N; i++) {
        if (this.joined[i]) continue;
        const d = (p.x - CX) ** 2 + (p.z - this.lanternZ(i)) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      }
      if (best >= 0) {
        const glow = this.inGlow(best);
        (this.game as any).interact?.offer({
          id: `crown-lantern-${best}`, x: CX, y: 2.7, z: this.lanternZ(best), r: 4,
          priority: glow ? 5 : 2,
          label: glow ? `Join lantern ${best + 1} - the gold glow is here` : `Join lantern ${best + 1}`,
          act: () => this.joinLantern(best),
        });
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, cleanJoins: this.cleanJoins, joined: this.joinedCount, sweepZ: Math.round(this.sweepZ), timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.orbs.dispose();
    this.ring.remove();
    this.sweepBeam.remove();
    this.hud?.remove();
    delete (this.game as any).crownLanternParade;
  }
}
