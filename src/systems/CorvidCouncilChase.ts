/**
 * S1206 Corvid Council Chase - steal the shinies back from the crows.
 * The corvid council (see src/world/Corvids.ts, polled with ?. - this feature
 * falls back to its own merged crow kit at (-364, -111)) has raided the roost
 * with 4 shinies. 08:00-19:00 an on-foot interact offer starts a 4-minute
 * chase: retrieve 4 blipped shinies in order, hold 1 s at each perch to claim
 * it back. Each claim pays PAY.petty (double if claimed within 40 s of
 * becoming the target); finishing banks PAY.gig. Every 25 s (1 Hz check) the
 * council re-scatters the current shiny to another perch - claiming
 * mid-scatter costs 10 s - and a hawk ped patrols the roost (caught within
 * 3 m costs 10 s; wanted players draw the hawk faster).
 * Perf: one merged crow/perch kit (5 crows in one mesh), one inst shiny
 * batch, one ped, one blip, 1 Hz scatter check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -364, CZ = -111;
const NEAR = 280;
const DURATION = 240;
const HOLD_S = 1;
const CLAIM_R = 4.5;
const START_R = 7;
const SPOT_R = 3;
const SPOT_COST = 10;
const SCATTER_PERIOD = 25;
const SCATTER_WINDOW = 6;
const FAST_PAY_S = 40;
const OPEN_H = 8, CLOSE_H = 19;
const COOLDOWN = 30;

// 8 perches on a ring around the roost; 4 shinies land on shuffled perches.
const PERCHES: readonly (readonly [number, number])[] = [
  [CX - 26, CZ - 12], [CX - 9, CZ - 18], [CX + 11, CZ - 17], [CX + 26, CZ - 10],
  [CX - 26, CZ + 11], [CX - 10, CZ + 18], [CX + 12, CZ + 17], [CX + 26, CZ + 10],
];
const WAYPOINTS: readonly (readonly [number, number])[] = [
  [CX - 26, CZ], [CX, CZ - 18], [CX + 26, CZ], [CX, CZ + 18],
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

export class CorvidCouncilChase implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private shinies: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd45a', size: 9 };
  private perchY: number[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private hawk: CharacterModel | null = null;
  private hawkWp = 0;
  private state: 'idle' | 'active' = 'idle';
  private order: number[] = [];
  private idx = 0;
  private timeLeft = 0;
  private targetT = 0;
  private cooldown = 0;
  private scatterT = SCATTER_PERIOD;
  private scatterAcc = 0;
  private scatterActive = 0;
  private spotCd = 0;
  private corvidsSeen = false;
  private pollT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).corvidCouncilChase = this;
    this.group.name = 'corvid-council-chase';
    this.dynGroup.name = 'corvid-council-chase-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd45a, owner: this.dynGroup, visible: false });
    this.shinies = inst.batch('box', 4, {
      owner: this.dynGroup, base: new THREE.Matrix4().makeScale(0.55, 0.38, 0.55), color: 0xffc93c,
    });
    this.shinies.visible = false;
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
      state: this.state, claimed: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), scatterActive: this.scatterActive > 0, scatterIn: Math.ceil(this.scatterT),
      corvidsSeen: this.corvidsSeen, hawk: !!this.hawk,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // One merged mesh: perch trees/poles, nest bowls, a council roost pad
    // and five crow silhouettes (body/head/beak/tail/wings) - at most 5 crows.
    for (let pi = 0; pi < PERCHES.length; pi++) {
      const [x, z] = PERCHES[pi];
      const y = this.ground(x, z); this.perchY.push(y);
      parts.push(cyl(0.14, 0.22, 2.6, x, y + 1.3, z, 0x6b4a2e, 7));
      parts.push(cyl(0.07, 0.1, 1.4, x + 0.55, y + 3.0, z + 0.3, 0x6b4a2e, 6));
      parts.push(cyl(0.07, 0.1, 1.4, x - 0.55, y + 3.0, z - 0.3, 0x7a5736, 6));
      parts.push(box(1.6, 0.14, 1.6, x, y + 2.66, z, 0x8a6b45));
      parts.push(cyl(0.42, 0.5, 0.22, x, y + 2.82, z, 0x9a7d4f, 8));
      if (pi < 5) {
        const cy = y + 2.95, a = pi * 1.7;
        parts.push(sph(0.2, x, cy, z, 0x15181c, 0.85, 0.9, 1.5));
        parts.push(sph(0.12, x + Math.cos(a) * 0.1, cy + 0.14, z + Math.sin(a) * 0.1, 0x2a3038));
        parts.push(cone(0.04, 0.2, x + Math.cos(a) * 0.32, cy + 0.12, z + Math.sin(a) * 0.32, 0x1a1208, Math.PI / 2));
        parts.push(box(0.2, 0.04, 0.4, x - Math.cos(a) * 0.3, cy - 0.02, z - Math.sin(a) * 0.3, 0x111417));
        parts.push(box(0.55, 0.03, 0.32, x - Math.sin(a) * 0.32, cy + 0.06, z + Math.cos(a) * 0.32, 0x1e242a));
        parts.push(box(0.55, 0.03, 0.32, x + Math.sin(a) * 0.32, cy + 0.06, z - Math.cos(a) * 0.32, 0x1e242a));
      }
    }
    // Council roost: central pad, banner poles and a low stone ring.
    const cy = this.ground(CX, CZ);
    parts.push(box(52, 0.08, 38, CX, cy + 0.04, CZ, 0x6d7a4a));
    for (const [bx, bz] of [[CX - 18, CZ - 14], [CX + 18, CZ - 14], [CX - 18, CZ + 14], [CX + 18, CZ + 14]] as const) {
      const y = this.ground(bx, bz);
      parts.push(cyl(0.09, 0.12, 3.4, bx, y + 1.7, bz, 0x8a6b45, 7));
      parts.push(box(2.4, 0.9, 0.06, bx, y + 3.0, bz, 0x2a3038));
      parts.push(box(2.4, 0.12, 0.08, bx, y + 3.55, bz, 0xffd45a));
    }
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2, x = CX + Math.cos(a) * 7, z = CZ + Math.sin(a) * 7;
      parts.push(box(1.1, 0.5, 0.8, x, this.ground(x, z) + 0.25, z, 0x7a7f86));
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

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ensureHawk() {
    if (this.hawk) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', true, () => 0.61));
      m.object.position.set(WAYPOINTS[0][0], this.ground(WAYPOINTS[0][0], WAYPOINTS[0][1]), WAYPOINTS[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.hawk = m;
    } catch { this.hawk = null; }
  }

  private startChase() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('COUNCIL RESTING', `Chases run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.order = [0, 1, 2, 3, 4, 5, 6, 7].sort(() => Math.random() - 0.5).slice(0, 4);
    this.idx = 0; this.timeLeft = DURATION; this.targetT = 0;
    this.scatterT = SCATTER_PERIOD; this.scatterAcc = 0; this.scatterActive = 0; this.spotCd = 0;
    this.state = 'active';
    this.dynGroup.visible = true;
    this.shinies.visible = true;
    this.showShinies();
    this.ensureHawk();
    this.markTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'corvid-council-chase', text: 'Steal 4 shinies back from the corvid council' });
    this.game.hud.toast('COUNCIL CHASE', 'Claim 4 shinies in 4 minutes - fast claims pay double');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private showShinies() {
    for (let i = 0; i < 4; i++) {
      const hi = this.order[i];
      _m.makeTranslation(PERCHES[hi][0], this.perchY[hi] + 3.1, PERCHES[hi][1]);
      this.shinies.setMatrixAt(i, _m);
    }
  }

  private markTarget() {
    const hi = this.order[this.idx];
    this.ring.set(PERCHES[hi][0], this.perchY[hi] + 0.06, PERCHES[hi][1], 3);
    this.ring.setVisible(true);
    this.blip.x = PERCHES[hi][0]; this.blip.z = PERCHES[hi][1];
  }

  private scatter() {
    if (this.state !== 'active') return;
    const cur = this.order[this.idx];
    let next = cur;
    while (next === cur) next = Math.floor(Math.random() * PERCHES.length);
    this.order[this.idx] = next;
    this.scatterActive = SCATTER_WINDOW;
    this.targetT = 0;
    _m.makeTranslation(PERCHES[next][0], this.perchY[next] + 3.1, PERCHES[next][1]);
    this.shinies.setMatrixAt(this.idx, _m);
    this.markTarget();
    this.game.hud.toast('COUNCIL RE-SCATTERS!', 'The shiny hops perches - a claim now costs 10 seconds');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private claimShiny() {
    if (this.state !== 'active') return;
    const midScatter = this.scatterActive > 0;
    const fast = this.targetT < FAST_PAY_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.idx++;
    this.shinies.handles[this.idx - 1].setVisible(false);
    if (midScatter) {
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.hud.toast(`SHINY ${this.idx}/4 RECLAIMED`, `Mid-scatter! -${SPOT_COST}s, +${pay} dollars${fast ? ' (fast double)' : ''}`);
    } else {
      this.game.hud.toast(`SHINY ${this.idx}/4 RECLAIMED`, `+${pay} dollars${fast ? ' (fast double)' : ''}`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'corvid council shiny' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= this.order.length) this.finish(true);
    else { this.targetT = 0; this.markTarget(); }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'corvid council chase complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'corvid-council-chase' });
      this.game.hud.toast('COUNCIL BEATEN!', `All 4 shinies back - bonus +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'corvid-council-chase' });
      this.game.hud.toast('CHASE LOST', why || 'Out of time - the council keeps the shinies');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    this.dynGroup.visible = false;
    this.shinies.visible = false;
    this.ring.setVisible(false);
    for (const h of this.shinies.handles) h.setVisible(true);
  }

  private updateHawk(dt: number) {
    const k = this.hawk;
    if (!k) return;
    const [tx, tz] = WAYPOINTS[this.hawkWp];
    const o = k.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.hawkWp = (this.hawkWp + 1) % WAYPOINTS.length; return; }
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
      this.game.hud.toast('HAWK SPOTTED YOU', `-${SPOT_COST} seconds - break line of sight`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Chase over');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      this.corvidsSeen = !!(this.game as any).corvids;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.targetT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the council keeps the shinies'); return; }
      // 1 Hz scatter check: countdown in whole seconds, window ticks per frame.
      this.scatterAcc += dt;
      if (this.scatterAcc >= 1) {
        this.scatterAcc -= 1;
        this.scatterT -= 1;
        if (this.scatterT <= 0) { this.scatterT = SCATTER_PERIOD; this.scatter(); }
      }
      if (this.scatterActive > 0) this.scatterActive -= dt;
      const hi = this.order[this.idx];
      const [lx, lz] = PERCHES[hi];
      this.setHud(`SHINY ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left - scatter in ${Math.max(0, Math.ceil(this.scatterT))}s${this.scatterActive > 0 ? ' - SCATTERED!' : ''}${this.targetT < FAST_PAY_S ? ` - fast double ${Math.ceil(FAST_PAY_S - this.targetT)}s` : ''}`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (camFar) return;
      this.ensureHawk();
      this.updateHawk(dt);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - lx, p.z - lz) < CLAIM_R) {
        inter.offer({
          id: 'corvid-council-chase-claim', x: lx, y: 1, z: lz, r: CLAIM_R, priority: 8, hold: HOLD_S,
          label: `Hold to claim shiny ${this.idx + 1}/4 - ${this.targetT < FAST_PAY_S ? PAY.petty * 2 : PAY.petty} dollars${this.scatterActive > 0 ? ' (scattered!)' : ''}`,
          act: () => this.claimShiny(),
        });
      }
      return;
    }
    if (camFar) { this.setHud(''); return; }
    const open = this.hoursOpen();
    if (!open) {
      this.setHud(`COUNCIL CHASES ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({ id: 'corvid-council-chase-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: `Council chases ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.game.hud.toast('COUNCIL RESTING', `Chases run ${OPEN_H}:00-${CLOSE_H}:00`) });
      }
      return;
    }
    this.ensureHawk();
    this.updateHawk(dt);
    if (this.cooldown > 0) { this.setHud(`COUNCIL CHASE - council rethinking (${Math.ceil(this.cooldown)}s)`); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.setHud(`COUNCIL CHASE - claim 4 shinies, finish ${PAY.gig} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({ id: 'corvid-council-chase-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7,
        label: `Start council chase - 4 shinies, ${PAY.gig} dollars`, act: () => this.startChase() });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.hawk) { this.group.remove(this.hawk.object); this.hawk = null; }
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.shinies.dispose();
    this.hud?.remove();
    delete (this.game as any).corvidCouncilChase;
  }
}
