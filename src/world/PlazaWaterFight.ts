/**
 * S3408 — Plaza Water Fight, now the fountain picks the jet.
 * Stone basin at (-205, -123) with a gold FOUNTAIN neon, one parked car at the
 * plaza edge, and one moving thing: an arcing jet on a unique emissive material
 * shared with the basin lamp. 14:00-16:00, one offer at the basin for PAY.petty
 * starts a 120-second Jet Dodge: the jet picks a side, dodge 6 jets only while
 * one is on your side (tap the dodge offer, or step out of its zone), a dry-side
 * dodge costs 10 s, 6 clean dodges pay PAY.job. A juice offer stays at the stall.
 * At rest: only the FOUNTAIN sign and one 2.5 m ring. The basin, jet and
 * parked car appear only while a fight is live, and disappear when it ends.
 * <= 4 materials, no work
 * beyond 300 m. debug() for on-air.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = -205, CZ = -123;
const START = 14, END = 16, FIGHT_S = 120, NEED = 6, NEAR = 300, JET_R = 7.5;
const ZONE_NAMES = ['EAST', 'NORTH', 'WEST', 'SOUTH'];
const _p = new THREE.Vector3();

export class PlazaWaterFight implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring: InstHandle;
  private car: Vehicle | null = null;
  private glow = mats.unique({ color: 0x123a55, emissive: 0x35c8ff, emissiveIntensity: 1.2, roughness: 0.3 });
  private jetMesh: THREE.Mesh;
  private head: THREE.Mesh;
  private jetGeo: THREE.TubeGeometry | null = null;
  private curve: THREE.QuadraticBezierCurve3 | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#35c8ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private fighting = false;
  private timeLeft = 0;
  private dodges = 0;
  private jetIdx = 0;
  private jetZone = 0;
  private jetPhase: 'arc' | 'pause' = 'pause';
  private jetT = 0;
  private arcDur = 2.8;
  private pauseDur = 1.5;
  private dodged = false;
  private juiceCd = 0;
  private lastDodgeT = -9;
  private raining = false;

  constructor(private game: Game) {
    (game as any).waterFight = this;
    this.group.name = 'plaza-water-fight';
    this.runGroup.name = 'plaza-water-fight-run';
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildBasin();
    this.buildRunProps();
    this.jetMesh = new THREE.Mesh(new THREE.BufferGeometry(), this.glow);
    this.jetMesh.visible = false; this.jetMesh.frustumCulled = false;
    this.head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 10, 8), this.glow);
    this.head.visible = false; this.head.frustumCulled = false;
    this.runGroup.add(this.jetMesh, this.head);
    this.runGroup.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  debug() {
    return { active: this.fighting, visible: this.group.visible, dodges: this.dodges, need: NEED, timeLeft: Math.ceil(this.timeLeft), jetZone: this.jetZone, open: this.inWindow() };
  }

  busy() { return this.fighting; }

  private inWindow() { const h = this.game.gfx.timeOfDay; return h >= START && h < END; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private zoneOf(x: number, z: number): number {
    const dx = x - CX, dz = z - CZ;
    if (dx * dx + dz * dz < 9) return -1;
    return Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 0 : 2) : (dz < 0 ? 1 : 3);
  }
  private isRaining(): boolean {
    const w: any = (this.game as any).weather;
    if (!w) return false;
    return w.raining === true || w.name === 'rain' || w.name === 'storm' || (typeof w.cur?.rain === 'number' && w.cur.rain > 0.3);
  }

  private buildBasin() {
    const stone = mats.std({ color: 0x9aa8b0, roughness: 0.85 });
    const trim = mats.basic({ color: 0xd8a93a });
    const water = mats.std({ color: 0x2f7fb8, roughness: 0.15, metalness: 0.1 });
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(g.toNonIndexed()); };
    add(new THREE.CylinderGeometry(4.6, 4.9, 0.7, 20), CX, 0.35, CZ);
    add(new THREE.CylinderGeometry(0.45, 0.7, 2.2, 10), CX, 1.8, CZ);
    add(new THREE.SphereGeometry(0.55, 12, 9), CX, 3.05, CZ);
    for (let i = 0; i < 6; i++) {
      const a = i / 6 * Math.PI * 2;
      add(new THREE.BoxGeometry(0.3, 0.9, 0.3), CX + Math.cos(a) * 3.2, 1.15, CZ + Math.sin(a) * 3.2);
    }
    const stoneGeo = mergeGeometries(parts, false);
    if (stoneGeo) {
      const stoneMesh = new THREE.Mesh(stoneGeo, stone);
      stoneMesh.receiveShadow = true; stoneMesh.matrixAutoUpdate = false; stoneMesh.updateMatrix();
      this.runGroup.add(stoneMesh);
    } else parts.forEach((g) => g.dispose());
    const rim = new THREE.Mesh(new THREE.TorusGeometry(4.55, 0.14, 8, 28).rotateX(Math.PI / 2), trim);
    rim.position.set(CX, 0.72, CZ); rim.matrixAutoUpdate = false; rim.updateMatrix();
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(3.9, 3.9, 0.18, 20), water);
    disc.position.set(CX, 0.78, CZ); disc.matrixAutoUpdate = false; disc.updateMatrix();
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 1.5, 6), trim);
    pole.position.set(CX + 3.6, 1.45, CZ + 2.4); pole.matrixAutoUpdate = false; pole.updateMatrix();
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), this.glow);
    lamp.position.set(CX + 3.6, 2.3, CZ + 2.4); lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.runGroup.add(rim, disc, pole, lamp);
    props.add(this.group, 'neon', { x: CX, y: 3.6, z: CZ + 5.4, text: 'FOUNTAIN', color: 0xffd23a });
  }

  private buildRunProps() {
    props.add(this.runGroup, 'stall', { x: CX - 13, z: CZ + 13, rotY: 0.4, text: 'JUICE', color: 0x35c8ff });
    props.add(this.runGroup, 'crates', { x: CX + 13, z: CZ + 13, rotY: -0.3 });
    props.add(this.runGroup, 'cones', { x: CX - 13, z: CZ - 13, rotY: 0.2 });
    props.add(this.runGroup, 'lamp', { x: CX - 11, z: CZ - 11 });
    props.add(this.runGroup, 'floodlight', { x: CX + 11, z: CZ - 11, rotY: Math.PI });
    this.runGroup.visible = false;
  }

  private nextJet() {
    this.jetIdx++;
    this.jetZone = this.fighting ? (this.jetIdx * 7 + 1) % 4 : (this.jetIdx * 3 + 1) % 4;
    if (this.fighting && this.jetIdx > 1 && this.jetZone === this.prevZone) this.jetZone = (this.jetZone + 2) % 4;
    this.prevZone = this.jetZone;
    const dx = this.jetZone === 0 ? 1 : this.jetZone === 2 ? -1 : 0;
    const dz = this.jetZone === 1 ? -1 : this.jetZone === 3 ? 1 : 0;
    const tx = this.fighting ? CX + dx * JET_R : CX + dx * 1.2;
    const tz = this.fighting ? CZ + dz * JET_R : CZ + dz * 1.2;
    this.curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(CX, 3.3, CZ),
      new THREE.Vector3((CX + tx) / 2, 6.4, (CZ + tz) / 2),
      new THREE.Vector3(tx, 0.35, tz),
    );
    const geo = new THREE.TubeGeometry(this.curve, 16, 0.16, 6);
    if (this.jetGeo) this.jetGeo.dispose();
    this.jetGeo = geo;
    this.jetMesh.geometry = geo;
    this.arcDur = (this.fighting ? 2.2 : 2.8) * (this.raining ? 0.9 : 1);
    this.pauseDur = this.fighting ? 0.7 : 1.5;
    this.jetPhase = 'arc'; this.jetT = 0; this.dodged = false;
  }
  private prevZone = -1;

  private spawnCar() {
    if (this.car) return;
    try {
      if ('sedan' in VEHICLE_SPECS) {
        this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 13, 0.9, CZ), Math.PI / 2, 0x2a6fd8);
        this.car.input.handbrake = true;
      }
    } catch { this.car = null; }
  }
  private removeCar() {
    if (!this.car) return;
    const c = this.car; this.car = null;
    if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
  }

  private startFight() {
    if (this.fighting) return;
    if (!charge(this.game, PAY.petty, 'plaza water fight entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return;
    }
    this.fighting = true; this.timeLeft = FIGHT_S; this.dodges = 0; this.jetIdx = 0;
    this.runGroup.visible = true;
    this.spawnCar();
    this.nextJet();
    this.game.bus.emit('mission', { kind: 'start', id: 'plaza-water-fight', text: 'Jet Dodge - dodge 6 jets on your side' });
    this.game.hud.toast('JET DODGE!', `Dodge ${NEED} jets on your side in ${FIGHT_S} s - dry dodges cost 10 s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) });
  }

  private endFight(pay: boolean) {
    this.fighting = false; this.timeLeft = 0;
    this.runGroup.visible = false;
    this.removeCar();
    this.jetMesh.visible = false; this.head.visible = false;
    this.ring.set(CX, 0.06, CZ, 2.5); this.ring.setColor(0xffd23a);
    if (pay) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'plaza water fight' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'plaza-water-fight' });
      this.game.hud.toast('BANKED!', `${NEED} clean dodges - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'plaza-water-fight' });
      this.game.hud.toast('WASHED OUT', `${this.dodges}/${NEED} dodges - time ran out`);
    }
  }

  private splash() {
    if (!this.fighting || !this.curve) return;
    const p = this.game.player.position;
    const z = this.zoneOf(p.x, p.z);
    if (this.dodged || z !== this.jetZone) {
      this.dodges++;
      this.game.hud.toast('DODGED!', `${this.dodges}/${NEED} - jet on the ${ZONE_NAMES[this.jetZone].toLowerCase()} side`);
      if (this.dodges >= NEED) { this.endFight(true); return; }
    } else {
      this.game.hud.toast('SPLASHED!', `You were on the ${ZONE_NAMES[this.jetZone].toLowerCase()} side - dodge next one`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) });
    }
  }

  private dodge() {
    if (!this.fighting) return;
    if (this.game.time - this.lastDodgeT < 0.5) return;
    this.lastDodgeT = this.game.time;
    const p = this.game.player.position;
    if (this.jetPhase !== 'arc' || this.zoneOf(p.x, p.z) !== this.jetZone) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('DRY SIDE', 'No jet on your side -10 s');
      return;
    }
    this.dodged = true;
    this.game.hud.toast('DODGING!', `Jet on the ${ZONE_NAMES[this.jetZone].toLowerCase()} side - hold it!`);
  }

  private buyJuice() {
    if (this.juiceCd > 0) return;
    if (!charge(this.game, 8, 'plaza juice')) { this.game.hud.toast('NOT ENOUGH CASH', '8 dollars needed'); return; }
    this.juiceCd = 30;
    this.game.player.health = Math.min(100, this.game.player.health + 20);
    this.game.hud.toast('JUICE!', '+20 HP - back to the fountain');
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.juiceCd > 0) this.juiceCd -= d;
    this.raining = this.isRaining();
    const p = this.game.player.position;
    const pDist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const near = pDist2 < 120 * 120;
    if (near && this.inWindow()) this.game.frameBlips.push(this.blip);
    if (this.fighting) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endFight(false); }
      else if (pDist2 < 144) {
        const z = this.zoneOf(p.x, p.z);
        const onSide = this.jetPhase === 'arc' && z === this.jetZone;
        const interact = (this.game as any).interact;
        interact?.offer({
          id: 'plaza-water-fight-dodge', x: CX, y: 1, z: CZ, r: 12, priority: 5,
          label: onSide ? `DODGE NOW - jet on your ${ZONE_NAMES[this.jetZone].toLowerCase()} side` : `Jet on ${ZONE_NAMES[this.jetZone]} - ${this.dodges}/${NEED}, ${Math.ceil(this.timeLeft)}s`,
          act: () => this.dodge(),
        });
        this.setHud(`JET DODGE ${this.dodges}/${NEED} - ${Math.ceil(this.timeLeft)}s - jet on ${ZONE_NAMES[this.jetZone]}${this.raining ? ' - rain' : ''}`);
      } else this.setHud(`JET DODGE ${this.dodges}/${NEED} - ${Math.ceil(this.timeLeft)}s - get back to the fountain`);
    } else {
      if (this.inWindow() && !this.game.player.vehicle && !this.game.dead && pDist2 < 49) {
        (this.game as any).interact?.offer({
          id: 'plaza-water-fight-start', x: CX, y: 1, z: CZ, r: 7, priority: 3,
          label: `Water fight - ${PAY.petty} dollars, ${NEED} dodges pays ${PAY.job} dollars`,
          act: () => this.startFight(),
        });
        this.setHud(`FOUNTAIN 14:00-16:00 - water fight ${PAY.petty} dollars`);
      } else {
        this.setHud('');
        if (this.inWindow() && !this.game.player.vehicle && pDist2 < 900 && (p.x - (CX - 13)) ** 2 + (p.z - (CZ + 13)) ** 2 < 12.25) {
          (this.game as any).interact?.offer({
            id: 'plaza-water-fight-juice', x: CX - 13, y: 1, z: CZ + 13, r: 3.5, priority: 2,
            label: this.juiceCd > 0 ? `Juice - ready in ${Math.ceil(this.juiceCd)}s` : 'Juice - 8 dollars, +20 HP',
            act: () => this.buyJuice(),
          });
        }
      }
    }
    // Jet cycle: the fountain picks the side, the player reacts to it. Run only.
    if (!this.fighting) { this.jetMesh.visible = false; this.head.visible = false; return; }
    this.jetT += d;
    if (this.jetPhase === 'arc') {
      if (this.curve) {
        const t = Math.min(1, this.jetT / this.arcDur);
        this.curve.getPointAt(t, _p);
        this.head.position.copy(_p);
      }
      this.head.visible = true; this.jetMesh.visible = true;
      this.glow.emissiveIntensity = (this.raining ? 1.7 : 1.2) + Math.sin(this.game.time * 6) * 0.3;
      if (this.jetT >= this.arcDur) {
        this.jetPhase = 'pause'; this.jetT = 0;
        this.head.visible = false; this.jetMesh.visible = false;
        if (this.fighting) this.splash();
      }
    } else {
      this.glow.emissiveIntensity = (this.raining ? 1.7 : 1.2) + Math.sin(this.game.time * 2.4) * 0.15;
      if (this.jetT >= this.pauseDur) this.nextJet();
    }
    if (this.fighting && this.curve) {
      const end = this.curve.v2;
      const hit = this.jetPhase === 'arc' && this.zoneOf(p.x, p.z) === this.jetZone;
      this.ring.set(end.x, 0.06, end.z, 1.6);
      this.ring.setColor(hit ? 0xff4433 : 0x35c8ff);
    }
  }

  dispose() {
    this.disposed = true;
    if (this.fighting) { this.fighting = false; this.runGroup.visible = false; }
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    if (this.jetGeo) this.jetGeo.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.jetGeo) m.geometry.dispose(); });
    this.glow.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).waterFight;
  }
}
