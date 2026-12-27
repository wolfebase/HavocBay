/**
 * S3929 - Palm Graffiti Crew, the blind-panel rebuild. The fun is: the
 * blind side is the panel - a panel only sprays while the guard light
 * sweeps the other way, so you work the light, not a panel list. One
 * offer starts a 150-second shift; tap to spray a panel only while the
 * beam is off it. A lit spray costs 10 s and raises heat; 6 blind
 * panels pay PAY.job and a full wall clears 25 heat. Stucco wall front
 * with a turquoise SPRAY neon sign, 6 paint panels in one merged mesh
 * and a real parked car at the kerb, on the east pavement of street
 * x = 410 (wall at x = 422, ground y 0, lanes free), Palm Flats sand,
 * coral and turquoise. The guard light sweeps and the wall lamp
 * breathes on one unique emissive material. 2 peds, 6 PropKit props.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 422, CZ = -60; // wall centre, on the pavement east of street x = 410
const WALL_X = 422, FRONT_X = 419.8; // crew stands 2.2 m in front of the wall
const LIGHT_X = 417.5; // guard light pole, west of the wall, beams east across it
const NEAR = 300;
const N = 6, PANEL_DZ = 2.2;
const DURATION = 150; // one shift, seconds
const SWEEP = 1.0; // guard light aims this far either side of straight east, radians
const SWEEP_SPEED = 0.85; // rad/s: a full sweep about every 7 s
const HALF = 0.35; // half-angle of the light beam, radians
const COLORS = [0xff3b6b, 0x2fd8ff, 0xffd23f, 0x9dff3a, 0xb44dff, 0xff7a1a];
const BREATH_IN = new THREE.Color(0x2fd8ff); // turquoise at full breath
const BREATH_OUT = new THREE.Color(0xff6b4a); // coral between breaths
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}
function panelZ(i: number) { return CZ - ((N - 1) / 2) * PANEL_DZ + i * PANEL_DZ; }
function angDiff(a: number, b: number): number { return Math.atan2(Math.sin(a - b), Math.cos(a - b)); }

export class PalmGraffitiCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b6b', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private painter: CharacterModel | null = null;
  private helper: CharacterModel | null = null;
  private lampMat: THREE.MeshStandardMaterial; // wall lamp + unpainted panels breathe together
  private beamMat: THREE.MeshBasicMaterial;
  private beam: THREE.Mesh | null = null;
  private head: THREE.Mesh | null = null;
  private wallMesh: THREE.Mesh | null = null;
  private panelMesh: THREE.Mesh | null = null; // painted tags, vertex colours
  private freshMesh: THREE.Mesh | null = null; // unpainted panels, breathing material
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private live = false;
  private elapsed = 0;
  private penalty = 0; // seconds lost to lit sprays
  private painted: boolean[] = new Array(N).fill(false);
  private aim = 0; // current guard-light aim, radians from straight east
  private breathVal = 0;
  private audioPos = new THREE.Vector3(CX, 1, CZ);

  constructor(private game: Game) {
    (game as any).palmGraffitiCrew = this;
    this.group.name = 'palm-graffiti-crew';
    game.gfx.scene.add(this.group);
    this.lampMat = mats.unique({ color: 0x14202a, emissive: 0xff6b4a, emissiveIntensity: 0.2, roughness: 0.6 });
    this.beamMat = mats.uniqueBasic({ color: 0xffe9a0, transparent: true, opacity: 0.22, depthWrite: false });
    this.buildWall();
    this.buildGuardLight();
    this.rebuildPanels();
    // At most 6 PropKit props: neon, lamp, floodlight, stall, desk, cones.
    props.add(this.group, 'neon', { x: 420.2, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'SPRAY', color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: 419.6, z: CZ - 7.5, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: 419.6, z: CZ + 7.5, rotY: -Math.PI / 2, color: 0x2fd8ff });
    props.add(this.group, 'stall', { x: 420.2, z: CZ + 4.8, rotY: -Math.PI / 2, text: 'PAINT', color: 0xff6b4a });
    props.add(this.group, 'desk', { x: 420.2, z: CZ - 4.8, rotY: -Math.PI / 2, text: 'TAGS', color: 0x2fd8ff });
    props.add(this.group, 'cones', { x: 419.6, z: CZ + 10.5, rotY: Math.PI / 2, color: 0xff7a1a });
    this.painter = new CharacterModel(MODELS.woman);
    this.painter.applyLook(randomLook('gang', true, () => 0.63));
    this.painter.object.position.set(FRONT_X + 1.2, 0, CZ);
    this.painter.object.rotation.y = Math.PI / 2;
    this.painter.whenReady.then(() => { if (!this.disposed) this.painter?.play('idle', 0); }).catch(() => {});
    this.group.add(this.painter.object);
    this.helper = new CharacterModel(MODELS.man);
    this.helper.applyLook(randomLook('worker', false, () => 0.29));
    this.helper.object.position.set(420.2, 0, CZ + 4.8);
    this.helper.object.rotation.y = Math.PI / 2;
    this.helper.whenReady.then(() => { if (!this.disposed) this.helper?.play('idle', 0); }).catch(() => {});
    this.group.add(this.helper.object);
    // Real parked car at the kerb, facing down the street (east side).
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(417.8, 0.9, CZ - 10), Math.PI, 0x2fd8ff);
    this.car.input.handbrake = true;
    this.ring = inst.add('ring', { x: CX - 1, y: 0.07, z: CZ, scale: 3, color: 0x2fd8ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private buildWall() {
    const parts: THREE.BufferGeometry[] = [];
    // Stucco wall front in Palm Flats sand with coral trim, turquoise rail.
    part(parts, new THREE.BoxGeometry(0.35, 2.7, 13.4), 0xe8d8b8, WALL_X, 1.35, CZ);
    part(parts, new THREE.BoxGeometry(0.5, 0.18, 13.8), 0x39424a, WALL_X, 2.78, CZ);
    part(parts, new THREE.BoxGeometry(0.55, 0.22, 13.8), 0xff6b4a, WALL_X, 0.11, CZ);
    part(parts, new THREE.BoxGeometry(0.15, 2.5, 0.3), 0xff6b4a, WALL_X - 0.22, 1.35, CZ - 6.6);
    part(parts, new THREE.BoxGeometry(0.15, 2.5, 0.3), 0xff6b4a, WALL_X - 0.22, 1.35, CZ + 6.6);
    part(parts, new THREE.BoxGeometry(0.08, 0.22, 13.0), 0x2fd8ff, WALL_X - 0.21, 2.42, CZ);
    // Guard light pole (its head is a separate mesh that sweeps).
    part(parts, new THREE.CylinderGeometry(0.06, 0.08, 2.8, 8), 0x39424a, LIGHT_X, 1.4, CZ);
    // Crew lamp pole (its bulb is a separate mesh on the breathing material).
    part(parts, new THREE.CylinderGeometry(0.06, 0.08, 2.6, 8), 0x39424a, FRONT_X, 1.3, CZ - 3.2);
    // Paint cart: table, cans and a handle, set back on the pavement.
    const cx = 420.2, cz = CZ + 1.6;
    part(parts, new THREE.BoxGeometry(1.4, 0.12, 0.8), 0x8a5a3a, cx, 0.85, cz);
    part(parts, new THREE.BoxGeometry(1.4, 0.5, 0.8), 0x2f4a5a, cx, 0.35, cz);
    part(parts, new THREE.BoxGeometry(0.08, 0.85, 0.08), 0x39424a, cx - 0.6, 0.42, cz - 0.32);
    part(parts, new THREE.BoxGeometry(0.08, 0.85, 0.08), 0x39424a, cx + 0.6, 0.42, cz - 0.32);
    part(parts, new THREE.BoxGeometry(0.08, 0.85, 0.08), 0x39424a, cx - 0.6, 0.42, cz + 0.32);
    part(parts, new THREE.BoxGeometry(0.08, 0.85, 0.08), 0x39424a, cx + 0.6, 0.42, cz + 0.32);
    part(parts, new THREE.BoxGeometry(0.7, 0.06, 0.06), 0x39424a, cx, 1.0, cz - 0.55);
    const canGeo = new THREE.CylinderGeometry(0.09, 0.09, 0.28, 8);
    part(parts, canGeo.clone(), 0xff3b6b, cx - 0.4, 1.05, cz - 0.15);
    part(parts, canGeo.clone(), 0x2fd8ff, cx - 0.05, 1.05, cz + 0.15);
    part(parts, canGeo.clone(), 0xffd23f, cx + 0.3, 1.05, cz - 0.15);
    part(parts, canGeo.clone(), 0x9dff3a, cx + 0.05, 1.05, cz + 0.15);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.wallMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    this.wallMesh.receiveShadow = true; this.wallMesh.castShadow = false;
    this.wallMesh.matrixAutoUpdate = false; this.wallMesh.updateMatrix();
    this.group.add(this.wallMesh);
    // Lamp bulb on the breathing material, so lamp and fresh panels breathe together.
    const bulbGeo = new THREE.BoxGeometry(0.22, 0.22, 0.22);
    this.myGeos.push(bulbGeo);
    const bulb = new THREE.Mesh(bulbGeo, this.lampMat);
    bulb.position.set(FRONT_X, 2.72, CZ - 3.2);
    bulb.matrixAutoUpdate = false; bulb.updateMatrix();
    this.group.add(bulb);
  }

  private buildGuardLight() {
    // Head: a short housing on the lamp material, rotating with the aim.
    const headGeo = new THREE.BoxGeometry(0.55, 0.28, 0.3);
    this.myGeos.push(headGeo);
    this.head = new THREE.Mesh(headGeo, this.lampMat);
    this.head.position.set(LIGHT_X, 2.85, CZ);
    this.head.castShadow = false;
    this.group.add(this.head);
    // Ground beam: a fan wedge pointing +x (toward the wall), yawed by the aim.
    const beamGeo = new THREE.CircleGeometry(9, 20, -HALF, HALF * 2).rotateX(-Math.PI / 2);
    this.myGeos.push(beamGeo);
    this.beam = new THREE.Mesh(beamGeo, this.beamMat);
    this.beam.position.set(LIGHT_X, 0.06, CZ);
    this.beam.renderOrder = 1;
    this.group.add(this.beam);
  }

  /** Painted tags as one merged vertex-colour mesh; unpainted panels as one
   *  merged mesh on the breathing material, so only the wall left to paint glows. */
  private rebuildPanels() {
    const done: THREE.BufferGeometry[] = [];
    const fresh: THREE.BufferGeometry[] = [];
    for (let i = 0; i < N; i++) {
      const z = panelZ(i);
      if (this.painted[i]) {
        part(done, new THREE.BoxGeometry(0.12, 2.0, 1.9), COLORS[i], WALL_X - 0.24, 1.12, z);
        part(done, new THREE.BoxGeometry(0.14, 0.1, 2.0), 0xd8dee3, WALL_X - 0.24, 2.17, z);
        part(done, new THREE.BoxGeometry(0.14, 0.1, 2.0), 0xd8dee3, WALL_X - 0.24, 0.07, z);
      } else {
        fresh.push(new THREE.BoxGeometry(0.12, 2.0, 1.9).translate(WALL_X - 0.24, 1.12, z).toNonIndexed());
      }
    }
    this.swapPanelMesh('panelMesh', done, mats.std({ vertexColors: true, roughness: 0.7 }));
    this.swapPanelMesh('freshMesh', fresh, this.lampMat);
  }

  private swapPanelMesh(key: 'panelMesh' | 'freshMesh', parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const old = this[key];
    if (old) {
      this.group.remove(old);
      this.myGeos = this.myGeos.filter((g) => g !== old.geometry);
      old.geometry.dispose();
    }
    if (!parts.length) { this[key] = null; return; }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this[key] = mesh;
    this.group.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** Public: the on-air test calls this with no arguments when debug().active is false. */
  start() {
    if (this.disposed || this.live) return;
    this.painted.fill(false);
    this.rebuildPanels();
    this.live = true;
    this.elapsed = 0;
    this.penalty = 0;
    this.game.hud.toast('BLIND SHIFT', `6 blind panels in ${DURATION} seconds - spray only while the light looks away`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: this.audioPos });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.setHud('');
    this.painted.fill(false);
    this.rebuildPanels();
  }

  busy(): boolean { return this.live; }

  private remaining(): number { return Math.max(0, DURATION - this.elapsed - this.penalty); }

  /** True while the guard light's beam is on this panel. */
  private isLit(i: number): boolean {
    const a = Math.atan2(panelZ(i) - CZ, WALL_X - 0.24 - LIGHT_X);
    return Math.abs(angDiff(a, this.aim)) < HALF;
  }

  private nearestUnpainted(px: number, pz: number): number {
    let best = -1, bd = 1e9;
    for (let i = 0; i < N; i++) {
      if (this.painted[i]) continue;
      const dz = panelZ(i) - pz;
      if (dz * dz < bd) { bd = dz * dz; best = i; }
    }
    void px;
    return best;
  }

  private sprayPanel(i: number) {
    if (!this.live || i < 0 || this.painted[i]) return;
    if (this.isLit(i)) {
      // Sprayed in the light: it costs 10 s and the guard phones it in.
      this.penalty += 10;
      this.game.wanted.addHeat(25);
      this.game.hud.toast('SPRAYED IN THE LIGHT', '-10 s and heat - wait until the beam sweeps away');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.audioPos });
      return;
    }
    this.painted[i] = true;
    this.rebuildPanels();
    const n = this.painted.reduce((a, b) => a + (b ? 1 : 0), 0);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'blind panel spray' });
    this.game.hud.toast(`BLIND PANEL ${n}/${N}`, `+${PAY.petty} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/drop_002.ogg', { volume: 0.5, position: this.audioPos });
    if (n === N) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'blind wall finished' });
      const w = this.game.wanted;
      if (w.heat > 0) { w.heat = Math.max(0, w.heat - 25); try { w.addHeat(0); } catch { /* refresh only */ } }
      this.game.hud.toast('FULL WALL BANKED', `+${PAY.job} dollars - 25 heat cleared`);
      this.stop();
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const d2 = dx * dx + dz * dz;
    this.group.visible = d2 < NEAR * NEAR;
    if (!this.group.visible) return;
    // The guard light sweeps east across the wall; the wall lamp breathes.
    this.aim = SWEEP * Math.sin(this.game.time * SWEEP_SPEED);
    if (this.beam) this.beam.rotation.y = -this.aim;
    if (this.head) this.head.rotation.y = -this.aim;
    this.breathVal = 0.5 + 0.5 * Math.sin(this.game.time * 2.2);
    this.lampMat.emissive.lerpColors(BREATH_OUT, BREATH_IN, this.breathVal);
    this.lampMat.emissiveIntensity = 0.15 + this.breathVal * 1.5;
    if (this.painter && d2 < 120 * 120) {
      if (this.live) {
        const i = this.nearestUnpainted(this.game.player.position.x, this.game.player.position.z);
        if (i >= 0) this.painter.object.position.set(FRONT_X + 1.2, 0, panelZ(i));
      } else this.painter.object.position.set(FRONT_X + 1.2, 0, CZ);
      this.painter.object.rotation.y = Math.PI / 2;
      this.painter.update(dt);
    }
    if (this.helper && d2 < 120 * 120) {
      this.helper.object.position.set(420.2, 0, CZ + 4.8);
      this.helper.object.rotation.y = Math.PI / 2;
      this.helper.update(dt);
    }
    if (this.live) {
      this.elapsed += dt;
      if (this.remaining() <= 0) {
        this.game.hud.toast('SHIFT OVER', 'The light wins this round');
        this.stop();
        return;
      }
      const n = this.painted.reduce((a, b) => a + (b ? 1 : 0), 0);
      const i = this.nearestUnpainted(this.game.player.position.x, this.game.player.position.z);
      const blind = i >= 0 && !this.isLit(i);
      this.setHud(`BLIND ${n}/${N} - ${Math.ceil(this.remaining())}s - ${blind ? 'SPRAY NOW' : 'WAIT FOR THE LIGHT'}`);
      this.game.frameBlips.push(this.blip);
    } else this.setHud('');
    const p = this.game.player.position;
    if ((p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) > 100 || this.game.player.vehicle || this.game.dead) return;
    if (this.live) {
      const i = this.nearestUnpainted(p.x, p.z);
      if (i < 0) return;
      const lit = this.isLit(i);
      (this.game as any).interact?.offer({
        id: 'palm-graffiti-spray', x: WALL_X - 1.2, y: 1, z: panelZ(i), r: 3.5, priority: 3,
        label: lit ? `Panel LIT - spray costs 10 s and heat` : `Spray blind panel - ${PAY.petty} dollars`,
        act: () => this.sprayPanel(i),
      });
    } else {
      (this.game as any).interact?.offer({
        id: 'palm-graffiti-start', x: CX - 1, y: 1, z: CZ, r: 6, priority: 2,
        label: `Start a blind shift - 6 panels, ${PAY.petty} dollars each`, act: () => this.start(),
      });
    }
  }

  debug() {
    const n = this.painted.reduce((a, b) => a + (b ? 1 : 0), 0);
    return { active: this.live, visible: this.group.visible, tagged: n, aim: Math.round(this.aim * 100) / 100, remaining: this.live ? Math.ceil(this.remaining()) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.ring?.remove();
    this.hud?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat.dispose();
    this.beamMat.dispose();
    delete (this.game as any).palmGraffitiCrew;
  }
}
