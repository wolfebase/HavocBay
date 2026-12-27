/**
 * S4199 - Downtown race grid: the wave is the slot.
 * A steel grid front with a RACE neon sign stands on the pavement at
 * (-340,-12), 12 m west of street x=-328. One offer starts a 150 s grid for
 * PAY.petty and brings two race cars into the kerb bay at x=-334.5 (lanes
 * free). The marshal waves in bursts; tapping to slot on the wave is a clean
 * slot, tapping while the marshal is still costs 10 s. Six clean slots bank
 * PAY.job. At rest only the RACE sign and a small ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -340, CZ = -12;
const NEAR = 300;
const KERB_X = -334.5;
const JOIN_R = 4.5;
const RUN_T = 150, NEED = 6, STILL_COST = 10;
const WAVE_T = 1.3, STILL_T = 1.3, CYCLE_T = WAVE_T + STILL_T;
const SLOT_CD = 0.6;
const STEEL = 0x2a3038, AMBER = 0xffb52e, DARK = 0x14171d, GLASS = 0x9fd8e8;

export class DowntownRaceStartLive implements System {
  static anchor = { x: CX, z: CZ, r: 45 };

  private group = new THREE.Group();
  private restProps: THREE.Object3D[] = [];
  private front: THREE.Group | null = null;
  private flag: THREE.Mesh | null = null;
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffcf3f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private cars: Vehicle[] = [];
  private folk: Crowd | null = null;
  private lampMat = mats.unique({ color: 0x331a00, emissive: 0xffb52e, emissiveIntensity: 0.3, roughness: 0.4 });
  private flagMat = mats.uniqueBasic({ color: 0xffb52e });
  private frameGeo: THREE.BufferGeometry | null = null;
  private flagGeo: THREE.BufferGeometry | null = null;
  private myGeos: THREE.BufferGeometry[] = [];

  private live = false;
  private left = 0;
  private elapsed = 0;
  private clean = 0;
  private slotCd = 0;
  private wasWaving = false;

  constructor(private game: Game) {
    (game as any).downtownRaceStartLive = this;
    this.group.name = 'downtown-race-start-live';
    game.gfx.scene.add(this.group);
    const neon = props.add(this.group, 'neon', { x: CX, y: 3.6, z: CZ, rotY: Math.PI / 2, text: 'RACE', color: 0xffcf3f });
    if (neon) this.restProps.push(neon);
    this.buildFront();
    this.folk = crowd('worker', 1, { owner: this.group, act: 'stand', still: () => true, look: () => ({ top: 0xffb52e }) });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xffcf3f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
    geo.toNonIndexed(); geo.rotateY(ry); geo.translate(x, y, z);
    const n = geo.attributes.position.count;
    const col = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(geo);
  }

  private buildFront() {
    const g = new THREE.Group();
    g.name = 'grid-front';
    const parts: THREE.BufferGeometry[] = [];
    for (const dz of [-3.2, 3.2]) this.part(parts, new THREE.BoxGeometry(0.4, 4.6, 0.4), STEEL, CX, 2.3, CZ + dz);
    this.part(parts, new THREE.BoxGeometry(0.4, 0.4, 7.2), STEEL, CX, 4.5, CZ);
    this.part(parts, new THREE.BoxGeometry(0.18, 1.5, 6.4), DARK, CX - 0.12, 3.5, CZ);
    this.part(parts, new THREE.BoxGeometry(0.12, 0.16, 6.4), AMBER, CX + 0.02, 4.2, CZ);
    // slot rail with six slot ticks at 1.1 m, facing the street
    this.part(parts, new THREE.BoxGeometry(0.35, 0.16, 6.8), STEEL, CX, 1.1, CZ);
    for (let i = 0; i < NEED; i++) this.part(parts, new THREE.BoxGeometry(0.4, 0.34, 0.5), i % 2 ? AMBER : GLASS, CX, 1.28, CZ - 2.5 + i);
    // marshal post with a lamp head on top
    this.part(parts, new THREE.BoxGeometry(0.3, 3.4, 0.3), STEEL, CX + 1.6, 1.7, CZ + 2.9);
    this.part(parts, new THREE.BoxGeometry(0.7, 0.5, 0.7), DARK, CX + 1.6, 3.65, CZ + 2.9);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.frameGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.65 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      g.add(mesh);
    }
    const lampGeo = new THREE.BoxGeometry(0.42, 0.34, 0.42);
    this.flagGeo = lampGeo;
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX + 1.6, 3.95, CZ + 2.9);
    g.add(lamp);
    // waving flag on a short staff beside the marshal, spun while the wave is on
    const flagGeo = new THREE.PlaneGeometry(0.9, 0.55);
    this.myGeos.push(flagGeo);
    const flag = new THREE.Mesh(flagGeo, this.flagMat);
    flag.position.set(CX + 1.6, 1.35, CZ + 2.3);
    flag.name = 'wave-flag';
    this.flag = flag;
    g.add(flag);
    const lampProp = props.add(g, 'lamp', { x: CX - 2, z: CZ - 5, color: 0xffd98a });
    const flood = props.add(g, 'floodlight', { x: CX + 2, z: CZ - 5, rotY: Math.PI / 2, color: 0x35e0ff });
    const cones = props.add(g, 'cones', { x: CX + 2.6, z: CZ - 6.4, rotY: Math.PI / 2 });
    for (const p of [lampProp, flood, cones]) if (p) this.restProps.push(p);
    g.visible = false;
    this.front = g;
    this.group.add(g);
  }

  start() { if (!this.disposed && !this.live) this.tryStart(); }
  stop() { this.end(false); }
  busy(): boolean { return this.live; }

  private spawnCar(z: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle('race' in VEHICLE_SPECS ? 'race' : 'sports', new THREE.Vector3(KERB_X, 0.9, z), 0, color);
      v.driver = 'ai'; v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; v.headlightsOn = true;
      return v;
    } catch { return null; }
  }

  private tryStart() {
    if (this.live || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'grid entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for the grid`);
      return;
    }
    const a = this.spawnCar(CZ - 4.5, 0xd8121f), b = this.spawnCar(CZ + 4.5, 0x2f8f5b);
    if (!a && !b) { this.game.hud.toast('GRID CANCELLED', 'No race cars free'); return; }
    if (a) this.cars.push(a);
    if (b) this.cars.push(b);
    this.live = true; this.left = RUN_T; this.elapsed = 0; this.clean = 0; this.slotCd = 0; this.wasWaving = false;
    if (this.front) this.front.visible = true;
    if (this.folk) this.folk.setVisible(0, true);
    this.game.hud.toast('GRID LIVE', `Slot on the wave - ${NEED} clean slots bank ${PAY.job} dollars`);
  }

  private end(banked: boolean) {
    for (const v of this.cars) if (!v.destroyed && this.game.player.vehicle !== v) {
      try { v.input.throttle = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
    this.cars.length = 0;
    if (!this.live) return;
    this.live = false;
    if (this.front) this.front.visible = false;
    if (this.folk) this.folk.setVisible(0, false);
    this.lampMat.emissiveIntensity = 0.3;
    this.setHud('');
    if (!banked) this.game.hud.toast('GRID OVER', this.clean > 0 ? `${this.clean} clean slots - not banked` : 'The grid timed out');
  }

  private waving() { return (this.elapsed % CYCLE_T) < WAVE_T; }

  private slot() {
    if (!this.live || this.slotCd > 0) return;
    this.slotCd = SLOT_CD;
    if (this.waving()) {
      this.clean++;
      this.game.hud.toast('CLEAN SLOT!', `${this.clean}/${NEED} - slot it on the wave`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.2, CZ) }); } catch { /* audio optional */ }
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean wave slots' });
        this.game.hud.toast('GRID BANKED!', `+${PAY.job} dollars - six clean slots`);
        this.end(true);
      }
    } else {
      this.left = Math.max(0, this.left - STILL_COST);
      this.game.hud.toast('STILL MARSHAL', 'No wave - 10 s off the grid');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.2, CZ) }); } catch { /* audio optional */ }
      if (this.left <= 0) this.end(false);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;
    const p = this.game.player.position;
    const nearSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < JOIN_R * JOIN_R;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.live) {
      if (onFoot && nearSpot) {
        (this.game as any).interact?.offer({
          id: 'downtown-race-start-live-grid', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 6,
          label: `Start the grid - ${PAY.petty} dollars, ${NEED} clean slots`,
          act: () => this.tryStart(),
        });
        this.setHud('GRID - start for the wave slot');
      } else this.setHud('');
      return;
    }

    this.elapsed += d;
    this.left -= d;
    this.slotCd = Math.max(0, this.slotCd - d);
    if (this.left <= 0) { this.end(false); return; }
    this.game.frameBlips.push(this.blip);
    const waving = this.waving();
    if (waving !== this.wasWaving) {
      this.wasWaving = waving;
      if (this.folk) this.folk.act(0, waving ? 'cheer' : 'stand');
    }
    if (this.folk) this.folk.setAt(0, CX + 1.6, 0, CZ + 2.9, Math.PI / 2);
    this.lampMat.emissiveIntensity = waving ? 2.2 + Math.sin(this.elapsed * 12) * 1.1 : 0.3;
    if (this.flag) {
      this.flag.rotation.y = waving ? Math.sin(this.elapsed * 9) * 0.9 : 0;
      this.flag.rotation.z = waving ? 0.35 + Math.sin(this.elapsed * 12) * 0.2 : 0;
    }
    if (onFoot && nearSpot && this.slotCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'downtown-race-start-live-slot', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 6,
        label: waving ? `Wave slot - tap now (${this.clean}/${NEED})` : `Marshal still - wait for the wave (${this.clean}/${NEED})`,
        act: () => this.slot(),
      });
    }
    this.setHud(nearSpot
      ? `${waving ? 'WAVE - tap to slot' : 'Still - wait for the wave'} ${this.clean}/${NEED} - ${Math.ceil(this.left)} s`
      : `GRID ${this.clean}/${NEED} - ${Math.ceil(this.left)} s`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, waving: this.live && this.waving(), left: Math.max(0, Math.round(this.left)), clean: this.clean, cars: this.cars.length };
  }

  dispose() {
    this.disposed = true;
    this.end(false);
    this.hud?.remove();
    this.ring.remove();
    this.folk?.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    if (this.frameGeo) this.frameGeo.dispose();
    if (this.flagGeo) this.flagGeo.dispose();
    this.lampMat.dispose(); this.flagMat.dispose();
    delete (this.game as any).downtownRaceStartLive;
  }
}
