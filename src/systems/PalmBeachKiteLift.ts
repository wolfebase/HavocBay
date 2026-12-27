/**
 * S4117 - The Palm Beach Kite Lift. The wind is the winch: a kite only lifts the
 * sand buggy while the beach wind holds, so fly on the gust and set it down
 * before the lull. One offer starts a 3-minute session for PAY.petty; lifting
 * in a lull costs 10 s and 15 heat; each clean lift clears 25 heat and six
 * clean lifts pay PAY.gig. Static rig + kite, one kiter, one spawned buggy.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 260, CZ = 448;
const RAIL_X0 = 252, RAIL_X1 = 268;
const LIFT_H = 6.5, NEED = 6, RUN = 180;
const CYCLE = 30, HOLD = 18, NEAR = 300;
const SAND = 0xe8cf9a, CORAL = 0xff6a5c, TURQ = 0x2fd8c8, DARK = 0x2b3a42;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

export class PalmBeachKiteLift implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private disposed = false;
  private live = false;
  private mode = 0; // 0 ground, 1 rising, 2 held aloft, 3 lowering
  private height = 0;
  private clean = 0;
  private timeLeft = 0;
  private holding = true;
  private cycleStart = 0;
  private windAcc = 0;
  private lastHold: boolean | null = null;
  private buggy: Vehicle | null = null;
  private kite: THREE.Mesh | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private kiter: CharacterModel | null = null;
  private ring: InstHandle | null = null;
  private tether: InstHandle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private lastKiteX = 1e9;
  private lastKiteY = 1e9;
  private lastKiteZ = 1e9;
  private lastBuggyH = -1;

  constructor(private game: Game) {
    (game as any).palmBeachKiteLift = this;
    this.group.name = 'palm-beach-kite-lift';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.kiter = new CharacterModel(MODELS.man);
    this.kiter.applyLook(randomLook('beach', false, () => 0.41));
    this.kiter.object.position.set(263, 0, 452.5);
    this.kiter.object.rotation.y = Math.PI;
    this.kiter.whenReady.then(() => { if (!this.disposed) this.kiter?.play('idle', 0); }).catch(() => {});
    this.group.add(this.kiter.object);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: CORAL, owner: this.group });
    this.tether = inst.add('beam', { x: CX, y: 1.2, z: CZ, sy: 3, color: TURQ, owner: this.group });
    this.tether.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'kitelift', name: 'KITE LIFT', glyph: 'K', bg: '#1f8f86',
        rows: () => [
          { t: 'Palm Beach Kite Lift', s: this.live ? `${this.clean}/${NEED} clean - ${this.holding ? 'wind holding' : 'lull'}` : `${PAY.petty} dollars, 6 clean lifts pay ${PAY.gig} dollars`, c: '#2fd8c8' },
          { t: this.live ? 'Lift is live' : 'Start a lift', s: this.live ? 'Tap to lift on the gust, set down before the lull' : 'Wind is the winch - no winch timer', act: () => { if (!this.live) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    // lift rail: two rails, deck strip, feet and winch housing
    part(new THREE.BoxGeometry(RAIL_X1 - RAIL_X0, 0.22, 0.3), CORAL, (RAIL_X0 + RAIL_X1) / 2, 0.18, CZ - 0.9);
    part(new THREE.BoxGeometry(RAIL_X1 - RAIL_X0, 0.22, 0.3), CORAL, (RAIL_X0 + RAIL_X1) / 2, 0.18, CZ + 0.9);
    part(new THREE.BoxGeometry(RAIL_X1 - RAIL_X0, 0.07, 2.6), SAND, (RAIL_X0 + RAIL_X1) / 2, 0.04, CZ);
    for (const fx of [RAIL_X0, RAIL_X1]) {
      part(new THREE.BoxGeometry(0.5, 0.4, 3.2), DARK, fx, 0.2, CZ);
      part(new THREE.BoxGeometry(0.34, 0.9, 0.34), DARK, fx, 0.65, CZ - 1.1, 0, 0, 0.15);
      part(new THREE.BoxGeometry(0.34, 0.9, 0.34), DARK, fx, 0.65, CZ + 1.1, 0, 0, -0.15);
    }
    // kite rig front: mast, crossarm, bracing and winch drum
    part(new THREE.BoxGeometry(0.32, 10, 0.32), TURQ, CX, 5, CZ - 2.6);
    part(new THREE.BoxGeometry(0.32, 10, 0.32), TURQ, CX - 2.6, 5, CZ - 2.6);
    part(new THREE.BoxGeometry(3.6, 0.24, 0.24), CORAL, CX - 1.3, 9.6, CZ - 2.6);
    part(new THREE.BoxGeometry(0.14, 0.14, 0.14), DARK, CX - 1.3, 5.2, CZ - 2.6, 0, 0, 0.7);
    part(new THREE.BoxGeometry(0.9, 1.1, 0.9), DARK, CX + 1.4, 0.55, CZ - 2.6);
    part(new THREE.CylinderGeometry(0.32, 0.32, 0.5, 12), CORAL, CX + 1.4, 1.35, CZ - 2.6, Math.PI / 2);
    const rigGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (rigGeo) {
      this.myGeos.push(rigGeo);
      const mesh = new THREE.Mesh(rigGeo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // wind lamp: one unique emissive material on the mast
    const lampGeo = new THREE.SphereGeometry(0.36, 12, 10);
    this.myGeos.push(lampGeo);
    this.lampMat = mats.unique({ color: 0x0c2a30, emissive: TURQ, emissiveIntensity: 1.4, roughness: 0.4 });
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX - 2.6, 8.3, CZ - 2.6);
    lamp.castShadow = false;
    this.group.add(lamp);
    // kite: coral sail over a turquoise belly sail, parked against the rig when idle
    const kparts: THREE.BufferGeometry[] = [];
    const kpart = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      kparts.push(tint(g, hex));
    };
    kpart(new THREE.BoxGeometry(3.4, 0.12, 2.4), CORAL, 0, 0, 0);
    kpart(new THREE.BoxGeometry(2.3, 0.12, 1.5), TURQ, 0, -0.18, 0);
    kpart(new THREE.BoxGeometry(3.6, 0.1, 0.12), DARK, 0, 0.12, 1.25);
    kpart(new THREE.BoxGeometry(0.12, 0.1, 2.6), DARK, 0, 0.12, 0);
    const kiteGeo = mergeGeometries(kparts, false);
    kparts.forEach((g) => g.dispose());
    if (kiteGeo) {
      this.myGeos.push(kiteGeo);
      this.kite = new THREE.Mesh(kiteGeo, mats.std({ vertexColors: true, roughness: 0.85 }));
      this.kite.castShadow = false;
      this.kite.position.set(CX - 2.6, 1.5, CZ - 1.4);
      this.kite.rotation.set(0.35, 0.4, 0.25);
      this.group.add(this.kite);
    }
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 7.4, text: 'KITE', color: TURQ });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 5 });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ + 5, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX - 1.5, z: CZ - 2, rotY: Math.PI / 2 });
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'palm beach kite lift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to rig the kite`);
      return;
    }
    this.live = true; this.mode = 0; this.height = 0; this.clean = 0;
    this.timeLeft = RUN; this.cycleStart = this.game.time; this.holding = true; this.lastHold = null;
    this.buggy = null;
    if (typeof (this.game as any).spawnVehicle === 'function') {
      const kind = 'suv' in VEHICLE_SPECS ? 'suv' : 'sedan';
      this.buggy = (this.game as any).spawnVehicle(kind, new THREE.Vector3(RAIL_X0, 0.9, CZ), 0, CORAL) as Vehicle;
      this.buggy.input.handbrake = true; this.buggy.input.throttle = 0; this.buggy.input.steer = 0;
    }
    this.lastBuggyH = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-beach-kite-lift', text: `Kite lift: ${NEED} clean lifts pay ${PAY.gig} dollars` });
    this.game.hud.toast('KITE LIFT', 'The wind is the winch - tap to lift on a gust');
  }

  stop(success = false) {
    if (!this.live) { this.mode = 0; this.height = 0; this.clearBuggy(); this.tether?.setVisible(false); return; }
    this.live = false; this.mode = 0; this.height = 0;
    if (success) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'palm-beach-kite-lift', text: `${NEED} clean lifts - +${PAY.gig} dollars` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'palm-beach-kite-lift', text: `Kite lift ended - ${this.clean}/${NEED} clean` });
    }
    this.clearBuggy();
    this.tether?.setVisible(false);
    this.setHud('');
  }

  private clearBuggy() {
    if (this.buggy && !this.buggy.destroyed && this.game.player.vehicle !== this.buggy) {
      try { this.game.removeVehicle(this.buggy); } catch { /* gone */ }
    }
    this.buggy = null;
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ }
  }

  private tryLift() {
    if (!this.live || this.mode !== 0) return;
    if (this.holding) {
      this.mode = 1;
      this.game.hud.toast('KITE UP', 'Buggy lifting - set it down before the lull');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4, position: { x: CX, y: 1, z: CZ } }); } catch { /* audio optional */ }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.addHeat(15);
      this.game.hud.toast('LULL LIFT', '-10 s and +15 heat - wait for the wind');
    }
  }

  private setDown() {
    if (!this.live || this.mode === 0 || this.mode === 3) return;
    this.mode = 3;
    this.game.hud.toast('SETTING DOWN', 'Gently down the rail');
  }

  private landClean() {
    this.mode = 0; this.height = 0; this.clean++;
    this.addHeat(-25);
    this.game.hud.toast(`CLEAN LIFT ${this.clean}/${NEED}`, '25 heat cleared');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: { x: CX, y: 1, z: CZ } }); } catch { /* audio optional */ }
    if (this.clean >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'palm beach kite lift - 6 clean lifts' });
      this.game.hud.toast('KITE LIFT DONE', `+${PAY.gig} dollars - six clean lifts`);
      this.stop(true);
    }
  }

  private landRough() {
    this.mode = 0; this.height = 0;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.addHeat(15);
    this.game.hud.toast('LULL LANDING', '-10 s and +15 heat - set it down on a gust');
  }

  private sampleWind() {
    const cycleT = (this.game.time - this.cycleStart) % CYCLE;
    const w = (this.game as any).weather?.wind;
    const ws = w ? Math.hypot(w.x ?? 0, w.z ?? 0) : 0;
    this.holding = cycleT < HOLD || ws > 8.5;
    if (this.holding !== this.lastHold) {
      this.lastHold = this.holding;
      if (this.lampMat) this.lampMat.emissive.setHex(this.holding ? TURQ : 0xff4433);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    this.group.visible = dxc * dxc + dzc * dzc <= NEAR * NEAR;
    if (!this.group.visible) return;
    this.frameBlips();
    if (this.live) {
      this.windAcc += d;
      if (this.windAcc >= 0.1) { this.windAcc = 0; this.sampleWind(); }
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('TIME UP', `${this.clean}/${NEED} clean lifts`); this.stop(); }
      else { this.stepLift(d); this.offerLive(); }
    } else {
      this.offerStart();
    }
    this.poseKite(d);
    if (this.kiter && dxc * dxc + dzc * dzc < 14400) this.kiter.update(d);
    if (this.lampMat) this.lampMat.emissiveIntensity = 1.15 + Math.sin(this.game.time * 4) * 0.3;
  }

  private frameBlips() {
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 6400) this.game.frameBlips.push(this.blip);
  }

  private stepLift(d: number) {
    if (this.mode === 1) {
      this.height += 2.6 * d;
      if (this.height >= LIFT_H) { this.height = LIFT_H; this.mode = 2; }
    } else if (this.mode === 2 && !this.holding) {
      this.height -= 1.1 * d;
      if (this.height <= 0.05) this.landRough();
    } else if (this.mode === 3) {
      this.height -= 2.6 * d;
      if (this.height <= 0.05) this.landClean();
    }
    if (this.buggy && !this.buggy.destroyed) {
      const bx = RAIL_X0 + (this.height / LIFT_H) * (RAIL_X1 - RAIL_X0);
      if (Math.abs(this.height - this.lastBuggyH) > 0.01 || this.lastBuggyH < 0) {
        this.lastBuggyH = this.height;
        try {
          this.buggy.body.setTranslation({ x: bx, y: 0.9 + this.height, z: CZ }, true);
          this.buggy.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
          this.buggy.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
          this.buggy.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        } catch { /* physics busy */ }
      }
      if (this.buggy && this.game.player.vehicle === this.buggy) this.stop();
    }
    if (this.tether) {
      const on = this.live && this.height > 0.1;
      this.tether.setVisible(on);
      if (on) this.tether.setTRS(bxOf(this.height), 1.2 + this.height, CZ, 0.05, 2.6 + this.height * 0.55, 0.05);
    }
  }

  private offerStart() {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) { this.setHud(''); return; }
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
      (this.game as any).interact?.offer({
        id: 'palm-beach-kite-lift-start', x: CX, y: 1, z: CZ, r: 7, priority: 5,
        label: `Start kite lift - ${PAY.petty} dollars, ${NEED} clean lifts pay ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud(`Kite lift - ${PAY.petty} dollars, ${NEED} clean lifts pay ${PAY.gig} dollars`);
    } else this.setHud('');
  }

  private offerLive() {
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
      if (this.mode === 0) {
        (this.game as any).interact?.offer({
          id: 'palm-beach-kite-lift-lift', x: CX, y: 1, z: CZ, r: 8, priority: 6,
          label: this.holding ? 'Lift the buggy - wind holding' : 'Lift the buggy - lull: -10s and heat',
          act: () => this.tryLift(),
        });
        this.setHud(`KITE LIFT ${this.clean}/${NEED} - ${this.holding ? 'WIND HOLDING - tap to lift' : 'LULL - wait for wind'} - ${Math.ceil(this.timeLeft)}s`);
      } else {
        (this.game as any).interact?.offer({
          id: 'palm-beach-kite-lift-down', x: CX, y: 1, z: CZ, r: 8, priority: 6,
          label: 'Set the buggy down',
          act: () => this.setDown(),
        });
        this.setHud(`KITE LIFT ${this.clean}/${NEED} - buggy at ${Math.round(this.height)} m - ${Math.ceil(this.timeLeft)}s`);
      }
    } else this.setHud('');
  }

  private poseKite(d: number) {
    if (!this.kite) return;
    const t = this.game.time;
    let kx = CX - 2.6, ky = 1.5, kz = CZ - 1.4, droop = 0.35;
    if (this.live) {
      kx = RAIL_X0 + (this.height / LIFT_H) * (RAIL_X1 - RAIL_X0) + Math.sin(t * 0.8) * (this.holding ? 0.45 : 0.15);
      ky = 7.5 + this.height * 0.55 + Math.sin(t * 1.3) * (this.holding ? 0.25 : 0.05);
      kz = CZ;
      droop = this.holding ? 0.1 : 0.5;
    }
    if (Math.abs(kx - this.lastKiteX) > 0.01 || Math.abs(ky - this.lastKiteY) > 0.01 || Math.abs(kz - this.lastKiteZ) > 0.01) {
      this.lastKiteX = kx; this.lastKiteY = ky; this.lastKiteZ = kz;
      this.kite.position.set(kx, ky, kz);
      this.kite.rotation.set(droop, Math.sin(t * 0.7) * 0.15, this.live ? 0 : 0.25);
    }
    void d;
  }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, mode: this.mode, holding: this.holding, height: Math.round(this.height * 10) / 10, timeLeft: Math.ceil(this.timeLeft), hasBuggy: !!this.buggy };
  }

  dispose() {
    this.disposed = true;
    this.live = false; this.mode = 0; this.height = 0;
    this.clearBuggy();
    this.ring?.remove(); this.ring = null;
    this.tether?.remove(); this.tether = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.lampMat?.dispose(); this.lampMat = null;
    delete (this.game as any).palmBeachKiteLift;
  }
}

function bxOf(h: number) { return RAIL_X0 + (h / LIFT_H) * (RAIL_X1 - RAIL_X0); }
