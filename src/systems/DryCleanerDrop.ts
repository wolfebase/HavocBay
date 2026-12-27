/**
 * S1134 - Dry Cleaner Drop. Hours 17:00-23:00 on the pavement at (-340, -32): a hold offer
 * starts a 4-minute drop run over 4 blipped dry-cleaner counters in order.
 * Hold 1.5 s at each to take a bag: a 2-choice dialogue (grab it, or pay the
 * bell) pays PAY.petty, the right call pays double. Finishing pays PAY.big.
 * The shop bell rings every 25 s - grabbing mid-bell costs 10 s - and a
 * cleaner ped patrols the counters; caught within 3 m costs 10 s.
 * game.dialogue is probed with `?.`; without it the clue is toasted and the
 * right call is auto-read. Perf: one merged counter kit, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Relocated S2976: counters now in a row on the pavement west of x = -328 (12 m off the centre line),
// home at (-340, -32). Show spot: -353,2,-32,19,-340,2,-32 (looking east at the home ring).
const CX = -340, CZ = -32;
const NEAR = 350;
const RUN = 240;
const BELL_EVERY = 25;
const BELL_RING = 3;
const PENALTY = 10;

type Call = 'grab' | 'pay';

interface Counter {
  x: number; z: number; name: string; right: Call; clue: string;
}

const COUNTERS: Counter[] = [
  { x: -340, z: -14, name: 'Press & Go', right: 'grab',
    clue: 'No ticket, no name - the customer bolted with the change. This bag is fair game.' },
  { x: -340, z: -26, name: 'Silk & Steam', right: 'pay',
    clue: 'The customer is standing right there, watching the counter. Pay the bell and keep it quiet.' },
  { x: -340, z: -38, name: 'Bluebird Cleaners', right: 'grab',
    clue: 'Marked bag, empty rail, nobody around. Grab it before the bell pulls the cleaner over.' },
  { x: -340, z: -50, name: 'Midnight Press', right: 'pay',
    clue: 'A regular is counting coins at the till. Pay the bell - a quiet hand beats a loud grab.' },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(g.toNonIndexed(), hex);
}

export class DryCleanerDrop implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private targetRing!: InstHandle;
  private bellOrb!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7fd4ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private starting = false;
  private resolving = false;
  private idx = 0;
  private left = 0;
  private earned = 0;
  private runs = 0;
  private bellCd = BELL_EVERY;
  private bellRing = 0;
  private catchCd = 0;
  private cleaner: CharacterModel | null = null;
  private patrolIdx = 0;
  private dwell = 0;

  constructor(private game: Game) {
    (game as any).dryCleanerDrop = this;
    this.group.name = 'dry-cleaner-drop';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.buildKit();
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ + 3, scale: 3, color: 0x7fd4ff, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0x7fd4ff, owner: this.group, visible: false });
    this.bellOrb = inst.add('orb', { x: CX, y: 3.2, z: CZ, scale: 0.28, color: 0xffd23f, owner: this.group, visible: false });
    this.spawnCleaner();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down'); });
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const awnings = [0x2a6fd8, 0xc0392b, 0x2f9e6e, 0x8e44ad];
    for (let i = 0; i < COUNTERS.length; i++) {
      const c = COUNTERS[i];
      // Counter, top slab and ground mat.
      parts.push(part(new THREE.BoxGeometry(3.6, 1.1, 1.2), c.x, 0.55, c.z, 0, 0, 0, 0xd8d2c0));
      parts.push(part(new THREE.BoxGeometry(3.9, 0.12, 1.45), c.x, 1.16, c.z, 0, 0, 0, 0x3f4a55));
      parts.push(part(new THREE.BoxGeometry(4.2, 0.05, 2.4), c.x, 0.03, c.z + 1.2, 0, 0, 0, 0x8a8f96));
      // Striped awning on posts, tilted toward the street.
      for (let k = 0; k < 5; k++) {
        parts.push(part(new THREE.BoxGeometry(0.78, 0.1, 1.5), c.x - 1.56 + k * 0.78, 2.35, c.z + 0.6, -0.35, 0, 0, k % 2 ? 0xf5f2e8 : awnings[i]));
      }
      for (const dx of [-1.7, 1.7]) parts.push(part(new THREE.CylinderGeometry(0.07, 0.07, 2.4, 6), c.x + dx, 1.2, c.z + 1.25, 0, 0, 0, 0x5a6068));
      // Sign board and glowing press sign.
      parts.push(part(new THREE.BoxGeometry(3.2, 0.85, 0.1), c.x, 3.1, c.z + 0.4, 0, 0, 0, 0x22262c));
      parts.push(part(new THREE.BoxGeometry(2.8, 0.12, 0.12), c.x, 3.1, c.z + 0.47, 0, 0, 0, awnings[i]));
      parts.push(part(new THREE.BoxGeometry(2.2, 0.08, 0.1), c.x, 2.75, c.z + 0.47, 0, 0, 0, 0x9fd8ff));
      // Back rack with hanging plastic bags (the loot).
      parts.push(part(new THREE.BoxGeometry(3.4, 0.08, 0.08), c.x, 2.15, c.z - 0.7, 0, 0, 0, 0x5a6068));
      for (const dx of [-1.4, 1.4]) parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 2.2, 6), c.x + dx, 1.1, c.z - 0.7, 0, 0, 0, 0x5a6068));
      for (let k = 0; k < 4; k++) {
        parts.push(part(new THREE.BoxGeometry(0.62, 1.05, 0.28), c.x - 1.2 + k * 0.8, 1.55, c.z - 0.7, 0, 0, 0, k % 2 ? 0xcfe8ff : 0xe8e2d0));
        parts.push(part(new THREE.BoxGeometry(0.66, 0.1, 0.32), c.x - 1.2 + k * 0.8, 2.1, c.z - 0.7, 0, 0, 0, 0x9fb3c8));
      }
      // Small bell dome on the counter.
      parts.push(part(new THREE.SphereGeometry(0.16, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), c.x + 1.35, 1.22, c.z + 0.3, 0, 0, 0, 0xffd23f));
      parts.push(part(new THREE.CylinderGeometry(0.2, 0.22, 0.06, 10), c.x + 1.35, 1.22, c.z + 0.3, 0, 0, 0, 0x8a6a20));
      // Press iron and folded shirts on the counter.
      parts.push(part(new THREE.BoxGeometry(0.7, 0.22, 0.34), c.x - 1.2, 1.33, c.z, 0, 0, 0.15, 0x7a1f1f));
      parts.push(part(new THREE.BoxGeometry(0.5, 0.14, 0.5), c.x - 0.3, 1.29, c.z + 0.1, 0, 0, 0, 0xffffff));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private spawnCleaner() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.47));
    m.object.position.set(COUNTERS[0].x, 0, COUNTERS[0].z + 2.5);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.cleaner = m;
  }

  private dlg() {
    return (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
  }

  private async startRun() {
    if (this.live || this.starting || this.game.dead || this.game.player.vehicle) return;
    this.starting = true;
    const d = this.dlg();
    if (d && typeof d.play === 'function') {
      try {
        const pick = await d.play([
          { who: 'presser', text: 'Four counters, four bags, one bell every 25 seconds. Grab the loose ones, pay the bell when eyes are on you.' },
          { who: 'player', text: 'Four minutes is plenty. Right calls pay double.', choice: [
            { label: 'Take the drop run', value: 'yes' }, { label: 'Not tonight', value: 'no' },
          ] },
        ]);
        if (pick !== 'yes' || this.disposed) { this.starting = false; return; }
      } catch { /* dialogue busy: run anyway */ }
    }
    this.starting = false;
    this.live = true; this.idx = 0; this.left = RUN; this.earned = 0;
    this.bellCd = BELL_EVERY; this.bellRing = 0; this.catchCd = 0;
    this.patrolIdx = 0; this.dwell = 0;
    if (this.cleaner) this.cleaner.object.position.set(COUNTERS[0].x, 0, COUNTERS[0].z + 2.5);
    this.game.bus.emit('mission', { kind: 'start', id: 'dry-cleaner-drop', text: 'Dry Cleaner Drop: take 4 bags in 4 minutes, beat the bell' });
    this.game.hud.toast('DRY CLEANER DROP', 'Take 4 bags in 4 minutes - hold 1.5 s at the blip, mind the bell');
    this.bellSound();
  }

  private async workCounter() {
    if (!this.live || this.resolving) return;
    this.resolving = true;
    const c = COUNTERS[this.idx];
    const d = this.dlg();
    let pick: string | null = null;
    if (d && typeof d.play === 'function') {
      try {
        pick = await d.play([
          { who: c.name, text: c.clue },
          { who: 'player', text: `Bag ${this.idx + 1} of 4 at ${c.name} - your call:`, choice: [
            { label: 'Grab the bag', value: 'grab' }, { label: 'Pay the bell', value: 'pay' },
          ] },
        ]);
      } catch { pick = null; }
    }
    if (this.disposed || !this.live) { this.resolving = false; return; }
    if (pick === null) {
      // Toast-only fallback: show the clue, then read the right call.
      this.game.hud.toast(c.name.toUpperCase(), c.clue);
      pick = c.right;
    }
    this.resolving = false;
    this.resolveCall(pick as Call);
  }

  private resolveCall(pick: Call) {
    const c = COUNTERS[this.idx];
    const right = pick === c.right;
    const pay = right ? PAY.petty * 2 : PAY.petty;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'dry cleaner drop: ' + c.name });
    let note = right ? 'right call - double pay' : 'paid, but the right call was ' + c.right;
    if (pick === 'grab' && this.bellRing > 0) {
      this.left = Math.max(0, this.left - PENALTY);
      note += ` - grabbed mid-bell, -${PENALTY} seconds`;
    }
    if (!right) { try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ } }
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'dry-cleaner-drop', text: `${c.name}: ${pick}` });
    this.game.hud.toast(pick === 'grab' ? 'BAG GRABBED' : 'BELL PAID', `${c.name} - +${pay} dollars (${note})`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(c.x, 1, c.z) });
    this.idx++;
    if (this.idx >= COUNTERS.length) { this.endRun(true, 'All four bags taken'); return; }
    this.patrolIdx = Math.min(this.idx, COUNTERS.length - 1);
  }

  private bellSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private endRun(done: boolean, why: string) {
    if (!this.live) return;
    this.live = false; this.resolving = false;
    this.targetRing.setVisible(false);
    this.bellOrb.setVisible(false);
    if (done) {
      this.runs++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'Dry Cleaner Drop complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dry-cleaner-drop' });
      this.game.hud.toast('DROP COMPLETE', `All 4 bags taken - +${PAY.big} dollars big payout (kept ${this.earned} on the way)`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dry-cleaner-drop' });
      this.game.hud.toast('DROP OVER', `${why} - kept ${this.earned} dollars`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private patrolCleaner(dt: number) {
    const m = this.cleaner;
    if (!m) return;
    const target = COUNTERS[this.patrolIdx % COUNTERS.length];
    const tx = target.x, tz = target.z + 2.5;
    if (this.dwell > 0) {
      this.dwell -= dt;
      m.object.rotation.y = Math.atan2(CX - m.object.position.x, CZ - m.object.position.z);
      m.update(dt);
      if (this.dwell <= 0) this.patrolIdx = (this.patrolIdx + 1) % COUNTERS.length;
      return;
    }
    const dx = tx - m.object.position.x, dz = tz - m.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.4) {
      this.dwell = 1.2;
      m.play('idle', 0.1);
      m.update(dt);
      return;
    }
    const step = Math.min(dist, 2.4 * dt);
    m.object.position.x += (dx / dist) * step;
    m.object.position.z += (dz / dist) * step;
    m.object.rotation.y = Math.atan2(dx, dz);
    m.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.homeRing.setVisible(near && !this.live);
    if (!near) { this.setHud(''); return; }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 17 && hour < 23;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atHome = onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (!this.live) {
      if (open && atHome) {
        (this.game as any).interact?.offer({ id: 'dry-cleaner-start', x: CX, y: 1, z: CZ, r: 7, priority: 4, hold: 1.5,
          label: `Start a dry-cleaner drop - 4 bags, finish pays ${PAY.big} dollars`, act: () => this.startRun() });
      } else if (!open && atHome) {
        (this.game as any).interact?.offer({ id: 'dry-cleaner-closed', x: CX, y: 1, z: CZ, r: 7, priority: 2,
          label: 'Dry cleaners open 17:00-23:00', act: () => this.game.hud.toast('CLEANERS CLOSED', 'Drop runs run 17:00-23:00 - the bags rest until then') });
      }
      if (this.cleaner && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.patrolCleaner(dt);
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.endRun(false, 'Time ran out'); return; }
    // Shop bell: rings every 25 s for 3 s.
    if (this.bellRing > 0) {
      this.bellRing -= dt;
      if (this.bellRing <= 0) this.bellRing = 0;
    } else {
      this.bellCd -= dt;
      if (this.bellCd <= 0) { this.bellCd = BELL_EVERY; this.bellRing = BELL_RING; this.bellSound(); }
    }
    if (this.catchCd > 0) this.catchCd -= dt;
    const c = COUNTERS[this.idx];
    this.blip.x = c.x; this.blip.z = c.z;
    this.game.frameBlips.push(this.blip);
    this.targetRing.set(c.x, 0.06, c.z, 2.4 + Math.sin(this.game.time * 4) * 0.25);
    this.targetRing.setColor(this.bellRing > 0 ? 0xff4444 : 0x7fd4ff);
    this.targetRing.setVisible(true);
    this.bellOrb.setVisible(this.bellRing > 0);
    if (this.bellRing > 0) this.bellOrb.set(c.x, 3.3, c.z, 0.35);
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.patrolCleaner(dt);
    // Caught by the cleaner within 3 m: -10 s, brief grace so it cannot chain.
    if (this.cleaner && this.catchCd <= 0 && !this.resolving) {
      const dx = p.x - this.cleaner.object.position.x, dz = p.z - this.cleaner.object.position.z;
      if (dx * dx + dz * dz < 9) {
        this.catchCd = 5;
        this.left = Math.max(0, this.left - PENALTY);
        try { this.game.wanted?.addHeat?.(25); } catch { /* wanted optional */ }
        this.game.hud.toast('SPOTTED BY THE CLEANER', `Caught within 3 m - -${PENALTY} seconds, +25 heat`);
        this.bellSound();
      }
    }
    if (onFoot && (p.x - c.x) ** 2 + (p.z - c.z) ** 2 < 36 && !this.resolving) {
      (this.game as any).interact?.offer({ id: 'dry-cleaner-work', x: c.x, y: 1, z: c.z, r: 6, priority: 7, hold: 1.5,
        label: `Hold to work ${c.name} - take the bag`, act: () => this.workCounter() });
    }
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
    this.setHud(`DRY CLEANER DROP - ${c.name} (${this.idx + 1}/4)${this.bellRing > 0 ? ' - BELL RINGING!' : ` - bell in ${Math.ceil(this.bellCd)}s`}  ·  ${mm}:${ss} left  ·  earned ${this.earned} dollars`);
  }

  busy(): boolean { return this.live || this.starting || this.resolving; }

  debug() {
    return { active: this.live || this.starting, visible: this.group.visible, counter: this.idx, left: +Math.max(0, this.left).toFixed(1),
      earned: this.earned, runs: this.runs, bellRing: this.bellRing > 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false; this.starting = false; this.resolving = false;
    if (this.cleaner) { this.group.remove(this.cleaner.object); this.cleaner = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.homeRing.remove();
    this.targetRing.remove();
    this.bellOrb.remove();
    this.hud?.remove();
    delete (this.game as any).dryCleanerDrop;
  }
}
