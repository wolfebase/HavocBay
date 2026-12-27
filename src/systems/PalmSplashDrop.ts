/**
 * S3936 Palm Splash Drop - the style pot.
 * The fun is: the pot is the gamble - every clean drop while the hose arc
 * sweeps over the pad grows the pot, so one more drop pays more, and one
 * dry drop loses it all. A 150-second show on the pavement east of street
 * x = 328 at (340, -452), Palm Flats, ground y 0, flat. Entry PAY.petty,
 * 6 clean drops bank PAY.gig, walking away early banks what was built.
 * A dry drop costs 10 s, raises heat and wipes the pot. At rest only the
 * SPLASH neon sign and one 2.5 m ring. Show spot: 329,2,-452,16,340,2,-452.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 340, CZ = -452; // hose base, on the pavement east of street x = 328
const FAR = 300; // skip all loops beyond this camera distance
const RUN_S = 150;
const NEED = 6;
const RANGE = 6.4; // hose arc lands this far south of the base
const PAD_Z = CZ - RANGE;
const CLEAN_R = 2.0;
const SWING = 0.45; // radians either side of straight ahead
const SWING_PERIOD = 6; // flips side every 3 s
const DRY_HEAT = 25;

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

const _sp = { x: CX, z: PAD_Z };
const _c = new THREE.Color();

export class PalmSplashDrop implements System {
  static anchor = { x: CX, z: CZ, r: 60 };

  // Two materials in this file: one shared vertex-colour material for every
  // solid part, and one unique emissive material for the front lamp.
  private solidMat = mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.35, emissive: 0x0a3a4a, emissiveIntensity: 0.6 });
  private lampMat = mats.unique({ color: 0x331111, emissive: 0xff5a4a, emissiveIntensity: 1.4 });
  private group = new THREE.Group();
  private liveGroup = new THREE.Group(); // hose front, pad, props, car: visible only while a show runs
  private hosePivot = new THREE.Group();
  private hoseGeo: THREE.BufferGeometry | null = null;
  private frontGeo: THREE.BufferGeometry | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private shown = true;
  private lastYaw = NaN;
  private lastSplashX = NaN;
  private lastSplashZ = NaN;
  private lastSplashScale = NaN;
  private lastOver = false;
  private restRing: InstHandle | null = null;
  private padRing: InstHandle | null = null;
  private splash: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private active = false;
  private disposed = false;
  private timeLeft = RUN_S;
  private swingT = 0;
  private drops = 0;
  private pot = 0;
  private flash = 0;
  private car: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private onDeath = () => { if (!this.disposed && this.active) this.end(false); };

  constructor(private game: Game) {
    (game as any).palmSplashDrop = this;
    this.group.name = 'palm-splash-drop';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);
    // At rest: only the SPLASH sign and one 2.5 m ring at (340, -452).
    props.add(this.group, 'neon', { x: CX + 2.8, y: 3.4, z: CZ, rotY: -Math.PI / 2, text: 'SPLASH', color: 0x35e0ff });
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0x35e0ff, owner: this.group });
    this.buildFront();
    this.buildHose();
    this.buildPad();
    this.buildProps();
    this.makePed();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7de8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', this.onDeath);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'palm-splash', name: 'SPLASH DROP', glyph: 'S', bg: '#0e7fa8',
        rows: () => [
          { t: this.active ? `Splash show - ${Math.ceil(this.timeLeft)}s left` : 'Splash Drop at Palm Flats', s: this.active ? `Drops ${this.drops}/${NEED} - pot ${this.pot} dollars` : `150 seconds - entry ${PAY.petty} dollars, 6 clean drops bank ${PAY.gig}`, c: '#35e0ff' },
          { t: this.active ? 'Drop on the pad' : 'Start the show', s: this.active ? 'Tap when the hose arc is over the pad' : 'The arc sweeps the pad - a dry drop loses the pot', act: () => { if (this.active) this.drop(); else this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, busy: this.busy(), drops: this.drops, pot: this.pot, timeLeft: Math.round(this.timeLeft) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** Merge already-tinted, world-space parts into one mesh on the given material. */
  private merged(parts: THREE.BufferGeometry[], parent: THREE.Object3D = this.liveGroup): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, this.solidMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
    return mesh;
  }

  /** Coral hose front facing the road (west): posts, beam, hose base and one lamp. */
  private buildFront() {
    const mesh = this.merged([
      part(new THREE.BoxGeometry(0.3, 3.1, 0.3), 0xff5a4a, CX - 2.2, 1.55, CZ + 2.6),
      part(new THREE.BoxGeometry(0.3, 3.1, 0.3), 0xff5a4a, CX - 2.2, 1.55, CZ - 2.6),
      part(new THREE.BoxGeometry(0.3, 0.3, 5.5), 0xff7a5a, CX - 2.2, 3.1, CZ),
      part(new THREE.BoxGeometry(0.55, 0.18, 0.55), 0x39424a, CX - 1.6, 0.09, CZ),
      part(new THREE.CylinderGeometry(0.5, 0.58, 0.16, 14), 0x1f6f8b, CX, 0.08, CZ),
      part(new THREE.TorusGeometry(0.4, 0.08, 8, 18).rotateX(Math.PI / 2), 0x2f9ec4, CX, 0.18, CZ),
      part(new THREE.BoxGeometry(0.7, 0.7, 0.7), 0x35e0ff, CX - 1.6, 2.6, CZ),
    ]);
    if (mesh) this.frontGeo = mesh.geometry;
    this.lampGeo = new THREE.BoxGeometry(0.22, 0.22, 1.4);
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(CX - 2.2, 3.28, CZ);
    lamp.castShadow = false;
    this.liveGroup.add(lamp);
  }

  /** The arcing hose: nozzle post and the jet arc in one merged mesh, pivot-local facing -z. */
  private buildHose() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.CylinderGeometry(0.14, 0.18, 1.15, 10), 0x9aa3ad, 0, 0.58, 0),
      part(new THREE.CylinderGeometry(0.16, 0.13, 0.34, 10), 0xff5a4a, 0, 1.22, 0),
      part(new THREE.BoxGeometry(0.34, 0.06, 0.34), 0x35e0ff, 0, 1.42, 0),
    ];
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 1.35, -0.1), new THREE.Vector3(0, 1.95, -1.6),
      new THREE.Vector3(0, 1.6, -3.4), new THREE.Vector3(0, 0.55, -5.2),
      new THREE.Vector3(0, 0.08, -RANGE),
    ]);
    parts.push(tint(new THREE.TubeGeometry(curve, 16, 0.07, 7).toNonIndexed(), 0x7de8ff));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.hoseGeo = geo;
    const mesh = new THREE.Mesh(geo, this.solidMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.hosePivot.position.set(CX, 0, CZ);
    this.hosePivot.add(mesh);
    this.liveGroup.add(this.hosePivot);
  }

  private buildPad() {
    this.padRing = inst.add('ring', { x: CX, y: 0.06, z: PAD_Z, scale: 2.2, color: 0x35e0ff, owner: this.liveGroup });
    this.padRing.setVisible(false);
    this.splash = inst.add('disc', { x: CX, y: 0.05, z: PAD_Z, scale: 1.2, color: 0x7de8ff, owner: this.liveGroup });
    this.splash.setVisible(false);
  }

  /** Run-only dressing: lamp, floodlight, stall, desk, cones - all on the pavement. */
  private buildProps() {
    props.add(this.liveGroup, 'lamp', { x: CX - 1.5, z: CZ + 5.5, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: CX + 3.5, z: CZ + 4.5, rotY: Math.PI, color: 0x2fe8d8 });
    props.add(this.liveGroup, 'stall', { x: CX + 4, z: CZ - 3.5, rotY: -Math.PI / 2, text: 'SPLASH', color: 0x35e0ff });
    props.add(this.liveGroup, 'desk', { x: CX - 2.5, z: CZ - 2.5, rotY: Math.PI / 2, text: 'DROP' });
    props.add(this.liveGroup, 'cones', { x: CX + 1.5, z: CZ - 9.5, rotY: Math.PI / 2, color: 0xff8c1a });
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.42));
      m.object.position.set(CX + 0.5, 0, CZ + 3);
      m.object.rotation.y = Math.PI; // lifeguard, facing the hose
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.ped = m;
    } catch { /* ped optional */ }
  }

  private spawnCar() {
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(336.2, 0.9, CZ - 2), 0, 0xff5a4a);
      if (v) { v.input.handbrake = true; this.car = v; }
    } catch { /* car optional */ }
  }

  private removeCar() {
    const v = this.car; this.car = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'splash drop entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.active = true;
    this.liveGroup.visible = true;
    this.timeLeft = RUN_S; this.swingT = 0; this.drops = 0; this.pot = 0; this.flash = 0;
    this.lastYaw = NaN; this.lastSplashX = NaN; this.lastOver = false;
    this.padRing?.setVisible(true);
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-splash-drop', text: 'Palm Splash Drop - drop only when the arc is on the pad' });
    this.game.hud.toast('SPLASH DROP!', `Tap to drop when the arc is on the pad - 6 clean drops bank ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() { this.end(false); }
  cancel() { this.end(false); }
  abort() { this.end(false); }

  private swing(): number {
    const p = (this.swingT % SWING_PERIOD) / SWING_PERIOD;
    return p < 0.5 ? -SWING + p * 4 * SWING : SWING - (p - 0.5) * 4 * SWING;
  }

  /** Current jet landing point, written into out. */
  private splashPoint(out: { x: number; z: number }) {
    const yaw = this.swing();
    out.x = CX - Math.sin(yaw) * RANGE;
    out.z = CZ - Math.cos(yaw) * RANGE;
  }

  /** Tap to drop: clean on the pad grows the pot, anywhere else loses it all. */
  drop() {
    if (!this.active) return;
    this.splashPoint(_sp);
    if (Math.hypot(_sp.x - CX, _sp.z - PAD_Z) <= CLEAN_R) {
      this.drops++;
      const target = Math.round(PAY.gig * this.drops / NEED);
      const gained = target - this.pot;
      this.pot = target; this.flash = 0.6;
      this.game.hud.toast(`CLEAN DROP ${this.drops}/${NEED}`, `Pot ${this.pot} dollars - one more pays more`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
      if (this.drops >= NEED) {
        this.game.hud.toast('POT BANKED!', `+${this.pot} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'palm-splash-drop', text: 'Six clean drops - pot banked' });
        this.end(true);
      }
    } else {
      this.drops = 0; this.pot = 0;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted.addHeat(DRY_HEAT); } catch { /* wanted optional */ }
      this.game.hud.toast('DRY DROP!', 'Pot lost - 10 s off and heat up');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
    }
  }

  /** End the show. bank = pay out the pot built so far. */
  private end(bank: boolean) {
    if (!this.active) return;
    this.active = false;
    this.liveGroup.visible = false;
    this.padRing?.setVisible(false);
    this.splash?.setVisible(false);
    this.removeCar();
    this.setHud('');
    if (bank && this.pot > 0) {
      this.game.bus.emit('cash', { amount: this.pot, reason: 'splash drop style pot' });
      this.game.hud.toast('POT BANKED!', `+${this.pot} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-splash-drop', text: 'Splash pot banked' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'palm-splash-drop', text: 'Splash show over' });
    }
    this.drops = 0; this.pot = 0;
  }

  private setShown(v: boolean) {
    if (v === this.shown) return;
    this.shown = v; this.group.visible = v;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > FAR * FAR;
    this.setShown(!camFar);
    if (camFar) { this.setHud(''); return; }
    this.step(Math.min(dt, 0.05), cam);
  }

  private step(d: number, cam: THREE.Vector3) {
    if (!this.active) {
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 6) {
        (this.game as any).interact?.offer({
          id: 'palm-splash-start', x: CX, y: 1, z: CZ, r: 6, priority: 8,
          label: `Start splash drop - 150s, entry ${PAY.petty} dollars, pot ${PAY.gig}`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.swingT += d;
    this.flash = Math.max(0, this.flash - d);
    this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 3) * 0.8 + this.flash * 2;
    const yaw = this.swing();
    if (Math.abs(yaw - this.lastYaw) > 1e-5) { this.lastYaw = yaw; this.hosePivot.rotation.y = yaw; }
    this.splashPoint(_sp);
    const over = Math.hypot(_sp.x - CX, _sp.z - PAD_Z) <= CLEAN_R;
    if (over !== this.lastOver) {
      this.lastOver = over;
      this.padRing?.setColor(over ? 0xff5a4a : 0x35e0ff);
    }
    if (this.splash) {
      const scale = 1.2 + this.flash * 1.4;
      if (Math.abs(_sp.x - this.lastSplashX) > 0.01 || Math.abs(_sp.z - this.lastSplashZ) > 0.01 || Math.abs(scale - this.lastSplashScale) > 0.01) {
        this.lastSplashX = _sp.x; this.lastSplashZ = _sp.z; this.lastSplashScale = scale;
        this.splash.set(_sp.x, 0.05, _sp.z, scale);
        this.splash.setVisible(true);
      }
    }
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120 && this.ped) { try { this.ped.update(d); } catch { /* clip loading */ } }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.end(true); return; }
    // Walking away early banks what was built.
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 12) { this.end(true); return; }
    this.game.frameBlips.push(this.blip);
    if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 6) {
      (this.game as any).interact?.offer({
        id: 'palm-splash-drop', x: CX, y: 1, z: CZ, r: 6, priority: 8,
        label: over ? `DROP! Arc is on the pad - ${this.drops}/${NEED}, pot ${this.pot}` : `Drop - ${this.drops}/${NEED}, pot ${this.pot} (wait for the arc)`,
        act: () => this.drop(),
      });
    }
    this.setHud(`SPLASH ${this.drops}/${NEED} - pot ${this.pot} - ${Math.ceil(this.timeLeft)}s - ${over ? 'ARC ON PAD - DROP!' : 'wait for arc'}`);
  }

  dispose() {
    this.disposed = true;
    this.end(false);
    this.liveGroup.visible = false;
    this.game.gfx.scene.remove(this.group);
    this.restRing?.remove(); this.restRing = null;
    this.padRing?.remove(); this.padRing = null;
    this.splash?.remove(); this.splash = null;
    this.ped = null;
    this.hoseGeo?.dispose(); this.hoseGeo = null;
    this.frontGeo?.dispose(); this.frontGeo = null;
    this.lampGeo?.dispose(); this.lampGeo = null;
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).palmSplashDrop;
  }
}
