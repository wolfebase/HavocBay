/**
 * S3605 - Palm Flats east: a film crew lights the x = 492 pavement.
 * The fun is: the light is the take - an extra only counts while the
 * floodlight is on them, so you hold on the light, not on the clapper.
 * A shoot auto-starts every 5 real minutes (60-90 s) at 504.5, -440, on
 * the pavement east of street x = 492 (ground y 0, lanes stay free).
 * Join as an extra and hold for 1 s in the crane's light patch for
 * PAY.petty; a dark hold costs a 10 s lockout. Six lit holds bank
 * PAY.job. At rest only a FILM sign and one ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type LookKind } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 504.5, CZ = -440; // pavement east of street x = 492, ground y 0
const BASE_X = 504.5, BASE_Z = -452; // crane pivot, north end of the set
const NEAR = 300;
const NEED = 6;
const FIRST_DELAY = 6, REPEAT_DELAY = 300; // 5 real minutes
const LIGHT_R = 3.2; // light-patch radius, metres
const ACCENT = 0xffcf6b;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const out = tint(g.toNonIndexed(), hex);
  out.rotateX(rx); out.rotateY(ry); out.rotateZ(rz); out.translate(x, y, z);
  return out;
}
function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}

export class PalmEastFilmCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private peds: CharacterModel[] = [];
  private car: Vehicle | null = null;
  private arm = new THREE.Group(); // rotating jib pivot
  private patch: THREE.Mesh | null = null;
  private cone: THREE.Mesh | null = null;
  private patchMat: THREE.Material | null = null;
  private coneMat: THREE.Material | null = null;
  private craneGeos: THREE.BufferGeometry[] = [];

  private live = false;
  private left = 0;
  private nextIn = FIRST_DELAY;
  private shootT = 0;
  private pollT = 0;
  private lit = false;
  private holds = 0;
  private banked = false;
  private penaltyT = 0;
  private targetX = CX;
  private targetZ = CZ;

  constructor(private game: Game) {
    (game as any).palmEastFilmCrew = this;
    this.group.name = 'palm-east-film-crew';
    this.liveGroup.name = 'palm-east-film-crew-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group, this.liveGroup);
    // At rest: one FILM sign and one ring only.
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'FILM', color: ACCENT });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: ACCENT, owner: this.group });
    this.buildCrane();
    props.add(this.liveGroup, 'lamp', { x: 505.5, z: -448, color: ACCENT });
    props.add(this.liveGroup, 'floodlight', { x: 503, z: -436, rotY: Math.PI, color: ACCENT });
    this.makePeds();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.live; }

  debug() {
    return {
      active: this.live, visible: this.group.visible, holds: this.holds, lit: this.lit,
      left: Math.max(0, Math.round(this.left)), nextIn: Math.round(this.nextIn),
      banked: this.banked, penalty: Math.round(this.penaltyT), busy: this.busy(),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildCrane() {
    const steel = 0x2f4a6b, dark = 0x1c2126, gold = 0xd8a83a, lamp = 0xfff2b0;
    const base: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(2.6, 0.5, 2.6), dark, BASE_X, 0.25, BASE_Z), // foot
      part(new THREE.BoxGeometry(0.4, 0.4, 3.4), steel, BASE_X, 0.3, BASE_Z + 1.4), // outrigger
      part(new THREE.BoxGeometry(0.4, 0.4, 3.4), steel, BASE_X, 0.3, BASE_Z - 1.4),
      part(new THREE.BoxGeometry(1.4, 1.1, 1.6), gold, BASE_X, 1.0, BASE_Z), // cab / counterweight block
      part(new THREE.BoxGeometry(0.5, 4.8, 0.5), steel, BASE_X, 3.6, BASE_Z), // mast
      part(new THREE.BoxGeometry(0.9, 0.35, 0.9), dark, BASE_X, 6.1, BASE_Z), // turntable
    ];
    const geo = merged(base);
    if (geo) {
      this.craneGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    // Rotating jib: boom + light head, one merged mesh.
    this.arm.position.set(BASE_X, 6.3, BASE_Z);
    const jib: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(0.28, 0.28, 9.2), steel, 0, 0, 4.6), // boom toward +z
      part(new THREE.BoxGeometry(0.2, 1.6, 0.2), steel, 0, -0.8, 1.2), // strut
      part(new THREE.BoxGeometry(0.2, 1.6, 0.2), steel, 0, -0.8, 8.0),
      part(new THREE.BoxGeometry(1.3, 0.7, 0.7), dark, 0, -0.4, 9.3, 0.45), // light head, tilted down
      part(new THREE.BoxGeometry(1.1, 0.5, 0.1), lamp, 0, -0.55, 9.55, 0.45), // lens face
      part(new THREE.BoxGeometry(0.9, 0.5, 0.9), gold, 0, -0.3, -0.9), // counterweight
    ];
    const jgeo = merged(jib);
    if (jgeo) {
      this.craneGeos.push(jgeo);
      const mesh = new THREE.Mesh(jgeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      mesh.castShadow = false;
      this.arm.add(mesh);
    }
    this.liveGroup.add(this.arm);
    // Light patch on the ground + a translucent beam from the head.
    this.patchMat = mats.uniqueBasic({ color: 0xffe98a, transparent: true, opacity: 0.35, depthWrite: false });
    this.patch = new THREE.Mesh(new THREE.CircleGeometry(LIGHT_R, 24).rotateX(-Math.PI / 2), this.patchMat);
    this.patch.position.set(CX, 0.07, CZ);
    this.liveGroup.add(this.patch);
    this.coneMat = mats.uniqueBasic({ color: 0xffe98a, transparent: true, opacity: 0.09, depthWrite: false, side: THREE.DoubleSide });
    this.cone = new THREE.Mesh(new THREE.ConeGeometry(LIGHT_R, 6.5, 16, 1, true), this.coneMat);
    this.liveGroup.add(this.cone);
  }

  private makePeds() {
    const defs: { model: string; x: number; z: number; kind: LookKind; female: boolean; seed: number }[] = [
      { model: 'woman', x: 503, z: -444, kind: 'business', female: true, seed: 0.21 },
      { model: 'man', x: 505.5, z: -442, kind: 'worker', female: false, seed: 0.47 },
      { model: 'woman', x: 503.2, z: -437, kind: 'casual', female: true, seed: 0.73 },
      { model: 'man', x: 505.8, z: -435.5, kind: 'casual', female: false, seed: 0.91 },
    ];
    for (const d of defs) {
      try {
        const m = new CharacterModel(MODELS[d.model]);
        m.applyLook(randomLook(d.kind, d.female, () => d.seed));
        m.object.position.set(d.x, 0, d.z);
        m.object.rotation.y = -Math.PI / 2; // facing the street / camera
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.liveGroup.add(m.object);
        this.peds.push(m);
      } catch { /* ped optional */ }
    }
  }

  start() { if (!this.disposed && !this.live) this.begin(); }
  stop() { this.end(false); }
  cancel() { this.end(false); }

  private begin() {
    this.live = true;
    this.left = 60 + Math.floor(Math.random() * 31);
    this.shootT = 0; this.pollT = 0;
    this.holds = 0; this.banked = false; this.penaltyT = 0; this.lit = false;
    this.liveGroup.visible = true;
    this.ring.setColor(0xffe98a);
    this.removeCar(); // clear any car left by a previous shoot before spawning a fresh one
    if ('sedan' in VEHICLE_SPECS) {
      try {
        this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX, 0.9, -456), 0, 0x8a2a35);
        this.car.input.handbrake = true;
      } catch { this.car = null; }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-east-film-crew', text: 'Film shoot on the pavement - hold in the light' });
    this.game.hud.toast('ACTION!', 'Hold in the crane light - dark holds cost 10 s');
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private end(done: boolean) {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.removeCar();
    this.ring.setColor(ACCENT);
    this.nextIn = REPEAT_DELAY;
    this.setHud('');
    if (done) this.game.bus.emit('mission', { kind: 'pass', id: 'palm-east-film-crew', text: 'Six lit holds' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'palm-east-film-crew', text: 'Shoot wrapped' });
  }

  /** The light patch sweeps the pavement; the player is lit when inside it. */
  private sweep(t: number) {
    this.targetX = CX + Math.cos(t * 0.35) * 1.6;
    this.targetZ = CZ + Math.sin(t * 0.5) * 11;
  }
  private inLight(): boolean {
    const p = this.game.player.position;
    return (p.x - this.targetX) ** 2 + (p.z - this.targetZ) ** 2 < LIGHT_R * LIGHT_R;
  }

  private work() {
    if (!this.live || this.penaltyT > 0 || this.game.dead || this.game.player.vehicle) return;
    if (!this.inLight()) {
      this.penaltyT = 10;
      this.game.hud.toast('DARK HOLD!', 'The light was not on you - 10 s lockout');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      return;
    }
    this.holds++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lit hold on the Palm East film shoot' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.targetX, 1, this.targetZ) });
    if (this.holds >= NEED && !this.banked) {
      this.banked = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six lit holds on the Palm East film shoot' });
      this.game.hud.toast('SHOOT BANKED!', `+${PAY.job} dollars - six lit holds`);
      this.end(true);
      return;
    }
    this.game.hud.toast(`LIT HOLD ${this.holds}/${NEED}`, `+${PAY.petty} dollars - stay in the light`);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    this.liveGroup.visible = this.live && !far;
    if (far) { this.setHud(''); return; }
    if (!this.live) {
      this.liveGroup.visible = false; // at rest: only the FILM sign and the ring
      this.nextIn -= d;
      if (this.nextIn <= 0 && !this.game.dead) this.begin();
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) this.setHud(`NEXT SHOOT - ${Math.ceil(Math.max(0, this.nextIn))} s`);
      else this.setHud('');
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.end(false); return; }
    this.shootT += d;
    this.penaltyT = Math.max(0, this.penaltyT - d);
    this.sweep(this.shootT);
    // Light check at 10 Hz only while live.
    this.pollT += d;
    if (this.pollT >= 0.1) {
      this.pollT -= 0.1;
      this.lit = this.inLight();
    }
    // Crane swings its head toward the light patch.
    this.arm.rotation.y = Math.atan2(this.targetX - BASE_X, this.targetZ - BASE_Z);
    if (this.patch) this.patch.position.set(this.targetX, 0.07, this.targetZ);
    if (this.cone) {
      this.cone.position.set((this.targetX + BASE_X) / 2, 3.3, (this.targetZ + BASE_Z) / 2);
      this.cone.rotation.y = this.arm.rotation.y;
    }
    this.game.frameBlips.push(this.blip);
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      for (const m of this.peds) { try { m.update(d); } catch { /* clip loading */ } }
    }
    const p = this.game.player.position;
    const inPatch = (p.x - this.targetX) ** 2 + (p.z - this.targetZ) ** 2 < LIGHT_R * LIGHT_R;
    if (this.penaltyT <= 0 && !this.game.player.vehicle && !this.game.dead && inPatch) {
      (this.game as any).interact?.offer({
        id: 'palm-east-film-hold', x: this.targetX, y: 1, z: this.targetZ, r: LIGHT_R, priority: 8, hold: 1,
        label: `Hold in the light - +${PAY.petty} dollars (${this.holds}/${NEED})`,
        act: () => this.work(),
      });
    }
    this.setHud(this.penaltyT > 0
      ? `DARK HOLD - lockout ${Math.ceil(this.penaltyT)} s, ${this.holds}/${NEED}`
      : `${this.lit ? 'LIGHT ON YOU' : 'CHASE THE LIGHT'} - hold ${this.holds}/${NEED}, ${Math.ceil(this.left)} s`);
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.liveGroup.visible = false;
    this.removeCar();
    this.hud?.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group, this.liveGroup);
    for (const g of this.craneGeos) g.dispose();
    this.craneGeos.length = 0;
    this.patch?.geometry.dispose();
    this.cone?.geometry.dispose();
    (this.patchMat as THREE.Material | null)?.dispose();
    (this.coneMat as THREE.Material | null)?.dispose();
    this.peds.length = 0;
    delete (this.game as any).palmEastFilmCrew;
  }
}
