import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Neon Kerbside Flash - the gaze is the shutter. A passer-by stands at the
// pose ring with his back to the lens, then turns and looks into it. Flash
// only while he looks: a clean flash pays PAY.petty, a back-turned flash
// costs 10 s. 120 s, 6 clean flashes bank PAY.job. One merged shopfront +
// tripod + backdrop, one parked car, two peds, one ring at rest.
const CX = 176, CZ = -228; // pavement east of the x = 164 road, ground y 0
const NEAR = 300;
const NEED = 6, DUR = 120, MISS_COST = 10, COOLDOWN = 1.2;
const PHOT_X = 173.2, PHOT_Z = -228, POSE_X = 176, POSE_Z = -228, BD_X = 179.2;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); if (n.hasAttribute('uv')) n.deleteAttribute('uv'); return n; }
  if (g.hasAttribute('uv')) g.deleteAttribute('uv');
  return g;
}

export class NeonKerbsideFlash implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private clean = 0;
  private flashMesh: THREE.Mesh | null = null;
  private flashMat: THREE.MeshBasicMaterial | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private pulse = 0;
  private cooldown = 0;
  private ring: InstHandle | null = null;
  private ringLooking = false;
  private ped: CharacterModel | null = null;
  private passer: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private gazeT = 1.5; // seconds left in current gaze phase
  private gazeIn = false; // true while turning into / holding the lens
  private looking = false;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  constructor(private game: Game) {
    (game as any).neonKerbsideFlash = this;
    this.group.name = 'neon-kerbside-flash';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: POSE_X, y: 0.06, z: POSE_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'neonkerbsideflash', name: 'FLASH', glyph: 'F', bg: '#b03a9e',
        rows: () => [{ t: 'Kerbside Flash', s: this.active ? `${this.clean}/${NEED} clean - ${Math.ceil(this.timeLeft)}s left` : `Flash on the gaze - ${NEED} clean pay ${PAY.job}`, act: () => this.start() }],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // Shopfront: one merged dark facade east of the pose ring, pink neon
    // FLASHPHOT facing the road, tripod camera, backdrop, flash lamp.
    const parts: THREE.BufferGeometry[] = [];
    const box = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = tint(flat(new THREE.BoxGeometry(w, h, d)), hex);
      if (ry) g.rotateY(ry);
      parts.push(g.translate(x, y, z));
    };
    // Shopfront wall (thin, at x 180.6) with cyan and warm-white trim.
    box(0x141821, 0.24, 5.2, 11, 180.6, 2.6, CZ);
    box(0x35e0ff, 0.3, 0.14, 11.1, 180.4, 5.2, CZ);
    box(0xffe6b8, 0.3, 0.14, 11.1, 180.4, 0.14, CZ);
    box(0x232a38, 0.16, 2.8, 3.4, 180.42, 1.4, CZ - 3.4); // dark window
    box(0x232a38, 0.16, 2.8, 3.4, 180.42, 1.4, CZ + 3.4);
    // Backdrop board facing -x (towards the lens).
    box(0x1c2432, 0.16, 3.2, 4.6, BD_X, 1.6, CZ);
    box(0xff2d95, 0.2, 0.16, 4.7, BD_X - 0.04, 3.28, CZ);
    box(0x35e0ff, 0.2, 0.16, 4.7, BD_X - 0.04, 0.12, CZ);
    box(0x39404c, 0.3, 0.3, 0.3, BD_X, 0.15, CZ - 1.9);
    box(0x39404c, 0.3, 0.3, 0.3, BD_X, 0.15, CZ + 1.9);
    // Tripod: three legs + head + camera body at 174.6, -228.
    box(0x22262e, 0.09, 1.5, 0.09, 174.6, 0.72, -228.55, 0.5);
    box(0x22262e, 0.09, 1.5, 0.09, 174.6, 0.72, -227.45, -0.5);
    box(0x22262e, 0.09, 1.5, 0.09, 174.9, 0.72, -228, 0);
    box(0x39404c, 0.34, 0.22, 0.34, 174.6, 1.62, -228);
    box(0x11151d, 0.62, 0.42, 0.34, 174.6, 1.82, -228); // camera body
    box(0x35e0ff, 0.3, 0.14, 0.36, 174.25, 1.82, -228); // lens front
    box(0xff2d95, 0.12, 0.12, 0.12, 174.6, 2.1, -228); // flash shoe
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // Flash lamp on the shoe: one unique emissive material, pulsed on a flash.
    this.lampMat = mats.unique({ color: 0x111111, emissive: 0xffffff, emissiveIntensity: 0.15, roughness: 0.4 });
    const lampGeo = new THREE.BoxGeometry(0.22, 0.14, 0.22);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(174.6, 2.24, -228); lamp.castShadow = false;
    this.group.add(lamp);
    // Flash sheet on the lens front, opacity follows the pulse.
    this.flashMat = mats.uniqueBasic({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false });
    const bulbGeo = new THREE.CircleGeometry(0.55, 14);
    this.geos.push(bulbGeo);
    this.flashMesh = new THREE.Mesh(bulbGeo, this.flashMat);
    this.flashMesh.position.set(174.14, 1.82, -228);
    this.flashMesh.rotation.y = -Math.PI / 2;
    this.group.add(this.flashMesh);
    // Six PropKit props: neon, sign, lamp, floodlight, barrier, cones.
    props.add(this.group, 'neon', { x: 180.35, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'FLASHPHOT', color: 0xff2d95 });
    props.add(this.group, 'sign', { x: 179.6, z: CZ + 5.2, rotY: -Math.PI / 2, text: 'FLASHPHOT\nGAZE FLASH', color: 0xff2d95 });
    props.add(this.group, 'lamp', { x: 179.6, z: CZ - 5.2 });
    props.add(this.group, 'floodlight', { x: 179.6, z: CZ - 4.2, rotY: -Math.PI / 2, color: 0xffe6b8 });
    props.add(this.group, 'barrier', { x: 175.6, z: CZ + 3.4, rotY: 0.15, color: 0xff2d95 });
    props.add(this.group, 'cones', { x: 175.2, z: CZ - 3.4, rotY: Math.PI / 2 });
    // Photographer behind the tripod, facing the pose spot (+x).
    try {
      this.ped = new CharacterModel(MODELS.man);
      this.ped.applyLook(randomLook('casual', false, () => 0.3));
      this.ped.object.position.set(PHOT_X, 0, PHOT_Z);
      this.ped.object.rotation.y = Math.PI / 2;
      this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
      this.group.add(this.ped.object);
    } catch { this.ped = null; }
    // Passer-by in the pose ring, back to the lens (+x) until the gaze turns.
    try {
      this.passer = new CharacterModel(MODELS.woman);
      this.passer.applyLook(randomLook('casual', true, () => 0.55));
      this.passer.object.position.set(POSE_X, 0, POSE_Z);
      this.passer.object.rotation.y = Math.PI / 2;
      this.passer.whenReady.then(() => this.passer?.play('idle', 0)).catch(() => {});
      this.group.add(this.passer.object);
    } catch { this.passer = null; }
    // Real parked car in the kerb bay, 6.5 m east of the x = 164 centre line.
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
      if (kind) {
        this.car = this.game.spawnVehicle(kind, new THREE.Vector3(170.5, 0.9, -228), Math.PI / 2, 0xff2d95);
        this.car.input.handbrake = true;
      }
    } catch { this.car = null; }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.clean = 0;
    this.timeLeft = DUR;
    this.cooldown = 0;
    this.gazeT = 1.2; // first turn comes quickly
    this.gazeIn = false;
    if (this.ped) { try { this.ped.play('idle', 0.2); } catch { /* not ready yet */ } }
    if (this.passer) { try { this.passer.play('idle', 0.2); } catch { /* not ready yet */ } }
    this.game.hud.toast('GAZE FLASH', `Flash only while she looks - ${NEED} clean bank ${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-kerbside-flash', text: 'Gaze Flash shoot' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    if (this.flashMat) this.flashMat.opacity = 0;
    if (this.lampMat) this.lampMat.emissiveIntensity = 0.15;
    this.setHud('');
  }

  busy() { return this.active; }

  // The gaze is the shutter: pay only while the passer-by looks into the lens.
  private flash() {
    if (!this.active || this.disposed || this.cooldown > 0) return;
    this.cooldown = COOLDOWN;
    this.pulse = 1;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1.8, CZ) });
    if (this.looking) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'gaze flash' });
      this.game.hud.toast('CLEAN FLASH', `${this.clean}/${NEED} - +${PAY.petty} dollars`);
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'kerbside shoot' });
        this.game.hud.toast('SHOOT BANKED', `+${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'neon-kerbside-flash' });
        this.stop();
      }
    } else {
      this.timeLeft -= MISS_COST;
      this.game.hud.toast('BACK TURNED', `Flashing her back costs ${MISS_COST} s`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // Gaze cycle: turn away 2-3 s, turn into the lens 2.5-3.5 s. Ease yaw
    // from +x (back to lens) to -x (looking into it) and back.
    this.gazeT -= d;
    if (this.gazeT <= 0) {
      this.gazeIn = !this.gazeIn;
      this.gazeT = this.gazeIn ? 2.5 + Math.random() * 1 : 2 + Math.random() * 1;
    }
    if (this.passer) {
      const want = this.gazeIn ? -Math.PI / 2 : Math.PI / 2;
      let off = want - this.passer.object.rotation.y;
      off = Math.atan2(Math.sin(off), Math.cos(off));
      this.passer.object.rotation.y += off * Math.min(1, d * 4);
      try { this.passer.update(d); } catch { /* anim not ready */ }
    }
    if (this.ped) { try { this.ped.update(d); } catch { /* anim not ready */ } }
    this.looking = this.gazeIn && this.passer !== null && Math.abs(Math.atan2(Math.sin(-Math.PI / 2 - this.passer.object.rotation.y), Math.cos(-Math.PI / 2 - this.passer.object.rotation.y))) < 0.4;
    if (this.looking !== this.ringLooking && this.ring) {
      this.ringLooking = this.looking;
      this.ring.setColor(this.looking ? 0xff2d95 : 0xffd23f);
    }
    // Lamp pulse: burst on a flash, idle breathing while she looks.
    this.pulse = Math.max(0, this.pulse - d * 3.5);
    if (this.flashMat) this.flashMat.opacity = this.pulse * 0.9;
    if (this.lampMat) this.lampMat.emissiveIntensity = 0.15 + this.pulse * 4 + (this.looking && this.active ? 0.25 + Math.sin(this.game.time * 5) * 0.15 : 0);
    const p = this.game.player.position;
    const nearSpot = !this.game.player.vehicle && !this.game.dead && (p.x - POSE_X) ** 2 + (p.z - POSE_Z) ** 2 < 49;
    if (!this.active) {
      if (nearSpot) {
        (this.game as any).interact?.offer({
          id: 'neon-kerbside-flash-start', x: POSE_X, y: 1, z: POSE_Z, r: 6, priority: 5,
          label: `Start Gaze Flash - ${NEED} clean pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.game.frameBlips.push(this.blip);
        this.setHud('Flash only while she looks into the lens');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    this.cooldown = Math.max(0, this.cooldown - d);
    if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'neon-kerbside-flash' }); this.stop(); return; }
    if (nearSpot) {
      (this.game as any).interact?.offer({
        id: 'neon-kerbside-flash-flash', x: POSE_X, y: 1, z: POSE_Z, r: 6, priority: 6,
        label: this.looking ? `FLASH! She is looking - ${this.clean}/${NEED}` : `Flash - wait for the gaze (${this.clean}/${NEED})`,
        act: () => this.flash(),
      });
      this.game.frameBlips.push(this.blip);
    }
    this.setHud(`${this.looking ? 'SHE IS LOOKING - FLASH!' : 'GAZE FLASH'} ${this.clean}/${NEED} - ${Math.ceil(this.timeLeft)}s left`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, timeLeft: Math.ceil(this.timeLeft), looking: this.looking, gazeIn: this.gazeIn };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    if (this.flashMat) this.flashMat.dispose();
    if (this.lampMat) this.lampMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).neonKerbsideFlash;
  }
}
