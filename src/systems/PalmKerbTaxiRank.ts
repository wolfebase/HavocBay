/**
 * S4265 - Palm Flats kerb taxi rank: the Streak Dispatch.
 * One offer starts a 150-second shift. Stand by a kerb bay and dispatch:
 * the wanted bay is ringed bright turquoise, the other bays dim coral.
 * A clean dispatch pays PAY.petty now and banks a streak bonus that doubles
 * every time (40, 80, 160 ...). One wrong taxi busts the whole pot and costs
 * 10 seconds. Walk away to bank the pot; 6 clean dispatches pay PAY.job too.
 * At rest only the TAXI neon and one 3 m ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 288, CZ = -480;
const NEAR = 300;
const GOAL = 6;
const SHIFT_S = 150;
const PENALTY_S = 10;
const BANK_DIST2 = 400; // 20 m from the rank: walking this far banks the pot
const BAY_X = [CX - 8, CX, CX + 8];
const BAY_Z = -487; // kerb bays, 5 m north of street z = -492

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

interface Departing { v: Vehicle; bay: number }

export class PalmKerbTaxiRank implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
  private bayRings: InstHandle[] = [];
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffd27a, emissiveIntensity: 1.6 });
  private blip = { x: CX, z: CZ, color: '#ff8c5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private porter: CharacterModel;
  private taxis: (Vehicle | null)[] = [null, null, null];
  private departing: Departing[] = [];
  private live = false;
  private startAt = 0;
  private streak = 0;
  private pot = 0;
  private cleans = 0;
  private wrongs = 0;
  private wanted = 0;
  private cooldown = 0;
  private hudAcc = 0;
  private lampStreak = -1;
  private disposed = false;
  private frontGeo: THREE.BufferGeometry | null = null;
  private bulbGeo: THREE.BufferGeometry | null = null;
  private boardLamp: THREE.Mesh | null = null;

  constructor(private game: Game) {
    (game as any).palmKerbTaxiRank = this;
    this.group.name = 'palm-kerb-taxi-rank';
    this.liveGroup.name = 'palm-kerb-taxi-rank-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 2.2, text: 'TAXI', color: 0xffd23f });
    for (let i = 0; i < 3; i++) {
      const h = inst.add('ring', { x: BAY_X[i], y: 0.05, z: BAY_Z, scale: 3, color: 0x2fe8d8, owner: this.liveGroup });
      h.setVisible(false);
      this.bayRings.push(h);
    }
    this.buildFront();
    // 6 PropKit props, all on the pavement (never in the street lanes).
    props.add(this.liveGroup, 'lamp', { x: CX - 4.5, z: CZ + 1.5, color: 0xffd27a });
    props.add(this.liveGroup, 'floodlight', { x: CX + 4.5, z: CZ + 1.5, rotY: Math.PI, color: 0x2fe8d8 });
    props.add(this.liveGroup, 'stall', { x: CX - 7.5, z: CZ + 1.2, text: 'TAXI QUEUE', color: 0x2fe8d8 });
    props.add(this.liveGroup, 'cones', { x: CX + 8.5, z: CZ + 1.8, color: 0xff8c5a });
    props.add(this.liveGroup, 'barrier', { x: CX + 2, z: CZ + 2.2, rotY: 0.15, color: 0xe8563a });
    this.porter = new CharacterModel(MODELS.man);
    try { this.porter.applyLook(randomLook('worker', false, () => 0.47)); } catch { /* queued */ }
    this.porter.object.position.set(CX, 0, CZ - 1.4);
    this.porter.object.rotation.y = Math.PI;
    this.porter.whenReady.then(() => { if (!this.disposed) { try { this.porter.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
    this.liveGroup.add(this.porter.object);
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.endShift('lost'); });
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => { g.translate(x, y, z); parts.push(tint(g, hex)); };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => add(new THREE.BoxGeometry(w, h, d).toNonIndexed(), x, y, z, hex);
    // Stucco rank front in coral / sand / turquoise, facing the street (-z).
    box(11.4, 0.28, 0.55, CX, 0.14, CZ - 2.5, 0xe8c98a);
    box(11, 2.3, 0.35, CX, 1.35, CZ - 2.5, 0xe8563a);
    box(11.4, 0.35, 0.45, CX, 2.65, CZ - 2.5, 0x2fe8d8);
    box(11.4, 0.22, 0.42, CX, 0.42, CZ - 2.5, 0xf2e3c4);
    // Dispatch board: dark panel with 6 turquoise slot ticks the streak lamp climbs.
    box(3.6, 1.7, 0.14, CX, 1.5, CZ - 2.34, 0x16202a);
    box(3.8, 0.16, 0.16, CX, 2.42, CZ - 2.34, 0xffd23f);
    for (let i = 0; i < GOAL; i++) box(0.22, 0.14, 0.06, CX - 1.5 + i * 0.6, 0.85, CZ - 2.26, 0x2fe8d8);
    // Side panels and a coral band.
    box(2.2, 1.1, 0.12, CX - 4.1, 1.5, CZ - 2.34, 0xf2e3c4);
    box(2.2, 1.1, 0.12, CX + 4.1, 1.5, CZ - 2.34, 0xf2e3c4);
    // Kerb rail: posts + top rail + sand kick-board.
    for (let i = 0; i <= 5; i++) box(0.18, 1.0, 0.18, CX - 10 + i * 4, 0.5, CZ - 1.2, 0x8a5a3a);
    box(20.4, 0.12, 0.12, CX, 1.0, CZ - 1.2, 0xe8563a);
    box(20.4, 0.18, 0.18, CX, 0.22, CZ - 1.2, 0xe8c98a);
    // Front lamp post; head and board lamp share one unique emissive material.
    box(0.18, 2.6, 0.18, CX - 5.2, 1.3, CZ - 1.6, 0x445060);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
    this.bulbGeo = new THREE.SphereGeometry(0.2, 10, 8);
    const bulb = new THREE.Mesh(this.bulbGeo, this.lampMat);
    bulb.position.set(CX - 5.2, 2.75, CZ - 1.6);
    bulb.castShadow = false;
    this.liveGroup.add(bulb);
    this.boardLamp = new THREE.Mesh(this.bulbGeo, this.lampMat);
    this.boardLamp.position.set(CX, 0.85, CZ - 2.2);
    this.boardLamp.castShadow = false;
    this.liveGroup.add(this.boardLamp);
  }

  private nextBonus(): number { return PAY.petty * (1 << Math.min(this.streak, 6)); }

  private paintRings() {
    for (let i = 0; i < 3; i++) this.bayRings[i].setColor(i === this.wanted ? 0x2fe8ff : 0x664433);
  }

  start() { if (!this.live && !this.disposed) this.begin(); }
  stop() { if (this.live) this.endShift('lost'); }
  busy() { return this.live; }

  private spawnTaxi(bay: number) {
    try {
      const v = this.game.spawnVehicle('taxi', new THREE.Vector3(BAY_X[bay], 0.9, BAY_Z), Math.PI / 2, 0xffd23f);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.taxis[bay] = v;
    } catch { this.taxis[bay] = null; }
  }

  private removeTaxis() {
    for (const v of this.taxis) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    }
    this.taxis = [null, null, null];
    for (const d of this.departing) {
      if (!d.v.destroyed && this.game.player.vehicle !== d.v) { try { this.game.removeVehicle(d.v); } catch { /* gone */ } }
    }
    this.departing.length = 0;
  }

  private begin() {
    this.live = true;
    this.liveGroup.visible = true;
    this.startAt = this.game.time;
    this.streak = 0; this.pot = 0; this.cleans = 0; this.wrongs = 0;
    this.wanted = Math.floor(Math.random() * 3);
    this.cooldown = 0; this.lampStreak = -1;
    for (const h of this.bayRings) h.setVisible(true);
    this.paintRings();
    for (let i = 0; i < 3; i++) this.spawnTaxi(i);
    try { this.porter.play('idle', 0); } catch { /* loading */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-kerb-taxi-rank', text: 'Dispatch the bright bay - clean doubles the streak' });
    this.game.hud.toast('DISPATCH SHIFT', `150 seconds - clean pays ${PAY.petty} plus a doubling streak bonus. Wrong taxi busts it.`);
  }

  private endShift(kind: 'won' | 'banked' | 'lost') {
    if (!this.live) return;
    this.live = false;
    this.liveGroup.visible = false;
    for (const h of this.bayRings) h.setVisible(false);
    this.removeTaxis();
    this.game.bus.emit('mission', { kind: kind === 'lost' ? 'fail' : 'pass', id: 'palm-kerb-taxi-rank' });
    if (kind === 'lost' && this.cleans > 0) this.game.hud.toast('SHIFT OVER', `${this.cleans} clean, streak pot ${this.pot} lost`);
    this.setHud('');
  }

  private bankShift() {
    if (this.pot > 0) {
      this.game.bus.emit('cash', { amount: this.pot, reason: 'taxi streak banked' });
      this.game.hud.toast('STREAK BANKED', `+${this.pot} dollars after ${this.cleans} clean`);
    } else {
      this.game.hud.toast('WALKED AWAY', 'Nothing banked - no streak pot');
    }
    const pot = this.pot; this.pot = 0;
    if (pot > 0) (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    this.endShift(pot > 0 ? 'banked' : 'lost');
  }

  private winShift() {
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean dispatches' });
    if (this.pot > 0) this.game.bus.emit('cash', { amount: this.pot, reason: 'taxi streak banked' });
    this.game.hud.toast('SIX CLEAN!', `+${PAY.job} dollars plus ${this.pot} streak pot`);
    try { this.game.wanted.addHeat(-25); } catch { /* wanted optional */ }
    this.pot = 0;
    this.endShift('won');
  }

  private playerBay(p: { x: number; z: number }): number {
    let best = -1, bestD = 1e9;
    for (let i = 0; i < 3; i++) {
      const dx = p.x - BAY_X[i], dz = p.z - CZ;
      const d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; best = i; }
    }
    return bestD < 100 ? best : -1;
  }

  private dispatch() {
    if (!this.live || this.disposed || this.cooldown > 0) return;
    this.cooldown = 0.4;
    const bay = this.playerBay(this.game.player.position);
    if (bay < 0) return;
    if (bay !== this.wanted) {
      this.streak = 0; this.pot = 0; this.wrongs++;
      this.startAt -= PENALTY_S; // costs 10 seconds
      this.paintRings();
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('WRONG TAXI!', `${PENALTY_S} seconds off - streak and pot busted. Dispatch the bright bay.`);
      return;
    }
    const bonus = this.nextBonus();
    this.cleans++; this.streak++; this.pot += bonus;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'taxi dispatch' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    const v = this.taxis[bay];
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      v.input.handbrake = false; v.input.throttle = 0.7; v.input.steer = 0;
      this.departing.push({ v, bay });
      this.taxis[bay] = null;
      this.spawnTaxi(bay);
    }
    let next = this.wanted;
    while (next === this.wanted) next = Math.floor(Math.random() * 3);
    this.wanted = next;
    this.paintRings();
    if (this.cleans >= GOAL) { this.winShift(); return; }
    this.game.hud.toast(`CLEAN x${this.streak}`, `+${PAY.petty} now, +${bonus} to the pot - next bonus ${this.nextBonus()}. Walk away to bank.`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const pDist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      this.setHud('');
      if (pDist2 < 36 && onFoot) {
        const inter = (this.game as any).interact;
        if (inter && typeof inter.offer === 'function') {
          inter.offer({ id: 'palm-kerb-taxi-rank', x: CX, y: 1, z: CZ, r: 6, priority: 3,
            label: `Start dispatch shift - 150s, clean pays ${PAY.petty} plus streak bonus`, act: () => this.begin() });
        }
      }
      return;
    }
    this.cooldown = Math.max(0, this.cooldown - dt);
    const left = SHIFT_S - (this.game.time - this.startAt);
    if (left <= 0) { this.endShift('lost'); return; }
    if (pDist2 > BANK_DIST2) { this.bankShift(); return; } // walking away banks the streak
    // Departing taxis pull east along the street; drop them once clear.
    for (let i = this.departing.length - 1; i >= 0; i--) {
      const d = this.departing[i];
      if (d.v.destroyed) { this.departing.splice(i, 1); continue; }
      if (d.v.position.x - BAY_X[d.bay] > 14 || Math.abs(d.v.position.z - BAY_Z) > 6) {
        d.v.input.throttle = 0;
        if (this.game.player.vehicle !== d.v && !d.v.destroyed) { try { this.game.removeVehicle(d.v); } catch { /* gone */ } }
        this.departing.splice(i, 1);
      }
    }
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      this.porter.update(dt);
      this.porter.object.position.x = CX + Math.sin(this.game.time * 0.35) * 2.5;
      this.porter.object.rotation.y = Math.PI + Math.sin(this.game.time * 0.35) * 0.4;
    }
    this.lampMat.emissiveIntensity = (this.streak > 0 ? 2.2 : 1.5) + Math.sin(this.game.time * (this.streak > 0 ? 7 : 3)) * 0.7;
    if (this.boardLamp && this.lampStreak !== this.streak) {
      this.lampStreak = this.streak;
      this.boardLamp.position.y = 0.85 + this.streak * 0.26;
    }
    this.hudAcc += dt;
    if (this.hudAcc >= 0.25) {
      this.hudAcc = 0;
      if (pDist2 < 900 && onFoot) {
        this.setHud(this.streak > 0
          ? `STREAK x${this.streak} - pot ${this.pot} - next bonus ${this.nextBonus()} - ${Math.ceil(left)}s - walk away to bank`
          : `DISPATCH the bright bay - ${this.cleans}/${GOAL} clean - ${Math.ceil(left)}s`);
      } else this.setHud('');
    }
    this.game.frameBlips.push(this.blip);
    if (pDist2 < 100 && onFoot) {
      const bay = this.playerBay(p);
      const inter = (this.game as any).interact;
      if (bay >= 0 && inter && typeof inter.offer === 'function') {
        inter.offer({ id: 'palm-kerb-taxi-dispatch', x: BAY_X[bay], y: 1, z: CZ, r: 6, priority: 4,
          label: `Dispatch bay ${bay + 1} - clean pays ${PAY.petty} plus streak bonus`,
          act: () => this.dispatch() });
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, streak: this.streak, pot: this.pot, cleans: this.cleans,
      wanted: this.live ? this.wanted : -1, taxis: this.taxis.filter(Boolean).length,
      left: this.live ? Math.max(0, Math.round(SHIFT_S - (this.game.time - this.startAt))) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    for (const h of this.bayRings) h.remove();
    this.ring.remove();
    this.frontGeo?.dispose();
    this.bulbGeo?.dispose();
    this.lampMat.dispose();
    this.removeTaxis();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).palmKerbTaxiRank;
  }
}
