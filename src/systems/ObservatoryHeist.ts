/**
 * S1183 Observatory Heist - steal the lens, aim for the stars.
 * At (472, -132), 19:00-02:00, an on-foot offer at the telescope starts a
 * 4-minute heist: 4 blipped star charts in order, hold 1.5 s at each to lift
 * one (PAY.petty each, +25% while wanted). The dome rotates every 30 s - a
 * lift finished mid-rotation costs 10 s. An astronomer ped patrols the dome
 * floor - caught within 3 m costs 10 s. All 4 charts banks PAY.heist.
 * RoomObservatory already owns the dome/telescope when present; this
 * feature only builds a fallback merged dome kit if it is missing.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 472, CZ = -132;
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1.5;
const LIFT_R = 3.5;
const START_R = 4;
const SPOT_R = 3;
const SPOT_COST = 10;
const ROT_EVERY = 30;
const ROT_LEN = 5;
const ROT_COST = 10;
const COOLDOWN = 30;
const OPEN_H = 19, CLOSE_H = 2;

const CHARTS: readonly (readonly [number, number, string])[] = [
  [CX - 8, CZ - 4.4, 'Venus Chart'],
  [CX - 5, CZ + 3.2, 'Pleiades Chart'],
  [CX + 5, CZ - 3.2, 'Meteor Chart'],
  [CX, CZ + 2.4, 'Deep-Sky Chart'],
];
const WAYPOINTS: readonly (readonly [number, number])[] = [
  [CX - 7.5, CZ - 4], [CX + 7.5, CZ - 4], [CX + 7.5, CZ + 3.5], [CX - 7.5, CZ + 3.5],
];

export class ObservatoryHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private domeGroup = new THREE.Group();
  private ring: InstHandle;
  private beam: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ - 2.4, color: '#59d8ff', size: 10 };
  private chartMeshes: THREE.Mesh[] = [];
  private chartMats: THREE.MeshBasicMaterial[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private domeYaw = 0;
  private slitMat: THREE.MeshStandardMaterial | null = null;
  private ped: CharacterModel | null = null;
  private pedWp = 0;
  private spotCd = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private rotTimer = ROT_EVERY;
  private rotating = false;
  private pollT = 0;
  private obsPresent = false;
  private wins = 0;
  private disposed = false;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[421, -54, 'the coal hatch'], [421, -136, 'the laundry door'], [421, -218, 'the ice cellar']], 120, 'star charts');
    (game as any).observatoryHeist = this;
    this.group.name = 'observatory-heist';
    this.dynGroup.name = 'observatory-heist-dyn';
    this.dynGroup.visible = false;
    this.domeGroup.name = 'observatory-heist-dome';
    this.buildKit();
    this.buildFallbackDome();
    this.buildCharts();
    this.load();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    game.gfx.scene.add(this.domeGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0x59d8ff, owner: this.dynGroup, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sy: 8, color: 0x59d8ff, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#9ae8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Run over'); });
  }

  busy(): boolean { return this.state === 'active' || this.getaway.on; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state, charts: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      rotating: this.rotating, obsPresent: this.obsPresent,
      hoursOpen: this.hoursOpen(), wins: this.wins,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private load() {
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-observatory-heist') ?? '{}').wins) || 0; } catch { this.wins = 0; }
  }

  private save() {
    try { localStorage.setItem('havocbay-observatory-heist', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    const cyl = (r: number, h: number, x: number, y: number, z: number, seg = 14) => {
      const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    // chart pedestals + brass rails + telescope pier skirt around the room
    for (const [x, z] of CHARTS) {
      box(1.4, 1.05, 0.9, x, 0.53, z, 0.3);
      box(1.5, 0.07, 1.0, x, 1.09, z, 0.3);
    }
    box(2.4, 1.5, 2.4, CX, 0.75, CZ + 2.4); // pier skirt under the scope
    cyl(0.12, 1.2, CX - 8, 0.6, CZ - 5.4); cyl(0.12, 1.2, CX + 8, 0.6, CZ - 5.4);
    box(16.4, 0.12, 0.12, CX, 1.2, CZ - 5.4); // north rail
    cyl(0.12, 1.2, CX - 8, 0.6, CZ + 5.4); cyl(0.12, 1.2, CX + 8, 0.6, CZ + 5.4);
    box(16.4, 0.12, 0.12, CX, 1.2, CZ + 5.4); // south rail
    box(0.12, 1.2, 0.12, CX - 8, 0.6, CZ - 5.4); box(0.12, 1.2, 0.12, CX + 8, 0.6, CZ + 5.4);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x6b4a2a, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildFallbackDome() {
    // Only shown when RoomObservatory is absent (polled in update).
    const domeMat = mats.std({ color: 0x2e4a66, metalness: 0.6, roughness: 0.4, emissive: 0x1a3a55, emissiveIntensity: 0.4 });
    const domeGeo = new THREE.SphereGeometry(4.2, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2);
    this.geos.push(domeGeo);
    this.domeGroup.add(new THREE.Mesh(domeGeo, domeMat));
    const drumGeo = new THREE.CylinderGeometry(4.25, 4.35, 0.5, 20);
    this.geos.push(drumGeo);
    const drum = new THREE.Mesh(drumGeo, domeMat);
    drum.position.y = -0.1;
    this.domeGroup.add(drum);
    this.slitMat = mats.unique({ color: 0x111111, emissive: 0x59d8ff, emissiveIntensity: 1.2, roughness: 0.4 });
    const slitGeo = new THREE.BoxGeometry(1.3, 3.4, 0.15);
    this.geos.push(slitGeo);
    const slit = new THREE.Mesh(slitGeo, this.slitMat);
    slit.position.set(0, 1.7, 3.55);
    this.domeGroup.add(slit);
    this.domeGroup.position.set(CX, 5.0, CZ);
    this.domeGroup.visible = false;
  }

  private buildCharts() {
    CHARTS.forEach(([x, z]) => {
      const mat = mats.uniqueBasic({ color: 0x59d8ff });
      this.chartMats.push(mat);
      const geo = new THREE.PlaneGeometry(1.1, 0.8);
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, 1.35, z);
      m.rotation.y = Math.PI;
      m.castShadow = false;
      m.visible = false;
      this.dynGroup.add(m);
      this.chartMeshes.push(m);
    });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private markCurrent() {
    const [x, z] = CHARTS[this.idx];
    this.ring.set(x, 0.06, z, 3);
    this.ring.setVisible(true);
    this.beam.set(x, 0, z);
    this.beam.setVisible(true);
    this.blip.x = x; this.blip.z = z;
    this.chartMeshes.forEach((m, i) => {
      m.visible = i >= this.idx;
      this.chartMats[i].color.setHex(i === this.idx ? 0xffe9b8 : 0x59d8ff);
    });
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('OBSERVATORY CLOSED', `Heists run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.rotTimer = ROT_EVERY;
    this.rotating = false;
    this.spotCd = 0;
    this.dynGroup.visible = true;
    this.spawnPed();
    this.markCurrent();
    this.game.bus.emit('crime', { kind: 'observatory-heist', heat: 60, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(40);
    this.game.bus.emit('mission', { kind: 'start', id: 'observatory-heist', text: 'Lift 4 star charts in 4 minutes, then get away' });
    this.game.hud.toast('STAR CHART HEIST', 'Lift 4 charts, then get away - mind the dome rotation and the astronomer');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnPed() {
    if (this.ped) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('business', false, () => 0.73));
      m.object.position.set(WAYPOINTS[0][0], 0, WAYPOINTS[0][1]);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.ped = m;
      this.pedWp = 1;
    } catch { this.ped = null; }
  }

  private lift() {
    if (this.state !== 'active' || this.idx >= CHARTS.length) return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    const [x, z, name] = CHARTS[this.idx];
    this.idx++;
    this.chartMeshes[this.idx - 1].visible = false;
    this.game.bus.emit('cash', { amount: pay, reason: 'observatory star chart' });
    this.game.bus.emit('crime', { kind: 'observatory-heist', heat: 15, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(10);
    let small = wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`;
    if (this.rotating) {
      this.timeLeft = Math.max(0, this.timeLeft - ROT_COST);
      small += ` - dome rotating, -${ROT_COST} s`;
    }
    this.game.hud.toast(`${name} LIFTED`, small);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    void x; void z;
    if (this.idx >= CHARTS.length) {
      if (!this.getaway.on) {
        this.ring.setVisible(false); this.beam.setVisible(false); this.dynGroup.visible = false; this.setHud('');
        this.getaway.start(() => this.finish(true), () => this.finish(false, 'The getaway failed'));
      }
    } else this.markCurrent();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.getaway.stop();
    this.state = 'idle';
    if (ok) {
      this.wins++;
      this.save();
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'observatory heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'observatory-heist' });
      this.game.hud.toast('HEIST BANKED', `All 4 charts - bonus +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'observatory-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.ped) { this.dynGroup.remove(this.ped.object); this.ped = null; }
    this.chartMeshes.forEach((m) => { m.visible = false; });
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    this.beam.setVisible(false);
  }

  private updatePed(dt: number) {
    const ped = this.ped;
    if (!ped) return;
    const [tx, tz] = WAYPOINTS[this.pedWp];
    const o = ped.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.pedWp = (this.pedWp + 1) % WAYPOINTS.length; return; }
    o.position.x += (dx / dist) * 1.6 * dt;
    o.position.z += (dz / dist) * 1.6 * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { ped.play('walk', 0); } catch { /* clip loading */ }
    ped.update(dt);
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('SPOTTED BY THE ASTRONOMER', `-${SPOT_COST} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.5;
      const obs: any = (this.game as any).observatory;
      this.obsPresent = !!obs && !!obs.dome;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    // fallback dome only when the real observatory is absent; idle sway always
    this.domeGroup.visible = !camFar && !this.obsPresent;
    if (this.domeGroup.visible) {
      if (this.rotating) this.domeYaw += dt * 1.6;
      else this.domeYaw += dt * 0.05;
      this.domeGroup.rotation.y = this.domeYaw;
      if (this.slitMat) this.slitMat.emissiveIntensity = this.rotating ? 2.2 : 1.0 + this.game.gfx.night * 0.6;
    }
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the charts stayed put'); return; }
      // dome rotation cycle: 30 s between 5 s rotations
      if (this.rotating) {
        this.rotTimer -= dt;
        if (this.rotTimer <= 0) { this.rotating = false; this.rotTimer = ROT_EVERY; }
      } else {
        this.rotTimer -= dt;
        if (this.rotTimer <= 0) {
          this.rotating = true;
          this.rotTimer = ROT_LEN;
          this.game.hud.toast('DOME ROTATING', `Slit sweeping - lifts cost ${ROT_COST} s`);
        }
      }
      const [lx, lz, lname] = CHARTS[this.idx];
      const wanted = this.game.wanted.level > 0;
      this.setHud(`CHARTS ${this.idx}/4 - ${lname} next - ${Math.ceil(this.timeLeft)}s${this.rotating ? ' - DOME ROTATING' : ''}${wanted ? ' - wanted +25%' : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      if (!camFar) {
        this.game.frameBlips.push(this.blip);
        this.updatePed(dt);
        const inter = (this.game as any).interact;
        if (inter && !this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < LIFT_R) {
          inter.offer({
            id: 'observatory-chart', x: lx, y: 1, z: lz, r: LIFT_R, priority: 8, hold: HOLD_S,
            label: `Hold to lift ${lname} ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.rotating ? ' (dome rotating!)' : ''}`,
            act: () => this.lift(),
          });
        }
      }
      return;
    }
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }
    if (this.cooldown > 0) {
      this.setHud(`OBSERVATORY HEIST - restocking (${Math.ceil(this.cooldown)}s) - bank ${PAY.heist} dollars`);
      return;
    }
    if (!this.hoursOpen()) {
      this.setHud(`OBSERVATORY HEIST ${OPEN_H}:00-${CLOSE_H}:00 - steal the lens, aim for the stars`);
      return;
    }
    this.setHud(`OBSERVATORY HEIST - 4 charts, each ${PAY.petty} dollars, bank ${PAY.heist} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - (CZ + 2.4)) < START_R) {
      inter.offer({
        id: 'observatory-heist-start', x: CX, y: 1, z: CZ + 2.4, r: START_R, priority: 7,
        label: `Start star chart heist - 4 charts, then get away, bank ${PAY.heist} dollars`,
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.getaway.dispose();
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    this.game.gfx.scene.remove(this.domeGroup);
    for (const g of this.geos) g.dispose();
    for (const m of this.chartMats) m.dispose();
    if (this.slitMat) this.slitMat.dispose();
    this.ring.remove();
    this.beam.remove();
    this.hud?.remove();
    delete (this.game as any).observatoryHeist;
  }
}
