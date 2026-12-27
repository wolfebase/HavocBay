import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { prop } from '../render/PropInst';

// S814 - Stamina Sprint Ladder: park track at (-123, 205), 06:00-20:00.
// Hold 1 s to clear each of 5 sprint gates in order (one blip, one hoop
// batch, no peds). Each gate pays PAY.petty; a gust (35%, guaranteed on
// gate 3) needs a hold-to-surge or the gate is lost; a perfect stride
// (20%) pays double. Clearing all 5 in 3 minutes pays PAY.score and
// raises stamina via game.skills (award/gain when exposed, else toast)
// and reads game.feature('StaminaTutor') debug with ?. for context.
const CX = -110, CZ = 205;
const NEAR = 300, OPEN = 6, CLOSE = 20, DURATION = 180, HOLD = 1;
const GATES = 5, GUST_CHANCE = 0.35, PERFECT_CHANCE = 0.2, GUST_WINDOW = 12;
const NAMES = ['STRAIGHT', 'FIRST BEND', 'BACK STRAIGHT', 'SECOND BEND', 'HOME STRETCH'];
const REL: [number, number][] = [[0, 0], [-9, 2], [-18, -2], [-27, 2], [-36, 0]];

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

export class StaminaSprintLadder implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private hoops!: InstBatch;
  private beam!: InstHandle;
  private homeRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7dff6a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private visible = false;
  private gate = 0;
  private timeLeft = 0;
  private gust = false;
  private gustTimer = 0;
  private cleared = 0;
  private lost = 0;
  private perfects = 0;
  private wins = 0;
  private pollAcc = 0;
  private prevTutorActive = false;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).staminaSprintLadder = this;
    this.group.name = 'stamina-sprint-ladder';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hoops = inst.batch('hoop', GATES, { owner: this.group, base: new THREE.Matrix4().makeScale(2.6, 2.6, 2.6) });
    this.hoops.visible = false;
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 0.7, sy: 12, sz: 0.7, color: 0x7dff6a, owner: this.group, visible: false });
    this.homeRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0x7dff6a, owner: this.group });
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c8ffd0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'Run over - regroup at the track'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'sprint-ladder', name: 'SPRINT LADDER', glyph: 'S', bg: '#2e7d32',
        rows: () => [
          { t: 'Sprint Ladder', s: this.active ? `Gate ${this.gate + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : `06:00-20:00 at ${CX}, ${CZ} - finish pays ${PAY.score} dollars`, c: '#7dff6a' },
          { t: 'Start a ladder run', s: this.active ? 'Run live' : `5 gates, 3 minutes, each ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.2;
  }
  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private tutorActive(): boolean {
    try { const d = (this.game.feature('StaminaTutor') as any)?.debug?.(); return typeof d?.active === 'boolean' ? d.active : false; } catch { return false; }
  }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-sprint-ladder') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-sprint-ladder', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }
  private sound(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ } }
  private gainStamina(n: number) {
    const sk = (this.game as any).skills;
    try {
      if (sk && typeof sk.award === 'function') { sk.award('stamina', n); return; }
      if (sk && typeof sk.gain === 'function') { sk.gain('stamina', n); return; }
    } catch { /* toast only */ }
  }

  private build() {
    const gy = this.ground(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    // Narrow sprint lane west along the z=205 alley (41 m from both roads),
    // lane lines and start/finish banners (one merged mesh).
    parts.push(box(42, 0.1, 6.5, CX - 18, gy + 0.05, CZ, 0x3a3f45));
    for (const dz of [-2.2, 2.2]) parts.push(box(42, 0.12, 0.3, CX - 18, gy + 0.06, CZ + dz, 0xf2f2f2));
    parts.push(box(1.2, 0.12, 6.5, CX + 0.6, gy + 0.06, CZ, 0x7dff6a));
    parts.push(box(1.2, 0.12, 6.5, CX - 36.6, gy + 0.06, CZ, 0xffd23f));
    for (const [dx, hex] of [[0.6, 0x7dff6a], [-36.6, 0xffd23f]] as const) {
      for (const dz of [-3.1, 3.1]) {
        parts.push(box(0.25, 3, 0.25, CX + dx, gy + 1.5, CZ + dz, 0x22262a));
        parts.push(box(0.5, 0.4, 0.5, CX + dx, gy + 3.1, CZ + dz, hex));
      }
      parts.push(box(0.15, 0.5, 6.4, CX + dx, gy + 2.8, CZ, hex));
    }
    // Start hut: counter, roof, sign board.
    parts.push(box(5, 2.2, 3, CX + 11, gy + 1.1, CZ - 2, 0xf2e8d5));
    parts.push(box(5.6, 0.18, 3.6, CX + 11, gy + 2.35, CZ - 2, 0x2e7d32));
    parts.push(box(3, 1.2, 0.12, CX + 11, gy + 1.3, CZ - 0.48, 0x7dff6a));
    parts.push(box(0.9, 1.6, 0.12, CX + 11, gy + 0.8, CZ - 0.48, 0x3a2c1e));
    // Cones along both edges (real props, foot at ground).
    for (let i = 0; i < 8; i++) {
      const x = CX + 1 - i * 5.4;
      inst.add(prop('cone'), { x, y: gy, z: CZ - 3.4, sx: 1.82, sy: 0.99, sz: 1.82, owner: this.group });
      inst.add(prop('cone'), { x, y: gy, z: CZ + 3.4, sx: 1.82, sy: 0.99, sz: 1.82, owner: this.group });
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private gatePos(i: number) { const r = REL[i]; return { x: CX + r[0], z: CZ + r[1] }; }

  private refreshHoops() {
    for (let i = 0; i < GATES; i++) {
      const g = this.gatePos(i);
      this._v.set(g.x, this.ground(g.x, g.z) + 1.2, g.z);
      this._m.compose(this._v, this._q.identity(), this._s);
      this.hoops.setMatrixAt(i, this._m);
      const hex = i < this.gate || (i === this.gate && !this.active) ? 0x3cdc5a : i === this.gate ? (this.gust ? 0xff4444 : 0xffd23f) : 0x8a8f96;
      this.hoops.setColorAt(i, this._c.setHex(hex));
    }
    const cur = this.active ? this.gatePos(this.gate) : null;
    if (cur) {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.beam.set(cur.x, this.ground(cur.x, cur.z), cur.z, 1);
      this.beam.setVisible(true);
    } else this.beam.setVisible(false);
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('SPRINT LADDER', 'Go to the start line first'); return; }
    if (!this.isOpen()) { this.game.hud.toast('SPRINT LADDER', `Track runs ${String(OPEN).padStart(2, '0')}:00-${String(CLOSE).padStart(2, '0')}:00`); return; }
    if (this.tutorActive()) { this.game.hud.toast('STAMINA CIRCUIT RUNNING', 'Finish the gym circuit first'); return; }
    this.active = true; this.gate = 0; this.timeLeft = DURATION; this.gust = false; this.cleared = 0; this.lost = 0; this.perfects = 0;
    this.hoops.visible = true; this.refreshHoops();
    this.game.bus.emit('mission', { kind: 'start', id: 'sprint-ladder', text: 'Clear 5 sprint gates in 3 minutes' });
    this.game.hud.toast('SPRINT LADDER', `5 gates - hold 1 s at each, finish pays ${PAY.score} dollars - stamina up`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg');
  }

  private clearGate() {
    if (!this.active || this.gust) return;
    if (this.gate === 2 || Math.random() < GUST_CHANCE) {
      this.gust = true; this.gustTimer = GUST_WINDOW;
      this.game.hud.toast('GUST!', `Wind slows gate ${this.gate + 1} - hold to surge within ${GUST_WINDOW} seconds or lose it`);
      this.sound('/assets/audio/kenney-impact-sounds/whoosh_001.ogg');
      this.refreshHoops();
      return;
    }
    const perfect = Math.random() < PERFECT_CHANCE;
    this.payGate(perfect);
  }

  private payGate(perfect: boolean, surged = false) {
    const pay = perfect ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'sprint ladder gate' });
    this.cleared++;
    if (perfect) this.perfects++;
    this.gainStamina(1);
    this.game.hud.toast(`GATE ${this.gate + 1}/5 CLEARED`, surged ? `Surge! ${perfect ? 'Perfect stride - double pay - ' : ''}+${pay} dollars, stamina +1` : perfect ? `Perfect stride! Double pay - +${pay} dollars, stamina +1` : `+${pay} dollars, stamina +1`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    this.gust = false;
    this.advance();
  }

  private surge() {
    if (!this.active || !this.gust) return;
    this.payGate(Math.random() < PERFECT_CHANCE, true);
  }

  private loseGate() {
    this.lost++;
    this.game.hud.toast(`GATE ${this.gate + 1}/5 LOST`, 'Gust held you back - next gate');
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
    this.gust = false;
    this.advance();
  }

  private advance() {
    this.gate++;
    if (this.gate >= GATES) { this.finish(true); return; }
    this.refreshHoops();
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    if (ok) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'sprint ladder complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sprint-ladder', text: `All 5 gates: ${this.cleared} cleared, ${this.perfects} perfect - +${PAY.score} dollars` });
      this.game.hud.toast('LADDER COMPLETE!', `+${PAY.score} dollars - stamina up - ${this.perfects} perfect stride${this.perfects === 1 ? '' : 's'}`);
      this.gainStamina(2);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sprint-ladder', text: `Run over: ${this.cleared}/5 gates, ${this.lost} lost` });
      this.game.hud.toast('RUN OVER', `${this.cleared}/5 gates banked, ${this.lost} lost - gate cash kept`);
    }
    this.end(ok);
  }

  private end(_ok = false, why = '') {
    if (!this.active) { if (why) this.game.hud.toast('SPRINT LADDER', why); return; }
    this.active = false; this.gust = false;
    this.hoops.visible = false; this.beam.setVisible(false);
    this.setHud('');
    if (!_ok && why) this.game.hud.toast('RUN OVER', why);
  }

  private poll() {
    // 1 Hz poll: tutor state (R17) and open-hours expiry mid-run.
    const t = this.tutorActive();
    if (t !== this.prevTutorActive) this.prevTutorActive = t;
    if (this.active && !this.isOpen()) { this.game.hud.toast('TRACK CLOSED', 'Hours over - ladder run ends'); this.finish(false); }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.visible = camNear || this.active;
    this.group.visible = this.visible;
    this.pollAcc += dt;
    if (this.pollAcc >= 1) { this.pollAcc = 0; this.poll(); }
    const p = this.game.player.position;
    const nearHome = Math.hypot(p.x - CX, p.z - CZ) < 7;
    this.homeRing.setVisible(camNear && !this.active);
    if (camNear) this.homeRing.set(CX, this.ground(CX, CZ) + 0.08, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
    if (!camNear && !this.active) { this.setHud(''); return; }

    if (!this.active) {
      if (camNear && this.isOpen() && !this.game.dead && !this.game.player.vehicle && nearHome) {
        (this.game as any).interact?.offer({
          id: 'sprint-ladder-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: `Start sprint ladder - 5 gates, 3 minutes, finish pays ${PAY.score} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(camNear ? (this.isOpen()
        ? `SPRINT LADDER - 5 gates, each ${PAY.petty} dollars (perfect double), finish ${PAY.score} dollars - runs won ${this.wins}`
        : `SPRINT LADDER - closed, runs ${String(OPEN).padStart(2, '0')}:00-${String(CLOSE).padStart(2, '0')}:00`) : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'sprint-ladder', text: `Time up on gate ${this.gate + 1}/5` }); this.finish(false); return; }
    if (this.gust) {
      this.gustTimer -= dt;
      if (this.gustTimer <= 0) this.loseGate();
    }
    if (this.active) this.game.frameBlips.push(this.blip);
    const gp = this.gatePos(this.gate);
    if (!this.game.dead && !this.game.player.vehicle && (p.x - gp.x) ** 2 + (p.z - gp.z) ** 2 < 20.25) {
      if (this.gust) {
        (this.game as any).interact?.offer({
          id: `sprint-ladder-surge-${this.gate}`, x: gp.x, y: 1, z: gp.z, r: 4.5, priority: 6, hold: HOLD,
          label: `Surge through the gust - hold to work (+${PAY.petty} dollars, ${Math.ceil(this.gustTimer)}s)`,
          act: () => this.surge(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: `sprint-ladder-gate-${this.gate}`, x: gp.x, y: 1, z: gp.z, r: 4.5, priority: 5, hold: HOLD,
          label: `Sprint gate ${this.gate + 1}/5 ${NAMES[this.gate]} - hold to clear, +${PAY.petty} dollars`,
          act: () => this.clearGate(),
        });
      }
    }
    const mmss = `${Math.floor(this.timeLeft / 60)}:${String(Math.floor(this.timeLeft % 60)).padStart(2, '0')}`;
    this.setHud(this.gust
      ? `GATE ${this.gate + 1}/5 - GUST! Surge now (${Math.ceil(this.gustTimer)}s) - ${mmss} left`
      : `GATE ${this.gate + 1}/5 ${NAMES[this.gate]} - ${Math.round(Math.hypot(p.x - gp.x, p.z - gp.z))}m - ${mmss} left - cleared ${this.cleared}, lost ${this.lost}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, gate: this.gate, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      gust: this.gust, cleared: this.cleared, lost: this.lost, perfects: this.perfects, wins: this.wins, open: this.isOpen(), tutorActive: this.prevTutorActive };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.hoops.dispose(); this.beam.remove(); this.homeRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).staminaSprintLadder;
  }
}
