/**
 * S776 - Moon Jelly Drift: ride the tide, glow the bay.
 * Night pavement at (204, -316) on street z = -328, 20:00-23:00: an interact.offer starts a
 * Show spot: 219,2,-316,21,204,2,-316
 * 4-minute drift over 5 glow rings in order. Hold 1 s at each ring to ride
 * its jelly ped through the ring, each paying PAY.petty; finishing all 5
 * pays PAY.gig. A current (40% per ring, forced on ring 2 if none yet)
 * shoves the jelly sideways: hold 1 s to ride it out or lose that ring.
 * A moon jelly (20% per ring) pays double. One blip, one ring batch, one
 * orb batch, at most 5 peds. BeachLife is build-time only, so it is only
 * consulted with ?. through game.feature('BeachLife').
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { props } from '../render/PropKit';

const CX = 204, CZ = -316;
const ROUND_SECONDS = 240, NEAR = 600, CURRENT_WINDOW = 12;
const OPEN_FROM = 20, OPEN_TO = 23;
const RINGS: { x: number; z: number; y: number }[] = [
  { x: 188, z: -316, y: 0 }, { x: 196, z: -316, y: 0 }, { x: 204, z: -316, y: 0 },
  { x: 212, z: -316, y: 0 }, { x: 220, z: -316, y: 0 },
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

export class MoonJellyDrift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private jellies!: InstBatch;
  private beam!: InstHandle;
  private peds: CharacterModel[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#54e8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private done = 0;
  private missed = 0;
  private hasCurrent = false;
  private currentLeft = 0;
  private currentSeen = false;
  private moon = false;
  private drifts = 0;
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();
  private tmpP = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();
  private tmpS = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).moonJellyDrift = this;
    this.group.name = 'moon-jelly-drift';
    this.game.gfx.scene.add(this.group);
    for (const r of RINGS) { try { const y = this.game.city.heightAt(r.x, r.z); if (Number.isFinite(y)) r.y = y; } catch { /* flat shore */ } }
    this.buildStatics();
    this.rings = inst.batch('ring', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4), color: 0x54e8ff });
    this.jellies = inst.batch('orb', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1.15, 1.15), color: 0x54e8ff });
    this.rings.visible = false; this.jellies.visible = false;
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 14, sz: 1.6, color: 0x54e8ff, owner: this.group, visible: false });
    for (let i = 0; i < 5; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('beach', i % 2 === 1, () => 0.3 + i * 0.11)); } catch { /* default */ }
      m.object.position.set(RINGS[i].x + 2.4, RINGS[i].y, RINGS[i].z + 2.0);
      m.object.rotation.y = Math.atan2(RINGS[i].x - m.object.position.x, RINGS[i].z - m.object.position.z);
      m.object.visible = false;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdf3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRound('You went down mid-drift'); });
    try { this.drifts = Number(JSON.parse(localStorage.getItem('havocbay-moon-jelly-drift') ?? '{}').drifts) || 0; } catch { /* first run */ }
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'moon-jelly', name: 'MOON JELLY', glyph: 'J', bg: '#0e5a6e',
        rows: () => [
          { t: 'Moon Jelly Drift', s: this.active ? `Ring ${this.idx + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : `20:00-23:00, finish pays ${PAY.gig} dollars`, c: '#54e8ff' },
          { t: 'Start a drift', s: this.active ? 'Drift live' : `Ride 5 jellies, each ${PAY.petty} dollars`, act: () => this.startDrift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildStatics() {
    const p: THREE.BufferGeometry[] = [];
    const y0 = this.ground(CX, CZ);
    // Platform slab at the show spot, lantern posts along the course.
    box(p, 5.4, 0.16, 3.4, CX, y0 + 0.08, CZ + 0.6, 0x8d867c);
    for (let i = 0; i < 5; i++) {
      const r = RINGS[i];
      cyl(p, 0.07, 0.07, 2.2, r.x - 3.2, r.y + 1.1, r.z, 0x4a3a2a);
      cyl(p, 0.13, 0.13, 0.28, r.x - 3.2, r.y + 2.3, r.z, i % 2 ? 0xffd23f : 0x54e8ff);
      box(p, 0.3, 0.14, 2.2, r.x + 3.0, r.y + 0.07, r.z + 0.6, 0x9a917f);
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.name = 'moon-jelly-statics'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    props.add(this.group, 'sign', { x: CX, z: CZ + 2.2, text: 'MOON JELLY\nDRIFT', color: 0x54e8ff });
    props.add(this.group, 'lamp', { x: CX - 4, z: CZ - 1, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ - 1, color: 0xffd98a });
  }

  private ground(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return 0; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private current() { return RINGS[this.idx]; }

  private startDrift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('MOON JELLY DRIFT CLOSED', `Opens ${OPEN_FROM}:00 - closes ${OPEN_TO}:00`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('MOON JELLY DRIFT', 'Go to the drift board first'); return; }
    this.active = true; this.idx = 0; this.done = 0; this.missed = 0; this.timeLeft = ROUND_SECONDS; this.currentSeen = false;
    for (const m of this.peds) m.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'moon-jelly-drift', text: 'Drift 5 glow rings - ride out currents, moon jellies pay double' });
    this.game.hud.toast('MOON JELLY DRIFT', `5 glow rings in 4 minutes - each ${PAY.petty} dollars, finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.armRing();
  }

  private armRing() {
    if (this.idx >= RINGS.length) { this.finishRound(); return; }
    this.moon = Math.random() < 0.2;
    if (this.idx === 1 && !this.currentSeen) this.hasCurrent = true;
    else this.hasCurrent = Math.random() < 0.4;
    this.currentLeft = CURRENT_WINDOW;
    if (this.hasCurrent) this.currentSeen = true;
    const r = this.current();
    this.blip.x = r.x; this.blip.z = r.z;
    this.blip.color = this.hasCurrent ? '#ff8a3a' : this.moon ? '#f4f0ff' : '#54e8ff';
    this.beam.setTRS(r.x, r.y, r.z, 1.6, 14, 1.6);
    this.beam.setColor(this.hasCurrent ? 0xff8a3a : this.moon ? 0xf4f0ff : 0x54e8ff);
    this.beam.setVisible(true);
    if (this.hasCurrent) this.game.hud.toast('CURRENT!', `A sideways current shoves the jelly - ride it out in ${CURRENT_WINDOW}s or lose this ring`);
    else if (this.moon) this.game.hud.toast('MOON JELLY!', 'Pale moon jelly - this ring pays double');
    this.refreshRings();
  }

  private refreshRings() {
    this.rings.visible = this.active; this.jellies.visible = this.active;
    for (let i = 0; i < 5; i++) {
      const r = RINGS[i];
      this.tmpM.makeTranslation(r.x, r.y + 0.06, r.z);
      this.rings.setMatrixAt(i, this.tmpM);
      const done = i < this.idx;
      this.rings.setColorAt(i, this.tmpC.setHex(done ? 0x3cdc5a : i === this.idx ? (this.hasCurrent ? 0xff8a3a : this.moon ? 0xf4f0ff : 0x54e8ff) : 0x2a6a80));
      this.jellies.setColorAt(i, this.tmpC.setHex(done ? 0x3cdc5a : i === this.idx && this.moon ? 0xf4f0ff : 0x54e8ff));
    }
  }

  private rideOutCurrent() {
    if (!this.active || !this.hasCurrent) return;
    this.hasCurrent = false;
    const r = this.current();
    this.game.hud.toast('CURRENT RIDDEN OUT!', 'The jelly steadies - now ride it through the ring');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.beam.setColor(this.moon ? 0xf4f0ff : 0x54e8ff);
    this.blip.color = this.moon ? '#f4f0ff' : '#54e8ff';
    this.refreshRings();
  }

  private rideJelly() {
    if (!this.active || this.hasCurrent) return;
    const pay = this.moon ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `moon jelly drift ring ${this.idx + 1}` });
    this.game.hud.toast(`RING ${this.done + 1}/5 GLOWING!`, `Jelly ridden through - +${pay} dollars${this.moon ? ' (moon jelly double)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.done++; this.idx++;
    this.armRing();
  }

  private loseRing(why: string) {
    this.missed++;
    this.game.hud.toast('RING LOST', `${why} - ring ${this.idx + 1} of 5 drifts away`);
    this.idx++;
    this.armRing();
  }

  private finishRound() {
    if (!this.active) return;
    this.active = false;
    this.rings.visible = false; this.jellies.visible = false; this.beam.setVisible(false);
    for (const m of this.peds) m.object.visible = false;
    this.setHud('');
    if (this.missed === 0 && this.done >= 5) {
      this.drifts++;
      try { localStorage.setItem('havocbay-moon-jelly-drift', JSON.stringify({ drifts: this.drifts })); } catch { /* private mode */ }
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'moon jelly drift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'moon-jelly-drift', text: `5 glow rings drifted - +${PAY.gig} dollars` });
      this.game.hud.toast('DRIFT BANKED!', `All 5 rings glowing - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'moon-jelly-drift', text: `${this.done} of 5 rings` });
      this.game.hud.toast('DRIFT OVER', `${this.done} of 5 rings ridden, ${this.missed} lost - no gig payout`);
    }
  }

  private endRound(why: string) {
    if (!this.active) return;
    this.active = false;
    this.rings.visible = false; this.jellies.visible = false; this.beam.setVisible(false);
    for (const m of this.peds) m.object.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'moon-jelly-drift', text: why });
    this.game.hud.toast('DRIFT OVER', why);
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (camFar) {
      this.group.visible = false;
      if (this.active) {
        this.timeLeft -= dt;
        if (this.hasCurrent) { this.currentLeft -= dt; if (this.currentLeft <= 0) { this.loseRing('the current won'); return; } }
        if (this.timeLeft <= 0) this.endRound(`Out of time on ring ${this.idx + 1} of 5`);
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
            id: 'moon-jelly-drift-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
            label: `Start the drift - 5 glow rings, finish pays ${PAY.gig} dollars`,
            act: () => this.startDrift(),
          });
        }
        this.setHud(this.open() ? `MOON JELLY DRIFT - ride 5 glow rings in 4 minutes - finish pays ${PAY.gig} dollars - drifts banked ${this.drifts}` : `MOON JELLY DRIFT - opens ${OPEN_FROM}:00, closes ${OPEN_TO}:00`);
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRound(`Out of time on ring ${this.idx + 1} of 5`); return; }
    if (this.hasCurrent) {
      this.currentLeft -= dt;
      if (this.currentLeft <= 0) { this.loseRing('the current won'); return; }
    }
    const r = this.current();
    this.game.frameBlips.push(this.blip);
    this.refreshRings();
    const pulse = 1.6 + Math.sin(this.game.time * 5) * 0.25;
    this.beam.setTRS(r.x, r.y, r.z, pulse, 14, pulse);
    for (let i = 0; i < 5; i++) {
      const s = i === this.idx ? 1 + Math.sin(this.game.time * 3.2) * 0.12 : 0.85;
      this.tmpP.set(RINGS[i].x, RINGS[i].y + 0.9 + Math.sin(this.game.time * 1.8 + i * 1.3) * 0.18, RINGS[i].z);
      this.tmpQ.identity(); this.tmpS.set(s, s, s);
      this.tmpM.compose(this.tmpP, this.tmpQ, this.tmpS);
      this.jellies.setMatrixAt(i, this.tmpM);
    }
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) for (const m of this.peds) m.update(dt);
    if (!this.game.dead && !this.game.player.vehicle && (p.x - r.x) ** 2 + (p.z - r.z) ** 2 < 12.25) {
      if (this.hasCurrent) {
        (this.game as any).interact?.offer({
          id: 'moon-jelly-current', x: r.x, y: 1.3, z: r.z, r: 3.5, priority: 5, hold: 1,
          label: `Ride out the current - hold to work - ${Math.ceil(this.currentLeft)}s left or lose this ring`,
          act: () => this.rideOutCurrent(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'moon-jelly-ride', x: r.x, y: 1.3, z: r.z, r: 3.5, priority: 5, hold: 1,
          label: `Ride the jelly through ring ${this.idx + 1}/5 - hold to work, +${this.moon ? PAY.petty * 2 : PAY.petty} dollars${this.moon ? ' (moon jelly double)' : ''}`,
          act: () => this.rideJelly(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.hasCurrent
      ? `CURRENT SHOVING THE JELLY - RIDE IT OUT - ${Math.ceil(this.currentLeft)}s left - ${this.done}/5 rings - ${mins}:${String(secs).padStart(2, '0')} left`
      : `${this.moon ? 'MOON JELLY (DOUBLE PAY) - ' : ''}RIDE THE JELLY THROUGH RING ${this.idx + 1}/5 - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - r.x, p.z - r.z))}m away`);
  }

  busy(): boolean { return this.active; }

  debug() {
    let beachLife = false;
    try { beachLife = !!this.game.feature('BeachLife'); } catch { /* build-time only */ }
    return {
      active: this.active, visible: this.group.visible, done: this.done, missed: this.missed,
      ring: this.idx, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      current: this.hasCurrent, moon: this.moon, open: this.open(), drifts: this.drifts,
      beachLife, peds: this.peds.length, x: CX, z: CZ,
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
    delete (this.game as any).moonJellyDrift;
  }
}
