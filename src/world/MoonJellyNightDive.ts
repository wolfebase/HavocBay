/**
 * S823 - Moon Jelly Night Dive: glow in the dark, feed the jellies.
 * Moonlit pavement at (224, -340) on street z = -328, 20:00-23:00: an interact.offer at the
 * Show spot: 234,2,-340,21,224,2,-340
 * feeding hut starts a 4-minute dive over 5 jelly blooms in order. Hold 1 s
 * at each bloom to feed it, each paying PAY.petty; finishing all 5 pays
 * PAY.gig. A current (40% per bloom, forced on bloom 2 if none yet) drifts
 * the bloom away from its ring - hold 1 s to tow it back or it vanishes.
 * A golden jelly (20% per bloom) pays double. Rain shortens the current
 * window. SeaLife only has dolphins/whale (daytime), so it is probed via
 * game.feature('SeaLife')?.debug() only; the jellies themselves are one
 * inst orb batch plus a ring batch. One blip, at most 5 orb meshes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { props } from '../render/PropKit';

const CX = 224, CZ = -340;
const ROUND_SECONDS = 240, NEAR = 600;
const OPEN_FROM = 20, OPEN_TO = 23;
const CURRENT_WINDOW = 12, CURRENT_WINDOW_RAIN = 9;
const BLOOMS: { x: number; z: number; y: number }[] = [
  { x: 212, z: -340, y: 0 }, { x: 218, z: -340, y: 0 }, { x: 224, z: -340, y: 0 },
  { x: 230, z: -340, y: 0 }, { x: 236, z: -340, y: 0 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d); g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}
function cyl(list: THREE.BufferGeometry[], rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 8) {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class MoonJellyNightDive implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private jellies!: InstBatch;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#54e8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private done = 0;
  private missed = 0;
  private drifting = false;
  private driftLeft = 0;
  private driftSeen = false;
  private driftDx = 0;
  private driftDz = 0;
  private golden = false;
  private dives = 0;
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();
  private tmpP = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();
  private tmpS = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).moonJellyNightDive = this;
    this.group.name = 'moon-jelly-night-dive';
    this.game.gfx.scene.add(this.group);
    for (const b of BLOOMS) { try { const y = this.game.city.heightAt(b.x, b.z); if (Number.isFinite(y)) b.y = y; } catch { /* flat shore */ } }
    this.buildStatics();
    this.rings = inst.batch('ring', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4), color: 0x54e8ff });
    this.jellies = inst.batch('orb', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1.15, 1.15), color: 0x54e8ff });
    this.rings.visible = false; this.jellies.visible = false;
    this.refreshBlooms();
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 14, sz: 1.6, color: 0x54e8ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdf3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endDive('You went down mid-dive'); });
    try { this.dives = Number(JSON.parse(localStorage.getItem('havocbay-moon-jelly-night-dive') ?? '{}').dives) || 0; } catch { /* first run */ }
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'moon-jelly-dive', name: 'JELLY DIVE', glyph: 'M', bg: '#1a4a5e',
        rows: () => [
          { t: 'Moon Jelly Night Dive', s: this.active ? `Bloom ${this.idx + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : `20:00-23:00, finish pays ${PAY.gig} dollars`, c: '#54e8ff' },
          { t: 'Start a dive', s: this.active ? 'Dive live' : `Feed 5 jelly blooms, each ${PAY.petty} dollars`, act: () => this.startDive() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildStatics() {
    const p: THREE.BufferGeometry[] = [];
    const y0 = this.ground(CX, CZ);
    // Plank walkway at the show spot, lantern posts per bloom.
    box(p, 5.6, 0.16, 3.4, CX, y0 + 0.08, CZ + 0.6, 0x8d867c);
    cyl(p, 0.35, 0.35, 0.7, CX - 1.4, y0 + 0.35, CZ + 0.4, 0x2e6f9e);
    cyl(p, 0.35, 0.35, 0.7, CX + 1.4, y0 + 0.35, CZ + 0.4, 0x2e6f9e);
    for (let i = 0; i < 5; i++) {
      const b = BLOOMS[i];
      cyl(p, 0.07, 0.07, 2.2, b.x - 3.2, b.y + 1.1, b.z, 0x4a3a2a);
      cyl(p, 0.13, 0.13, 0.28, b.x - 3.2, b.y + 2.3, b.z, i % 2 ? 0xffd23f : 0x54e8ff);
      box(p, 0.3, 0.14, 2.2, b.x + 3.0, b.y + 0.07, b.z + 0.6, 0x9a917f);
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'moon-jelly-dive-statics'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    props.add(this.group, 'sign', { x: CX, z: CZ + 2.2, text: 'JELLY\nDIVE', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 4, z: CZ - 1, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ - 1, color: 0xffd98a });
  }

  private ground(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return 0; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private current() { return BLOOMS[this.idx]; }
  private raining() { const w = (this.game as any).weather; return w ? (w.raining === true || (typeof w.cur?.rain === 'number' && w.cur.rain > 0.3) || w.name === 'rain' || w.name === 'storm') : false; }
  private seaLifeNote(): string {
    try {
      const d = this.game.feature('SeaLife')?.debug?.() as any;
      if (d && typeof d.dolphins === 'number') return `SeaLife live: ${d.dolphins} dolphins, whale ${d.whale?.state ?? 'idle'}`;
    } catch { /* no SeaLife */ }
    return 'glow orbs on standby';
  }
  private bloomColor(i: number): number {
    if (i < this.idx) return 0x3cdc5a;
    if (i === this.idx) return this.drifting ? 0xff8a3a : this.golden ? 0xffd23f : 0x54e8ff;
    return 0x2a6a80;
  }

  private startDive() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('JELLY DIVE CLOSED', `Opens ${OPEN_FROM}:00 - closes ${OPEN_TO}:00`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('JELLY DIVE', 'Go to the feeding hut first'); return; }
    this.active = true; this.idx = 0; this.done = 0; this.missed = 0; this.timeLeft = ROUND_SECONDS; this.driftSeen = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'moon-jelly-night-dive', text: 'Feed 5 jelly blooms - tow back blooms caught by a current, golden jellies pay double' });
    this.game.hud.toast('MOON JELLY DIVE', `5 blooms in 4 minutes - each ${PAY.petty} dollars, finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.armBloom();
  }

  private armBloom() {
    if (this.idx >= BLOOMS.length) { this.finishDive(); return; }
    this.golden = Math.random() < 0.2;
    if (this.idx === 1 && !this.driftSeen) this.drifting = true;
    else this.drifting = Math.random() < 0.4;
    if (this.drifting) {
      this.driftSeen = true;
      this.driftLeft = this.raining() ? CURRENT_WINDOW_RAIN : CURRENT_WINDOW;
      const a = Math.random() * Math.PI * 2;
      this.driftDx = Math.cos(a) * 9; this.driftDz = Math.sin(a) * 9;
    }
    this.refreshBlip();
    this.beam.setVisible(true);
    if (this.drifting) this.game.hud.toast('CURRENT!', `The bloom drifts away - tow it back in ${Math.ceil(this.driftLeft)}s or it vanishes${this.raining() ? ' (rain makes it faster)' : ''}`);
    else if (this.golden) this.game.hud.toast('GOLDEN JELLY!', 'Golden bloom - feeding it pays double');
    this.refreshBlooms();
  }

  private refreshBlip() {
    const b = this.current();
    const dx = this.drifting ? this.driftDx * this.driftProgress() : 0;
    const dz = this.drifting ? this.driftDz * this.driftProgress() : 0;
    this.blip.x = b.x + dx; this.blip.z = b.z + dz;
    this.blip.color = this.drifting ? '#ff8a3a' : this.golden ? '#ffd23f' : '#54e8ff';
    this.beam.setTRS(b.x + dx, b.y, b.z + dz, 1.6, 14, 1.6);
    this.beam.setColor(this.bloomColor(this.idx));
  }
  private driftProgress(): number { const w = this.raining() ? CURRENT_WINDOW_RAIN : CURRENT_WINDOW; return Math.min(1, 1 - Math.max(0, this.driftLeft) / w); }

  private refreshBlooms() {
    this.rings.visible = this.active; this.jellies.visible = this.active;
    for (let i = 0; i < 5; i++) {
      const b = BLOOMS[i];
      this.tmpM.makeTranslation(b.x, b.y + 0.06, b.z);
      this.rings.setMatrixAt(i, this.tmpM);
      this.rings.setColorAt(i, this.tmpC.setHex(this.bloomColor(i)));
      this.jellies.setColorAt(i, this.tmpC.setHex(i === this.idx && this.golden ? 0xffd23f : i < this.idx ? 0x3cdc5a : 0x54e8ff));
      this.tmpP.set(b.x, b.y + 0.9, b.z); this.tmpQ.identity(); this.tmpS.set(0.85, 0.85, 0.85);
      this.tmpM.compose(this.tmpP, this.tmpQ, this.tmpS);
      this.jellies.setMatrixAt(i, this.tmpM);
    }
  }

  private towBack() {
    if (!this.active || !this.drifting) return;
    this.drifting = false;
    this.game.hud.toast('BLOOM TOWED BACK!', 'Jelly steady in its ring - feed it now');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.refreshBlip(); this.refreshBlooms();
  }

  private feedBloom() {
    if (!this.active || this.drifting) return;
    const pay = this.golden ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `moon jelly dive bloom ${this.idx + 1}` });
    this.game.hud.toast(`BLOOM FED ${this.done + 1}/5`, `Glow brightens - +${pay} dollars${this.golden ? ' (golden double)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.done++; this.idx++;
    this.armBloom();
  }

  private loseBloom(why: string) {
    this.missed++;
    this.game.hud.toast('BLOOM LOST', `Bloom ${this.idx + 1} of 5 - ${why}`);
    this.idx++;
    this.armBloom();
  }

  private finishDive() {
    if (!this.active) return;
    this.active = false;
    this.rings.visible = false; this.jellies.visible = false; this.beam.setVisible(false);
    this.setHud('');
    if (this.missed === 0 && this.done >= 5) {
      this.dives++;
      try { localStorage.setItem('havocbay-moon-jelly-night-dive', JSON.stringify({ dives: this.dives })); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'moon jelly night dive complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'moon-jelly-night-dive', text: `5 jelly blooms fed - +${PAY.gig} dollars` });
      this.game.hud.toast('DIVE BANKED!', `All 5 blooms fed - +${PAY.gig} dollars - ${this.seaLifeNote()}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'moon-jelly-night-dive', text: `${this.done} of 5 blooms` });
      this.game.hud.toast('DIVE OVER', `${this.done} of 5 blooms fed, ${this.missed} lost - no gig payout`);
    }
  }

  private endDive(why: string) {
    if (!this.active) return;
    this.active = false;
    this.rings.visible = false; this.jellies.visible = false; this.beam.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'moon-jelly-night-dive', text: why });
    this.game.hud.toast('DIVE OVER', why);
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (camFar) {
      this.group.visible = false;
      if (this.active) {
        this.timeLeft -= dt;
        if (this.drifting) { this.driftLeft -= dt; if (this.driftLeft <= 0) { this.loseBloom('the current carried it off'); return; } }
        if (this.timeLeft <= 0) this.endDive(`Out of time on bloom ${this.idx + 1} of 5`);
      }
      return;
    }
    this.group.visible = true;
    const p = this.game.player.position;
    if (!this.active) {
      this.rings.visible = false; this.jellies.visible = false; this.beam.setVisible(false);
      if (this.open()) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#54e8ff'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
      }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'moon-jelly-dive-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
            label: `Start the night dive - 5 blooms, finish pays ${PAY.gig} dollars`,
            act: () => this.startDive(),
          });
        }
        this.setHud(this.open() ? `MOON JELLY DIVE - feed 5 blooms in 4 minutes - finish pays ${PAY.gig} dollars - dives banked ${this.dives}` : `MOON JELLY DIVE - opens ${OPEN_FROM}:00, closes ${OPEN_TO}:00`);
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endDive(`Out of time on bloom ${this.idx + 1} of 5`); return; }
    if (this.drifting) {
      this.driftLeft -= dt;
      if (this.driftLeft <= 0) { this.loseBloom('the current carried it off'); return; }
    }
    const b = this.current();
    this.game.frameBlips.push(this.blip);
    this.refreshBlooms();
    // Animate the 5 glow orbs: bob and pulse; the drifting bloom slides away from its ring.
    for (let i = 0; i < 5; i++) {
      const bb = BLOOMS[i];
      const dx = i === this.idx && this.drifting ? this.driftDx * this.driftProgress() : 0;
      const dz = i === this.idx && this.drifting ? this.driftDz * this.driftProgress() : 0;
      const s = i === this.idx ? 1 + Math.sin(this.game.time * 3.2) * 0.12 : 0.85;
      this.tmpP.set(bb.x + dx, bb.y + 0.9 + Math.sin(this.game.time * 1.8 + i * 1.3) * 0.18, bb.z + dz);
      this.tmpQ.identity(); this.tmpS.set(s, s, s);
      this.tmpM.compose(this.tmpP, this.tmpQ, this.tmpS);
      this.jellies.setMatrixAt(i, this.tmpM);
    }
    const pulse = 1.6 + Math.sin(this.game.time * 5) * 0.25;
    this.refreshBlip();
    this.beam.setTRS(this.blip.x, b.y, this.blip.z, pulse, 14, pulse);
    const tx = this.drifting ? this.blip.x : b.x;
    const tz = this.drifting ? this.blip.z : b.z;
    if (!this.game.dead && !this.game.player.vehicle && (p.x - tx) ** 2 + (p.z - tz) ** 2 < 12.25) {
      if (this.drifting) {
        (this.game as any).interact?.offer({
          id: 'moon-jelly-tow', x: tx, y: 1.3, z: tz, r: 3.5, priority: 5, hold: 1,
          label: `Tow the bloom back - hold to work - ${Math.ceil(this.driftLeft)}s left or it vanishes`,
          act: () => this.towBack(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'moon-jelly-feed', x: b.x, y: 1.3, z: b.z, r: 3.5, priority: 5, hold: 1,
          label: `Feed jelly bloom ${this.idx + 1}/5 - hold to work, +${this.golden ? PAY.petty * 2 : PAY.petty} dollars${this.golden ? ' (golden double)' : ''}`,
          act: () => this.feedBloom(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.drifting
      ? `CURRENT DRIFTING THE BLOOM - TOW IT BACK - ${Math.ceil(this.driftLeft)}s left - ${this.done}/5 fed - ${mins}:${String(secs).padStart(2, '0')} left${this.raining() ? ' - rain' : ''}`
      : `${this.golden ? 'GOLDEN JELLY (DOUBLE PAY) - ' : ''}FEED JELLY BLOOM ${this.idx + 1}/5 - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - b.x, p.z - b.z))}m away`);
  }

  busy(): boolean { return this.active; }

  debug() {
    let seaLife = false;
    try { seaLife = !!this.game.feature('SeaLife'); } catch { /* no SeaLife */ }
    return {
      active: this.active, visible: this.group.visible, done: this.done, missed: this.missed,
      bloom: this.idx, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      drifting: this.drifting, golden: this.golden, open: this.open(), raining: this.raining(),
      dives: this.dives, seaLife, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.rings.dispose(); this.jellies.dispose(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).moonJellyNightDive;
  }
}
