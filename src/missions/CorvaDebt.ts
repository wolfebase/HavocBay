/**
 * S697 - Mama Corva Debts I: the laundromat ledger.
 * The fun is push-your-luck bookkeeping: every stop pays more than the last,
 * but the clock is short and a rival keeps interrupting the talk. Hold to
 * settle 4 ledger stops along the Rust Docks sidewalk, fend the rival off
 * once, and the debt story unlocks. A mask pays 10% better.
 * The block centre (-287, -205) is inside other features, so the stall lives
 * on the pavement at (-372, -176), 12 m south of the z = -164 street.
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

const CX = -372, CZ = -176, NEAR = 300;
const TIME_LIMIT = 300;
const SAVE_KEY = 'havocbay-corva-debt-1';
const STOPS: { x: number; z: number; label: string }[] = [
  { x: -396, z: -176, label: 'Meter box by the shutter' },
  { x: -384, z: -176, label: 'Crate stack ledger tin' },
  { x: -360, z: -176, label: 'Fish-stall receipt roll' },
  { x: -348, z: -176, label: 'Laundromat back door' },
];

export class CorvaDebt implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private boardMat = mats.unique({ color: 0x2a1a3a, emissive: 0xc86bff, emissiveIntensity: 0.7, roughness: 0.6 });
  private stopRings: InstHandle[] = [];
  private homeRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#c86bff', size: 10 };
  private disposed = false;
  private talking = false;
  private active = false;
  private idx = 0;
  private left = TIME_LIMIT;
  private settled = 0;
  private ledger = 0;
  private runs = 0;
  private wins = 0;
  private unlocked = false;
  private rivalDone = false;
  private rivalActive = false;
  private rival: CharacterModel | null = null;
  private rx = CX + 10; private rz = CZ;
  private rivalHome = { x: CX + 14, z: CZ + 2 };
  private bizName = 'Rust Docks laundromat';

  constructor(private game: Game) {
    (game as any).corvaDebt = this;
    this.group.name = 'corva-debt';
    this.load();
    try {
      const defs = (game as any).businesses?.defs as { id?: string; name?: string }[] | undefined;
      const laund = defs?.find((d) => d.id === 'laundromat');
      if (laund?.name) this.bizName = laund.name;
    } catch { /* businesses optional */ }
    this.build();
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xc86bff, owner: this.group });
    for (const s of STOPS) this.stopRings.push(inst.add('ring', { x: s.x, y: 0.06, z: s.z, scale: 2.4, color: 0xffd23f, owner: this.group }));
    this.rival = new CharacterModel(MODELS.man);
    this.rival.applyLook(randomLook('gang', false, () => 0.57));
    this.rival.whenReady.then(() => { if (!this.disposed) this.rival?.play('idle', 0); }).catch(() => {});
    this.rival.object.visible = false;
    this.group.add(this.rival.object);
    this.game.gfx.scene.add(this.group);
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#e2c8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'corva-debt', name: 'CORVA I', glyph: 'C', bg: '#6a2d8f',
        rows: () => [
          { t: 'Mama Corva - ledger', s: this.active ? `Stop ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left` : this.unlocked ? 'Ledger settled - next Corva job unlocked' : 'Talk at the laundromat stall', c: '#c86bff' },
          { t: this.bizName, s: `${CX}, ${CZ} - follow the purple blip`, act: () => { (this.game as any).waypoint = { x: CX, z: CZ }; } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.abort(); });
    this.setHud(this.unlocked ? 'LEDGER SETTLED - next Corva job unlocked' : '');
  }

  busy(): boolean { return this.talking || this.active; }
  start() { if (!this.disposed && !this.active) void this.talk(); }
  stop() { if (this.active) this.finish(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  debug() {
    return {
      active: this.active, visible: this.group.visible, idx: this.idx, settled: this.settled,
      left: this.active ? Math.ceil(this.left) : 0, ledger: this.ledger, runs: this.runs, wins: this.wins,
      unlocked: this.unlocked, rivalActive: this.rivalActive, masked: this.masked(), x: CX, z: CZ,
    };
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}');
      this.unlocked = s.unlocked === true;
      this.ledger = Math.max(0, Number(s.ledger) || 0);
      this.wins = Math.max(0, Number(s.wins) || 0);
      this.runs = Math.max(0, Number(s.runs) || 0);
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ unlocked: this.unlocked, ledger: this.ledger, wins: this.wins, runs: this.runs })); } catch { /* private mode */ }
  }
  private masked(): boolean {
    try {
      const w = this.game.feature<{ isMasked?: () => boolean }>('WardrobeMasks');
      if (w && typeof w.isMasked === 'function') return w.isMasked();
    } catch { /* fall through */ }
    return (this.game as any).wardrobeMasks?.isMasked?.() === true;
  }
  private rate(): number { return this.masked() ? 1.1 : 1; }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private sound(path: string, vol = 0.5) { try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* optional */ } }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z);
      const c = new THREE.Color(hex); const n = g.attributes.position.count; const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(g);
    };
    // Ledger stall: counter, roof, posts, laundry baskets, tin stack.
    box(CX, 0.55, CZ, 7, 1.1, 2.2, 0x2e8f9e);
    box(CX, 1.45, CZ, 7.6, 0.25, 3, 0x7a4a2a);
    box(CX - 3.6, 1.9, CZ - 1.1, 0.25, 3.8, 0.25, 0x6a4a2a);
    box(CX + 3.6, 1.9, CZ - 1.1, 0.25, 3.8, 0.25, 0x6a4a2a);
    box(CX - 3.6, 1.9, CZ + 1.1, 0.25, 3.8, 0.25, 0x6a4a2a);
    box(CX + 3.6, 1.9, CZ + 1.1, 0.25, 3.8, 0.25, 0x6a4a2a);
    box(CX, 3.95, CZ, 8.2, 0.35, 3.6, 0xc86bff);
    box(CX - 5.5, 0.4, CZ + 2.2, 1.3, 0.8, 1.3, 0xb8a888);
    box(CX + 5.5, 0.4, CZ + 2.2, 1.3, 0.8, 1.3, 0x8a7a5e);
    box(CX - 5.5, 1.2, CZ + 2.2, 1.1, 0.7, 1.1, 0x9a8a6e);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Tall ledger board: the hero prop, lit in Corva purple.
    const boardGeo = new THREE.BoxGeometry(1.6, 3.4, 0.25);
    this.geos.push(boardGeo);
    const board = new THREE.Mesh(boardGeo, this.boardMat);
    board.position.set(CX, 1.9, CZ + 1.7);
    board.castShadow = false;
    this.group.add(board);
    props.add(this.group, 'stall', { x: CX - 9, z: CZ, rotY: 0.3, text: 'TIDE & SPIN', color: 0x2e8f9e });
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: CZ + 1.8, text: 'CORVA LEDGER', color: 0xc86bff });
    props.add(this.group, 'lamp', { x: CX + 8, z: CZ });
    props.add(this.group, 'crates', { x: CX - 8, z: CZ + 3, rotY: 0.4, color: 0x8a5a3a });
    props.add(this.group, 'barrels', { x: CX + 9, z: CZ + 3, color: 0x7a4a2a });
  }

  private async talk() {
    if (this.disposed || this.talking || this.active || this.game.dead) return;
    this.talking = true;
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      let pick: string | null = null;
      try {
        pick = await dlg.play([
          { who: 'corva', text: 'Four stops, kid. Meter box, crate stack, receipt roll, back door. Settle each one and the ledger is mine again.' },
          { who: 'player', text: 'And if someone jumps in the middle?', choice: [
            { label: 'Hold the line and keep talking', value: 'go' },
            { label: 'Not today, Mama', value: 'no' },
          ] },
        ]);
      } catch { pick = null; }
      this.talking = false;
      if (this.disposed || this.active || pick !== 'go') return;
    } else this.talking = false;
    this.begin();
  }

  private begin() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'corva ledger entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry for Mama Corva`);
      return;
    }
    this.active = true; this.idx = 0; this.left = TIME_LIMIT; this.settled = 0;
    this.rivalDone = false; this.rivalActive = false;
    this.rx = this.rivalHome.x; this.rz = this.rivalHome.z;
    if (this.rival) this.rival.object.visible = false;
    this.runs++;
    this.game.bus.emit('mission', { kind: 'start', id: 'corva-debt-1', text: 'Settle 4 ledger stops for Mama Corva - hold to work at each one' });
    this.game.hud.toast('THE LEDGER IS OPEN', `4 stops, ${TIME_LIMIT / 60} minutes - hold to work at each`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
    this.refreshRings();
  }

  private settle() {
    if (!this.active || this.idx >= STOPS.length) return;
    const pay = Math.round((PAY.petty + this.settled * 10) * this.rate());
    this.settled++;
    this.ledger += pay;
    this.game.bus.emit('cash', { amount: pay, reason: `corva ledger stop ${this.settled}` });
    this.game.hud.toast(`STOP ${this.settled}/4 SETTLED`, `+${pay} dollars${this.masked() ? ' (mask bonus)' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', 0.5);
    this.idx++;
    if (this.settled === 1 && !this.rivalDone) this.spawnRival();
    if (this.idx >= STOPS.length) this.finish(true);
    else this.refreshRings();
  }

  private spawnRival() {
    this.rivalActive = true;
    this.rx = CX + 14; this.rz = CZ + 2;
    if (this.rival) {
      this.rival.object.visible = true;
      this.rival.object.position.set(this.rx, 0, this.rz);
      this.rival.whenReady.then(() => { if (!this.disposed) this.rival?.play('walk', 0); }).catch(() => {});
    }
    this.game.hud.toast('A RIVAL BADGERS YOU', 'Hold to keep talking - or he costs you 10 seconds');
  }

  private fendRival() {
    if (!this.rivalActive) return;
    this.rivalActive = false; this.rivalDone = true;
    if (this.rival) { this.rival.object.visible = false; this.rival.whenReady.then(() => { if (!this.disposed) this.rival?.play('idle', 0); }).catch(() => {}); }
    this.game.hud.toast('TALK HELD', 'The rival backs off - the ledger keeps turning');
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.5);
  }

  private rivalCosts() {
    if (!this.rivalActive) return;
    this.rivalActive = false; this.rivalDone = true;
    this.left = Math.max(0, this.left - 10);
    if (this.rival) this.rival.object.visible = false;
    this.game.hud.toast('10 SECONDS LOST', 'The rival got a word in - keep moving');
    this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.55);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.rivalActive = false;
    if (this.rival) this.rival.object.visible = false;
    this.setHud('');
    if (ok) {
      const pay = Math.round(PAY.job * this.rate());
      this.game.bus.emit('cash', { amount: pay, reason: 'corva ledger settled' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'corva-debt-1', text: 'Ledger settled for Mama Corva - next job unlocked' });
      this.game.hud.toast('LEDGER SETTLED!', `+${pay} dollars - Mama Corva trusts you now`);
      this.unlocked = true; this.wins++;
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
      try { (this.game as any).missions?.bark?.('corva', 'Ledger is clean. The next errand is bigger.'); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'corva-debt-1', text: `Ledger left open - ${this.settled}/4 stops settled` });
      this.game.hud.toast('LEDGER LEFT OPEN', `${this.settled}/4 stops - settled stops keep their pay`);
    }
    this.save();
    this.refreshRings();
  }

  private refreshRings() {
    this.stopRings.forEach((r, i) => {
      if (this.active && i === this.idx) r.set(STOPS[i].x, 0.06, STOPS[i].z, 2.6 + Math.sin(this.game.time * 4) * 0.25);
      else if (i < this.settled) r.set(STOPS[i].x, 0.06, STOPS[i].z, 2.2);
      else r.set(STOPS[i].x, 0.06, STOPS[i].z, 2.2);
    });
    this.boardMat.emissiveIntensity = this.active ? 1.4 : this.unlocked ? 0.9 : 0.6;
  }

  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (!this.active) {
      this.refreshRings();
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#c86bff'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && this.dist(CX, CZ) < 7) {
        (this.game as any).interact?.offer({
          id: 'corva-debt-talk', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.unlocked ? `Mama Corva - ledger settled, next job unlocked (${PAY.petty} entry)` : `Settle Mama Corva's ledger - 4 stops, entry ${PAY.petty} dollars`,
          act: () => { void this.talk(); },
        });
      }
      this.setHud(this.dist(CX, CZ) < 40 ? `CORVA LEDGER - 4 stops pay ${PAY.job} dollars${this.masked() ? ' (mask +10%)' : ''}` : '');
      return;
    }
    this.left -= d;
    if (this.game.dead) { this.finish(false); return; }
    if (this.left <= 0) { this.finish(false); return; }
    const s = STOPS[this.idx];
    if (s) {
      this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#ffd23f'; this.blip.size = 11;
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && this.dist(s.x, s.z) < 5) {
        (this.game as any).interact?.offer({
          id: 'corva-debt-stop', x: s.x, y: 1, z: s.z, r: 5, priority: 6, hold: 2,
          label: `Hold to settle: ${s.label} - +${Math.round((PAY.petty + this.settled * 10) * this.rate())} dollars`,
          act: () => this.settle(),
        });
      }
      this.setHud(`CORVA LEDGER ${this.settled}/4 - ${Math.ceil(this.left)}s - ${s.label} ${Math.round(this.dist(s.x, s.z))}m${this.masked() ? ' - MASK +10%' : ''}`);
    }
    if (this.rivalActive && this.rival) {
      const dx = p.x - this.rx, dz = p.z - this.rz, dist = Math.hypot(dx, dz) || 0.001;
      const speed = 2.6;
      this.rx += (dx / dist) * speed * d; this.rz += (dz / dist) * speed * d;
      this.rival.object.position.set(this.rx, 0, this.rz);
      this.rival.object.rotation.y = Math.atan2(dx, dz);
      try { this.rival.update(d); } catch { /* anim optional */ }
      if (dist < 4.5 && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'corva-debt-rival', x: this.rx, y: 1, z: this.rz, r: 5, priority: 8, hold: 1,
          label: 'Hold to keep talking - hold the line',
          act: () => this.fendRival(),
        });
      }
      if (dist < 1.6) this.rivalCosts();
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.talking = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.boardMat.dispose();
    for (const r of this.stopRings) r.remove();
    this.homeRing?.remove();
    this.hud?.remove();
    delete (this.game as any).corvaDebt;
  }
}
