/**
 * S1207 Puffin Cliff Chase - rescue the puffins, dodge the egg thief.
 * The real colony (src/world/PuffinCliffs.ts, game.puffins, polled with ?.)
 * sits far away at (-700, 1760), so this feature falls back to its own
 * merged cliff kit at (480, 96). 10:00-18:00 an on-foot interact offer
 * starts a 4-minute rescue: rescue 4 blipped puffins in order, hold 1.5 s
 * at each burrow to coax it out. Each rescue pays PAY.petty (double if
 * under 40 s); finishing banks PAY.big. Every 25 s (1 Hz check) the cliff
 * wind gusts for 6 s - a coax completed mid-gust costs 10 s - and an
 * egg-thief ped patrols the ledges (caught within 3 m costs 10 s and
 * +25 wanted heat). Perf: one merged cliff kit, at most 4 puffin meshes,
 * one ped, one blip, 1 Hz gust check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 480, CZ = 96;
const NEAR = 280;
const DURATION = 240;
const HOLD_S = 1.5;
const CLAIM_R = 4.5;
const START_R = 7;
const SPOT_R = 3;
const SPOT_COST = 10;
const GUST_PERIOD = 25;
const GUST_WINDOW = 6;
const FAST_PAY_S = 40;
const OPEN_H = 10, CLOSE_H = 18;
const COOLDOWN = 30;

// 8 burrows clustered on the pavement west/north of the start (x 419-483,
// z 91-155 block corner): the old +/-28 ring would sheet over streets x=492
// and z=82 at the new place. 4 puffins are picked in order.
const BURROWS: readonly (readonly [number, number])[] = [
  [CX - 24, CZ + 6], [CX - 13, CZ + 22], [CX + 1, CZ + 12], [CX - 22, CZ + 16],
  [CX - 9, CZ + 24], [CX - 4, CZ + 20], [CX + 2, CZ + 8], [CX - 16, CZ + 2],
];
const WAYPOINTS: readonly (readonly [number, number])[] = [
  [CX - 24, CZ + 6], [CX - 12, CZ + 22], [CX + 2, CZ + 12], [CX - 12, CZ + 2],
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
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 8) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, hex);
}
function sph(r: number, x: number, y: number, z: number, hex: number, sx = 1, sy = 1, sz = 1) {
  const g = new THREE.SphereGeometry(r, 10, 8); g.scale(sx, sy, sz); return part(g, x, y, z, hex);
}
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, rotX = 0) {
  const g = new THREE.ConeGeometry(r, h, 6); if (rotX) g.rotateX(rotX); return part(g, x, y, z, hex);
}

const _m = new THREE.Matrix4();

export class PuffinCliffChase implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private burrowDiscs: ReturnType<typeof inst.batch>;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9db0', size: 9 };
  private burrowY: number[] = [];
  private puffinGeo: THREE.BufferGeometry | null = null;
  private puffins: THREE.Mesh[] = [];
  private puffinHome: { x: number; y: number; z: number; rescued: boolean; hopT: number }[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private thief: CharacterModel | null = null;
  private thiefWp = 0;
  private state: 'idle' | 'active' = 'idle';
  private order: number[] = [];
  private idx = 0;
  private timeLeft = 0;
  private targetT = 0;
  private cooldown = 0;
  private gustT = GUST_PERIOD;
  private gustAcc = 0;
  private gustActive = 0;
  private spotCd = 0;
  private puffinsSeen = false;
  private pollT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).puffinCliffChase = this;
    this.group.name = 'puffin-cliff-chase';
    this.dynGroup.name = 'puffin-cliff-chase-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff9db0, owner: this.dynGroup, visible: false });
    this.burrowDiscs = inst.batch('disc', BURROWS.length, {
      owner: this.dynGroup, base: new THREE.Matrix4().makeScale(1.1, 1, 1.1), color: 0x2b1d12,
    });
    for (let i = 0; i < BURROWS.length; i++) {
      _m.makeTranslation(BURROWS[i][0], this.burrowY[i] + 0.04, BURROWS[i][1]);
      this.burrowDiscs.setMatrixAt(i, _m);
    }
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
      state: this.state, rescued: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), gustActive: this.gustActive > 0, gustIn: Math.ceil(this.gustT),
      puffinsSeen: this.puffinsSeen, thief: !!this.thief, puffinMeshes: this.puffins.length,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // Cliff face, ledges, grassy nesting pad, fence and a ranger sign.
    const cy = this.ground(CX - 12, CZ + 10);
    parts.push(box(30, 0.08, 28, CX - 12, cy + 0.04, CZ + 10, 0x5d7a4a)); // pad x 453-483, z 92-120: off streets x=492 / z=82
    parts.push(box(12, 5, 7, CX - 24, cy + 2.5, CZ + 10, 0x6e6a63));
    parts.push(box(10, 4, 6, CX - 2, cy + 2, CZ + 16, 0x75706a));
    parts.push(box(9, 3, 6, CX - 16, cy + 1.5, CZ + 4, 0x66615c));
    parts.push(box(8, 3, 6, CX - 8, cy + 1.5, CZ + 22, 0x6e6a63));
    for (const [bx, bz] of [[CX - 22, CZ + 2], [CX - 2, CZ + 2], [CX - 22, CZ + 20], [CX - 2, CZ + 20]] as const) {
      const y = this.ground(bx, bz);
      parts.push(cyl(0.09, 0.12, 2.6, bx, y + 1.3, bz, 0x8a6b45, 7));
      parts.push(box(1.7, 0.14, 0.1, bx, y + 1.5, bz, 0x9a7d4f));
      parts.push(box(1.7, 0.14, 0.1, bx, y + 2.1, bz, 0x9a7d4f));
    }
    const sy = this.ground(CX - 12, CZ + 10);
    parts.push(cyl(0.09, 0.12, 2.6, CX - 12, sy + 1.3, CZ + 10, 0x8a6b45, 7));
    parts.push(box(2.6, 1.1, 0.1, CX - 12, sy + 2.1, CZ + 10, 0x2b3a4a));
    parts.push(box(2.6, 0.16, 0.12, CX - 12, sy + 2.65, CZ + 10, 0xff9db0));
    // Burrow mounds with dark entrances at every burrow.
    for (let pi = 0; pi < BURROWS.length; pi++) {
      const [x, z] = BURROWS[pi];
      const y = this.ground(x, z); this.burrowY.push(y);
      parts.push(sph(0.85, x, y + 0.15, z, 0x8a6b45, 1.15, 0.55, 1.15));
      parts.push(cyl(0.34, 0.4, 0.2, x, y + 0.42, z + 0.5, 0x241812, 8));
      parts.push(box(0.7, 0.4, 0.08, x, y + 0.45, z + 0.72, 0x241812));
      parts.push(cyl(0.06, 0.08, 1.2, x - 0.9, y + 0.6, z - 0.6, 0x6b4a2e, 6));
      parts.push(cyl(0.06, 0.08, 1.2, x + 0.9, y + 0.6, z - 0.6, 0x6b4a2e, 6));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    this.buildPuffins();
  }

  private buildPuffins() {
    // One puffin geometry reused by at most 4 meshes: black back, white face,
    // orange beak, striped wings, webbed feet.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(sph(0.32, 0, 0.42, 0, 0x1c2026, 0.9, 1.05, 1.1));
    parts.push(sph(0.24, 0, 0.68, 0.1, 0xf2ead8, 0.9, 0.95, 1));
    parts.push(cone(0.08, 0.3, 0, 0.66, 0.4, 0xff7a1a, Math.PI / 2));
    parts.push(box(0.42, 0.05, 0.26, -0.34, 0.44, 0, 0x1c2026));
    parts.push(box(0.42, 0.05, 0.26, 0.34, 0.44, 0, 0x1c2026));
    parts.push(box(0.1, 0.06, 0.16, -0.14, 0.08, 0.12, 0xff9d2e));
    parts.push(box(0.1, 0.06, 0.16, 0.14, 0.08, 0.12, 0xff9d2e));
    const merged = mergeGeometries(parts.map((g) => flat(g)), false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    this.puffinGeo = merged;
    const mat = mats.std({ vertexColors: true, roughness: 0.85 });
    for (let i = 0; i < 4; i++) {
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = false;
      mesh.visible = false;
      this.dynGroup.add(mesh);
      this.puffins.push(mesh);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ensureThief() {
    if (this.thief) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', true, () => 0.61));
      m.object.position.set(WAYPOINTS[0][0], this.ground(WAYPOINTS[0][0], WAYPOINTS[0][1]), WAYPOINTS[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.thief = m;
    } catch { this.thief = null; }
  }

  private startRescue() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('PUFFINS RESTING', `Rescues run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.order = [0, 1, 2, 3, 4, 5, 6, 7].sort(() => Math.random() - 0.5).slice(0, 4);
    this.idx = 0; this.timeLeft = DURATION; this.targetT = 0;
    this.gustT = GUST_PERIOD; this.gustAcc = 0; this.gustActive = 0; this.spotCd = 0;
    this.state = 'active';
    this.dynGroup.visible = true;
    this.placePuffins();
    this.ensureThief();
    this.markTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'puffin-cliff-chase', text: 'Rescue 4 puffins from the cliff burrows' });
    this.game.hud.toast('PUFFIN RESCUE', 'Coax 4 puffins out in 4 minutes - fast rescues pay double');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private placePuffins() {
    this.puffinHome = [];
    for (let i = 0; i < 4; i++) {
      const hi = this.order[i], mesh = this.puffins[i];
      mesh.position.set(BURROWS[hi][0], this.burrowY[hi], BURROWS[hi][1]);
      mesh.rotation.y = Math.PI;
      mesh.visible = true;
      this.puffinHome.push({ x: BURROWS[hi][0], y: this.burrowY[hi], z: BURROWS[hi][1], rescued: false, hopT: 0 });
    }
  }

  private markTarget() {
    const hi = this.order[this.idx];
    this.ring.set(BURROWS[hi][0], this.burrowY[hi] + 0.06, BURROWS[hi][1], 3);
    this.ring.setVisible(true);
    this.blip.x = BURROWS[hi][0]; this.blip.z = BURROWS[hi][1];
  }

  private gust() {
    if (this.state !== 'active') return;
    this.gustActive = GUST_WINDOW;
    this.game.hud.toast('CLIFF WIND GUST!', 'Coaxing now costs 10 seconds - wait it out');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private rescuePuffin() {
    if (this.state !== 'active') return;
    const midGust = this.gustActive > 0;
    const fast = this.targetT < FAST_PAY_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    const home = this.puffinHome[this.idx];
    if (home) { home.rescued = true; home.hopT = 0; }
    this.idx++;
    if (midGust) {
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.hud.toast(`PUFFIN ${this.idx}/4 RESCUED`, `Mid-gust! -${SPOT_COST}s, +${pay} dollars${fast ? ' (fast double)' : ''}`);
    } else {
      this.game.hud.toast(`PUFFIN ${this.idx}/4 RESCUED`, `+${pay} dollars${fast ? ' (fast double)' : ''}`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'puffin rescue' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= this.order.length) this.finish(true);
    else { this.targetT = 0; this.markTarget(); }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'puffin cliff chase complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'puffin-cliff-chase' });
      this.game.hud.toast('COLONY SAVED!', `All 4 puffins rescued - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'puffin-cliff-chase' });
      this.game.hud.toast('RESCUE FAILED', why || 'Out of time - the egg thief wins');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    for (const m of this.puffins) m.visible = false;
  }

  private updateThief(dt: number) {
    const k = this.thief;
    if (!k) return;
    const [tx, tz] = WAYPOINTS[this.thiefWp];
    const o = k.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.thiefWp = (this.thiefWp + 1) % WAYPOINTS.length; return; }
    const wanted = this.game.wanted?.level ?? 0;
    const speed = wanted > 0 ? 2.6 : 1.7;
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
      this.game.hud.toast('EGG THIEF SPOTTED YOU', `-${SPOT_COST} seconds, +25 heat - keep moving`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private updatePuffins(dt: number) {
    for (let i = 0; i < this.puffins.length; i++) {
      const home = this.puffinHome[i];
      if (!home) continue;
      const mesh = this.puffins[i];
      if (!home.rescued) {
        // Idle wobble at the burrow entrance, only when near the camera.
        mesh.rotation.y = Math.PI + Math.sin(this.game.time * 2 + i * 1.3) * 0.15;
      } else if (home.hopT < 3) {
        // Rescued puffins hop away from the burrow and settle on the ledge.
        home.hopT += dt;
        const t = Math.min(1, home.hopT / 3);
        mesh.position.x = home.x + t * 2.2;
        mesh.position.z = home.z + t * 1.4;
        mesh.position.y = home.y + Math.abs(Math.sin(home.hopT * 6)) * 0.18 * (1 - t);
        mesh.rotation.y = -0.5;
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Rescue over');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      this.puffinsSeen = !!(this.game as any).puffins;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.targetT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the egg thief wins'); return; }
      this.gustAcc += dt;
      if (this.gustAcc >= 1) {
        this.gustAcc -= 1;
        this.gustT -= 1;
        if (this.gustT <= 0) { this.gustT = GUST_PERIOD; this.gust(); }
      }
      if (this.gustActive > 0) this.gustActive -= dt;
      const hi = this.order[this.idx];
      const [lx, lz] = BURROWS[hi];
      this.setHud(`PUFFIN ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left - gust in ${Math.max(0, Math.ceil(this.gustT))}s${this.gustActive > 0 ? ' - GUSTING!' : ''}${this.targetT < FAST_PAY_S ? ` - fast double ${Math.ceil(FAST_PAY_S - this.targetT)}s` : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.ensureThief();
      this.updateThief(dt);
      this.updatePuffins(dt);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < CLAIM_R) {
        inter.offer({
          id: 'puffin-cliff-chase-coax', x: lx, y: 1, z: lz, r: CLAIM_R, priority: 8, hold: HOLD_S,
          label: `Hold to coax puffin ${this.idx + 1}/4 - ${this.targetT < FAST_PAY_S ? PAY.petty * 2 : PAY.petty} dollars${this.gustActive > 0 ? ' (gusting!)' : ''}`,
          act: () => this.rescuePuffin(),
        });
      }
      return;
    }
    if (camFar) { this.setHud(''); return; }
    const open = this.hoursOpen();
    if (!open) {
      this.setHud(`PUFFIN RESCUES ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({ id: 'puffin-cliff-chase-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: `Puffin rescues ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.game.hud.toast('PUFFINS RESTING', `Rescues run ${OPEN_H}:00-${CLOSE_H}:00`) });
      }
      return;
    }
    this.ensureThief();
    this.updateThief(dt);
    if (this.cooldown > 0) { this.setHud(`PUFFIN RESCUE - ledges clearing (${Math.ceil(this.cooldown)}s)`); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.setHud(`PUFFIN RESCUE - coax 4 puffins, finish ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({ id: 'puffin-cliff-chase-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7,
        label: `Start puffin rescue - 4 puffins, ${PAY.big} dollars`, act: () => this.startRescue() });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.thief) { this.group.remove(this.thief.object); this.thief = null; }
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.burrowDiscs.dispose();
    this.hud?.remove();
    delete (this.game as any).puffinCliffChase;
  }
}
