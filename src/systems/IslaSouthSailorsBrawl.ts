/**
 * S3811 - Isla South Sailors Brawl: balance is the bruiser.
 * A sailor only goes down while his balance tips, so you push on the tip,
 * not on a punch list. One offer: hold to start the 120 s brawl for
 * PAY.petty, then hold 1 s to push only while a sailor is tipping.
 * A steady push costs 10 s; 6 tips bank PAY.job and raise heat.
 * At rest only a SAILORS sign and one 2.8 m ring show. The coral front,
 * sailors, tip pole and parked car appear only while a brawl is live.
 * Shore at (-200, 1880), y 5.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -200, CZ = 1880;
const NEAR = 300;
const DUR_S = 120;
const NEED = 6;
const PENALTY_S = 10;
const HEAT = 30;
const TIP_S = 2.4;
const DOWN_S = 3;
const CORAL = 0xff6a5a, TEAL = 0x2fd8c8, CREAM = 0xf2e6cf, DARK = 0x2b2f36, WOOD = 0x8a5a3a;
const _c = new THREE.Color();

type Phase = 'steady' | 'tipping' | 'recover' | 'down';

interface Sailor {
  model: CharacterModel;
  homeX: number; homeY: number; homeZ: number;
  angle: number;
  lean: number; leanV: number;
  phase: Phase; phaseT: number; seed: number;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  _c.setHex(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  parts.push(tint(g, hex));
}

export class IslaSouthSailorsBrawl implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private frontGeo: THREE.BufferGeometry | null = null;
  private tipGeo: THREE.BufferGeometry[] = [];
  private tipMat = mats.unique({ color: 0x111111, emissive: TEAL, emissiveIntensity: 0.6 });
  private tipPivot = new THREE.Group();
  private tipNeedle: THREE.Mesh | null = null;
  private sailors: Sailor[] = [];
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 9 };
  private live = false;
  private timeLeft = 0;
  private tips = 0;
  private disposed = false;
  private gy = 5;

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  constructor(private game: Game) {
    (game as any).islaSouthSailorsBrawl = this;
    this.gy = this.ground(CX, CZ);
    this.group.name = 'isla-south-sailors-brawl';
    this.liveGroup.name = 'isla-south-sailors-brawl-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.8, color: TEAL, owner: this.group });
    this.buildFront();
    this.buildTip();
    this.buildProps();
    this.buildSailors();
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8fff2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: brawl still works */ }
  }

  private buildFront() {
    const y = this.gy;
    const parts: THREE.BufferGeometry[] = [];
    // Coral brawl front facing north (-z, the show spot) on the shore edge.
    box(parts, 10, 0.5, 5, CX, y + 0.25, CZ - 4.5, DARK);          // deck
    box(parts, 10, 2.1, 0.45, CX, y + 1.55, CZ - 6.7, CORAL);       // back wall
    box(parts, 10.4, 0.35, 0.7, CX, y + 2.85, CZ - 6.7, TEAL);      // trim
    box(parts, 10.6, 0.3, 3.2, CX, y + 3.35, CZ - 5.9, WOOD);       // roof slab
    box(parts, 0.45, 3.1, 0.45, CX - 5.1, y + 1.55, CZ - 6.6, DARK);
    box(parts, 0.45, 3.1, 0.45, CX + 5.1, y + 1.55, CZ - 6.6, DARK);
    box(parts, 2.2, 1.15, 0.2, CX - 3.1, y + 1.35, CZ - 6.42, CREAM); // notice boards
    box(parts, 2.2, 1.15, 0.2, CX + 3.1, y + 1.35, CZ - 6.42, CREAM);
    box(parts, 0.9, 0.7, 0.24, CX, y + 1.35, CZ - 6.42, TEAL);       // centre badge
    box(parts, 0.5, 0.5, 0.5, CX - 4.6, y + 0.25, CZ - 2.4, CORAL);  // bollards
    box(parts, 0.5, 0.5, 0.5, CX + 4.6, y + 0.25, CZ - 2.4, CORAL);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.hero = true;
    this.liveGroup.add(mesh); // front only while a brawl is live
    // At rest: only this sign (5 m north of the ring, 2 m+ free to walk) + the ring.
    props.add(this.group, 'sign', { x: CX, y: this.gy, z: CZ - 5, rotY: Math.PI, text: 'SAILORS', color: TEAL });
  }

  private buildTip() {
    this.tipPivot.position.set(CX, this.gy + 1.05, CZ);
    const pole = new THREE.CylinderGeometry(0.07, 0.09, 2.1, 8);
    const poleGeo = pole.toNonIndexed(); this.tipGeo.push(poleGeo);
    const poleMesh = new THREE.Mesh(poleGeo, mats.std({ color: DARK, roughness: 0.6, metalness: 0.6 }));
    poleMesh.position.y = 1.05; poleMesh.castShadow = false;
    this.tipPivot.add(poleMesh);
    const needleGeo = new THREE.BoxGeometry(0.14, 1.5, 0.14).toNonIndexed(); this.tipGeo.push(needleGeo);
    this.tipNeedle = new THREE.Mesh(needleGeo, this.tipMat);
    this.tipNeedle.position.set(0, 2.55, 0); this.tipNeedle.castShadow = false;
    this.tipPivot.add(this.tipNeedle);
    const lampGeo = new THREE.BoxGeometry(0.9, 0.45, 0.14).toNonIndexed(); this.tipGeo.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.tipMat);
    lamp.position.set(0, 1.95, 0.35); lamp.castShadow = false;
    this.tipPivot.add(lamp);
    this.liveGroup.add(this.tipPivot);
  }

  private buildProps() {
    // Only during a brawl: at rest only the SAILORS sign and the ring show.
    props.add(this.liveGroup, 'lamp', { x: CX - 5, y: this.ground(CX - 5, CZ - 1), z: CZ - 1, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: CX + 6, y: this.ground(CX + 6, CZ - 3), z: CZ - 3, color: TEAL });
    props.add(this.liveGroup, 'barrier', { x: CX - 6.2, y: this.ground(CX - 6.2, CZ + 3.4), z: CZ + 3.4, rotY: 0.35, color: CORAL });
    props.add(this.liveGroup, 'cones', { x: CX + 5.6, y: this.ground(CX + 5.6, CZ + 4.2), z: CZ + 4.2, rotY: -0.4, color: CORAL });
    props.add(this.liveGroup, 'stall', { x: CX - 6.8, y: this.ground(CX - 6.8, CZ + 5.6), z: CZ + 5.6, rotY: 0.5, text: 'TIP PUSH', color: TEAL });
  }

  private makeSailor(i: number): CharacterModel {
    const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
    try { m.applyLook(randomLook('worker', i % 2 === 1, () => 0.41 + i * 0.13)); } catch { /* queued until ready */ }
    m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
    return m;
  }

  private buildSailors() {
    for (let i = 0; i < NEED; i++) {
      const a = (i / NEED) * Math.PI * 2 + 0.3;
      const x = CX + Math.sin(a) * 2.1, z = CZ + Math.cos(a) * 2.1;
      const y = this.ground(x, z);
      const m = this.makeSailor(i);
      m.object.position.set(x, y, z);
      m.object.rotation.y = Math.atan2(-Math.sin(a), -Math.cos(a));
      this.liveGroup.add(m.object);
      this.sailors.push({ model: m, homeX: x, homeY: y, homeZ: z, angle: a, lean: 0, leanV: 0, phase: 'steady', phaseT: 2 + i * 0.7, seed: i * 1.37 });
    }
  }

  private spawnCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback-sports';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 9.5, this.ground(CX + 9.5, CZ + 7.5) + 0.9, CZ + 7.5), -0.5, 0xff6a5a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private despawnCar() {
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  start() {
    if (this.live || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'isla sailors tip push entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the tip push`);
      return;
    }
    this.live = true;
    this.spawnCar();
    this.timeLeft = DUR_S;
    this.tips = 0;
    this.liveGroup.visible = true;
    this.ring.setColor(TEAL);
    for (const s of this.sailors) {
      s.phase = 'steady'; s.phaseT = 1.5 + Math.random() * 3.5; s.lean = 0; s.leanV = 0;
      s.model.object.position.set(s.homeX, s.homeY, s.homeZ);
      s.model.object.rotation.set(0, Math.atan2(-Math.sin(s.angle), -Math.cos(s.angle)), 0);
      try { s.model.play('idle', 0); } catch { /* loading */ }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'isla-south-sailors-brawl', text: 'Tip Push - push only while a sailor tips' });
    this.game.hud.toast('TIP PUSH', `${NEED} tips bank ${PAY.job} dollars - wait for the lean`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
  }

  stop() { if (this.live) this.endRun(false, 'Tip push called off'); }

  busy() { return this.live; }

  private endRun(won: boolean, why: string) {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    this.despawnCar();
    this.ring.setColor(TEAL);
    this.tipMat.emissive.setHex(TEAL);
    this.tipMat.emissiveIntensity = 0.6;
    for (const s of this.sailors) {
      s.phase = 'steady'; s.lean = 0; s.leanV = 0;
      s.model.object.position.set(s.homeX, s.homeY, s.homeZ);
      s.model.object.rotation.set(0, Math.atan2(-Math.sin(s.angle), -Math.cos(s.angle)), 0);
      try { s.model.play('idle', 0); } catch { /* loading */ }
    }
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'isla sailors tip push banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'isla-south-sailors-brawl', text: 'Tip push banked' });
      try { this.game.wanted.addHeat(HEAT); } catch { /* wanted optional */ }
      this.game.hud.toast('BRAWL BANKED', `${NEED} tips - +${PAY.job} dollars, heat +${HEAT}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'isla-south-sailors-brawl', text: why });
      this.game.hud.toast('TIP PUSH OVER', why);
    }
  }

  private push() {
    if (!this.live || this.disposed) return;
    const p = this.game.player.position;
    let best: Sailor | null = null, bestD = 49;
    for (const s of this.sailors) {
      if (s.phase !== 'tipping') continue;
      const d = (s.homeX - p.x) ** 2 + (s.homeZ - p.z) ** 2;
      if (d < bestD) { bestD = d; best = s; }
    }
    if (!best) {
      this.timeLeft -= PENALTY_S;
      this.game.hud.toast('STEADY SAILOR', `No tip - -${PENALTY_S}s`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      if (this.timeLeft <= 0) this.endRun(false, `Steady pushes used up the clock at ${this.tips} of ${NEED}`);
      return;
    }
    best.phase = 'down'; best.phaseT = DOWN_S;
    const dx = best.homeX - CX, dz = best.homeZ - CZ, len = Math.hypot(dx, dz) || 1;
    best.model.object.position.set(best.homeX + (dx / len) * 0.8, best.homeY, best.homeZ + (dz / len) * 0.8);
    best.model.object.rotation.set(-1.25, Math.atan2(dx, dz), 0);
    try { best.model.play('hit', 0.05, true); } catch { /* loading */ }
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: best.model.object.position });
    this.tips++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'isla sailors tip push' });
    this.game.hud.toast('TIP PUSHED!', `${this.tips} of ${NEED} - +${PAY.petty} dollars`);
    if (this.tips >= NEED) this.endRun(true, '');
  }

  private stepSailor(s: Sailor, d: number, t: number) {
    if (s.phase === 'steady') {
      s.lean = Math.sin(t * 1.6 + s.seed) * 0.22;
      s.leanV = 0;
      s.model.object.rotation.z = s.lean * 0.35;
      s.phaseT -= d;
      if (s.phaseT <= 0) {
        s.phase = 'tipping'; s.phaseT = TIP_S; s.lean = 0.6; s.leanV = 0;
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.35, position: s.model.object.position });
      }
    } else if (s.phase === 'tipping') {
      s.lean = Math.min(1, s.lean + d * 0.28);
      s.model.object.rotation.z = s.lean * 0.85;
      s.phaseT -= d;
      if (s.phaseT <= 0) { s.phase = 'recover'; s.phaseT = 1; }
    } else if (s.phase === 'recover') {
      s.lean *= Math.max(0, 1 - d * 4);
      s.model.object.rotation.z = s.lean * 0.4;
      s.phaseT -= d;
      if (s.phaseT <= 0) { s.phase = 'steady'; s.phaseT = 3.5 + Math.random() * 3.5; s.lean = 0; }
    } else {
      s.phaseT -= d;
      if (s.phaseT <= 0) {
        s.phase = 'steady'; s.phaseT = 3.5 + Math.random() * 3.5; s.lean = 0; s.leanV = 0;
        s.model.object.position.set(s.homeX, s.homeY, s.homeZ);
        s.model.object.rotation.set(0, Math.atan2(-Math.sin(s.angle), -Math.cos(s.angle)), 0);
        try { s.model.play('idle', 0); } catch { /* loading */ }
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }

    let tipping: Sailor | null = null;
    if (this.live) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false, `Time ran out at ${this.tips} of ${NEED}`); }
      else {
        for (const s of this.sailors) {
          this.stepSailor(s, d, this.game.time);
          if (s.phase === 'tipping' && !tipping) tipping = s;
        }
        this.game.frameBlips.push(this.blip);
      }
    }

    if (this.live && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      for (const s of this.sailors) s.model.update(d);
      if (this.live && this.tipNeedle) {
        if (tipping) {
          this.tipPivot.rotation.y = Math.atan2(tipping.homeX - CX, tipping.homeZ - CZ);
          this.tipNeedle.rotation.x = -tipping.lean * 0.9;
          this.tipMat.emissive.setHex(CORAL);
          this.tipMat.emissiveIntensity = 2.2 + Math.sin(this.game.time * 12) * 0.7;
          this.ring.setColor(CORAL);
        } else {
          this.tipNeedle.rotation.x = 0.15 * Math.sin(this.game.time * 2);
          this.tipMat.emissive.setHex(TEAL);
          this.tipMat.emissiveIntensity = 0.8 + Math.sin(this.game.time * 3) * 0.25;
          this.ring.setColor(TEAL);
        }
      }
    }

    const p = this.game.player.position;
    if (this.game.dead || this.game.player.vehicle || (p.x - CX) ** 2 + (p.z - CZ) ** 2 >= 36) { this.setHud(''); return; }
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function') return;
    if (!this.live) {
      inter.offer({
        id: 'isla-south-sailors-brawl', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
        label: `Start the tip push - ${PAY.petty} dollars entry, ${NEED} tips bank ${PAY.job}`,
        act: () => this.start(),
      });
      this.setHud(`SAILORS - ${PAY.petty} dollars starts the tip push`);
      return;
    }
    const tippingNow = this.sailors.some((s) => s.phase === 'tipping');
    inter.offer({
      id: 'isla-south-sailors-brawl', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4, hold: 1,
      label: tippingNow ? `Push the tip - ${this.tips + 1}/${NEED} - hold 1 s` : `Push the tip - ${this.tips}/${NEED} - wait for a lean`,
      act: () => this.push(),
    });
    this.setHud(`${this.tips}/${NEED} TIPS - ${Math.max(0, Math.ceil(this.timeLeft))}s - ${tippingNow ? 'PUSH NOW' : 'wait for a tip'}`);
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      tips: this.tips,
      tipping: this.sailors.filter((s) => s.phase === 'tipping').length,
      left: this.live ? Math.max(0, Math.ceil(this.timeLeft)) : 0,
      peds: this.sailors.length,
      car: !!this.car && !this.car.destroyed,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.liveGroup.visible = false;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.frontGeo?.dispose();
    for (const g of this.tipGeo) g.dispose();
    this.tipMat.dispose();
    this.hud?.remove();
    delete (this.game as any).islaSouthSailorsBrawl;
  }
}
