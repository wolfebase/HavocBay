import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 316;
const CZ = -304;
const NEAR = 300;
const RUN_S = 180;
const MAX_LIFTS = 6;
// What each of the first five lifts adds to the un-banked pot. The sixth lift
// pays the PAY.heist jackpot instead: stay for the jackpot, walk away for the pot.
const LADDER = [40, 80, 140, 220, 340];
const STALL_X = 316.5;
const STALL_ZS = [CZ - 7.5, CZ - 2.5, CZ + 2.5, CZ + 7.5];
const ACCENTS = [0xff2d78, 0x35e0ff, 0xffd23f, 0x35e0ff];

const _c = new THREE.Color();

export class NeonNightMarketHeist implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private ring: ReturnType<typeof inst.add> | null = null;
  private stallMesh: THREE.Mesh | null = null;
  private lampMeshes: THREE.Mesh[] = [];
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private runProps: THREE.Object3D[] = [];
  private ped: CharacterModel | null = null;
  private guardX = 317.5;
  private guardZ = CZ - 8;
  private guardDir = 1;
  private car: Vehicle | null = null;
  private live = false;
  private lifts = 0;
  private pot = 0;
  private target = 1;
  private timeLeft = RUN_S;
  private checkAcc = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 8, job: true };

  constructor(private game: Game) {
    (game as any).neonNightMarketHeist = this;
    this.group.name = 'neon-night-market-heist';
    this.game.gfx.scene.add(this.group);
    // At rest: only the MARKET sign and one ring (<= 3 m) on the pavement.
    props.add(this.group, 'neon', { x: 317.5, y: 4.2, z: CZ, rotY: Math.PI / 2, text: 'MARKET', color: 0xff2d78 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xff2d78, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.finish('fail'); });
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live) return;
    if (!charge(this.game, PAY.petty, 'night market heist')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to run the market`);
      return;
    }
    this.live = true;
    this.lifts = 0;
    this.pot = 0;
    this.target = 1;
    this.timeLeft = RUN_S;
    this.checkAcc = 0;
    this.buildMarket();
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-night-market-heist', text: 'Lift the glowing stall, then choose when to run' });
    this.game.hud.toast('HEAT LADDER', 'Lift the glowing stall - more heat every lift. Bail for the pot.');
    this.playSound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  /** Bail out: bank the ladder so far. Also the no-arg stop the stream test calls. */
  stop() {
    if (!this.live) return;
    const banked = this.pot;
    const lifts = this.lifts;
    this.finish('bank');
    if (lifts > 0) {
      this.game.bus.emit('cash', { amount: banked, reason: 'night market heat ladder banked' });
      this.game.hud.toast('BANKED', `+${banked} dollars after ${lifts} lift${lifts === 1 ? '' : 's'} - heat stays`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-night-market-heist' });
    } else {
      this.game.hud.toast('HEIST ABANDONED', 'No lifts - nothing banked');
      this.game.bus.emit('mission', { kind: 'abandon', id: 'neon-night-market-heist' });
    }
  }

  private finish(outcome: 'bank' | 'jackpot' | 'fail') {
    this.live = false;
    this.setHud('');
    this.clearMarket();
    if (this.ring) { this.ring.set(CX, 0.05, CZ, 1.5); this.ring.setColor(0xff2d78); }
    if (outcome === 'jackpot') {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'night market heat ladder jackpot' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-night-market-heist' });
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - six lifts, top of the ladder`);
    } else if (outcome === 'fail') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-night-market-heist' });
      this.game.hud.toast('TIME UP', 'The market closes - pot lost');
    }
  }

  private lift(i: number) {
    if (!this.live) return;
    if (i !== this.target) {
      // Wrong stall: time burned and heat gained, pot untouched.
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(35);
      this.game.hud.toast('WRONG STALL', '-10 seconds - heat up');
      this.playSound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.5);
      return;
    }
    this.lifts++;
    this.game.wanted.addHeat(20 + this.lifts * 10);
    this.playSound('/assets/audio/kenney-interface-sounds/drop_002.ogg', 0.5);
    if (this.lifts >= MAX_LIFTS) { this.finish('jackpot'); return; }
    this.pot += LADDER[this.lifts - 1];
    this.target = (this.target + (this.lifts % 2 ? 2 : 1)) % STALL_ZS.length;
    const next = LADDER[this.lifts];
    this.game.hud.toast(`LIFT ${this.lifts}/${MAX_LIFTS}`, `pot ${this.pot} dollars - next lift +${next} dollars, more heat`);
  }

  private part(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    _c.setHex(color);
    for (let k = 0; k < n; k++) { arr[k * 3] = _c.r; arr[k * 3 + 1] = _c.g; arr[k * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(g);
  }

  /** Cyan front plus all four stalls, merged into ONE mesh. Lamps share one unique emissive material. */
  private buildMarket() {
    this.clearMarket();
    const parts: THREE.BufferGeometry[] = [];
    // Front: dark back wall, cyan trim, roof canopy over the stall row.
    this.part(parts, 0.3, 4.2, 20.5, 312.6, 2.1, CZ, 0x11131a);
    this.part(parts, 0.35, 0.35, 20.5, 312.7, 4.15, CZ, 0x35e0ff);
    this.part(parts, 0.35, 0.35, 20.5, 312.7, 0.2, CZ, 0x35e0ff);
    this.part(parts, 5.4, 0.25, 20.5, 315.2, 3.05, CZ, 0x222633);
    this.part(parts, 5.4, 0.2, 20.5, 315.2, 2.95, CZ, 0x35e0ff);
    for (let s = 0; s < STALL_ZS.length; s++) {
      const z = STALL_ZS[s];
      const accent = ACCENTS[s];
      this.part(parts, 1.2, 0.9, 3.4, STALL_X, 0.45, z, 0x6b4a2a); // counter, front toward the street
      this.part(parts, 1.3, 0.12, 3.6, STALL_X, 0.95, z, 0x8a5f30);
      for (const dx of [-0.5, 0.5]) for (const dz of [-1.55, 1.55])
        this.part(parts, 0.12, 2.1, 0.12, STALL_X + dx, 1.05, z + dz, 0x3a2f22);
      this.part(parts, 1.9, 0.14, 3.9, STALL_X, 2.65, z, accent); // canopy
      this.part(parts, 0.25, 0.25, 3.9, STALL_X + 0.85, 2.5, z, accent); // valance toward street
      this.part(parts, 0.6, 0.5, 0.7, STALL_X - 0.2, 1.2, z - 0.9, 0xd94f30); // goods
      this.part(parts, 0.55, 0.45, 0.6, STALL_X - 0.15, 1.18, z, 0x3cdc5a);
      this.part(parts, 0.6, 0.55, 0.6, STALL_X - 0.2, 1.22, z + 0.9, 0xffd23f);
      this.part(parts, 0.5, 0.4, 0.5, STALL_X + 0.25, 1.15, z + 0.35, 0x35e0ff);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.stallMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.1 }));
      this.stallMesh.castShadow = false; this.stallMesh.receiveShadow = true;
      this.group.add(this.stallMesh);
    }
    this.lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.lampMat = mats.unique({ color: 0x221100, emissive: 0xffd23f, emissiveIntensity: 1.4 });
    for (const z of STALL_ZS) {
      const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
      lamp.position.set(STALL_X + 0.6, 2.45, z);
      lamp.castShadow = false;
      this.lampMeshes.push(lamp);
      this.group.add(lamp);
    }
    this.runProps.push(props.add(this.group, 'lamp', { x: 318.2, z: CZ - 9, color: 0xffd23f }));
    this.runProps.push(props.add(this.group, 'floodlight', { x: 313, z: CZ + 9, rotY: Math.PI / 2, color: 0x35e0ff }));
    this.runProps.push(props.add(this.group, 'stall', { x: 318, z: CZ - 12, rotY: Math.PI / 2, text: 'LIFT', color: 0x35e0ff }));
    this.runProps.push(props.add(this.group, 'crates', { x: 314, z: CZ - 10, color: 0xff2d78 }));
    this.runProps.push(props.add(this.group, 'barrier', { x: 318.2, z: CZ + 11.5, rotY: Math.PI / 2, color: 0xff2d78 }));
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('gang', false, () => 0.37));
    this.ped.object.position.set(this.guardX, 0, this.guardZ);
    this.ped.object.rotation.y = Math.PI / 2;
    this.ped.whenReady.then(() => this.ped?.play('walk', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(318.6, 0.9, CZ - 15), Math.PI / 2, 0x1a1a22);
    this.car.input.handbrake = true;
    if (this.ring) { this.ring.set(STALL_X + 0.8, 0.05, STALL_ZS[this.target], 2.2); this.ring.setColor(0x35e0ff); }
  }

  private clearMarket() {
    if (this.stallMesh) { this.group.remove(this.stallMesh); this.stallMesh.geometry.dispose(); this.stallMesh = null; }
    for (const l of this.lampMeshes) this.group.remove(l);
    this.lampMeshes.length = 0;
    if (this.lampGeo) { this.lampGeo.dispose(); this.lampGeo = null; }
    if (this.lampMat) { this.lampMat.dispose(); this.lampMat = null; }
    for (const p of this.runProps) p.parent?.remove(p);
    this.runProps.length = 0;
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private playSound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atCentre = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 16;

    if (onFoot && !this.live && atCentre) {
      (this.game as any).interact?.offer({
        id: 'neon-night-market-heist-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
        label: `Start the heat ladder - ${PAY.petty} dollars, 3 minutes`,
        act: () => this.start(),
      });
      this.setHud(`Night Market - ${PAY.petty} dollars to climb the ladder`);
    } else if (!this.live) {
      this.setHud('');
    }

    if (!this.live) return;

    this.timeLeft -= dt;
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.timeLeft <= 0) { this.finish('fail'); return; }
      const next = this.lifts < 5 ? LADDER[this.lifts] : PAY.heist;
      this.setHud(`HEAT LADDER ${this.lifts}/${MAX_LIFTS} - pot ${this.pot} - next ${next} - ${Math.ceil(this.timeLeft)}s`);
      this.game.frameBlips.push(this.blip);
      if (this.ring) {
        const pulse = 2.2 + Math.sin(this.game.time * 4) * 0.2;
        this.ring.set(STALL_X + 0.8, 0.05, STALL_ZS[this.target], pulse);
        this.ring.setColor(this.lifts >= 5 ? 0xff2d78 : 0x35e0ff);
      }
    }
    if (this.lampMat) this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 3) * 0.45;

    // Walking away banks the ladder so far.
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 35 * 35) { this.stop(); return; }

    if (onFoot) {
      if (atCentre) {
        (this.game as any).interact?.offer({
          id: 'neon-night-market-heist-bail', x: CX, y: 1, z: CZ, r: 4, priority: 3,
          label: this.lifts > 0 ? `Bail out - bank ${this.pot} dollars` : 'Bail out - no lifts yet',
          act: () => this.stop(),
        });
      }
      for (let i = 0; i < STALL_ZS.length; i++) {
        if ((p.x - STALL_X) ** 2 + (p.z - STALL_ZS[i]) ** 2 < 7.29) {
          const good = i === this.target;
          (this.game as any).interact?.offer({
            id: `neon-night-market-heist-stall-${i}`, x: STALL_X, y: 1, z: STALL_ZS[i], r: 2.7, priority: 5,
            label: good
              ? `Lift stall - next ${this.lifts < 5 ? LADDER[this.lifts] : PAY.heist} dollars, more heat`
              : 'Lift stall - wrong one? -10s, heat up',
            act: () => this.lift(i),
          });
        }
      }
    }

    // Guard patrols the pavement edge, back and forth past the stalls.
    if (this.ped && dx * dx + dz * dz < 14400) {
      this.guardZ += this.guardDir * 1.6 * dt;
      if (this.guardZ > CZ + 8) { this.guardZ = CZ + 8; this.guardDir = -1; }
      if (this.guardZ < CZ - 8) { this.guardZ = CZ - 8; this.guardDir = 1; }
      this.ped.object.position.set(this.guardX, 0, this.guardZ);
      this.ped.object.rotation.y = this.guardDir > 0 ? 0 : Math.PI;
      this.ped.locomote(1.6);
      this.ped.update(dt);
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, state: this.live ? 'live' : 'idle', lifts: this.lifts, pot: this.pot, target: this.target, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.clearMarket();
    this.game.gfx.scene.remove(this.group);
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).neonNightMarketHeist;
  }
}
