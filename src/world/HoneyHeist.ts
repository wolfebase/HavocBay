/**
 * S1032 Honey Heist - steal the supers, survive the swarm.
 * At (972, -389), 08:00-18:00, an on-foot interact offer starts a 4-minute
 * heist: 4 blipped hive supers in order, hold 1.5 s at each to lift one
 * (PAY.petty each, +25% while wanted), finishing pays PAY.big. A bee swarm
 * stings every 20 s and a lift mid-swarm costs 10 s; a beekeeper ped
 * patrols the hives - caught within 3 m costs 10 s. Ground from
 * game.city.heightAt (?. fallback flat), distinct from Meadowbrook Apiary.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from '../systems/Getaway';

const CX = 972, CZ = -389;
const NEAR = 400;
const DURATION = 240;
const HOLD_S = 1.5;
const LIFT_R = 5;
const START_R = 7;
const SPOT_R = 3;
const SPOT_COST = 10;
const SWARM_PERIOD = 20;
const SWARM_WINDOW = 6;
const OPEN_H = 8, CLOSE_H = 18;
const COOLDOWN = 30;
const N_BEES = 140;

// 8 static hives in two rows; the 4 targets are the inner ones.
const HIVES: readonly (readonly [number, number])[] = [
  [952, -399], [960, -399], [968, -399], [976, -399], [984, -399], [992, -399],
  [952, -379], [960, -379], [968, -379], [976, -379], [984, -379], [992, -379],
];
const TARGETS: readonly number[] = [2, 4, 8, 10];
const WAYPOINTS: readonly (readonly [number, number])[] = [
  [952, -392], [972, -392], [992, -392], [992, -386], [972, -386], [952, -386],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, hex = 0xffffff) {
  if (ry) g.rotateY(ry); g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, ry, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, 0, hex);
}

export class HoneyHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb62e', size: 10 };
  private hiveY: number[] = [];
  private superMeshes: THREE.Mesh[] = [];
  private superByHive = new Map<number, THREE.Mesh>();
  private geos: THREE.BufferGeometry[] = [];
  private keeper: CharacterModel | null = null;
  private keeperWp = 0;
  private bees: THREE.Points | null = null;
  private beePos = new Float32Array(N_BEES * 3);
  private beePhase = new Float32Array(N_BEES);
  private state: 'idle' | 'active' = 'idle';
  private order: number[] = [];
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private swarmT = SWARM_PERIOD;
  private swarmActive = 0;
  private spotCd = 0;
  private apiarySeen = false;
  private pollT = 0;
  private disposed = false;

  private getaway: Getaway;
  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[1054, -342, 'the old barn door'], [1136, -295, 'the dry stone wall'], [1218, -248, 'the hut in the field']], 120, 'honey');
    (game as any).honeyHeist = this;
    this.group.name = 'honey-heist';
    this.dynGroup.name = 'honey-heist-dyn';
    this.dynGroup.visible = false;
    for (let i = 0; i < N_BEES; i++) this.beePhase[i] = Math.random() * Math.PI * 2;
    this.buildKit();
    this.buildSupers();
    this.buildBees();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffb62e, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible || this.dynGroup.visible,
      state: this.state, lifted: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), swarmActive: this.swarmActive > 0, apiarySeen: this.apiarySeen,
      keeper: !!this.keeper,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const [x, z] of HIVES) {
      const y = this.ground(x, z);
      this.hiveY.push(y);
      parts.push(box(0.9, 0.12, 0.9, x, y + 0.06, z, 0x8a6b45));
      parts.push(box(0.8, 0.42, 0.8, x, y + 0.33, z, 0xf6f1df));
      parts.push(box(0.76, 0.34, 0.76, x, y + 0.71, z, 0xf6e7b8));
      parts.push(box(0.72, 0.3, 0.72, x, y + 1.03, z, 0xffffff));
      parts.push(box(0.9, 0.08, 0.9, x, y + 1.22, z, 0x5a4630));
      parts.push(box(0.3, 0.05, 0.04, x, y + 0.34, z + 0.42, 0x2e2418));
    }
    // Flower beds, fence posts, smoker shed and a ground pad - one merged mesh.
    for (const [bx, bz] of [[944, -389], [1000, -389]] as const) {
      const y = this.ground(bx, bz);
      parts.push(box(7, 0.35, 2.4, bx, y + 0.18, bz, 0x5a4630));
      for (let i = 0; i < 7; i++) parts.push(cyl(0.03, 0.03, 0.45, bx - 3 + i, y + 0.6, bz, 0x3f7a34, 5));
    }
    const sy = this.ground(CX, CZ + 16);
    parts.push(box(4, 2.4, 3, CX, sy + 1.2, CZ + 16, 0xc9a06a));
    parts.push(box(4.6, 0.18, 3.6, CX, sy + 2.5, CZ + 16, 0x8a6b45));
    parts.push(box(1.0, 1.8, 0.1, CX, sy + 0.9, CZ + 14.5, 0x5a4630));
    parts.push(cyl(0.16, 0.16, 0.8, CX + 2.4, sy + 0.4, CZ + 16, 0x777777, 8));
    for (let i = 0; i < 9; i++) {
      const y = this.ground(944 + i * 7, -410);
      parts.push(box(0.14, 1.1, 0.14, 944 + i * 7, y + 0.55, -410, 0x8a6b45));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildSupers() {
    // One shared geometry, at most 4 meshes: golden supers sitting on the 4 target hives.
    const geo = new THREE.BoxGeometry(0.66, 0.28, 0.66);
    this.geos.push(geo);
    for (const hi of TARGETS) {
      const [x, z] = HIVES[hi];
      const m = new THREE.Mesh(geo, mats.std({ color: 0xffb62e, roughness: 0.35, metalness: 0.25, emissive: 0x7a5200, emissiveIntensity: 0.5 }));
      m.position.set(x, this.hiveY[hi] + 1.4, z);
      m.castShadow = false; m.visible = false;
      this.dynGroup.add(m);
      this.superMeshes.push(m);
      this.superByHive.set(hi, m);
    }
  }

  private buildBees() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.beePos, 3));
    this.geos.push(geo);
    this.bees = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffd45a, size: 0.2, sizeAttenuation: true, transparent: true, opacity: 0.95 }));
    this.bees.name = 'honey-heist-bees';
    this.bees.frustumCulled = false;
    this.bees.visible = false;
    this.dynGroup.add(this.bees);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ensureKeeper() {
    if (this.keeper) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(WAYPOINTS[0][0], this.ground(WAYPOINTS[0][0], WAYPOINTS[0][1]), WAYPOINTS[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.keeper = m;
    } catch { this.keeper = null; }
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('APIARY CLOSED', `Honey heists run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.order = TARGETS.slice().sort(() => Math.random() - 0.5);
    this.idx = 0; this.timeLeft = DURATION; this.swarmT = SWARM_PERIOD; this.swarmActive = 0; this.spotCd = 0;
    this.state = 'active';
    this.dynGroup.visible = true;
    this.superMeshes.forEach((m) => { m.visible = true; });
    this.ensureKeeper();
    this.markTarget();
    this.game.bus.emit('crime', { kind: 'honey-heist', heat: 50, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(30);
    this.game.bus.emit('mission', { kind: 'start', id: 'honey-heist', text: 'Lift 4 hive supers - survive the swarm' });
    this.game.hud.toast('HONEY HEIST', 'Lift 4 supers in 4 minutes - the swarm is coming');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private markTarget() {
    const [x, z] = HIVES[this.order[this.idx]];
    this.ring.set(x, this.hiveY[this.order[this.idx]] + 0.06, z, 3);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private liftSuper() {
    if (this.state !== 'active') return;
    const midSwarm = this.swarmActive > 0;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    const sup = this.superByHive.get(this.order[this.idx]); if (sup) sup.visible = false;
    this.idx++;
    if (midSwarm) {
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.hud.toast(`SUPER ${this.idx}/4 LIFTED`, `Stung mid-swarm! -${SPOT_COST}s, +${pay} dollars`);
    } else {
      this.game.hud.toast(`SUPER ${this.idx}/4 LIFTED`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'honey heist super' });
    this.game.bus.emit('crime', { kind: 'honey-heist', heat: 10, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(8);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= this.order.length) { this.setHud(''); this.getaway.start(() => this.finish(true), () => this.finish(false, 'The getaway failed')); }
    else this.markTarget();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.getaway.stop();
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'honey heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'honey-heist' });
      this.game.hud.toast('HEIST COMPLETE', `All 4 supers - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'honey-heist' });
      this.game.hud.toast('HONEY HEIST FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    this.dynGroup.visible = false;
    this.superMeshes.forEach((m) => { m.visible = false; });
    if (this.bees) this.bees.visible = false;
    this.ring.setVisible(false);
  }

  private updateKeeper(dt: number) {
    const k = this.keeper;
    if (!k) return;
    const [tx, tz] = WAYPOINTS[this.keeperWp];
    const o = k.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.keeperWp = (this.keeperWp + 1) % WAYPOINTS.length; return; }
    const speed = 1.6;
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.position.y = this.ground(o.position.x, o.position.z);
    o.rotation.y = Math.atan2(dx, dz);
    try { k.play('walk', 0); } catch { /* clip loading */ }
    if (this.state !== 'active' || this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(20);
      this.game.hud.toast('BEEKEEPER SPOTTED YOU', `-${SPOT_COST} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private updateBees(t: number) {
    if (!this.bees) return;
    const active = this.state === 'active';
    this.bees.visible = active;
    if (!active) return;
    const [hx, hz] = HIVES[this.order[this.idx]];
    const hy = this.hiveY[this.order[this.idx]];
    const tight = this.swarmActive > 0 ? 0.55 : 1;
    for (let i = 0; i < N_BEES; i++) {
      const a = this.beePhase[i] + t * (0.8 + (i % 5) * 0.16);
      const r = (0.7 + (i % 7) * 0.4) * tight + Math.sin(t * 1.8 + this.beePhase[i]) * 0.22;
      this.beePos[i * 3] = hx + Math.cos(a) * r;
      this.beePos[i * 3 + 1] = hy + 1.5 + (i % 5) * 0.32 + Math.sin(t * 2.4 + this.beePhase[i] * 2) * 0.3;
      this.beePos[i * 3 + 2] = hz + Math.sin(a) * r;
    }
    (this.bees.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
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
    if (this.pollT <= 0) { this.pollT = 0.25; this.apiarySeen = !!this.game.feature('Apiary'); }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the swarm won'); return; }
      this.swarmT -= dt;
      if (this.swarmT <= 0) {
        this.swarmT = SWARM_PERIOD;
        this.swarmActive = SWARM_WINDOW;
        const [hx, hz] = HIVES[this.order[this.idx]];
        this.game.shake = Math.max(this.game.shake, 0.25);
        this.game.hud.toast('SWARM!', 'Bees on the hive - a lift now costs 10 seconds');
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        if (Math.hypot(p.x - hx, p.z - hz) < 12) {
          this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
          this.game.hud.toast('STUNG', `-${SPOT_COST} seconds`);
        }
      }
      if (this.swarmActive > 0) this.swarmActive -= dt;
      const [lx, lz] = HIVES[this.order[this.idx]];
      const wanted = this.game.wanted.level > 0;
      this.setHud(`HONEY ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left${this.swarmActive > 0 ? ' - SWARM!' : ''}${wanted ? ' - wanted +25%' : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (!camFar) {
        this.updateKeeper(dt);
        this.updateBees(this.game.time);
        const inter = (this.game as any).interact;
        if (inter && !this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < LIFT_R) {
          inter.offer({
            id: 'honey-heist-lift', x: lx, y: 1, z: lz, r: LIFT_R, priority: 8, hold: HOLD_S,
            label: `Hold to lift super ${this.idx + 1}/4 - ${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars${this.swarmActive > 0 ? ' (swarm!)' : ''}`,
            act: () => this.liftSuper(),
          });
        }
      }
      return;
    }
    if (camFar) { this.setHud(''); return; }
    const open = this.hoursOpen();
    if (!open) {
      this.setHud(`HONEY HEISTS ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({ id: 'honey-heist-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: `Honey heists ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.game.hud.toast('APIARY CLOSED', `Honey heists run ${OPEN_H}:00-${CLOSE_H}:00`) });
      }
      return;
    }
    if (open) this.ensureKeeper();
    this.updateKeeper(dt);
    if (this.cooldown > 0) { this.setHud(`HONEY HEIST - restocking (${Math.ceil(this.cooldown)}s)`); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.setHud(`HONEY HEIST - lift 4 supers, bank ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({ id: 'honey-heist-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7,
        label: `Start honey heist - 4 supers, ${PAY.big} dollars`, act: () => this.startHeist() });
    }
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    if (this.keeper) { this.group.remove(this.keeper.object); this.keeper = null; }
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    const bm = this.bees?.material as THREE.Material | undefined; bm?.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).honeyHeist;
  }
}
