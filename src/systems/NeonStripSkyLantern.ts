import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 176, CZ = 451; // pavement east of street x = 164 (kerb at 173, lanes free)
const NEAR = 300;
const GOAL = 6;
const BANK_S = 150;
const OUT_S = 5, IN_S = 4; // vent breath cycle: 5 s breathing out, 4 s intake
const PINK = 0xff4da6, CYAN = 0x35e0ff, WARM = 0xffd98a;
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class NeonStripSkyLantern implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4da6', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private dark = mats.std({ color: 0x2b2f3a, roughness: 0.65, metalness: 0.45 });
  private lampMat = mats.unique({ color: 0x554411, emissive: WARM, emissiveIntensity: 0.6, roughness: 0.5 });
  private lanterns: THREE.Mesh | null = null;
  private ventCap: THREE.Mesh | null = null;
  private car: Vehicle | null = null;
  private disposed = false;
  private running = false;
  private lifted = 0; // clean (breath-out) lifts only
  private left = 0;
  private lift = 0;
  private liftTarget = 0;
  private cooldown = 0;
  private breathT = 0; // seconds into the vent cycle
  private breathingOut = true;

  constructor(private game: Game) {
    (game as any).neonStripSkyLantern = this;
    this.group.name = 'neon-strip-sky-lantern';
    game.gfx.scene.add(this.group);
    this.buildProps();
    this.buildStructure();
    this.buildLanterns();
    this.buildLampOrb();
    this.buildCar();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ - 6, scale: 3, color: PINK, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildProps() {
    // 4 PropKit props: pink LANTERN sign facing south (show camera at z 438), lamp, floodlight, cones.
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: CZ - 6.6, rotY: Math.PI, text: 'LANTERN', color: PINK });
    props.add(this.group, 'floodlight', { x: 174, z: CZ + 4, rotY: -Math.PI / 2, color: CYAN });
    props.add(this.group, 'lamp', { x: 179.5, z: CZ - 3, color: WARM });
    props.add(this.group, 'cones', { x: 173.5, z: CZ + 8.5, rotY: Math.PI / 2, color: 0xff7722 });
  }

  private buildStructure() {
    // One merged dark mesh: lantern front panel, vent mast, launch rails, lamp pole.
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry) => { const ng = g.toNonIndexed(); parts.push(ng); return ng; };
    // Dark lantern front: panel, posts, header, base slab (south face, z = CZ - 6.8).
    add(new THREE.BoxGeometry(7, 3.2, 0.25)).translate(CX, 1.6, CZ - 6.8);
    add(new THREE.BoxGeometry(7.4, 0.22, 0.4)).translate(CX, 3.3, CZ - 6.8);
    add(new THREE.BoxGeometry(7.4, 0.18, 0.4)).translate(CX, 0.18, CZ - 6.8);
    add(new THREE.BoxGeometry(0.25, 3.4, 0.35)).translate(CX - 3.55, 1.7, CZ - 6.8);
    add(new THREE.BoxGeometry(0.25, 3.4, 0.35)).translate(CX + 3.55, 1.7, CZ - 6.8);
    add(new THREE.BoxGeometry(8, 0.12, 1.2)).translate(CX, 0.06, CZ - 6.8);
    // Vent mast at the north end: column, braces, duct under the breathing cap.
    add(new THREE.BoxGeometry(0.5, 7, 0.5)).translate(179.5, 3.5, CZ + 7.5);
    add(new THREE.BoxGeometry(1.6, 0.3, 0.3)).translate(179.5, 5.6, CZ + 7.5);
    add(new THREE.BoxGeometry(0.3, 0.3, 1.6)).translate(179.5, 3.2, CZ + 7.5);
    add(new THREE.BoxGeometry(1.7, 1.1, 1.7)).translate(179.5, 6.45, CZ + 7.5);
    add(new THREE.BoxGeometry(0.3, 0.3, 3.2)).translate(179.5, 6.9, CZ + 6);
    // Launch rails along the lantern line (x = CX), posts every 2.2 m.
    add(new THREE.BoxGeometry(0.12, 0.15, 13)).translate(CX - 0.55, 0.45, CZ);
    add(new THREE.BoxGeometry(0.12, 0.15, 13)).translate(CX + 0.55, 0.45, CZ);
    for (let i = 0; i <= 5; i++) {
      add(new THREE.BoxGeometry(1.3, 0.45, 0.18)).translate(CX, 0.22, CZ - 5.5 + i * 2.2);
    }
    add(new THREE.BoxGeometry(1.4, 0.5, 0.18)).translate(CX, 0.25, CZ - 6.4);
    add(new THREE.BoxGeometry(1.4, 0.5, 0.18)).translate(CX, 0.25, CZ + 6.4);
    // Lamp pole (orb uses the one unique emissive material).
    add(new THREE.CylinderGeometry(0.09, 0.13, 3.4, 8)).translate(174.2, 1.7, CZ - 2.5);
    add(new THREE.BoxGeometry(1.4, 0.08, 0.08)).translate(174.9, 3.4, CZ - 2.5);
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, this.dark);
      m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.group.add(m);
    }
    parts.forEach((g) => g.dispose());
    // Breathing vent cap: separate mesh so it can swell on the out-breath.
    const capGeo = new THREE.BoxGeometry(1.9, 0.35, 1.9);
    this.geos.push(capGeo);
    this.ventCap = new THREE.Mesh(capGeo, this.dark);
    this.ventCap.position.set(179.5, 7.15, CZ + 7.5);
    this.group.add(this.ventCap);
  }

  private buildLanterns() {
    const parts: THREE.BufferGeometry[] = [];
    const palette = [PINK, CYAN, WARM, PINK, CYAN, WARM];
    for (let i = 0; i < GOAL; i++) {
      const z = CZ - 5.5 + i * 2.2;
      const body = new THREE.CylinderGeometry(0.42, 0.52, 0.95, 10, 1).toNonIndexed();
      body.translate(CX, 1.55, z); parts.push(tint(body, palette[i]));
      const capT = new THREE.CylinderGeometry(0.16, 0.3, 0.14, 8).toNonIndexed();
      capT.translate(CX, 2.1, z); parts.push(tint(capT, 0x333333));
      const capB = new THREE.CylinderGeometry(0.3, 0.16, 0.14, 8).toNonIndexed();
      capB.translate(CX, 1.0, z); parts.push(tint(capB, 0x333333));
      const core = new THREE.SphereGeometry(0.24, 8, 6).toNonIndexed();
      core.translate(CX, 1.55, z); parts.push(tint(core, 0xfff2c0));
      const str = new THREE.CylinderGeometry(0.015, 0.015, 1.1, 4).toNonIndexed();
      str.translate(CX, 2.72, z); parts.push(tint(str, 0xcccccc));
    }
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    this.geos.push(geo);
    this.lanterns = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, emissive: 0xffffff, emissiveIntensity: 0.12 }));
    this.group.add(this.lanterns);
    parts.forEach((g) => g.dispose());
  }

  private buildLampOrb() {
    const orbGeo = new THREE.SphereGeometry(0.32, 12, 10);
    this.geos.push(orbGeo);
    const orb = new THREE.Mesh(orbGeo, this.lampMat);
    orb.position.set(175.6, 3.4, CZ - 2.5);
    this.group.add(orb);
  }

  private buildCar() {
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(170.8, 0.9, CZ + 4.5), Math.PI / 2, PINK);
    this.car.input.handbrake = true;
  }

  busy(): boolean { return this.running; }

  private startBank() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'lantern vent lift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.running = true;
    this.lifted = 0;
    this.left = BANK_S;
    this.cooldown = 0;
    this.breathT = 0; // start on the out-breath: first lift is winnable at once
    this.liftTarget = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-strip-sky-lantern', text: 'Lift 6 lanterns on the vent breath' });
    this.game.hud.toast('VENT LIFT', 'Lift only while the vent breathes out');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private tryLift() {
    if (!this.running || this.disposed || this.cooldown > 0) return;
    if (this.breathingOut) {
      this.cooldown = 0.6;
      this.lifted++;
      this.liftTarget = this.lifted * 3.0;
      this.game.hud.toast(`LANTERN ${this.lifted} OF ${GOAL}`, this.lifted >= GOAL ? 'Banking the lifts' : 'Riding the breath - lift again on the next out');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.lifted >= GOAL) this.finish(true);
      return;
    }
    // Intake lift: the vent fights back - 10 s off the bank, +15 heat.
    this.cooldown = 1;
    this.left -= 10;
    this.game.wanted.addHeat(15);
    this.game.hud.toast('INTAKE LIFT', '-10 s and +15 heat - wait for the breath out');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private finish(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.liftTarget = 0;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'lantern vent lift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-strip-sky-lantern' });
      this.game.hud.toast('LANTERNS BANKED', `+${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-strip-sky-lantern' });
      this.game.hud.toast('BANK RUN OUT', 'The lanterns came home empty');
    }
    this.setHud('');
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
    const far = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    const p = this.game.player.position;
    const nearSpot = !this.game.player.vehicle && !this.game.dead &&
      (p.x - CX) * (p.x - CX) + (p.z - (CZ - 6)) * (p.z - (CZ - 6)) < 49;
    this.game.frameBlips.push(this.blip);

    // The vent always breathes: cap swells on the out-breath, lamp pulses with it.
    this.breathT += d;
    const cycle = OUT_S + IN_S;
    if (this.breathT >= cycle) this.breathT -= cycle;
    this.breathingOut = this.breathT < OUT_S;
    const amt = this.breathingOut ? this.breathT / OUT_S : 1 - (this.breathT - OUT_S) / IN_S;
    if (this.ventCap) {
      const s = 1 + amt * 0.18;
      this.ventCap.scale.set(s, 1 + amt * 0.12, s);
      this.ventCap.position.y = 7.15 + amt * 0.12;
    }
    this.lampMat.emissiveIntensity = this.breathingOut ? 1.6 + amt * 1.4 : 0.4 + amt * 0.2;

    if (!this.running) {
      if (nearSpot) {
        (this.game as any).interact?.offer({
          id: 'neon-strip-sky-lantern-start', x: CX, y: 1, z: CZ - 6, r: 7, priority: 3,
          label: `Start the Vent Lift - ${PAY.petty} dollars`,
          act: () => this.startBank(),
        });
        this.setHud('Vent Lift - start the 150 s bank');
      } else this.setHud('');
    } else {
      this.left -= d;
      if (this.cooldown > 0) this.cooldown -= d;
      if (nearSpot) {
        (this.game as any).interact?.offer({
          id: 'neon-strip-sky-lantern-lift', x: CX, y: 1, z: CZ - 6, r: 7, priority: 3,
          label: this.breathingOut ? `Lift lantern ${this.lifted + 1} of ${GOAL} - vent breathing out` : `Lift lantern - wait for the breath out`,
          act: () => this.tryLift(),
        });
      }
      this.setHud(`LANTERN ${this.lifted}/${GOAL} - ${Math.ceil(this.left)}s - ${this.breathingOut ? 'VENT OUT - LIFT NOW' : 'INTAKE - WAIT'}`);
      if (this.left <= 0) this.finish(false);
    }

    if (Math.abs(this.liftTarget - this.lift) > 0.01) {
      this.lift += Math.sign(this.liftTarget - this.lift) * Math.min(Math.abs(this.liftTarget - this.lift), d * 4.5);
    }
    if (this.lanterns) {
      this.lanterns.position.y = this.lift + (this.lift > 0.1 ? Math.sin(this.game.time * 0.9) * 0.12 : Math.sin(this.game.time * 1.6) * 0.03);
      this.lanterns.rotation.z = Math.sin(this.game.time * 0.5) * 0.012;
      this.lanterns.rotation.x = Math.cos(this.game.time * 0.42) * 0.012;
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, lifted: this.lifted, breathingOut: this.breathingOut, left: Math.ceil(this.left) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.ring.remove();
    this.hud?.remove();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    delete (this.game as any).neonStripSkyLantern;
  }
}
