import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

// The fun is: the jet is the aim - a water jet swings against you across the pavement, so you dry the
// markers by steering through it, not by running. 1 burst pipe (one merged mesh), 6 dry markers (one
// SharedInst batch), 1 repair ped. Pavement west of street x = -328, ground y 0.
const CX = -340, CZ = 424;
const NEAR = 300;
const JET_LEN = 9;
const JET_SWEEP = 1.35; // radians either side of -x
const MARKERS: ReadonlyArray<readonly [number, number]> = [
  [-7, -5], [-7, 0], [-7, 5], [-4.5, -9], [-4.5, 9], [-3.2, -11],
];

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function angDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

export class SunsetWestWaterMain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private markers!: InstBatch;
  private wet!: ReturnType<typeof inst.add>;
  private jet!: THREE.Mesh;
  private jetMat = mats.uniqueBasic({ color: 0x6ec8ff, transparent: true, opacity: 0.75, depthWrite: false });
  private pipeGeo: THREE.BufferGeometry | null = null;
  private pipeMesh: THREE.Mesh | null = null;
  private restRing: ReturnType<typeof inst.add> | null = null;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35c8ff', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private elapsed = 0;
  private nextAuto = 0;
  private dried: boolean[] = [];
  private driedCount = 0;
  private jetAngle = Math.PI;
  private hitCd = 0;
  private checkAcc = 0;

  constructor(private game: Game) {
    (game as any).sunsetWestWaterMain = this;
    this.group.name = 'sunset-west-water-main';
    this.game.gfx.scene.add(this.group);
    this.nextAuto = this.game.time + 15; // first burst soon, then every 5 real minutes
    this.dried = MARKERS.map(() => false);

    // At rest: one lettered MAIN sign and one ring only (ring is 3 m across,
    // sign 4 m west and 6 m north of it on the pavement 16 m from street x = -328, leaving
    // over 2 m of free pavement to walk between them; 46 m from the BURST ring).
    props.add(this.group, 'sign', { x: CX - 4, z: CZ + 6, rotY: Math.PI / 2, text: 'MAIN', color: 0x35c8ff });
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0x35c8ff, owner: this.group });
    this.buildPipe();

    this.markers = inst.batch('ring', MARKERS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6) });
    for (let i = 0; i < MARKERS.length; i++) {
      _m.makeTranslation(CX + MARKERS[i][0], 0.06, CZ + MARKERS[i][1]);
      this.markers.setMatrixAt(i, _m);
      this.markers.setColorAt(i, _c.set(0x35c8ff));
    }
    this.markers.visible = false;

    this.jet = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.5, 1, 10, 1, true), this.jetMat);
    this.jet.visible = false;
    this.jet.castShadow = false;
    this.group.add(this.jet);
    this.wet = inst.add('disc', { x: CX, y: 0.04, z: CZ, scale: 1.4, color: 0x2a7fff, owner: this.group });
    this.wet.setVisible(false);

    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.41));
    this.ped.object.position.set(-347, 0, 418);
    this.ped.object.rotation.y = Math.PI * 0.25;
    this.ped.object.visible = false; // run part: the repair worker only shows while a burst is live
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fdcff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildPipe() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    push(new THREE.BoxGeometry(2.6, 0.35, 2.6).translate(CX, 0.18, CZ), 0x6d7278);
    const along = new THREE.CylinderGeometry(0.32, 0.32, 3.4, 10).rotateX(Math.PI / 2).translate(CX, 0.55, CZ); push(along, 0x7a8a94);
    const up = new THREE.CylinderGeometry(0.28, 0.28, 1.1, 10).translate(CX, 1.05, CZ); push(up, 0x8fa4ae);
    push(new THREE.CylinderGeometry(0.45, 0.45, 0.22, 10).rotateX(Math.PI / 2).translate(CX, 0.55, CZ - 1.7), 0x54626c);
    push(new THREE.CylinderGeometry(0.42, 0.42, 0.22, 10).rotateX(Math.PI / 2).translate(CX, 0.55, CZ + 1.7), 0x54626c);
    const broken = new THREE.CylinderGeometry(0.26, 0.3, 1.3, 10).rotateZ(0.9).translate(CX - 0.7, 1.15, CZ + 0.3); push(broken, 0xa83a2e);
    push(new THREE.TorusGeometry(0.34, 0.06, 8, 14).rotateX(Math.PI / 2).translate(CX + 0.55, 1.35, CZ), 0xc23a2a);
    push(new THREE.BoxGeometry(0.5, 0.5, 0.5).translate(CX + 0.55, 1.0, CZ), 0x54626c);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.pipeGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.6 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.visible = false; // run part: the pipe only shows while a burst is live
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.pipeMesh = mesh;
    this.group.add(mesh);
  }

  busy() { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.remain = 60 + Math.random() * 30;
    this.elapsed = 0;
    this.dried = MARKERS.map(() => false);
    this.driedCount = 0;
    this.hitCd = 0;
    this.checkAcc = 0;
    for (let i = 0; i < MARKERS.length; i++) this.markers.setColorAt(i, _c.set(0x35c8ff));
    this.markers.visible = true;
    if (this.pipeMesh) this.pipeMesh.visible = true;
    if (this.ped) this.ped.object.visible = true;
    this.jet.visible = true;
    this.wet.setVisible(true);
    this.game.hud.toast('WATER MAIN BURST!', 'Dry 6 markers between the jet sweeps');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(); }

  private end() {
    this.active = false;
    if (this.pipeMesh) this.pipeMesh.visible = false;
    if (this.ped) this.ped.object.visible = false;
    this.jet.visible = false;
    this.wet.setVisible(false);
    this.markers.visible = false;
    this.nextAuto = this.game.time + 300;
    this.setHud('');
  }

  private jetOffMarker(i: number): boolean {
    const a = Math.atan2(MARKERS[i][1], MARKERS[i][0]);
    return Math.abs(angDiff(a, this.jetAngle)) > 0.28;
  }

  private dryMarker(i: number) {
    if (!this.active || this.dried[i]) return;
    if (!this.jetOffMarker(i)) {
      this.game.hud.toast('JET ON IT', 'Wait for the sweep to pass');
      return;
    }
    this.dried[i] = true;
    this.driedCount++;
    this.markers.setColorAt(i, _c.set(0x3cdc5a));
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sunset west water main marker dried' });
    this.game.hud.toast(`MARKER DRIED ${this.driedCount}/6`, `+${PAY.petty} dollars`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX + MARKERS[i][0], 1, CZ + MARKERS[i][1]) });
    if (this.driedCount >= MARKERS.length) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'all sunset west water main markers dried' });
      this.game.hud.toast('PAVEMENT DRY!', `All 6 markers - +${PAY.job} dollars bonus`);
      this.end();
    }
  }

  private hitPlayer() {
    if (this.hitCd > 0) return;
    this.hitCd = 1.2;
    this.remain = Math.max(0, this.remain - 10);
    this.game.hud.toast('SOAKED!', 'Jet hit - 10 seconds gone');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.remain <= 0) this.end();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    if (!this.active && this.game.time >= this.nextAuto) this.start();
    if (this.active && this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(d);
    if (!this.active) { this.setHud(''); return; }

    this.elapsed += d;
    this.remain -= d;
    if (this.remain <= 0) { this.end(); return; }
    this.hitCd = Math.max(0, this.hitCd - d);
    const raining = (this.game as any).weather?.raining === true;
    this.jetAngle = Math.PI + Math.sin(this.elapsed * (raining ? 1.15 : 0.9)) * JET_SWEEP;

    const elev = 0.3;
    _dir.set(Math.cos(this.jetAngle) * Math.cos(elev), Math.sin(elev), Math.sin(this.jetAngle) * Math.cos(elev)).normalize();
    const len = JET_LEN + Math.sin(this.elapsed * 7) * 0.5;
    _q.setFromUnitVectors(_up, _dir);
    this.jet.position.set(CX + _dir.x * len * 0.5, 1.1 + _dir.y * len * 0.5, CZ + _dir.z * len * 0.5);
    this.jet.quaternion.copy(_q);
    this.jet.scale.set(1, len, 1);
    this.wet.set(CX + _dir.x * len, 0.04, CZ + _dir.z * len, 1.3 + Math.sin(this.elapsed * 7) * 0.2);

    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle) {
        const px = p.x - CX, pz = p.z - CZ;
        const dist = Math.hypot(px, pz);
        if (dist > 1.2 && dist < JET_LEN + 1 && Math.abs(angDiff(Math.atan2(pz, px), this.jetAngle)) < 0.22) this.hitPlayer();
      }
    }

    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600;
    if (pNear) this.setHud(`DRY ${this.driedCount}/6 - ${Math.ceil(this.remain)}s left - mind the jet`);
    else this.setHud('');

    if (!this.game.dead && !this.game.player.vehicle) {
      let best = -1, bestD = 3.2 * 3.2;
      for (let i = 0; i < MARKERS.length; i++) {
        if (this.dried[i] || !this.jetOffMarker(i)) continue;
        const dd = (p.x - (CX + MARKERS[i][0])) ** 2 + (p.z - (CZ + MARKERS[i][1])) ** 2;
        if (dd < bestD) { bestD = dd; best = i; }
      }
      if (best >= 0) {
        const i = best;
        (this.game as any).interact?.offer({
          id: `sunset-west-water-main-${i}`, x: CX + MARKERS[i][0], y: 1, z: CZ + MARKERS[i][1], r: 3.2, priority: 5, hold: 1,
          label: `Hold to dry marker ${this.driedCount + 1}/6 - +${PAY.petty} dollars`,
          act: () => this.dryMarker(i),
        });
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, dried: this.driedCount, remain: Math.max(0, Math.ceil(this.remain)), jetAngle: Number(this.jetAngle.toFixed(2)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.pipeGeo?.dispose();
    if (this.jet) this.jet.geometry.dispose();
    this.jetMat.dispose();
    this.markers?.dispose();
    this.restRing?.remove();
    this.wet?.remove();
    this.hud?.remove();
    delete (this.game as any).sunsetWestWaterMain;
  }
}
