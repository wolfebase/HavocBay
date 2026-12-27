// clearing: 50
/**
 * S4151 - North forest Breath Drop at 1060, -1174 (ground y 52.3).
 * Three marshals breathe in turn on a 4.5 s cycle. The flag only drops on
 * the third breath, so a launch only counts on breath 3. A launch on
 * breath 1 is a jump start (heat), on breath 2 it is wrong order.
 * Wrong-order launches cost 10 s. Pay PAY.petty for a 150 s start;
 * 6 clean launches pay PAY.job. Two race cars only while a run is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = 1060, CZ = -1174, GY = 52.3;
const NEAR = 300;
const RUN_S = 150;
const CYCLE_S = 4.5;
const BREATH_S = 1.5; // three breaths per cycle
const NEED_LAUNCHES = 6;
const GOLD = 0xd4a017;
const RUST = 0xb4552d;
const TIMBER = 0x7a5230;
const STONE = 0x8d8a80;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class NorthForestRaceStart implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring = inst.add('ring', { x: CX, y: GY + 0.05, z: CZ, scale: 3, color: GOLD, owner: this.group });
  private lampMat = mats.unique({ color: RUST, emissive: RUST, emissiveIntensity: 0.3 });
  private frontMesh: THREE.Mesh | null = null;
  private frontGeo: THREE.BufferGeometry | null = null;
  private flag: THREE.Mesh | null = null;
  private flagGeo: THREE.BufferGeometry | null = null;
  private lampHead: THREE.Mesh | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private marshals: CharacterModel[] = [];
  private extraProps: THREE.Object3D[] = [];
  private cars: Vehicle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#d4a017', size: 9 };
  private live = false;
  private runStart = 0;
  private launches = 0;
  private readyAt = 0;
  private breath = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).northForestRaceStart = this;
    this.group.name = 'north-forest-race-start';
    // The only PropKit prop visible at rest: the gold START sign.
    props.add(this.group, 'sign', { x: CX, y: GY + 3.4, z: CZ - 7.5, rotY: 0, text: 'START', color: GOLD });
    // Live-only dressing (at most 6 props total).
    this.extraProps.push(props.add(this.group, 'lamp', { x: CX - 6, y: GY, z: CZ - 3, color: 0xffd27a }));
    this.extraProps.push(props.add(this.group, 'floodlight', { x: CX + 6.5, y: GY, z: CZ - 2, rotY: -Math.PI / 2, color: GOLD }));
    this.extraProps.push(props.add(this.group, 'stall', { x: CX - 7.5, y: GY, z: CZ + 1, rotY: Math.PI / 2, text: 'MARSHALS', color: RUST }));
    this.extraProps.push(props.add(this.group, 'desk', { x: CX + 7.5, y: GY, z: CZ + 1, rotY: -Math.PI / 2, text: 'START' }));
    this.extraProps.push(props.add(this.group, 'cones', { x: CX + 6, y: GY, z: CZ + 7.5, rotY: -Math.PI / 2, color: RUST }));
    this.buildFront();
    this.buildFlagAndLamp();
    this.buildMarshals();
    this.setLiveVisuals(false);
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: the breath still runs */ }
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    // Timber start front (faces +z, toward the cars).
    for (const dx of [-5.5, -1.8, 1.8, 5.5]) {
      add(new THREE.BoxGeometry(0.42, 4.2, 0.42), CX + dx, GY + 2.1, CZ - 5.5, TIMBER);
      add(new THREE.BoxGeometry(1.1, 0.5, 1.1), CX + dx, GY + 0.25, CZ - 5.5, STONE);
      add(new THREE.BoxGeometry(1.1, 0.5, 1.1), CX + dx, GY + 4.0, CZ - 5.5, STONE);
    }
    add(new THREE.BoxGeometry(12, 0.4, 0.3), CX, GY + 4.1, CZ - 5.5, TIMBER);
    add(new THREE.BoxGeometry(12, 0.28, 0.2), CX, GY + 3.15, CZ - 5.5, GOLD);
    add(new THREE.BoxGeometry(12, 0.28, 0.2), CX, GY + 2.55, CZ - 5.5, RUST);
    add(new THREE.BoxGeometry(11.2, 1.05, 0.1), CX, GY + 3.5, CZ - 5.3, 0x2e2118);
    // Flag gantry over the start line.
    for (const dx of [-4.5, 4.5]) {
      add(new THREE.BoxGeometry(0.35, 3.6, 0.35), CX + dx, GY + 1.8, CZ, 0x3a3f4a);
      add(new THREE.BoxGeometry(1.1, 0.25, 1.1), CX + dx, GY + 0.12, CZ, STONE);
    }
    add(new THREE.BoxGeometry(9.4, 0.3, 0.3), CX, GY + 3.5, CZ, 0x3a3f4a);
    add(new THREE.BoxGeometry(9.4, 0.12, 0.12), CX, GY + 3.12, CZ, GOLD);
    // Start rail: low timber rail with a gold strip, in front of the cars.
    add(new THREE.BoxGeometry(9, 0.22, 0.22), CX, GY + 0.85, CZ + 4.2, TIMBER);
    add(new THREE.BoxGeometry(9, 0.1, 0.1), CX, GY + 1.0, CZ + 4.2, GOLD);
    for (const dx of [-4.4, -2.2, 0, 2.2, 4.4]) add(new THREE.BoxGeometry(0.18, 0.85, 0.18), CX + dx, GY + 0.42, CZ + 4.2, TIMBER);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    this.frontMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    this.frontMesh.castShadow = false; this.frontMesh.receiveShadow = true;
    this.frontMesh.matrixAutoUpdate = false; this.frontMesh.updateMatrix();
    this.group.add(this.frontMesh);
  }

  private buildFlagAndLamp() {
    // Flag cloth on the gantry's right post: drops during the third breath.
    this.flagGeo = new THREE.BoxGeometry(1.5, 0.85, 0.05);
    this.flag = new THREE.Mesh(this.flagGeo, mats.std({ color: RUST, roughness: 0.6 }));
    this.flag.position.set(CX + 3.6, GY + 2.95, CZ);
    this.flag.castShadow = false;
    this.group.add(this.flag);
    // One flag lamp on a pole, one unique emissive material.
    this.lampGeo = new THREE.BoxGeometry(0.6, 0.38, 0.6);
    this.lampHead = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampHead.position.set(CX + 4.9, GY + 2.9, CZ - 1.2);
    this.lampHead.castShadow = false;
    this.group.add(this.lampHead);
  }

  private buildMarshals() {
    for (let i = 0; i < 3; i++) {
      const m = new CharacterModel(i === 1 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('worker', i === 1, () => 0.31 + i * 0.17)); } catch { /* queued until ready */ }
      m.object.position.set(CX - 2.4 + i * 2.4, GY, CZ - 3.6);
      m.object.rotation.y = 0; // face the start line (+z)
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.marshals.push(m);
    }
  }

  private setLiveVisuals(live: boolean) {
    if (this.frontMesh) this.frontMesh.visible = live;
    if (this.flag) this.flag.visible = live;
    if (this.lampHead) this.lampHead.visible = live;
    for (const p of this.extraProps) p.visible = live;
    for (const m of this.marshals) m.object.visible = live;
  }

  start() { if (!this.live && !this.disposed) this.beginRun(); }
  stop() { if (this.live) this.endRun(false); }
  busy() { return this.live; }

  private beginRun() {
    this.live = true;
    this.runStart = this.game.time;
    this.launches = 0;
    this.readyAt = 0;
    this.breath = 0;
    this.setLiveVisuals(true);
    this.ring.setColor(GOLD);
    this.spawnCars();
    this.game.hud.toast('BREATH DROP', `150 seconds - launch only on breath 3, ${NEED_LAUNCHES} clean launches pay`);
  }

  private spawnCars() {
    this.clearCars();
    const spots: { x: number; color: number }[] = [
      { x: CX - 2.2, color: RUST },
      { x: CX + 2.2, color: GOLD },
    ];
    for (const s of spots) {
      try {
        const v = this.game.spawnVehicle('sports', new THREE.Vector3(s.x, GY + 0.9, CZ + 7), Math.PI, s.color);
        v.input.handbrake = true;
        this.cars.push(v);
      } catch { /* pen stays empty; the breath still runs */ }
    }
  }

  private clearCars() {
    for (const c of this.cars) {
      if (!c.destroyed && this.game.player.vehicle !== c) {
        try { this.game.removeVehicle(c); } catch { /* already gone */ }
      }
    }
    this.cars.length = 0;
  }

  private endRun(paid: boolean) {
    if (!this.live) return;
    this.live = false;
    this.clearCars();
    this.setLiveVisuals(false);
    this.ring.setColor(GOLD);
    this.lampMat.emissiveIntensity = 0.3;
    this.setHud('');
    if (!paid) this.game.hud.toast('BREATH DROP OVER', this.launches > 0 ? `You launched ${this.launches} clean` : 'No clean launches');
  }

  private breathState() {
    const t = Math.max(0, this.game.time - this.runStart);
    const cycle = (t % CYCLE_S) / BREATH_S;
    const idx = Math.min(2, Math.floor(cycle));
    return { idx, phase: cycle - idx };
  }

  private launch() {
    if (!this.live || this.disposed || this.game.time < this.readyAt) return;
    const { idx } = this.breathState();
    if (idx === 2) {
      this.launches++;
      this.readyAt = this.game.time + 1.2;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.launches >= NEED_LAUNCHES) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'north forest six clean breath launches' });
        this.game.hud.toast('SIX CLEAN LAUNCHES', `+${PAY.job} dollars - banked`);
        this.endRun(true);
      } else {
        this.game.hud.toast('CLEAN LAUNCH', `${this.launches}/${NEED_LAUNCHES} - wait for the next breath 3`);
      }
    } else {
      // Wrong order: 10 s off the pen. A first-breath launch is a jump start.
      this.readyAt = this.game.time + 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      if (idx === 0) {
        this.game.wanted.addHeat(50);
        this.game.hud.toast('JUMP START', 'Too early - heat rising, 10 seconds off the pen');
      } else {
        this.game.hud.toast('WRONG BREATH', 'Breath 2 is not the drop - 10 seconds off the pen');
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.live && this.game.time - this.runStart >= RUN_S) this.endRun(false);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      if (nearPlayer && onFoot) {
        (this.game as any).interact?.offer({
          id: 'north-forest-breath-start', x: CX, y: GY + 1, z: CZ, r: 6, priority: 4,
          label: `Start Breath Drop - ${PAY.petty} dollars, 6 launches pay ${PAY.job}`,
          act: () => {
            if (this.live || this.disposed) return;
            if (!charge(this.game, PAY.petty, 'north forest breath drop')) {
              this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
              return;
            }
            this.beginRun();
          },
        });
      }
      this.setHud('');
      return;
    }
    this.game.frameBlips.push(this.blip);
    const { idx, phase } = this.breathState();
    if (idx !== this.breath) this.breath = idx;
    const breathing = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2); // 0..1..0 across one breath
    // Marshals breathe in turn: only the active one leans and rises.
    for (let i = 0; i < this.marshals.length; i++) {
      const m = this.marshals[i];
      m.object.position.y = GY + (i === idx ? breathing * 0.1 : 0);
      m.object.rotation.x = i === idx ? -0.14 * breathing : 0;
      if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) m.update(dt);
    }
    // Flag drops and the lamp pulses gold only on the third breath.
    if (this.flag) this.flag.position.y = GY + 2.95 - (idx === 2 ? breathing * 0.75 : 0);
    if (idx === 2) {
      this.lampMat.emissive.setHex(GOLD); this.lampMat.color.setHex(GOLD);
      this.lampMat.emissiveIntensity = 1.2 + breathing * 2.2;
    } else {
      this.lampMat.emissive.setHex(RUST); this.lampMat.color.setHex(RUST);
      this.lampMat.emissiveIntensity = 0.3 + breathing * 0.7;
    }
    if (nearPlayer && onFoot) {
      const left = Math.max(0, Math.ceil(RUN_S - (this.game.time - this.runStart)));
      if (this.game.time < this.readyAt) {
        this.setHud(`OFF THE PEN - ${Math.ceil(this.readyAt - this.game.time)}s - ${left}s left`);
      } else {
        this.setHud(idx === 2 ? `BREATH 3 - LAUNCH NOW - ${this.launches}/${NEED_LAUNCHES} - ${left}s` : `BREATH ${idx + 1}/3 - wait for 3 - ${this.launches}/${NEED_LAUNCHES}`);
      }
      (this.game as any).interact?.offer({
        id: 'north-forest-breath-launch', x: CX, y: GY + 1, z: CZ, r: 6, priority: 4,
        label: idx === 2 ? `LAUNCH - third breath! ${this.launches}/${NEED_LAUNCHES}` : `Wait - breath ${idx + 1} of 3, launch on 3`,
        act: () => this.launch(),
      });
    } else this.setHud('');
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible, breath: this.breath,
      launches: this.launches, cars: this.cars.length,
      runLeft: this.live ? Math.max(0, Math.round(RUN_S - (this.game.time - this.runStart))) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.live) this.live = false;
    this.clearCars();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.frontGeo?.dispose();
    this.flagGeo?.dispose();
    this.lampGeo?.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).northForestRaceStart;
  }
}
