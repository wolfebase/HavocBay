import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

/**
 * PalmCrowdSurfer - the reacting rise. Ten beach peds stand behind a coral
 * surf front on the west pavement of street x = 328. Pay PAY.petty to start a
 * 150 s surf: the crowd's hands rise toward you (cheer) and tap Ride to surf
 * each rise. Hold Shout too long and they duck - riding while ducked costs
 * 10 s and raises heat. Six clean rides pay PAY.job and clear 25 heat.
 */
const CX = 316.5;
const CZ = -176;
const NEAR = 300;
const PEDS = 10;
const Z0 = -192;
const Z1 = -160;
const SURF_S = 150;
const RISE_S = 3.2;
const SETTLE_S = 1.6;
const DUCK_S = 4;
const HEAT_DUCK = 25;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const r = ((hex >> 16) & 255) / 255, gg = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  for (let i = 0; i < n; i++) { col[i * 3] = r; col[i * 3 + 1] = gg; col[i * 3 + 2] = b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export class PalmCrowdSurfer implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private folk: Crowd;
  private pedAct: string[] = [];
  private frontGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x12333a, emissive: 0x2fd8ff, emissiveIntensity: 0.8 });
  private lampGeo = new THREE.BoxGeometry(0.18, 2.4, 0.18);
  private lamp: THREE.Mesh;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'rise' | 'settle' | 'duck' = 'rise';
  private phaseT = 0;
  private left = 0;
  private rides = 0;
  private ducked = 0;
  private riseId = 0;
  private rodeRise = -1;
  private blip = { x: CX, z: CZ, color: '#ff7a59', size: 8 };

  constructor(private game: Game) {
    (game as any).palmCrowdSurfer = this;
    this.group.name = 'palm-crowd-surfer';
    this.liveGroup.name = 'palm-crowd-surfer-live';
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group, this.liveGroup);
    props.add(this.group, 'neon', { x: 315.8, y: 4.2, z: CZ, rotY: Math.PI / 2, text: 'SURF', color: 0x2fd8ff });
    props.add(this.liveGroup, 'lamp', { x: 315.5, z: -152 });
    props.add(this.liveGroup, 'floodlight', { x: 315.2, z: -200 });
    props.add(this.liveGroup, 'stall', { x: 315, z: -190, rotY: Math.PI / 2, text: 'WAVE CLUB', color: 0xff7a59 });
    props.add(this.liveGroup, 'desk', { x: 314.8, z: -152, rotY: Math.PI / 2, text: 'SURF CLUB' });
    props.add(this.liveGroup, 'cones', { x: 317.5, z: -153 });
    this.buildFront();
    this.lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lamp.position.set(317.6, 1.2, CZ);
    this.lamp.castShadow = false;
    this.group.add(this.lamp);
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0x2fd8ff, owner: this.group });
    this.folk = crowd('beach', PEDS, { owner: this.liveGroup, act: 'stand' });
    for (let i = 0; i < PEDS; i++) this.pedAct.push('stand');
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9c9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.placePeds();
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(321.5, 0.9, -188), Math.PI / 2, 0xff7a59);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(paint(g, hex));
    };
    add(1.6, 2.4, 36, 315.6, 1.2, CZ, 0xc94f38);
    add(1.0, 1.8, 36, 316.6, 0.9, CZ, 0xff7a59);
    add(0.5, 1.1, 36, 317.2, 0.55, CZ, 0xffa08a);
    add(0.28, 0.28, 36, 317.0, 2.35, CZ, 0x2fd8ff);
    add(0.28, 0.28, 36, 316.0, 1.95, CZ, 0x2fd8ff);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private pedZ(i: number): number { return Z0 + (Z1 - Z0) * (i / (PEDS - 1)); }

  private placePeds() {
    for (let i = 0; i < PEDS; i++) this.folk.setAt(i, 313.8, 0, this.pedZ(i), Math.PI / 2);
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'palm crowd surf entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the surf`);
      return;
    }
    this.active = true;
    this.liveGroup.visible = true;
    this.left = SURF_S;
    this.rides = 0;
    this.ducked = 0;
    this.phase = 'rise';
    this.phaseT = 0;
    this.riseId++;
    this.rodeRise = -1;
    this.game.hud.toast('SURF STARTED', 'Ride the rise - 6 rides pays job cash');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.liveGroup.visible = false;
    this.setHud('');
    this.ring.setColor(0x2fd8ff);
    this.placePeds();
    for (let i = 0; i < PEDS; i++) this.setPed(i, 'stand');
  }

  busy(): boolean { return this.active; }

  private setPed(i: number, act: 'stand' | 'cheer' | 'clap') {
    if (this.pedAct[i] === act) return;
    this.pedAct[i] = act;
    this.folk.act(i, act);
  }

  private duck() {
    if (!this.active || this.phase === 'duck') return;
    this.phase = 'duck';
    this.phaseT = 0;
    this.game.hud.toast('CROWD DUCKS!', 'You held the shout too long');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private rideGood() {
    if (!this.active || this.phase !== 'rise' || this.rodeRise === this.riseId) return;
    this.rodeRise = this.riseId;
    this.rides++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'palm crowd surf ride' });
    this.game.hud.toast(`RIDDEN ${this.rides}/6`, `+${PAY.petty} dollars`);
    if (this.rides >= 6) {
      const clean = this.ducked === 0;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm crowd surf - six rides' });
      if (clean) { try { this.game.wanted.addHeat(-25); } catch { /* heat optional */ } this.game.hud.toast('CLEAN SURF BANKED', `+${PAY.job} dollars - heat cleared`); }
      else this.game.hud.toast('SURF BANKED', `+${PAY.job} dollars`);
      this.stop();
    }
  }

  private rideDucked() {
    if (!this.active || this.phase !== 'duck') return;
    this.ducked++;
    this.left -= 10;
    try { this.game.wanted.addHeat(HEAT_DUCK); } catch { /* heat optional */ }
    this.game.hud.toast('DUCKED RIDE', '10 seconds lost - heat up');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.liveGroup.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.liveGroup.visible = this.active;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const playerDist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const nearPlayer = playerDist2 < 900;

    if (this.active) {
      this.left -= d;
      this.phaseT += d;
      if (this.phase === 'rise' && this.phaseT >= RISE_S) { this.phase = 'settle'; this.phaseT = 0; }
      else if (this.phase === 'settle' && this.phaseT >= SETTLE_S) { this.phase = 'rise'; this.phaseT = 0; this.riseId++; this.rodeRise = -1; }
      else if (this.phase === 'duck' && this.phaseT >= DUCK_S) { this.phase = 'rise'; this.phaseT = 0; this.riseId++; this.rodeRise = -1; }
      if (this.left <= 0) { const n = this.rides; this.stop(); this.game.hud.toast('SURF OVER', `${n} ride${n === 1 ? '' : 's'} banked`); return; }
      const breathe = this.phase === 'rise' ? 1.3 + Math.sin(this.game.time * 6) * 0.7 : this.phase === 'duck' ? 0.15 : 0.7;
      this.lampMat.emissiveIntensity = breathe;
      this.ring.setColor(this.phase === 'rise' ? 0xff7a59 : this.phase === 'duck' ? 0xff4444 : 0x2fd8ff);
      if (dx * dx + dz * dz < 22500) {
        for (let i = 0; i < PEDS; i++) {
          this.setPed(i, this.phase === 'rise' ? 'cheer' : this.phase === 'duck' ? 'stand' : 'clap');
          if (this.phase === 'rise') this.folk.beat(i, this.game.time * 1.8);
          this.folk.setAt(i, 313.8, 0, this.pedZ(i), Math.PI / 2);
        }
      }
      if (nearPlayer) {
        this.setHud(this.phase === 'rise' ? `HANDS RISING - Ride! ${this.rides}/6 - ${Math.max(0, Math.ceil(this.left))}s left`
          : this.phase === 'duck' ? `CROWD DUCKED - wait for the rise! ${this.rides}/6`
          : `Hands coming down - ${this.rides}/6 - ${Math.max(0, Math.ceil(this.left))}s left`);
      } else this.setHud('');
      if (nearPlayer) this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
      this.lampMat.emissiveIntensity = 0.8 + Math.sin(this.game.time * 2) * 0.2;
    }

    if (!this.game.player.vehicle && !this.game.dead && playerDist2 < 20.25) {
      const inter = (this.game as any).interact;
      if (inter?.offer) {
        if (!this.active) {
          inter.offer({ id: 'palm-crowd-surfer-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 3, label: `Start the surf - ${PAY.petty} dollars, 6 rides pays ${PAY.job} dollars`, act: () => this.start() });
        } else {
          if (this.phase === 'rise' && this.rodeRise !== this.riseId)
            inter.offer({ id: 'palm-crowd-surfer-ride', x: CX, y: 1, z: CZ, r: 4.5, priority: 5, label: `Ride the rise - +${PAY.petty} dollars`, act: () => this.rideGood() });
          else if (this.phase === 'duck')
            inter.offer({ id: 'palm-crowd-surfer-ducked', x: CX, y: 1, z: CZ, r: 4.5, priority: 5, label: 'Ride anyway - ducked, costs 10s', act: () => this.rideDucked() });
          if (this.phase !== 'duck')
            inter.offer({ id: 'palm-crowd-surfer-shout', x: CX, y: 1, z: CZ, r: 4.5, priority: 2, hold: 2, label: 'Shout - hold 2s (crowd ducks!)', act: () => this.duck() });
        }
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.phase, rides: this.rides, ducked: this.ducked, left: Math.max(0, Math.ceil(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.liveGroup.visible = false;
    this.game.gfx.scene.remove(this.group, this.liveGroup);
    this.folk.dispose();
    this.ring.remove();
    this.frontGeo?.dispose();
    this.lampGeo.dispose();
    this.lampMat.dispose();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).palmCrowdSurfer;
  }
}
