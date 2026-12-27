/**
 * S3458 - Sunset Shore west: a burst water main floods the west pavement
 * of street x = -328 at -340, 470. The jet is a pendulum: one broken main
 * throws a jet that swings across the pavement on its own, so you dry the
 * six markers in the gap, not by running. Hold the offer for 1 s on a wet
 * marker while the jet is off it for PAY.petty; a jet hit costs 10 s and
 * re-wets a dried marker. Six dry markers at once pay PAY.job. A burst
 * auto-starts every 5 real minutes and lasts 60-90 s. Jet and markers
 * stand on the pavement west of the road; the lanes stay free.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -340, CZ = 470;           // pavement of street x = -328, 12 m west
const NEAR = 300;
const PX = -340.5, PZ = 471.6;       // burst pipe head / jet pivot, ground
const JOIN_R = 2.2, JOIN_HOLD = 1, JOIN_CD = 1.5;
const NEED = 6;
const REPEAT_DELAY = 300;
const JET_LEN = 13, JET_TILT = 1.1, JET_REACH = JET_LEN * Math.sin(JET_TILT); // ~11.9 m
const HIT_D = 1.7;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _wet = 0x2f9dff, _dry = 0x35e06a;

export class SunsetWestBurstPipe implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private pipeMesh: THREE.Mesh | null = null;
  private restRing: ReturnType<typeof inst.add> | null = null;
  private jetPivot = new THREE.Group();
  private jetMesh: THREE.Mesh | null = null;
  private jetMat = mats.uniqueBasic({ color: 0x8fd8ff, transparent: true, opacity: 0.85 });
  private markers: InstBatch | null = null;
  private puddle: ReturnType<typeof inst.add> | null = null;
  private repair: CharacterModel | null = null;
  private blip = { x: CX, z: CZ, color: '#5fc8ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private mx: number[] = [];
  private mz: number[] = [];
  private wet: boolean[] = [];

  private live = false;
  private left = 0;
  private elapsed = 0;
  private nextAt = 0;
  private tickAcc = 0;
  private joinCd = 0;
  private dryCount = 0;
  private banked = false;

  constructor(private game: Game) {
    (game as any).sunsetWestBurstPipe = this;
    this.group.name = 'sunset-west-burst-pipe';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8e6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.nextAt = this.game.time + 15; // first burst soon, then every 5 real minutes; rest shows only sign + ring
  }

  private build() {
    // At rest: one lettered BURST sign and one ring only (ring is 3 m across,
    // sign 6 m north of it, leaving over 2 m of free pavement between them).
    props.add(this.group, 'sign', { x: CX, z: CZ - 6, rotY: Math.PI / 2, text: 'BURST', color: 0x35c8ff });
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0x35c8ff, owner: this.group });

    // One merged burst pipe: cast-iron main along the pavement, broken head, valve and flanges.
    const parts: THREE.BufferGeometry[] = [];
    const main = new THREE.CylinderGeometry(0.32, 0.32, 5, 10).rotateX(Math.PI / 2);
    parts.push(tint(main, 0x5a3d33).translate(PX, 0.35, PZ - 0.5));
    const head = new THREE.CylinderGeometry(0.4, 0.34, 1.1, 10);
    parts.push(tint(head, 0x8a2f26).translate(PX, 0.55, PZ));
    const nozzle = new THREE.CylinderGeometry(0.16, 0.22, 0.5, 8);
    parts.push(tint(nozzle, 0xd8b04a).translate(PX, 1.25, PZ));
    const valve = new THREE.TorusGeometry(0.42, 0.11, 8, 14);
    parts.push(tint(valve, 0x35c8ff).translate(PX, 0.85, PZ - 0.6));
    for (let i = 0; i < 3; i++) {
      const fl = new THREE.CylinderGeometry(0.42, 0.42, 0.14, 10).rotateX(Math.PI / 2);
      parts.push(tint(fl, 0x3d3d44).translate(PX, 0.35, PZ - 2.2 + i * 1.6));
    }
    parts.push(tint(new THREE.BoxGeometry(1.4, 0.22, 1.4), 0x6d7a68).translate(PX, 0.11, PZ));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.5 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.visible = false; // run part: the pipe only shows while a burst is live
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.pipeMesh = mesh;
      this.group.add(mesh);
    }

    // Jet: one tapered cone pivoting at the nozzle, hidden until a burst.
    const jetGeo = new THREE.CylinderGeometry(0.12, 0.55, JET_LEN, 8);
    jetGeo.translate(0, JET_LEN / 2, 0);
    const jet = new THREE.Mesh(jetGeo, this.jetMat);
    jet.rotation.x = -JET_TILT;
    jet.castShadow = false;
    this.jetPivot.position.set(PX, 1.35, PZ);
    this.jetPivot.visible = false;
    this.jetPivot.add(jet);
    this.group.add(this.jetPivot);
    this.jetMesh = jet;

    this.puddle = inst.add('disc', { x: PX, y: 0.04, z: PZ, scale: 2.4, color: 0x2f9dff, owner: this.group });
    this.puddle.setVisible(false);

    // Six dry markers fanned west of the pipe, inside the jet's swing arc.
    this.markers = inst.batch('ring', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 1.3, 1.3) });
    this.markers.visible = false;
    for (let i = 0; i < NEED; i++) {
      const a = -0.75 + (i / (NEED - 1)) * 1.5;
      const x = PX - 7 * Math.cos(a), z = PZ + 7 * Math.sin(a);
      this.mx.push(x); this.mz.push(z); this.wet.push(true);
      _m.makeTranslation(x, 0.06, z);
      this.markers.setMatrixAt(i, _m);
      this.markers.setColorAt(i, _c.setHex(_wet));
    }

    const ped = new CharacterModel(MODELS.man);
    ped.applyLook(randomLook('worker', false, () => 0.47));
    ped.object.position.set(PX - 3.5, 0, PZ + 2.4);
    ped.object.rotation.y = Math.PI / 2;
    ped.object.visible = false; // run part: the repair worker only shows while a burst is live
    ped.whenReady.then(() => { if (!this.disposed) { try { ped.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
    this.group.add(ped.object);
    this.repair = ped;
  }

  start() { if (!this.disposed && !this.live) this.begin(); }
  stop() { this.end(); }
  busy(): boolean { return this.live; }

  private begin() {
    if (this.live) return;
    this.live = true;
    this.left = 60 + Math.floor(Math.random() * 31) + (((this.game as any).weather?.raining === true) ? 10 : 0);
    this.elapsed = 0;
    this.joinCd = 0;
    this.tickAcc = 0;
    this.dryCount = 0;
    this.banked = false;
    for (let i = 0; i < NEED; i++) { this.wet[i] = true; this.markers?.setColorAt(i, _c.setHex(_wet)); }
    if (this.markers) this.markers.visible = true;
    if (this.pipeMesh) this.pipeMesh.visible = true;
    if (this.repair) this.repair.object.visible = true;
    this.jetPivot.visible = true;
    this.puddle?.setVisible(true);
    this.game.hud.toast('WATER MAIN BURST!', 'Dry the markers between jet sweeps - hold on a dry spot');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/splash_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private end() {
    if (!this.live) return;
    this.live = false;
    this.nextAt = this.game.time + REPEAT_DELAY;
    this.jetPivot.visible = false;
    if (this.pipeMesh) this.pipeMesh.visible = false;
    if (this.repair) this.repair.object.visible = false;
    this.puddle?.setVisible(false);
    if (this.markers) this.markers.visible = false;
    this.setHud('');
  }

  private jetAngle(): number { return Math.sin(this.elapsed * 0.85) * 0.95; }

  /** Distance from a marker to the jet's ground line, pipe head to end. Jet sweeps west, north-west to south-west. */
  private jetDist(i: number): number {
    const a = this.jetAngle();
    const dx = -Math.cos(a), dz = Math.sin(a);
    const rx = this.mx[i] - PX, rz = this.mz[i] - PZ;
    const along = rx * dx + rz * dz;
    if (along < 0 || along > JET_REACH) return 99;
    return Math.abs(rx * dz - rz * dx);
  }

  private nearestMarker(): number {
    const p = this.game.player.position;
    let best = -1, bestD2 = JOIN_R * JOIN_R;
    for (let i = 0; i < NEED; i++) {
      if (!this.wet[i]) continue;
      const dx = p.x - this.mx[i], dz = p.z - this.mz[i];
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) { bestD2 = d2; best = i; }
    }
    return best;
  }

  private dry(i: number) {
    if (!this.live || this.joinCd > 0 || i < 0 || !this.wet[i]) return;
    this.joinCd = JOIN_CD;
    if (this.jetDist(i) < HIT_D) {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('JET HIT!', 'The jet caught you - 10 s off the burst');
      if (this.left <= 0) this.end();
      return;
    }
    this.wet[i] = false;
    this.markers?.setColorAt(i, _c.setHex(_dry));
    this.dryCount++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sunset west dried marker' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(this.mx[i], 1, this.mz[i]) });
    if (this.dryCount >= NEED && !this.banked) {
      this.banked = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset west all six markers dry' });
      this.game.hud.toast('ALL SIX DRY!', `+${PAY.job} dollars - the main holds for now`);
      this.end();
      return;
    }
    this.game.hud.toast('MARKER DRY!', `+${PAY.petty} dollars - ${this.dryCount}/${NEED} dry`);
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
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;
    if (camD2 < 120 * 120 && this.live && this.repair) this.repair.update(d);

    if (!this.live) {
      if (this.game.time >= this.nextAt && !this.game.dead) this.begin();
      else {
        const p = this.game.player.position;
        const nearSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
        this.setHud(nearSpot ? `NEXT BURST - ${Math.ceil(Math.max(0, this.nextAt - this.game.time))} s` : '');
      }
      return;
    }

    this.elapsed += d;
    this.left -= d;
    this.joinCd = Math.max(0, this.joinCd - d);
    if (this.left <= 0) { this.end(); return; }
    this.game.frameBlips.push(this.blip);

    // Jet swings every frame (one rotation write); wet checks at 10 Hz.
    const a = this.jetAngle();
    this.jetPivot.rotation.y = Math.atan2(-Math.cos(a), Math.sin(a));
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      for (let i = 0; i < NEED; i++) {
        if (this.jetDist(i) < HIT_D && !this.wet[i]) {
          this.wet[i] = true;
          this.dryCount = Math.max(0, this.dryCount - 1);
          this.markers?.setColorAt(i, _c.setHex(_wet));
        }
      }
    }

    const near = this.nearestMarker();
    if (near >= 0 && !this.game.player.vehicle && !this.game.dead && this.joinCd <= 0) {
      const hit = this.jetDist(near) < HIT_D;
      (this.game as any).interact?.offer({
        id: 'sunset-west-burst-pipe-dry', x: this.mx[near], y: 1, z: this.mz[near], r: JOIN_R, priority: 6, hold: JOIN_HOLD,
        label: hit
          ? `Marker - jet is on it! Wait, -10 s if you hold now`
          : `Dry the marker - hold, +${PAY.petty} dollars (${this.dryCount}/${NEED} dry)`,
        act: () => this.dry(near),
      });
    }
    this.setHud(`BURST - ${Math.ceil(this.left)} s, ${this.dryCount}/${NEED} dry - wait for the jet to pass`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      left: Math.max(0, Math.round(this.left)), dry: this.dryCount,
      jetAngle: this.live ? +this.jetAngle().toFixed(2) : 0,
      nextIn: this.live ? 0 : Math.max(0, Math.round(this.nextAt - this.game.time)),
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.jetPivot.visible = false;
    this.hud?.remove();
    this.restRing?.remove();
    this.puddle?.remove();
    this.markers?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.pipeMesh?.geometry.dispose();
    this.jetMesh?.geometry.dispose();
    this.jetMat.dispose();
    delete (this.game as any).sunsetWestBurstPipe;
  }
}
