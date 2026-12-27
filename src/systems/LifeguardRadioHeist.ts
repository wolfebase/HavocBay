/**
 * S985 Lifeguard Tower Radio Heist - take the channel, own the beach.
 * Parasailing (src/world/Parasailing.ts) has a rental hut at (164, 369) and a
 * parasail tower at (164, 520) but no lifeguard tower, so the fallback below
 * merges four lifeguard towers along the beach into one mesh, all set back
 * 12-13 m from the x=164 street. 11:00-19:00 an
 * on-foot interact.offer starts a 4-minute heist: 4 blipped radio sets in
 * order, hold to work 1.5 s at each (PAY.petty each, +25% while wanted),
 * finishing pays PAY.gig. A lifeguard ped patrols the beach - spotted within
 * 4 m costs 10 s. One merged tower mesh, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 151, CZ = 369;
const NEAR = 400;
const DURATION = 240;
const HOLD_S = 1.5;
const WORK_R = 5;
const START_R = 7;
const SPOT_R = 4;
const SPOT_COST = 10;
const OPEN_H = 11, CLOSE_H = 19;
const COOLDOWN = 30;
const PATROL_SPEED = 1.6;

const RADIOS: readonly (readonly [number, number])[] = [
  [151, 369], [177, 440], [176, 462], [151, 506],
];
const PATROL_WP: readonly (readonly [number, number])[] = [
  [150, 365], [180, 365], [180, 505], [150, 505],
];

export class LifeguardRadioHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4d4d', size: 10 };
  private radioMeshes: THREE.Mesh[] = [];
  private radioMats: THREE.MeshStandardMaterial[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private patrol: CharacterModel | null = null;
  private patrolWp = 0;
  private spotCd = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private pollT = 0;
  private parasailingSeen = false;
  private pulseT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).lifeguardRadioHeist = this;
    this.group.name = 'lifeguard-radio-heist';
    this.dynGroup.name = 'lifeguard-radio-heist-dyn';
    this.dynGroup.visible = false;
    this.buildTowers();
    this.buildRadios();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xff4d4d, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state,
      grabbed: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      parasailingSeen: this.parasailingSeen,
      patrolActive: !!this.patrol,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildTowers() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    const cyl = (r1: number, r2: number, h: number, x: number, y: number, z: number, seg = 10) => {
      const g = new THREE.CylinderGeometry(r1, r2, h, seg).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    for (const [x, z] of RADIOS) {
      box(3.4, 0.5, 3.4, x, 0.25, z); // base plinth
      for (const [ox, oz] of [[-1.3, -1.3], [1.3, -1.3], [1.3, 1.3], [-1.3, 1.3]] as const) {
        cyl(0.12, 0.12, 4.6, x + ox, 2.3, z + oz, 6); // legs
      }
      box(2.8, 0.22, 2.8, x, 4.7, z); // platform deck
      box(2.4, 1.1, 2.4, x, 5.3, z); // lifeguard cabin
      box(2.8, 0.18, 2.8, x, 5.95, z); // cabin roof
      box(1.6, 0.7, 0.1, x, 5.35, z + 1.22); // front window
      box(0.5, 0.4, 0.5, x, 6.3, z); // radio mast base
      cyl(0.05, 0.05, 1.6, x, 7.2, z, 6); // antenna mast
      box(0.7, 0.35, 0.25, x - 0.9, 5.35, z + 1.25); // lifebuoy board
    }
    box(4, 0.3, 4, CX, 0.15, CZ + 4.5); // start pad by the hut
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0xf2e6c8, roughness: 0.75, metalness: 0.2 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildRadios() {
    for (const [x, z] of RADIOS) {
      const geo = new THREE.BoxGeometry(0.9, 0.6, 0.45);
      this.geos.push(geo);
      const m = mats.unique({ color: 0xff4d4d, emissive: 0xff2020, emissiveIntensity: 1.6, roughness: 0.4 });
      this.radioMats.push(m);
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(x, 5.3, z + 1.35);
      mesh.castShadow = false;
      this.dynGroup.add(mesh);
      this.radioMeshes.push(mesh);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('RADIO CHANNEL QUIET', `Heists run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.spotCd = 0;
    this.dynGroup.visible = true;
    this.radioMeshes.forEach((m) => { m.visible = true; });
    this.radioMats.forEach((m) => { m.emissiveIntensity = 1.6; });
    this.spawnPatrol();
    this.markRadio();
    this.game.bus.emit('crime', { kind: 'lifeguard-radio-heist', heat: 60, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(40);
    this.game.bus.emit('mission', { kind: 'start', id: 'lifeguard-radio-heist', text: 'Grab 4 lifeguard radio sets before the beach notices' });
    this.game.hud.toast('RADIO HEIST', 'Grab 4 radio sets in 4 minutes - dodge the lifeguard patrol');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnPatrol() {
    if (this.patrol) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('beach', false, () => 0.61));
      m.object.position.set(PATROL_WP[0][0], 0, PATROL_WP[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.patrol = m;
    } catch { this.patrol = null; }
  }

  private markRadio() {
    const [x, z] = RADIOS[this.idx];
    this.ring.set(x, 0.06, z, 4);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private grabRadio() {
    if (this.state !== 'active') return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.radioMeshes[this.idx].visible = false;
    this.radioMats[this.idx].emissiveIntensity = 0;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'lifeguard radio set' });
    this.game.bus.emit('crime', { kind: 'lifeguard-radio-heist', heat: 15, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(10);
    this.game.hud.toast(`RADIO ${this.idx}/4 GRABBED`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= RADIOS.length) this.finish(true);
    else this.markRadio();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'lifeguard radio heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'lifeguard-radio-heist' });
      this.game.hud.toast('CHANNEL IS YOURS', `All 4 radio sets - bonus +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lifeguard-radio-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.patrol) { this.dynGroup.remove(this.patrol.object); this.patrol = null; }
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
  }

  private updatePatrol(dt: number) {
    const g = this.patrol;
    if (!g) return;
    const [tx, tz] = PATROL_WP[this.patrolWp];
    const o = g.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.patrolWp = (this.patrolWp + 1) % PATROL_WP.length; return; }
    o.position.x += (dx / dist) * PATROL_SPEED * dt;
    o.position.z += (dz / dist) * PATROL_SPEED * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { g.play('walk', 0); } catch { /* clip loading */ }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('SPOTTED BY LIFEGUARD', `-${SPOT_COST} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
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
      this.pollT = 0.25;
      try { this.parasailingSeen = !!this.game.feature('Parasailing'); } catch { this.parasailingSeen = false; }
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the lifeguards reset the channel'); return; }
      const [lx, lz] = RADIOS[this.idx];
      const wanted = this.game.wanted.level > 0;
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
      const secs = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
      this.setHud(`RADIO ${this.idx + 1}/4 - ${mins}:${secs} left${wanted ? ' - wanted +25%' : ''} - ${Math.round(Math.hypot(p.x - lx, p.z - lz))}m - finish pays ${PAY.gig} dollars`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.group.visible = true;
      this.dynGroup.visible = true;
      this.updatePatrol(dt);
      this.pulseT += dt;
      const pulse = 1.3 + Math.sin(this.pulseT * 4) * 0.5;
      for (let i = this.idx; i < this.radioMats.length; i++) this.radioMats[i].emissiveIntensity = pulse;
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < WORK_R) {
        inter.offer({
          id: 'lifeguard-radio-grab', x: lx, y: 5, z: lz, r: WORK_R, priority: 8, hold: HOLD_S,
          label: `Hold to grab radio ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
          act: () => this.grabRadio(),
        });
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.dynGroup.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.dynGroup.visible = false;
    if (this.cooldown > 0 || !this.hoursOpen()) {
      this.setHud(this.hoursOpen() ? `RADIO HEIST - cooling down (${Math.ceil(this.cooldown)}s)` : `RADIO HEISTS ${OPEN_H}:00-${CLOSE_H}:00 - lifeguards hold the channel`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({
          id: 'lifeguard-radio-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: this.hoursOpen() ? 'Heist is cooling down' : `Radio heists ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('CHANNEL QUIET', `Heists run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud(`RADIO HEIST - grab 4 radio sets, finish pays ${PAY.gig} dollars - lifeguard patrols the beach`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'lifeguard-radio-start', x: CX, y: 1, z: CZ, r: START_R, priority: 4,
        label: `Start radio heist - 4 sets, finish pays ${PAY.gig} dollars`,
        act: () => this.startHeist(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    for (const m of this.radioMats) m.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).lifeguardRadioHeist;
  }
}
