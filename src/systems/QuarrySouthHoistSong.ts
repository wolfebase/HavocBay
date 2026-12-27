import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

// The fun is: the song is the signal. A stone only lands while the hoist
// cable sings under load, so you guide by ear and never by eye. Landing on a
// silent cable costs 10 seconds; 6 clean landings on the song pay PAY.job.
const CX = 1276, CZ = -950;
const GY_FALLBACK = 31.6;
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 17;
const NEED = 6;
const PENALTY_S = 10;
const AUTO_S = 360;
const CHECK_S = 0.1; // song check 10 Hz, only while a lift is live
const CYCLE_S = 14; // cable sings from 4 s to 9 s of each cycle
const PIT_X = CX - 5, PIT_Z = CZ + 1.5;
const HEAD_Y = 8.2; // mast head height above ground

const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  _c.setHex(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class QuarrySouthHoistSong implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = GY_FALLBACK;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private lampMat!: THREE.MeshStandardMaterial;
  private lampHead!: THREE.Mesh;
  private stone!: THREE.Mesh;
  private cable!: THREE.Mesh;
  private pitRing!: InstHandle;
  private stoneRing!: InstHandle;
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
  private singing = false;
  private wasSinging = false;
  private landCd = 0;
  private landT = 0; // seconds since last clean land (stone sits in the pit)
  private stoneY = 4; // stone height above ground, eases each frame

  constructor(private game: Game) {
    (game as any).quarrySouthHoistSong = this;
    this.group.name = 'quarry-south-hoist-song';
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
    props.add(this.group, 'sign', { x: CX + 5, y: gy, z: CZ - 5, rotY: -0.4, text: 'QUARRY\nHOIST', color: 0xd9a441 });
    props.add(this.group, 'floodlight', { x: CX - 8, y: gy, z: CZ - 6, rotY: 0.7, color: 0xf0b01c });
    props.add(this.group, 'cones', { x: CX + 7, y: gy, z: CZ + 5.5, rotY: Math.PI / 2, color: 0xff7722 });

    // One merged mesh: hoist mast, crossbeam, winch drum, stone rail, pit rim.
    const parts: THREE.BufferGeometry[] = [];
    const leg = (x: number, z: number, leanX: number, leanZ: number, col: number) => {
      const g = new THREE.BoxGeometry(0.32, HEAD_Y, 0.32).toNonIndexed();
      g.rotateZ(leanX); g.rotateX(leanZ);
      g.translate(x, gy + HEAD_Y / 2, z);
      parts.push(tint(g, col));
    };
    leg(CX - 0.9, CZ - 0.9, 0.07, -0.07, 0x7a6a4f);
    leg(CX + 0.9, CZ - 0.9, -0.07, -0.07, 0x6e5f45);
    leg(CX - 0.9, CZ + 0.9, 0.07, 0.07, 0x827058);
    leg(CX + 0.9, CZ + 0.9, -0.07, 0.07, 0x7a6a4f);
    const beam = new THREE.BoxGeometry(3.4, 0.36, 0.36).toNonIndexed();
    beam.translate(CX, gy + HEAD_Y, CZ);
    parts.push(tint(beam, 0x8a5a34));
    const beam2 = new THREE.BoxGeometry(0.36, 0.36, 3.0).toNonIndexed();
    beam2.translate(CX, gy + HEAD_Y, CZ);
    parts.push(tint(beam2, 0x7a4e2c));
    const drum = new THREE.CylinderGeometry(0.42, 0.42, 1.1, 10).toNonIndexed();
    drum.rotateZ(Math.PI / 2);
    drum.translate(CX, gy + HEAD_Y - 0.85, CZ);
    parts.push(tint(drum, 0x9a5a34));
    const drumCap = new THREE.CylinderGeometry(0.16, 0.16, 1.4, 8).toNonIndexed();
    drumCap.rotateZ(Math.PI / 2);
    drumCap.translate(CX, gy + HEAD_Y - 0.85, CZ);
    parts.push(tint(drumCap, 0xd9a441));
    // Stone rail: two posts and a beam running to the pit.
    for (const dx of [-0.8, 0.8]) {
      const g = new THREE.CylinderGeometry(0.09, 0.11, 1.6, 6).toNonIndexed();
      g.translate(PIT_X + dx, gy + 0.8, PIT_Z - 3.2);
      parts.push(tint(g, 0x6e6250));
    }
    const rail = new THREE.BoxGeometry(2.4, 0.18, 0.18).toNonIndexed();
    rail.translate(PIT_X, gy + 1.55, PIT_Z - 3.2);
    parts.push(tint(rail, 0x8a6a40));
    // Pit rim: broken stone blocks around the pit mouth.
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const g = new THREE.BoxGeometry(1.5, 0.7, 0.9).toNonIndexed();
      g.rotateY(-a);
      g.translate(PIT_X + Math.cos(a) * 2.6, gy + 0.35, PIT_Z + Math.sin(a) * 2.6);
      parts.push(tint(g, i % 2 ? 0x9a968e : 0x8d8a82));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    // Song lamp: pole + head on one unique emissive material.
    const pole = new THREE.CylinderGeometry(0.09, 0.12, 3.4, 6).toNonIndexed();
    pole.translate(CX + 2.6, gy + 1.7, CZ - 3.4);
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
    this.lampHead.position.set(CX + 2.6, gy + 3.55, CZ - 3.4);
    this.group.add(this.lampHead);

    // Stone on the cable: a rough quarry block, hung over the pit.
    const stoneGeo = new THREE.BoxGeometry(1.15, 1.05, 1.15, 1, 1, 1).toNonIndexed();
    this.myGeos.push(stoneGeo);
    this.stone = new THREE.Mesh(stoneGeo, mats.std({ color: 0x9a968e, roughness: 0.95 }));
    this.stone.castShadow = false;
    this.stone.position.set(PIT_X, gy + this.stoneY, PIT_Z);
    this.group.add(this.stone);
    // Cable: unit-height cylinder, scaled in update between head and stone.
    const cableGeo = new THREE.CylinderGeometry(0.035, 0.035, 1, 6);
    this.myGeos.push(cableGeo);
    this.cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x3a332a, roughness: 0.5, metalness: 0.7 }));
    this.cable.castShadow = false;
    this.group.add(this.cable);

    this.pitRing = inst.add('ring', { x: PIT_X, y: gy + 0.06, z: PIT_Z, scale: 3.4, color: 0xffd23f, owner: this.group });
    this.stoneRing = inst.add('ring', { x: PIT_X, y: gy + 0.07, z: PIT_Z, scale: 1.6, color: 0x3cdc5a, owner: this.group });

    try {
      this.ped = new CharacterModel(MODELS.man);
      this.ped.applyLook(randomLook('worker', false, () => 0.53));
      this.ped.object.position.set(CX + 3.5, gy, CZ + 2.5);
      this.ped.object.rotation.y = Math.atan2(PIT_X - (CX + 3.5), PIT_Z - (CZ + 2.5));
      this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
      this.group.add(this.ped.object);
    } catch { this.ped = null; }

    try {
      if (typeof (this.game as any).spawnVehicle === 'function') {
        this.car = this.game.spawnVehicle('suv', new THREE.Vector3(CX + 11.5, gy + 0.9, CZ + 6.5), -0.7, 0xb87333);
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
    this.clean = 0; this.runT = 0; this.checkAcc = 0; this.landCd = 0; this.landT = 99;
    this.wasSinging = false; this.singing = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'quarry-south-hoist-song', text: 'Land stones while the cable sings' });
    this.game.hud.toast('HOIST SONG', `Land ${NEED} on the song - ${PAY.job} dollars`);
  }

  private end(ok: boolean) {
    if (!this.live) return;
    this.live = false; this.setHud('');
    this.nextAuto = this.game.time + AUTO_S;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'quarry-south-hoist-song', text: `All ${NEED} landings on the song - +${PAY.job} dollars` });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'hoist stones landed on the song' });
      this.game.hud.toast('LIFT BANKED', `+${PAY.job} dollars - the cable sang`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'quarry-south-hoist-song' });
    }
  }

  private land() {
    if (!this.live || this.landCd > 0) return;
    this.landCd = 0.8;
    if (this.singing) {
      this.clean++;
      this.landT = 0;
      this.game.hud.toast(`CLEAN LANDING ${this.clean} OF ${NEED}`, this.clean >= NEED ? 'Pit full - lift banked' : 'The cable sang - land again');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.55, position: { x: PIT_X, y: this.gy + 1, z: PIT_Z } });
      if (this.clean >= NEED) this.end(true);
    } else {
      this.left = Math.max(0, this.left - PENALTY_S);
      this.game.hud.toast('SILENT CABLE!', `Minus ${PENALTY_S} seconds - wait for the song`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: { x: PIT_X, y: this.gy + 1, z: PIT_Z } });
      if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The hoist was stood down'); }
    }
  }

  // 10 Hz only while live: the cable sings for a stretch of each cycle.
  private checkSong() {
    this.singing = (this.runT % CYCLE_S) >= 4 && (this.runT % CYCLE_S) < 9;
    if (this.singing && !this.wasSinging) {
      this.game.hud.toast('CABLE SINGS', 'Land now - listen for it');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: { x: PIT_X, y: this.gy + 2, z: PIT_Z } });
    }
    this.wasSinging = this.singing;
    this.stoneRing.setColor(this.singing ? 0x3cdc5a : 0xff8844);
    this.pitRing.setColor(this.singing ? 0x3cdc5a : 0xffd23f);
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
      this.left -= d; this.runT += d; this.landCd = Math.max(0, this.landCd - d); this.landT += d;
      if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The hoist was stood down'); }
      else {
        this.checkAcc += d;
        if (this.checkAcc >= CHECK_S) { this.checkAcc = 0; this.checkSong(); }
        if (onFoot && (p.x - PIT_X) ** 2 + (p.z - PIT_Z) ** 2 < 25) {
          (this.game as any).interact?.offer({
            id: 'quarry-south-hoist-song', x: PIT_X, y: this.gy + 1, z: PIT_Z, r: 5, priority: 3,
            label: `Land stone - ${this.clean}/${NEED} on the song`,
            act: () => this.land(),
          });
        }
        this.setHud(`HOIST ${this.clean}/${NEED} - ${this.singing ? 'CABLE SINGS - LAND' : 'Cable quiet - listen'} - ${Math.ceil(this.left)}s`);
      }
    } else if (onFoot && this.open() && (p.x - PIT_X) ** 2 + (p.z - PIT_Z) ** 2 < 25) {
      (this.game as any).interact?.offer({
        id: 'quarry-south-hoist-song', x: PIT_X, y: this.gy + 1, z: PIT_Z, r: 5, priority: 3,
        label: `Work the hoist - ${NEED} landings on the song pay ${PAY.job} dollars`,
        act: () => this.begin(),
      });
      this.setHud(`QUARRY HOIST ${OPEN_H}:00-${CLOSE_H}:00 - land on the song`);
    } else this.setHud('');

    // Stone hangs over the pit while a lift is live; it rests in the pit
    // briefly after a clean land, and dangles low when idle.
    const targetY = this.live ? (this.landT < 1.2 ? 0.6 : 3.4 + Math.sin(this.runT * 1.1) * 0.7) : 2.2;
    this.stoneY += (targetY - this.stoneY) * Math.min(1, d * (this.live ? 2.2 : 1.2));
    if (this.stone) {
      const sway = this.live ? Math.sin(this.runT * 0.9) * 0.35 : 0;
      this.stone.position.set(PIT_X + sway, this.gy + this.stoneY, PIT_Z + Math.cos(this.runT * 0.7) * 0.25);
      this.stone.rotation.y = this.runT * 0.15;
      if (this.cable) {
        const topY = this.gy + HEAD_Y;
        const len = Math.max(0.3, topY - this.stone.position.y);
        this.cable.scale.set(1, len, 1);
        this.cable.position.set(PIT_X + sway, this.stone.position.y + len / 2, PIT_Z);
      }
    }
    if (this.lampMat) {
      const want = this.live ? (this.singing ? 2.6 : 0.7) : 1.2;
      this.lampMat.emissiveIntensity += (want - this.lampMat.emissiveIntensity) * Math.min(1, d * 6);
    }
    if (this.ped && cdx * cdx + cdz * cdz < 120 * 120) this.ped.update(d);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, live: this.live, clean: this.clean, left: Math.max(0, Math.round(this.left)), singing: this.singing, open: this.open(), stoneY: Math.round(this.stoneY * 10) / 10 };
  }

  dispose() {
    this.disposed = true; this.live = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.pitRing?.remove();
    this.stoneRing?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null; this.ped = null;
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).quarrySouthHoistSong;
  }
}
