/**
 * S3594 - Lantern Races, now the lanterns race the wind (Palm Flats).
 * The wind is the starter: a lantern only counts while it drifts toward
 * the finish (east, +x). Six paper lanterns swing left/right every 5 s on
 * one unique emissive material, biased by game.weather wind.
 * One offer at the starter post (PAY.petty entry) starts a 120 s Drift
 * Race: hold 1 s on a lantern while it drifts east for PAY.petty; hold
 * while it drifts west costs 10 s. Six drifted lanterns pay PAY.job.
 * At rest: only the stucco race front, one ring (<= 3 m), a starter ped
 * and one parked car. Two materials of our own, merged front, 6 PropKit
 * props, update() returns beyond 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 369, CZ = -96;
const NEAR = 300;
const RACE_TIME = 120, TOTAL = 6, HOLD = 1, AT_STARTER = 6, AT_LANTERN = 4.5;
const PERIOD = 5; // seconds per left-right drift cycle

interface Lantern { baseX: number; phase: number; done: boolean; mesh: THREE.Mesh; }

export class LighthouseLanternRaces implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private lanterns: Lantern[] = [];
  private lanternMat = mats.unique({ color: 0xffd98a, emissive: 0xffb347, emissiveIntensity: 1.4, roughness: 0.6 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd98a', size: 8 };
  private disposed = false;
  private visible = false;
  private active = false;
  private roundT = 0;
  private done = 0;
  private driftPhase = 0;
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private racesDone = 0;

  constructor(private game: Game) {
    (game as any).lighthouseLanternRaces = this;
    this.group.name = 'lighthouse-lantern-races';
    game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildLanterns();
    props.add(this.group, 'neon', { x: CX, y: 3.5, z: CZ - 4.9, text: 'LANTERNS', color: 0x2fe8c8 });
    props.add(this.group, 'lamp', { x: CX - 9, z: CZ + 2.5 });
    props.add(this.group, 'desk', { x: CX - 13, z: CZ + 2, rotY: Math.PI / 2, text: 'START' });
    props.add(this.group, 'stall', { x: CX + 9, z: CZ - 4.5, rotY: Math.PI, text: 'LANTERN CREW', color: 0xff6a5e });
    props.add(this.group, 'floodlight', { x: CX + 12, z: CZ - 4.5, rotY: Math.PI });
    props.add(this.group, 'cones', { x: CX - 4, z: CZ + 3.4, rotY: Math.PI / 2 });
    this.ring = inst.add('ring', { x: CX - 13, y: 0.06, z: CZ + 2, scale: 2.5, color: 0x2fe8c8, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9b8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      this.ped = new CharacterModel(MODELS.woman ?? MODELS.man);
      this.ped.applyLook(randomLook('beach', true, () => 0.42));
      this.ped.object.position.set(CX - 12.2, 0, CZ + 1.4);
      this.ped.object.rotation.y = Math.PI / 2;
      this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
      this.group.add(this.ped.object);
    } catch { this.ped = null; }
    try {
      this.car = game.spawnVehicle('sedan', new THREE.Vector3(CX + 13, 0.9, CZ + 3.5), Math.PI / 2, 0xff6a5e);
    } catch { this.car = null; }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRace(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'lanternraces', name: 'LANTERNS', glyph: 'L', bg: '#0f4a44',
      rows: () => [
        { t: 'Drift race', s: this.active ? `${this.done}/${TOTAL} drifted - ${Math.ceil(this.roundT)}s left` : `Entry ${PAY.petty} - 6 lanterns, ${PAY.job} dollars bonus`, c: '#2fe8c8' },
        { t: 'Start a race', s: this.active ? 'Race running' : 'Hold at the starter post', act: () => { if (!this.active) this.startRace(); } },
      ],
    });
  }

  debug() {
    return { active: this.active, visible: this.visible, done: this.done, total: TOTAL, timeLeft: Math.ceil(Math.max(0, this.roundT)), racesDone: this.racesDone };
  }
  busy() { return this.active; }

  private tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    return g;
  }
  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(this.tint(g, hex).toNonIndexed());
    };
    box(16, 0.12, 9, CX, 0.06, CZ - 1, 0xe8d5a8);          // sand pad
    box(14, 4.2, 2.6, CX, 2.1, CZ - 6, 0xf2e6d0);           // stucco front
    box(14.6, 0.35, 3.1, CX, 4.35, CZ - 6, 0xff6a5e);        // coral cap
    box(14, 0.3, 0.2, CX, 2.9, CZ - 4.6, 0x2fe8c8);          // turquoise trim
    box(14, 0.3, 0.2, CX, 0.35, CZ - 4.6, 0x2fe8c8);
    for (let i = 0; i < 4; i++) box(1.6, 1.4, 0.15, CX - 5.4 + i * 3.6, 1.1, CZ - 4.62, 0x1d4a55); // windows
    for (const sx of [-11.5, 11.5]) {                       // coral lantern poles
      const pole = new THREE.CylinderGeometry(0.12, 0.16, 3.6, 8); pole.translate(CX + sx, 1.8, CZ - 4.4);
      parts.push(this.tint(pole, 0xff6a5e).toNonIndexed());
      const orb = new THREE.SphereGeometry(0.32, 10, 8); orb.translate(CX + sx, 3.8, CZ - 4.4);
      parts.push(this.tint(orb, 0xffd98a).toNonIndexed());
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'lantern-race-front'; mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }
  private buildLanterns() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.SphereGeometry(0.42, 12, 9); body.scale(1, 0.85, 1); parts.push(body);
    const cap = new THREE.CylinderGeometry(0.16, 0.2, 0.14, 8); cap.translate(0, 0.42, 0); parts.push(cap);
    const geo = mergeGeometries(parts.map((g) => g.toNonIndexed()), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    for (let i = 0; i < TOTAL; i++) {
      const baseX = CX - 10 + i * 4;
      const m = new THREE.Mesh(geo, this.lanternMat);
      m.name = 'drift-lantern'; m.castShadow = false; m.visible = false;
      m.position.set(baseX, 2.3, CZ + 0.5);
      this.group.add(m);
      this.lanterns.push({ baseX, phase: i * 0.35, done: false, mesh: m });
    }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, 2, CZ) });
  }
  private wind(): number {
    const w = (this.game as any).weather;
    return w && typeof w.wind?.x === 'number' ? w.wind.x : 1.5;
  }
  private driftSpeed(): number { return (Math.PI * 2 / PERIOD) * (0.85 + Math.min(0.5, Math.abs(this.wind()) * 0.04)); }
  private driftAmp(): number { return 1.2 + Math.min(0.6, Math.abs(this.wind()) * 0.06); }
  private lanternX(l: Lantern): number { return l.baseX + Math.sin(this.driftPhase + l.phase) * this.driftAmp(); }
  private driftingEast(l: Lantern): boolean { return Math.cos(this.driftPhase + l.phase) > 0; } // +x = toward finish

  private startRace() {
    if (this.active || this.game.dead || this.game.player.vehicle) return;
    if (!charge(this.game, PAY.petty, 'lantern drift race entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to race`, 3); return; }
    this.active = true; this.roundT = RACE_TIME; this.done = 0;
    for (const l of this.lanterns) { l.done = false; l.mesh.visible = true; l.mesh.scale.setScalar(1); }
    this.game.bus.emit('mission', { kind: 'start', id: 'lantern-drift-race', text: 'Ride the drift - 6 lanterns east' });
    this.game.hud.toast('DRIFT RACE', `120 seconds - hold a lantern while it drifts east - ${PAY.petty} each, 6 pays ${PAY.job} dollars`, 4);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }
  private workLantern(l: Lantern) {
    if (!this.active || l.done) return;
    if (this.driftingEast(l)) {
      l.done = true; this.done++;
      l.mesh.scale.setScalar(1.35);
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'lantern drifted east' });
      this.game.hud.toast('DRIFTED EAST', `+${PAY.petty} dollars - ${this.done}/${TOTAL}`, 3);
      this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
      if (this.done >= TOTAL) this.endRace(true);
    } else {
      this.roundT = Math.max(0, this.roundT - 10);
      this.game.hud.toast('DRIFTING WEST', 'That costs 10 seconds - wait for the east drift', 3);
      this.play('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.45);
      if (this.roundT <= 0) this.endRace(false);
    }
  }
  private endRace(win: boolean) {
    if (!this.active) return;
    this.active = false; this.racesDone++;
    for (const l of this.lanterns) l.mesh.visible = false;
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'all six lanterns drifted' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'lantern-drift-race' });
      this.game.hud.toast('RACE BANKED', `All ${TOTAL} drifted - +${PAY.job} dollars bonus`, 5);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lantern-drift-race' });
      this.game.hud.toast('RACE OVER', `${this.done}/${TOTAL} drifted - per-lantern pay banked`, 4);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.visible = near; this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.ped && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) { try { this.ped.update(dt); } catch { /* model not ready */ } }
    this.driftPhase += this.driftSpeed() * Math.min(dt, 0.05);
    for (const l of this.lanterns) {
      if (!l.mesh.visible) continue;
      l.mesh.position.x = this.lanternX(l);
      l.mesh.position.y = 2.3 + Math.sin(this.driftPhase * 2 + l.phase) * 0.08;
    }
    this.lanternMat.emissiveIntensity = 1.25 + Math.sin(this.game.time * 4) * 0.35;
    const p = this.game.player, px = p.position.x, pz = p.position.z;
    if (!this.active) {
      this.ring.set(CX - 13, 0.06, CZ + 2, 2.5); this.ring.setVisible(true);
      this.lanternMat.emissiveIntensity = 0.9;
      if (!p.vehicle && !this.game.dead && Math.hypot(px - (CX - 13), pz - (CZ + 2)) < AT_STARTER) {
        (this.game as any).interact?.offer({
          id: 'lantern-races-start', x: CX - 13, y: 1, z: CZ + 2, r: 6, priority: 4,
          label: `Start Drift Race - ${PAY.petty} dollars entry, 6 lanterns, ${PAY.job} dollars bonus`,
          act: () => this.startRace(),
        });
      }
      this.setHud(Math.hypot(px - CX, pz - CZ) < 18 ? `LANTERN DRIFT RACE - ${PAY.petty} entry, hold a lantern as it drifts east` : '');
      return;
    }
    this.roundT -= dt;
    if (this.roundT <= 0 || this.game.dead || p.vehicle || Math.hypot(px - CX, pz - CZ) > 350) { this.endRace(false); return; }
    let nearest: Lantern | null = null, nd = 1e9;
    for (const l of this.lanterns) {
      if (l.done) continue;
      const d = Math.hypot(px - this.lanternX(l), pz - (CZ + 0.5));
      if (d < nd) { nd = d; nearest = l; }
    }
    if (nearest) {
      this.ring.set(this.lanternX(nearest), 0.06, CZ + 0.5, 2.5); this.ring.setVisible(true);
      this.blip.x = this.lanternX(nearest); this.blip.z = CZ + 0.5; this.game.frameBlips.push(this.blip);
    } else this.ring.setVisible(false);
    if (nearest && nd < AT_LANTERN) {
      const east = this.driftingEast(nearest);
      (this.game as any).interact?.offer({
        id: `lantern-races-work-${this.lanterns.indexOf(nearest)}`, x: this.lanternX(nearest), y: 1, z: CZ + 0.5, r: 5, priority: 5, hold: HOLD,
        label: east ? `Hold - ride the east drift - +${PAY.petty} dollars` : 'Hold - lantern drifting west - costs 10 seconds',
        act: () => this.workLantern(nearest!),
      });
    }
    const eastCount = this.lanterns.filter((l) => !l.done && this.driftingEast(l)).length;
    this.setHud(`DRIFT RACE ${Math.ceil(this.roundT)}s - ${this.done}/${TOTAL} drifted - ${eastCount} drifting east now`);
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.ring?.remove(); this.hud?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.lanternMat.dispose();
    delete (this.game as any).lighthouseLanternRaces;
  }
}
