import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

/**
 * S801 [B1] Business Raid Defence Pro - hold the front, keep the till.
 *
 * At any owned front (fallback (48,-104) in the downtown plaza when none is owned) an interact
 * offer starts a 4-minute defence: 4 blipped raid points in order around the
 * door. Hold 1 s to bar each (+PAY.petty). 35% of points a rival crew forces
 * the door: a second hold 1 s holds the line, or the point is lost when its
 * 15 s grace runs out. A clean bar (20%) pays double. Finish all 4 in time
 * for +PAY.gig and one day of that front's income protected (added to its
 * stash via game.businesses.owned, best-effort with `?.`). Reads
 * game.feature('BusinessRaids') only through its debug() (?.). Perf: one
 * blip, at most 4 peds (one per point, spawned on demand), no work when
 * no defence is live except a cheap front poll.
 */
const FALLBACK = { id: 'arcade', name: 'Pixel & Pixels Arcade', dx: 48, dz: -104, income: 1300 };
const LOCAL_DEFS = [
  { id: 'laundromat', name: 'Tide & Spin Laundromat', dx: -142, dz: 93, income: 700 },
  { id: 'carwash', name: 'Spray & Repair Car Wash', dx: 88.4, dz: 41, income: 900 },
  { id: 'arcade', name: 'Pixel & Pixels Arcade', dx: 48, dz: -104, income: 1300 },
  { id: 'bowling', name: 'Strike & Gutter Bowling', dx: -123, dz: 131, income: 1250 },
  { id: 'cinema', name: 'Rialto Cinema', dx: 205, dz: -33, income: 1650 },
  { id: 'club', name: 'Club Marea', dx: -141, dz: 1918, income: 1700 },
];
const RUN_S = 240, POINTS = 4, FORCED_CHANCE = 0.35, CLEAN_CHANCE = 0.2, FORCED_GRACE = 15, NEAR_M = 180;
const KEY = 'havocbay-business-raid-defence';

interface Front { id: string; name: string; dx: number; dz: number; income: number; }
interface Point {
  x: number; z: number; ring: InstHandle; state: 'pending' | 'forced' | 'done' | 'lost';
  forcedDeadline: number; ped: CharacterModel | null;
}

export class BusinessRaidDefence implements System {
  static anchor = { x: 48, z: -104, r: 160 };
  private group = new THREE.Group();
  private propGroup = new THREE.Group(); // rebuilt per run; disposed on end
  private points: Point[] = [];
  private blip: Blip = { x: FALLBACK.dx, z: FALLBACK.dz, color: '#ff3344', size: 12 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private state: 'idle' | 'running' | 'done' = 'idle';
  private front: Front | null = null;
  private idx = 0; private done = 0; private lost = 0;
  private deadline = 0; private pollAcc = 1; private owned: Front[] = []; private lastFinishPay = 0;
  private protectedFronts = new Set<string>();
  private runs = 0; private wins = 0;

  constructor(private game: Game) {
    (game as any).businessRaidDefence = this;
    this.group.name = 'business-raid-defence';
    this.game.gfx.scene.add(this.group);
    this.load();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD is a nicety */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down'); });
  }

  // ------------------------------------------------------------ fronts
  private fronts(): Front[] {
    try {
      const b = (this.game as any).businesses;
      if (Array.isArray(b?.defs) && b.defs.length) {
        return b.defs.filter((d: any) => typeof d?.dx === 'number' && typeof d?.dz === 'number')
          .map((d: any) => ({ id: String(d.id ?? ''), name: String(d.name ?? d.id ?? 'Front'), dx: d.dx, dz: d.dz, income: Number(d.income) || 0 }));
      }
    } catch { /* fall through */ }
    return LOCAL_DEFS.map((d) => ({ ...d }));
  }
  private ownedIds(): Set<string> {
    const ids = new Set<string>();
    try {
      const owned = (this.game as any).businesses?.owned as Map<string, unknown> | undefined;
      if (owned && typeof owned.keys === 'function') for (const id of owned.keys()) ids.add(id);
    } catch { /* profile fallback below */ }
    if (!ids.size) {
      try {
        const raw = (this.game as any).profile?.get('business', 'owned', {}) as Record<string, unknown> | undefined;
        if (raw && typeof raw === 'object') for (const id of Object.keys(raw)) ids.add(id);
      } catch { /* no owned fronts known */ }
    }
    return ids;
  }
  private ownedFronts(): Front[] {
    const owned = this.ownedIds();
    const list = this.fronts().filter((f) => owned.has(f.id));
    return list.length ? list : [{ ...FALLBACK }];
  }
  private raidsActive(): boolean {
    try { const d = this.game.feature<{ debug(): any }>('BusinessRaids')?.debug(); return d?.active === true; } catch { return false; }
  }
  private protectIncome(front: Front): void {
    this.protectedFronts.add(front.id);
    try {
      const b = (this.game as any).businesses;
      const st = b?.owned?.get?.(front.id) as { stash?: number } | undefined;
      if (st && typeof st.stash === 'number') { st.stash += front.income; b.save?.(); }
    } catch { /* stash unreadable: protection flag + payout still stand */ }
  }

  // ------------------------------------------------------------ run
  private start(front: Front): void {
    if (this.state === 'running' || this.disposed) return;
    this.state = 'running'; this.front = front; this.idx = 0; this.done = 0; this.lost = 0;
    this.deadline = this.game.time + RUN_S;
    this.clearPoints();
    for (let i = 0; i < POINTS; i++) {
      const a = (i / POINTS) * Math.PI * 2 + Math.PI / 4;
      const x = front.dx + Math.cos(a) * 14, z = front.dz + Math.sin(a) * 14;
      this.points.push({ x, z, ring: inst.add('ring', { x, y: 0.06, z, scale: 2.6, color: 0xff3344, owner: this.group, visible: false }), state: 'pending', forcedDeadline: 0, ped: null });
      this.buildBarrier(x, z, a);
    }
    this.runs++; this.save();
    this.game.bus.emit('mission', { kind: 'start', id: 'business-raid-defence', text: `Defend ${front.name} - bar 4 raid points` });
    this.game.hud.toast('RAID DEFENCE!', `${front.name} - bar 4 points in ${RUN_S / 60}:00, keep the till`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() }); } catch { /* optional */ }
  }

  private buildBarrier(x: number, z: number, a: number): void {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, ox: number, oy: number, oz: number, ry: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const m = new THREE.Matrix4().makeRotationY(ry); m.setPosition(x + ox, oy, z + oz);
      g.applyMatrix4(m); parts.push(g);
    };
    add(3.4, 1.0, 0.3, 0, 0.5, 0, a);                    // shutter board
    add(3.8, 0.18, 0.7, 0, 1.08, 0, a);                  // top beam
    add(0.35, 1.05, 0.35, -1.45, 0.53, 0, a);            // posts
    add(0.35, 1.05, 0.35, 1.45, 0.53, 0, a);
    add(2.6, 0.5, 0.9, 0, 0.25, 0.7, a);                 // crate
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xb06a2a, roughness: 0.8, metalness: 0.2 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.propGroup.add(mesh);
  }

  private spawnPed(p: Point): void {
    if (p.ped) return;
    const female = Math.random() < 0.4;
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('gang', female, () => 0.1 + Math.random() * 0.8));
    m.object.position.set(p.x, 0, p.z);
    m.object.rotation.y = Math.atan2((this.front?.dx ?? p.x) - p.x, (this.front?.dz ?? p.z) - p.z);
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    p.ped = m;
  }
  private clearPed(p: Point): void {
    if (!p.ped) return;
    this.group.remove(p.ped.object);
    p.ped = null;
  }

  private barPoint(p: Point): void {
    if (this.state !== 'running' || p.state !== 'pending' || p !== this.points[this.idx]) return;
    if (Math.random() < FORCED_CHANCE) {
      p.state = 'forced'; p.forcedDeadline = this.game.time + FORCED_GRACE;
      this.spawnPed(p);
      this.game.hud.toast('FORCED DOOR!', 'Rival crew is forcing the door - hold the line now');
      try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: new THREE.Vector3(p.x, 1, p.z) }); } catch { /* optional */ }
      return;
    }
    const clean = Math.random() < CLEAN_CHANCE;
    const amt = PAY.petty * (clean ? 2 : 1);
    this.done++;
    this.game.bus.emit('cash', { amount: amt, reason: 'business-raid-defence:bar' });
    this.game.hud.toast(clean ? 'CLEAN BAR!' : 'POINT BARRED', `+${amt} dollars - ${this.done}/${POINTS} barred${clean ? ' (double)' : ''}`);
    this.finishPoint(p);
  }
  private holdLine(p: Point): void {
    if (this.state !== 'running' || p.state !== 'forced' || p !== this.points[this.idx]) return;
    const amt = PAY.petty;
    this.done++;
    this.game.bus.emit('cash', { amount: amt, reason: 'business-raid-defence:hold' });
    this.game.hud.toast('LINE HELD', `Door held - +${amt} dollars - ${this.done}/${POINTS} barred`);
    this.finishPoint(p);
  }
  private finishPoint(p: Point): void {
    p.state = 'done'; p.ring.setVisible(true); p.ring.setColor(0x3cdc5a);
    try { p.ped?.play?.('run', 0); } catch { /* not ready */ }
    this.clearPed(p);
    this.idx++;
    if (this.idx >= this.points.length) this.finish(true);
  }
  private losePoint(p: Point): void {
    p.state = 'lost'; p.ring.setVisible(true); p.ring.setColor(0x666666);
    this.lost++;
    this.clearPed(p);
    this.game.hud.toast('POINT LOST', 'The crew got through - next point');
    this.idx++;
    if (this.idx >= this.points.length) this.finish(false);
  }
  private finish(win: boolean): void {
    if (this.state !== 'running') return;
    const front = this.front;
    this.state = 'done';
    if (win) {
      this.wins++; this.lastFinishPay = PAY.gig;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'business-raid-defence:complete' });
      if (front) this.protectIncome(front);
      this.game.bus.emit('mission', { kind: 'pass', id: 'business-raid-defence' });
      this.game.hud.toast('FRONT HELD!', `+${PAY.gig} dollars - one day of income protected at ${front?.name ?? 'your front'}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'business-raid-defence' });
      this.game.hud.toast('DEFENCE FAILED', `${this.lost} point${this.lost === 1 ? '' : 's'} lost - the till took a hit`);
    }
    this.save();
    this.clearPoints();
  }
  private end(win: boolean, _why: string): void {
    if (this.state !== 'running') return;
    this.state = 'done';
    if (win) this.finish(true); else { this.game.bus.emit('mission', { kind: 'fail', id: 'business-raid-defence' }); this.game.hud.toast('DEFENCE OVER', _why); }
    this.clearPoints();
  }
  private clearPoints(): void {
    for (const p of this.points) { p.ring.remove(); this.clearPed(p); }
    this.points = [];
    for (const c of [...this.propGroup.children]) { const m = c as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }
    this.propGroup.clear();
    this.group.remove(this.propGroup);
    this.group.add(this.propGroup);
  }

  // ------------------------------------------------------------ persistence
  private load(): void {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? '{}') as { runs?: unknown; wins?: unknown };
      this.runs = Number(s.runs) || 0; this.wins = Number(s.wins) || 0;
    } catch { /* first run */ }
  }
  private save(): void {
    try { localStorage.setItem(KEY, JSON.stringify({ v: 1, runs: this.runs, wins: this.wins })); } catch { /* private mode */ }
  }

  // ------------------------------------------------------------ update
  update(dt: number): void {
    if (this.disposed) return;
    const p = this.game.player;
    if (this.state !== 'running') {
      this.setHud(this.state === 'done' ? `RAID DEFENCE - ${this.runs} runs, ${this.wins} held - visit an owned front to run it again` : '');
      this.pollAcc += dt;
      if (!p || this.game.dead || p.vehicle) return;
      if (this.pollAcc > 0.5) { this.pollAcc = 0; this.owned = this.ownedFronts(); } // the prompt itself has to be offered in every frame
      for (const f of this.owned) {
        if ((p.position.x - f.dx) ** 2 + (p.position.z - f.dz) ** 2 < 16) {
          (this.game as any).interact?.offer({
            id: `business-raid-defence-${f.id}`, x: f.dx, y: 1, z: f.dz, r: 4, priority: 5, hold: 1,
            label: `Defend ${f.name} - 4 raid points, ${RUN_S / 60}:00${this.raidsActive() ? ' (rivals already there!)' : ''}`,
            act: () => this.start(f),
          });
          break;
        }
      }
      return;
    }
    const front = this.front;
    if (!front) { this.state = 'idle'; return; }
    const pt = this.points[this.idx];
    if (pt) {
      this.blip.x = pt.x; this.blip.z = pt.z;
      this.blip.color = pt.state === 'forced' ? '#ff2222' : '#ff3344';
      this.game.frameBlips.push(this.blip);
      for (let i = 0; i < this.points.length; i++) {
        const q = this.points[i];
        q.ring.setVisible(i === this.idx || q.state === 'done' || q.state === 'lost');
        if (i === this.idx) q.ring.setColor(q.state === 'forced' ? 0xff2222 : 0xff3344);
      }
      const dist2 = p ? (p.position.x - pt.x) ** 2 + (p.position.z - pt.z) ** 2 : 999;
      if (p && !this.game.dead && !p.vehicle && dist2 < 25) {
        (this.game as any).interact?.offer({
          id: `business-raid-defence-point-${this.idx}`, x: pt.x, y: 1, z: pt.z, r: 5, priority: 9, hold: 1,
          label: pt.state === 'forced'
            ? `HOLD THE LINE - door forced, ${Math.max(0, Math.ceil(pt.forcedDeadline - this.game.time))} s`
            : `HOLD TO BAR RAID POINT ${this.idx + 1}/${POINTS} - +${PAY.petty} dollars`,
          act: () => (pt.state === 'forced' ? this.holdLine(pt) : this.barPoint(pt)),
        });
      }
      if (pt.state === 'forced' && this.game.time >= pt.forcedDeadline) this.losePoint(pt);
    }
    if (this.state === 'running') {
      const left = Math.max(0, Math.ceil(this.deadline - this.game.time));
      this.setHud(`RAID DEFENCE ${front.name.toUpperCase()} - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} - barred ${this.done}/${POINTS}${pt?.state === 'forced' ? ' - HOLD THE LINE!' : ''}`);
      if (this.game.time >= this.deadline) this.finish(false);
    }
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - front.dx, cam.z - front.dz) < NEAR_M) {
      for (const q of this.points) if (q.ped && q.state === 'forced') {
        q.ped.object.position.set(q.x + Math.sin(this.game.time * 1.2) * 0.1, 0, q.z);
        q.ped.update(dt);
      }
    }
  }
  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  busy(): boolean { return this.state === 'running'; }
  debug() {
    return {
      active: this.state === 'running', visible: !!this.hud && this.hud.style.display !== 'none',
      state: this.state, front: this.front?.id ?? '', index: this.idx, done: this.done, lost: this.lost,
      points: this.points.length, raidsActive: this.raidsActive(), runs: this.runs, wins: this.wins,
      protected: [...this.protectedFronts], lastFinishPay: this.lastFinishPay,
    };
  }
  dispose(): void {
    this.disposed = true; this.state = 'idle';
    this.clearPoints();
    this.setHud(''); this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).businessRaidDefence;
  }
}
