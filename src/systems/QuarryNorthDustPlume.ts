import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// The fun is: the wind is the gate. Dust only settles while a gust drops, so
// you read the air and scoop on the lull, not on a timer. Scooping in a gust
// costs 10 seconds; 6 clean lull scoops pay PAY.job. Blow the plume into a
// lane and the wanted level climbs.
const CX = 1276, CZ = -818;
const GY_FALLBACK = 29.3;
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 17;
const NEED = 6;
const PENALTY_S = 10;
const AUTO_S = 360;
const CHECK_S = 0.1; // wind check 10 Hz, only while a plume is live
const CYCLE_S = 16; // gust / lull cycle: lull from 3 s to 8 s of each cycle
const HEAP_X = CX - 2, HEAP_Z = CZ + 1;

const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  _c.setHex(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class QuarryNorthDustPlume implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = GY_FALLBACK;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private plume!: THREE.Mesh;
  private plumeMat!: THREE.MeshBasicMaterial;
  private lampMat!: THREE.MeshStandardMaterial;
  private lampHead!: THREE.Mesh;
  private heapRing!: InstHandle;
  private plumeRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;

  private live = false;
  private left = 0;
  private clean = 0;
  private runT = 0;
  private checkAcc = 0;
  private nextAuto = 0;
  private lull = false;
  private windSpeed = 5;
  private wx = 1; private wz = 0; // wind direction, sin/cos convention
  private px = HEAP_X; private pz = HEAP_Z;
  private scoopCd = 0;
  private laneCd = 0;
  private wasLull = false;

  constructor(private game: Game) {
    (game as any).quarryNorthDustPlume = this;
    this.group.name = 'quarry-north-dust-plume';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep fallback */ }
    this.nextAuto = this.game.time + AUTO_S;
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    const gy = this.gy;
    props.add(this.group, 'sign', { x: CX + 4.5, y: gy, z: CZ - 4.5, rotY: -0.4, text: 'QUARRY\nDUST', color: 0xd9a441 });
    props.add(this.group, 'floodlight', { x: CX - 6.5, y: gy, z: CZ - 5.5, rotY: 0.6, color: 0xf0b01c });
    props.add(this.group, 'cones', { x: CX + 6, y: gy, z: CZ + 4.5, rotY: Math.PI / 2, color: 0xff7722 });

    // One merged mesh: dust rail (stone + rust blocks, posts) + scoop heap.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) {
      const g = new THREE.BoxGeometry(2.2, 0.9, 1.2).toNonIndexed();
      g.translate(CX - 7.5 + i * 3, gy + 0.45, CZ - 4.5);
      parts.push(tint(g, i % 2 ? 0x9a5a34 : 0x8d8a82));
    }
    for (let i = 0; i < 4; i++) {
      const g = new THREE.CylinderGeometry(0.09, 0.11, 1.6, 6).toNonIndexed();
      g.translate(CX - 7.5 + i * 5, gy + 0.8, CZ - 5.4);
      parts.push(tint(g, 0x6e6250));
    }
    const heap: [number, number, number, number, number][] = [
      [HEAP_X, 0.55, HEAP_Z, 1.7, 0xcbb98a], [HEAP_X + 1.1, 0.45, HEAP_Z + 0.5, 1.2, 0xd9b878],
      [HEAP_X - 1.0, 0.4, HEAP_Z - 0.6, 1.0, 0xd9a441], [HEAP_X + 0.4, 0.75, HEAP_Z - 0.2, 0.85, 0xbfa878],
    ];
    for (const [x, y, z, r, col] of heap) {
      const g = new THREE.SphereGeometry(r, 9, 6).toNonIndexed();
      g.scale(1, 0.55, 1);
      g.translate(x, gy + y, z);
      parts.push(tint(g, col));
    }
    const shank = new THREE.BoxGeometry(0.12, 1.1, 0.12).toNonIndexed();
    shank.rotateZ(0.5); shank.translate(HEAP_X + 1.8, gy + 0.55, HEAP_Z + 1.2);
    parts.push(tint(shank, 0x8a6a40));
    const blade = new THREE.ConeGeometry(0.28, 0.5, 8).toNonIndexed();
    blade.rotateZ(Math.PI / 2 + 0.5); blade.translate(HEAP_X + 2.1, gy + 0.15, HEAP_Z + 1.2);
    parts.push(tint(blade, 0xd9a441));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    // Dust plume: one merged, transparent cloud (its own material).
    const puffs: THREE.BufferGeometry[] = [];
    const puff: [number, number, number, number][] = [
      [0, 0.9, 0, 2.4], [1.8, 1.2, 0.6, 1.8], [-1.8, 1.1, -0.5, 1.7], [0.7, 0.6, -1.4, 1.4], [-0.8, 1.5, 1.2, 1.3],
    ];
    for (const [x, y, z, r] of puff) {
      const g = new THREE.SphereGeometry(r, 8, 6).toNonIndexed();
      g.scale(1, 0.65, 1); g.translate(x, y, z);
      puffs.push(g);
    }
    const pGeo = mergeGeometries(puffs, false);
    puffs.forEach((g) => g.dispose());
    if (pGeo) {
      this.myGeos.push(pGeo);
      this.plumeMat = mats.uniqueBasic({ color: 0xd8c9a3, transparent: true, opacity: 0.45, depthWrite: false });
      this.myMats.push(this.plumeMat);
      this.plume = new THREE.Mesh(pGeo, this.plumeMat);
      this.plume.castShadow = false; this.plume.renderOrder = 3;
      this.plume.position.set(this.px, gy + 0.4, this.pz);
      this.group.add(this.plume);
    }

    // Plume lamp: pole + head on one unique emissive material.
    const pole = new THREE.CylinderGeometry(0.09, 0.12, 3.4, 6).toNonIndexed();
    pole.translate(CX + 2.5, gy + 1.7, CZ - 3.2);
    const lampGeo = mergeGeometries([pole], false);
    if (lampGeo) {
      this.myGeos.push(lampGeo);
      const p = new THREE.Mesh(lampGeo, mats.std({ color: 0x4a4238, roughness: 0.6, metalness: 0.5 }));
      p.castShadow = false; this.group.add(p);
    }
    this.lampMat = mats.unique({ color: 0x332a18, emissive: 0xffc94a, emissiveIntensity: 1.2, roughness: 0.4 });
    this.myMats.push(this.lampMat);
    this.lampHead = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), this.lampMat);
    this.myGeos.push(this.lampHead.geometry);
    this.lampHead.castShadow = false;
    this.lampHead.position.set(CX + 2.5, gy + 3.55, CZ - 3.2);
    this.group.add(this.lampHead);

    this.heapRing = inst.add('ring', { x: HEAP_X, y: gy + 0.06, z: HEAP_Z, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.plumeRing = inst.add('ring', { x: this.px, y: gy + 0.07, z: this.pz, scale: 3, color: 0xff8844, owner: this.group });

    try {
      this.ped = new CharacterModel(MODELS.man);
      this.ped.applyLook(randomLook('worker', false, () => 0.47));
      this.ped.object.position.set(CX + 4, gy, CZ + 3);
      this.ped.object.rotation.y = Math.atan2(HEAP_X - (CX + 4), HEAP_Z - (CZ + 3));
      this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
      this.group.add(this.ped.object);
    } catch { this.ped = null; }

    try {
      if (typeof (this.game as any).spawnVehicle === 'function') {
        this.car = this.game.spawnVehicle('suv', new THREE.Vector3(CX + 11, gy + 0.9, CZ + 7), -0.6, 0xb87333);
        if (this.car) this.car.input.handbrake = true;
      }
    } catch { this.car = null; }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  busy(): boolean { return this.live; }
  start() { this.begin(); }
  stop() { this.end(false); }

  private begin() {
    if (this.live) return;
    this.live = true; this.left = 60 + Math.floor(Math.random() * 31);
    this.clean = 0; this.runT = 0; this.checkAcc = 0; this.scoopCd = 0; this.laneCd = 0;
    this.wasLull = false; this.lull = false; this.px = HEAP_X; this.pz = HEAP_Z;
    this.game.bus.emit('mission', { kind: 'start', id: 'quarry-north-dust-plume', text: 'Scoop the quarry dust on the wind lull' });
    this.game.hud.toast('QUARRY DUST', `Scoop ${NEED} on the lull - ${PAY.job} dollars`);
  }

  private end(ok: boolean) {
    if (!this.live) return;
    this.live = false; this.setHud('');
    this.nextAuto = this.game.time + AUTO_S;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'quarry-north-dust-plume', text: `All ${NEED} scoops clean - +${PAY.job} dollars` });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'quarry dust scooped on the lull' });
      this.game.hud.toast('ALL CLEAN', `+${PAY.job} dollars - read the air`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'quarry-north-dust-plume' });
    }
    if (this.plumeMat) this.plumeMat.opacity = 0.35;
  }

  private scoop() {
    if (!this.live || this.scoopCd > 0) return;
    this.scoopCd = 1.0;
    if (this.lull) {
      this.clean++;
      this.game.hud.toast(`CLEAN SCOOP ${this.clean} OF ${NEED}`, this.clean >= NEED ? 'Heap done' : 'Wind dropped - scoop again');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: { x: HEAP_X, y: this.gy + 1, z: HEAP_Z } });
      if (this.clean >= NEED) this.end(true);
    } else {
      this.left = Math.max(0, this.left - PENALTY_S);
      this.game.hud.toast('GUST SCOOP!', `Minus ${PENALTY_S} seconds - wait for the lull`);
      this.px += this.wx * 1.5; this.pz += this.wz * 1.5;
      if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The plume settled on its own'); }
    }
  }

  // 10 Hz only while live: read the wind, drift the plume, watch the lane edge.
  private checkWind() {
    const w = (this.game as any).weather?.wind;
    const ws = w && typeof w.x === 'number' && typeof w.z === 'number' ? Math.hypot(w.x, w.z) : 2.5;
    if (w && typeof w.x === 'number' && ws > 0.01) { this.wx = w.x / ws; this.wz = w.z / ws; }
    const cyc = this.runT % CYCLE_S;
    this.lull = cyc >= 3 && cyc < 8;
    this.windSpeed = this.lull ? 1.2 + ws * 0.08 : 5.5 + ws * 0.3;
    if (this.lull && !this.wasLull) {
      this.game.hud.toast('WIND DROPPED', 'Lull - scoop now');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: { x: HEAP_X, y: this.gy + 1, z: HEAP_Z } });
    }
    this.wasLull = this.lull;
    if (!this.lull) {
      const sp = Math.min(1.6, (this.windSpeed - 2) * 0.22);
      this.px += this.wx * sp; this.pz += this.wz * sp;
      const dx = this.px - HEAP_X, dz = this.pz - HEAP_Z;
      if (this.laneCd <= 0 && dx * dx + dz * dz > 81) {
        this.laneCd = 6;
        this.game.wanted.addHeat(30);
        this.game.bus.emit('crime', { kind: 'quarry-plume-lane', heat: 30, position: new THREE.Vector3(this.px, this.gy, this.pz) });
        this.game.hud.toast('PLUME IN THE LANE!', 'Dust blew down the lane - heat rises');
        this.px = HEAP_X - this.wx * 4; this.pz = HEAP_Z - this.wz * 4;
      }
    } else {
      this.px += (HEAP_X - this.px) * 0.12;
      this.pz += (HEAP_Z - this.pz) * 0.12;
    }
    this.plumeRing.set(this.px, this.gy + 0.07, this.pz, this.lull ? 3 : 3 + this.windSpeed * 0.15);
    this.plumeRing.setColor(this.lull ? 0x3cdc5a : 0xff8844);
    this.heapRing.setColor(this.lull ? 0x3cdc5a : 0xffd23f);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    if (cdx * cdx + cdz * cdz > NEAR * NEAR) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    const onFoot = !!p && !this.game.player.vehicle && !this.game.dead;

    if (!this.live && this.open() && this.game.time >= this.nextAuto) this.begin();

    if (onFoot && this.open()) this.game.frameBlips.push(this.blip);

    if (this.live) {
      this.left -= d; this.runT += d;
      this.scoopCd = Math.max(0, this.scoopCd - d);
      this.laneCd = Math.max(0, this.laneCd - d);
      if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The plume settled on its own'); }
      else {
        this.checkAcc += d;
        if (this.checkAcc >= CHECK_S) { this.checkAcc = 0; this.checkWind(); }
        if (onFoot && (p.x - HEAP_X) ** 2 + (p.z - HEAP_Z) ** 2 < 25) {
          (this.game as any).interact?.offer({
            id: 'quarry-north-dust-plume', x: HEAP_X, y: this.gy + 1, z: HEAP_Z, r: 5, priority: 3,
            label: this.lull ? `Scoop dust - LULL, ${this.clean}/${NEED} clean` : `Scoop dust - GUSTY, ${this.clean}/${NEED}`,
            act: () => this.scoop(),
          });
        }
        this.setHud(`DUST ${this.clean}/${NEED} - ${this.lull ? 'LULL - scoop now' : 'GUSTY - wait'} - ${Math.ceil(this.left)}s`);
      }
    } else if (onFoot && this.open() && (p.x - HEAP_X) ** 2 + (p.z - HEAP_Z) ** 2 < 25) {
      (this.game as any).interact?.offer({
        id: 'quarry-north-dust-plume', x: HEAP_X, y: this.gy + 1, z: HEAP_Z, r: 5, priority: 3,
        label: `Scoop dust on the lull - ${NEED} clean pays ${PAY.job} dollars`,
        act: () => this.begin(),
      });
      this.setHud(`QUARRY DUST ${OPEN_H}:00-${CLOSE_H}:00 - scoop on the lull`);
    } else this.setHud('');

    // Plume visual follows the wind state; idle plume stays readable.
    if (this.plume) {
      const settled = this.lull || !this.live;
      this.plume.position.set(this.px, this.gy + (settled ? 0.35 : 0.9), this.pz);
      const s = settled ? 0.85 : 1 + this.windSpeed * 0.08;
      if (Math.abs(this.plume.scale.x - s) > 0.02) this.plume.scale.set(s, settled ? 0.7 : 1, s);
      const wantOp = settled ? 0.3 : 0.5;
      if (Math.abs(this.plumeMat.opacity - wantOp) > 0.01) this.plumeMat.opacity = wantOp;
    }
    if (this.lampMat) {
      const want = this.live ? (this.lull ? 2.2 : 0.8) : 1.2;
      this.lampMat.emissiveIntensity += (want - this.lampMat.emissiveIntensity) * Math.min(1, d * 6);
    }
    if (this.ped && cdx * cdx + cdz * cdz < 120 * 120) this.ped.update(d);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, live: this.live, clean: this.clean, left: Math.max(0, Math.round(this.left)), lull: this.lull, windSpeed: Math.round(this.windSpeed * 10) / 10, open: this.open(), px: Math.round(this.px * 10) / 10, pz: Math.round(this.pz * 10) / 10 };
  }

  dispose() {
    this.disposed = true; this.live = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.heapRing?.remove();
    this.plumeRing?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null; this.ped = null;
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).quarryNorthDustPlume;
  }
}
