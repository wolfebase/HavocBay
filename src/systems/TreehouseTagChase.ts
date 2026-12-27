/**
 * S1202 Treehouse Tag Chase - tag the rival across the canopy.
 * Fallback canopy at (123, 82) (TreehouseVillage at (-41, 41) is only
 * polled via game.treehouses?. for debug), 14:00-19:00. On-foot offer
 * starts a 4-minute chase: hold 1 s at 4 blipped treehouse perches in
 * order to climb and tag the rival ped (PAY.petty each, double under
 * 40 s per perch). The rival slips to a new perch every 25 s (a climb
 * finished mid-slip costs 10 s); a parent ped patrols the canopy and
 * costs 10 s if caught within 3 m. Finishing pays PAY.gig.
 * Perf: one merged treehouse kit, one inst perch batch, two peds,
 * one blip, 1 Hz slip check, skip outside hours or in a vehicle.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook, type ClipKey } from '../entities/CharacterModel';

const CX = 123, CZ = 82;
const NEAR = 280;
const DURATION = 240;
const HOLD_S = 1;
const TAG_R = 4.5;
const START_R = 7;
const SPOT_R = 3;
const PENALTY = 10;
const SLIP_PERIOD = 25;
const SLIP_WINDOW = 6;
const FAST_PAY_S = 40;
const OPEN_H = 14, CLOSE_H = 19;
const COOLDOWN = 30;
const NEED = 4;

const PERCHES: readonly (readonly [number, number])[] = [
  [CX - 18, CZ - 12], [CX + 18, CZ - 12], [CX - 18, CZ + 12],
  [CX + 18, CZ + 12], [CX, CZ - 22], [CX, CZ + 22],
];
const WAYPOINTS: readonly (readonly [number, number])[] = [
  [CX - 24, CZ], [CX, CZ - 16], [CX + 24, CZ], [CX, CZ + 16],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); return tint(flat(g), hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 9) {
  return tint(flat(new THREE.CylinderGeometry(rt, rb, h, seg).translate(x, y, z)), hex);
}
function plank(ax: number, ay: number, az: number, bx: number, by: number, bz: number, hex: number) {
  const len = Math.hypot(bx - ax, by - ay, bz - az);
  const g = new THREE.BoxGeometry(1.1, 0.09, len);
  g.rotateY(Math.atan2(bx - ax, bz - az)); g.rotateX(-Math.atan2(by - ay, Math.hypot(bx - ax, bz - az)));
  g.translate((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2); return tint(flat(g), hex);
}

const _m = new THREE.Matrix4();

export class TreehouseTagChase implements System {
  static anchor = { x: CX, z: CZ, r: 100 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private perches: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a3d', size: 9 };
  private perchY: number[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private rival: CharacterModel | null = null;
  private parent: CharacterModel | null = null;
  private parentWp = 0;
  private state: 'idle' | 'active' = 'idle';
  private tagged = new Uint8Array(PERCHES.length);
  private target = -1;
  private taggedCount = 0;
  private timeLeft = 0;
  private perchT = 0;
  private cooldown = 0;
  private slipT = SLIP_PERIOD;
  private slipActive = 0;
  private slipAcc = 0;
  private spotCd = 0;
  private villageSeen = false;
  private pollT = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).treehouseTagChase = this;
    this.group.name = 'treehouse-tag-chase';
    this.dynGroup.name = 'treehouse-tag-chase-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff9a3d, owner: this.dynGroup, visible: false });
    this.perches = inst.batch('orb', PERCHES.length, {
      owner: this.dynGroup, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35), color: 0xff9a3d,
    });
    this.perches.visible = false;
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
      state: this.state, tagged: this.taggedCount, target: this.target,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), slipActive: this.slipActive > 0, slipIn: Math.ceil(this.slipT),
      villageSeen: this.villageSeen, rival: !!this.rival, parent: !!this.parent,
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const BARK = 0x6b4a2c, WOOD = 0x8a683c, WOOD2 = 0xa08050, ROOF = 0x7a4a30, LEAF = 0x3c5c2e, LEAF2 = 0x4a6e35, ROPE = 0x9a8a66;
    for (let i = 0; i < PERCHES.length; i++) {
      const [x, z] = PERCHES[i];
      const gy = this.ground(x, z);
      this.perchY.push(gy);
      const deckY = gy + 3.6;
      parts.push(cyl(0.5, 0.8, deckY - gy + 1, x, gy + (deckY - gy) / 2, z, BARK, 10));
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + i * 0.7;
        const g = new THREE.SphereGeometry(2.4 - (k % 2) * 0.4, 11, 8);
        g.scale(1, 0.75, 1); g.translate(x + Math.cos(a) * 1.7, deckY + 2.1, z + Math.sin(a) * 1.7);
        parts.push(tint(flat(g), k % 2 ? LEAF : LEAF2));
      }
      parts.push(box(4.4, 0.14, 4, x, deckY, z, WOOD));
      parts.push(box(4.6, 0.14, 0.14, x, deckY + 1.1, z - 1.9, WOOD2));
      for (const s of [-1, 1]) parts.push(box(0.14, 2.2, 4, x + s * 2.1, deckY + 1.1, z, WOOD2));
      const roof = new THREE.BoxGeometry(5.2, 0.14, 4.6); roof.rotateX(0.28); roof.translate(x, deckY + 2.5, z);
      parts.push(tint(flat(roof), ROOF));
      for (let s = 0; s <= 5; s++) {
        const t = s / 5;
        parts.push(cyl(0.04, 0.04, 0.8, x - 1.4, gy + t * deckY, z + 1.6, ROPE, 5));
        parts.push(cyl(0.04, 0.04, 0.8, x + 1.4, gy + t * deckY, z + 1.6, ROPE, 5));
      }
      parts.push(box(1.2, 0.1, 0.3, x, deckY - 0.05, z + 1.6, ROPE));
      parts.push(cyl(0.3, 0.3, 0.12, x, deckY + 0.6, z - 1.4, 0xffd98a, 8));
    }
    for (let i = 0; i < PERCHES.length; i++) {
      const [ax, az] = PERCHES[i], [bx, bz] = PERCHES[(i + 1) % PERCHES.length];
      const my = Math.min(this.perchY[i], this.perchY[(i + 1) % PERCHES.length]) + 3.2;
      parts.push(plank(ax, this.perchY[i] + 3.5, az, (ax + bx) / 2, my, (az + bz) / 2, WOOD));
      parts.push(plank((ax + bx) / 2, my, (az + bz) / 2, bx, this.perchY[(i + 1) % PERCHES.length] + 3.5, bz, WOOD));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private makePed(model: string, female: boolean, seed: number): CharacterModel | null {
    try {
      const m = new CharacterModel(MODELS[model] ?? MODELS.man);
      m.applyLook(randomLook(female ? 'casual' : 'worker', female, () => seed));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      return m;
    } catch { return null; }
  }

  private startChase() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CANOPY CLOSED', `Tag chases run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.tagged.fill(0); this.taggedCount = 0; this.timeLeft = DURATION; this.perchT = 0;
    this.slipT = SLIP_PERIOD; this.slipAcc = 0; this.slipActive = 0; this.spotCd = 0;
    this.state = 'active';
    this.dynGroup.visible = true;
    this.perches.visible = true;
    this.rival = this.makePed('woman', true, 0.31);
    this.parent = this.makePed('man', false, 0.53);
    this.parentWp = 0;
    if (this.parent) this.parent.object.position.set(WAYPOINTS[0][0], this.ground(WAYPOINTS[0][0], WAYPOINTS[0][1]), WAYPOINTS[0][1]);
    this.pickTarget();
    this.showPerches();
    this.game.bus.emit('mission', { kind: 'start', id: 'treehouse-tag-chase', text: 'Tag the rival on 4 treehouses' });
    this.game.hud.toast('TAG CHASE', 'Tag 4 treehouses in 4 minutes - fast tags pay double');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private pickTarget() {
    const pool: number[] = [];
    for (let i = 0; i < PERCHES.length; i++) if (!this.tagged[i]) pool.push(i);
    if (!pool.length) { this.target = -1; return; }
    this.target = pool[(Math.random() * pool.length) | 0];
    this.perchT = 0;
    const [x, z] = PERCHES[this.target];
    this.ring.set(x, this.perchY[this.target] + 0.06, z, 3);
    this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
    if (this.rival) {
      const o = this.rival.object;
      const d = Math.hypot(x - o.position.x, z - o.position.z);
      if (d > 30) { o.position.set(x + 4, this.perchY[this.target], z + 4); }
    }
  }

  private showPerches() {
    for (let i = 0; i < PERCHES.length; i++) {
      const [x, z] = PERCHES[i];
      _m.makeTranslation(x, this.perchY[i] + 4.4, z);
      this.perches.setMatrixAt(i, _m);
      this.perches.handles[i]?.setVisible(!this.tagged[i]);
    }
  }

  private tagPerch() {
    if (this.state !== 'active' || this.target < 0) return;
    const midSlip = this.slipActive > 0;
    const fast = this.perchT < FAST_PAY_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.tagged[this.target] = 1; this.taggedCount++;
    if (midSlip) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast(`TAGGED ${this.taggedCount}/${NEED}`, `Mid-slip! -${PENALTY}s, +${pay} dollars${fast ? ' (fast double)' : ''}`);
    } else {
      this.game.hud.toast(`TAGGED ${this.taggedCount}/${NEED}`, `+${pay} dollars${fast ? ' (fast double)' : ''}`);
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'treehouse tag' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showPerches();
    if (this.taggedCount >= NEED) this.finish(true);
    else this.pickTarget();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'treehouse tag chase complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'treehouse-tag-chase' });
      this.game.hud.toast('RIVAL TAGGED OUT', `All 4 treehouses - bonus +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'treehouse-tag-chase' });
      this.game.hud.toast('TAG CHASE OVER', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    this.dynGroup.visible = false;
    this.perches.visible = false;
    this.ring.setVisible(false);
    if (this.rival) { this.dynGroup.remove(this.rival.object); this.rival = null; }
    if (this.parent) { this.dynGroup.remove(this.parent.object); this.parent = null; }
    this.target = -1;
  }

  private movePed(m: CharacterModel | null, tx: number, tz: number, speed: number, dt: number, clip: ClipKey) {
    if (!m) return;
    const o = m.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1) { try { m.play('idle', 0); } catch { /* clip loading */ } return; }
    o.position.x += (dx / dist) * Math.min(speed * dt, dist);
    o.position.z += (dz / dist) * Math.min(speed * dt, dist);
    o.position.y = this.ground(o.position.x, o.position.z);
    o.rotation.y = Math.atan2(dx, dz);
    try { m.play(clip, 0); } catch { /* clip loading */ }
  }

  private updatePeds(dt: number) {
    if (this.target >= 0) this.movePed(this.rival, PERCHES[this.target][0], PERCHES[this.target][1], 2.6, dt, 'run');
    const [wx, wz] = WAYPOINTS[this.parentWp];
    const po = this.parent?.object;
    if (po && Math.hypot(wx - po.position.x, wz - po.position.z) < 1.2) this.parentWp = (this.parentWp + 1) % WAYPOINTS.length;
    this.movePed(this.parent, WAYPOINTS[this.parentWp][0], WAYPOINTS[this.parentWp][1], 1.7, dt, 'walk');
    if (this.parent && this.state === 'active' && this.spotCd <= 0) {
      const p = this.game.player.position;
      if (Math.hypot(p.x - po!.position.x, p.z - po!.position.z) < SPOT_R) {
        this.spotCd = 3;
        this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
        this.game.hud.toast('PARENT SPOTTED YOU', `-${PENALTY} seconds - keep clear of the patrol`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      }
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
      const v = (this.game as any).treehouses;
      this.villageSeen = !!v && typeof v.debug === 'function';
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.perchT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the rival got away'); return; }
      // 1 Hz slip check.
      this.slipAcc += dt;
      if (this.slipAcc >= 1) {
        this.slipAcc -= 1;
        this.slipT -= 1;
        if (this.slipT <= 0) {
          this.slipT = SLIP_PERIOD;
          this.slipActive = SLIP_WINDOW;
          this.game.shake = Math.max(this.game.shake, 0.25);
          this.game.hud.toast('RIVAL SLIPS AWAY', 'A climb finished now costs 10 seconds');
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
          if (this.target >= 0) this.pickTarget();
        }
      }
      if (this.slipActive > 0) this.slipActive -= dt;
      const [lx, lz] = PERCHES[this.target >= 0 ? this.target : 0];
      this.setHud(`TAG ${this.taggedCount}/${NEED} - ${Math.ceil(this.timeLeft)}s left - slip in ${Math.max(0, Math.ceil(this.slipT))}s${this.slipActive > 0 ? ' - SLIPPING!' : ''}${this.perchT < FAST_PAY_S ? ` - fast double ${Math.ceil(FAST_PAY_S - this.perchT)}s` : ''}`);
      if (this.target >= 0) { this.blip.x = lx; this.blip.z = lz; this.game.frameBlips.push(this.blip); }
      if (camFar) return;
      this.updatePeds(dt);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && this.target >= 0 && Math.hypot(p.x - lx, p.z - lz) < TAG_R) {
        inter.offer({
          id: 'treehouse-tag-chase-tag', x: lx, y: 1, z: lz, r: TAG_R, priority: 8, hold: HOLD_S,
          label: `Hold to climb and tag ${this.taggedCount + 1}/${NEED} - ${this.perchT < FAST_PAY_S ? PAY.petty * 2 : PAY.petty} dollars${this.slipActive > 0 ? ' (slipping!)' : ''}`,
          act: () => this.tagPerch(),
        });
      }
      return;
    }
    if (camFar) { this.setHud(''); return; }
    const open = this.hoursOpen();
    if (!open) {
      this.setHud(`TAG CHASES ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({ id: 'treehouse-tag-chase-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: `Tag chases ${OPEN_H}:00-${CLOSE_H}:00`, act: () => this.game.hud.toast('CANOPY CLOSED', `Tag chases run ${OPEN_H}:00-${CLOSE_H}:00`) });
      }
      return;
    }
    if (this.cooldown > 0) { this.setHud(`TAG CHASE - rival regrouping (${Math.ceil(this.cooldown)}s)`); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    this.setHud(`TAG CHASE - tag 4 treehouses, bank ${PAY.gig} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({ id: 'treehouse-tag-chase-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7,
        label: `Start tag chase - 4 treehouses, ${PAY.gig} dollars`, act: () => this.startChase() });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.perches.dispose();
    this.hud?.remove();
    delete (this.game as any).treehouseTagChase;
  }
}
