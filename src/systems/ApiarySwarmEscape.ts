/**
 * S1200 Apiary Swarm Escape - shake the bees, keep the honey.
 * A second, phone-friendly apiary at (-287, -205), 09:00-16:00, distinct
 * from Meadowbrook Apiary (1150, -520) and HoneyHeist (972, -389): an
 * on-foot interact offer starts a 4-minute escape - lift 4 blipped honey
 * pots in order, hold 1.5 s at each hive to shake the pot free. Each pot
 * pays PAY.petty (double if lifted within 40 s of becoming the target).
 * The swarm surges every 25 s (a lift mid-surge costs 10 s) and a
 * beekeeper ped patrols the hives (caught within 3 m costs 10 s and
 * +25 heat). Finishing banks PAY.big.
 * Perf: one merged hive kit, one inst pot batch, one ped, one blip,
 * 1 Hz surge check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -287, CZ = -205;
const NEAR = 280;
const DURATION = 240;
const HOLD_S = 1.5;
const LIFT_R = 4.5;
const START_R = 7;
const SPOT_R = 3;
const SPOT_COST = 10;
const SWARM_PERIOD = 25;
const SWARM_WINDOW = 6;
const FAST_PAY_S = 40;
const OPEN_H = 9, CLOSE_H = 16;
const COOLDOWN = 30;
const N_BEES = 120;

// 8 static hives in two rows of four; 4 pots are placed on shuffled hives.
const HIVES: readonly (readonly [number, number])[] = [
  [CX - 27, CZ - 8], [CX - 9, CZ - 8], [CX + 9, CZ - 8], [CX + 27, CZ - 8],
  [CX - 27, CZ + 8], [CX - 9, CZ + 8], [CX + 9, CZ + 8], [CX + 27, CZ + 8],
];
const WAYPOINTS: readonly (readonly [number, number])[] = [
  [CX - 31, CZ], [CX, CZ - 12], [CX + 31, CZ], [CX, CZ + 12],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z); return tint(flat(g), hex);
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, hex);
}

const _m = new THREE.Matrix4();

export class ApiarySwarmEscape implements System {
  static anchor = { x: CX, z: CZ, r: 100 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private pots: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd45a', size: 9 };
  private hiveY: number[] = [];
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
  private potT = 0;
  private cooldown = 0;
  private surgeT = SWARM_PERIOD;
  private swarmActive = 0;
  private surgeAcc = 0;
  private spotCd = 0;
  private apiarySeen = false;
  private heistSeen = false;
  private pollT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).apiarySwarmEscape = this;
    this.group.name = 'apiary-swarm-escape';
    this.dynGroup.name = 'apiary-swarm-escape-dyn';
    this.dynGroup.visible = false;
    for (let i = 0; i < N_BEES; i++) this.beePhase[i] = Math.random() * Math.PI * 2;
    this.buildKit();
    this.buildBees();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd45a, owner: this.dynGroup, visible: false });
    this.pots = inst.batch('box', 4, {
      owner: this.dynGroup, base: new THREE.Matrix4().makeScale(0.66, 0.32, 0.66), color: 0xffb62e,
    });
    this.pots.visible = false;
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
      hoursOpen: this.hoursOpen(), swarmActive: this.swarmActive > 0, surgeIn: Math.ceil(this.surgeT),
      apiarySeen: this.apiarySeen, heistSeen: this.heistSeen, keeper: !!this.keeper,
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
    for (const [bx, bz] of [[CX - 28, CZ], [CX + 28, CZ]] as const) {
      const y = this.ground(bx, bz);
      parts.push(box(7, 0.35, 2.4, bx, y + 0.18, bz, 0x5a4630));
      for (let i = 0; i < 7; i++) parts.push(cyl(0.03, 0.03, 0.45, bx - 3 + i, y + 0.6, bz, 0x3f7a34, 5));
    }
    const sy = this.ground(CX, CZ + 16);
    parts.push(box(4, 2.4, 3, CX, sy + 1.2, CZ + 16, 0xc9a06a));
    parts.push(box(4.6, 0.18, 3.6, CX, sy + 2.5, CZ + 16, 0x8a6b45));
    parts.push(box(1.0, 1.8, 0.1, CX, sy + 0.9, CZ + 14.5, 0x5a4630));
    parts.push(cyl(0.16, 0.16, 0.8, CX + 2.4, sy + 0.4, CZ + 16, 0x777777, 8));
    for (let i = 0; i < 7; i++) {
      const y = this.ground(CX - 30 + i * 10, CZ - 14);
      parts.push(box(0.14, 1.1, 0.14, CX - 30 + i * 10, y + 0.55, CZ - 14, 0x8a6b45));
    }
    parts.push(box(60, 0.08, 40, CX, this.ground(CX, CZ) + 0.04, CZ, 0x7a8f4a));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildBees() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.beePos, 3));
    this.geos.push(geo);
    this.bees = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xffd45a, size: 0.2, sizeAttenuation: true, transparent: true, opacity: 0.95 }));
    this.bees.name = 'apiary-swarm-escape-bees';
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
      m.applyLook(randomLook('worker', false, () => 0.47));
      m.object.position.set(WAYPOINTS[0][0], this.ground(WAYPOINTS[0][0], WAYPOINTS[0][1]), WAYPOINTS[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.keeper = m;
    } catch { this.keeper = null; }
  }

  private startEscape() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('APIARY CLOSED', `Swarm escapes run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const pool = [0, 1, 2, 3, 4, 5, 6, 7].sort(() => Math.random() - 0.5);
    this.order = pool.slice(0, 4);
    this.idx = 0; this.timeLeft = DURATION; this.potT = 0;
    this.surgeT = SWARM_PERIOD; this.surgeAcc = 0; this.swarmActive = 0; this.spotCd = 0;
    this.state = 'active';
    this.dynGroup.visible = true;
    this.pots.visible = true;
    this.showPots();
    this.ensureKeeper();
    this.markTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'apiary-swarm-escape', text: 'Shake 4 honey pots - beat the swarm clock' });
    this.game.hud.toast('SWARM ESCAPE', 'Shake 4 pots in 4 minutes - fast lifts pay double');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private showPots() {
    for (let i = 0; i < 4; i++) {
      const [x, z] = HIVES[this.order[i]];
      _m.makeTranslation(x, this.hiveY[this.order[i]] + 1.4, z);
      this.pots.setMatrixAt(i, _m);
    }
  }

  private markTarget() {
    const hi = this.order[this.idx];
    this.ring.set(HIVES[hi][0], this.hiveY[hi] + 0.06, HIVES[hi][1], 3);
    this.ring.setVisible(true);
    this.blip.x = HIVES[hi][0]; this.blip.z = HIVES[hi][1];
  }

  private liftPot() {
    if (this.state !== 'active') return;
    const midSurge = this.swarmActive > 0;
    const fast = this.potT < FAST_PAY_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.idx++;
    this.pots.handles[this.idx - 1].setVisible(false);
    if (midSurge) {
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.hud.toast(`POT ${this.idx}/4 SHAKEN`, `Mid-surge! -${SPOT_COST}s, +${pay} dollars${fast ? ' (fast double)' : ''}`);
    } else {
      this.game.hud.toast(`POT ${this.idx}/4 SHAKEN`, `+${pay} dollars${fast ? ' (fast double)' : ''}`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'swarm escape pot' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= this.order.length) this.finish(true);
    else { this.potT = 0; this.markTarget(); }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'swarm escape complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'apiary-swarm-escape' });
      this.game.hud.toast('ESCAPE COMPLETE', `All 4 pots - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'apiary-swarm-escape' });
      this.game.hud.toast('SWARM ESCAPE FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    this.dynGroup.visible = false;
    this.pots.visible = false;
    this.ring.setVisible(false);
    if (this.bees) this.bees.visible = false;
  }

  private updateKeeper(dt: number) {
    const k = this.keeper;
    if (!k) return;
    const [tx, tz] = WAYPOINTS[this.keeperWp];
    const o = k.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.keeperWp = (this.keeperWp + 1) % WAYPOINTS.length; return; }
    const speed = 1.7;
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
      this.game.wanted.addHeat(25);
      this.game.hud.toast('BEEKEEPER CAUGHT YOU', `-${SPOT_COST} seconds, +25 heat`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private updateBees(t: number) {
    if (!this.bees || this.state !== 'active') { if (this.bees) this.bees.visible = false; return; }
    const hi = this.order[this.idx];
    const hx = HIVES[hi][0], hz = HIVES[hi][1], hy = this.hiveY[hi];
    const tight = this.swarmActive > 0 ? 0.55 : 1;
    this.bees.visible = true;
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
      this.apiarySeen = !!this.game.feature('Apiary');
      this.heistSeen = !!this.game.feature('HoneyHeist');
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.potT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the swarm won'); return; }
      // 1 Hz surge check: countdown in whole seconds, window ticks per frame.
      this.surgeAcc += dt;
      if (this.surgeAcc >= 1) {
        this.surgeAcc -= 1;
        this.surgeT -= 1;
        if (this.surgeT <= 0) {
          this.surgeT = SWARM_PERIOD;
          this.swarmActive = SWARM_WINDOW;
          this.game.shake = Math.max(this.game.shake, 0.25);
          this.game.hud.toast('SWARM SURGE!', 'Bees on the hive - a lift now costs 10 seconds');
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        }
      }
      if (this.swarmActive > 0) this.swarmActive -= dt;
      const [lx, lz] = HIVES[this.order[this.idx]];
      this.setHud(`POT ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left - surge in ${Math.max(0, Math.ceil(this.surgeT))}s${this.swarmActive > 0 ? ' - SURGE!' : ''}${this.potT < FAST_PAY_S ? ` - fast double ${Math.ceil(FAST_PAY_S - this.potT)}s` : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.updateKeeper(dt);
      this.updateBees(this.game.time);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < LIFT_R) {
        inter.offer({
          id: 'apiary-swarm-escape-lift', x: lx, y: 1, z: lz, r: LIFT_R, priority: 8, hold: HOLD_S,
          label: `Hold to shake pot ${this.idx + 1}/4 - ${this.potT < FAST_PAY_S ? PAY.petty * 2 : PAY.petty} dollars${this.swarmActive > 0 ? ' (surge!)' : ''}`,
          act: () => this.liftPot(),
        });
      }
      return;
    }
    if (camFar) { this.setHud(''); return; }
    const open = this.hoursOpen();
    if (!open) {
      this.setHud(`SWARM ESCAPES ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({ id: 'apiary-swarm-escape-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: `Swarm escapes ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.game.hud.toast('APIARY CLOSED', `Swarm escapes run ${OPEN_H}:00-${CLOSE_H}:00`) });
      }
      return;
    }
    this.ensureKeeper();
    this.updateKeeper(dt);
    if (this.cooldown > 0) { this.setHud(`SWARM ESCAPE - restocking (${Math.ceil(this.cooldown)}s)`); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.setHud(`SWARM ESCAPE - shake 4 pots, bank ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({ id: 'apiary-swarm-escape-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7,
        label: `Start swarm escape - 4 pots, ${PAY.big} dollars`, act: () => this.startEscape() });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.keeper) { this.group.remove(this.keeper.object); this.keeper = null; }
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    const bm = this.bees?.material as THREE.Material | undefined; bm?.dispose();
    this.ring.remove();
    this.pots.dispose();
    this.hud?.remove();
    delete (this.game as any).apiarySwarmEscape;
  }
}
