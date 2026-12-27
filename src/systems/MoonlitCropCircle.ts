// clearing: 24
// Moonlit Crop Circle: a flattened 12 m circle in standing corn, moonlit only.
// Walk each of 4 rings in one direction, holding E to press the wheat.
// A clean ring stays drawn (saved, trampled only if it was tainted by a wrong turn at dawn);
// 4 rings pays PAY.job, 4 rings with no wrong turn pays PAY.score. Entry costs PAY.petty.
// Moon Work: work the circle centre while it glints (moonlight pulse) for double pay;
// a daylight work costs 10 s. Two glinting Moon Works double the run pay too.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -440, CZ = -2150, GY = 93.8;
const RADII = [8, 11, 14, 17];
const NEED = Math.PI * 2 * 0.92;
const RUN_S = 240, NEAR = 300, STALL_X = CX - 20, STALL_Z = CZ + 20;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function coloured(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class MoonlitCropCircle implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private idx = 0;
  private progress = 0;
  private dir = 0;
  private lastAngle: number | null = null;
  private wrongTurns = 0;
  private tainted = false;
  private walkAcc = 0;
  private gy = GY;
  private drawn: boolean[] = [false, false, false, false];
  private taintedDrawn: boolean[] = [false, false, false, false];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastRingState = '';
  private prevHour = -1;
  private lastDawn = -1e9;
  // One unique emissive material for the glinting flattened circle + scarecrow lamp.
  private glintMat = mats.unique({ color: 0x6b5a22, emissive: 0xffd76a, emissiveIntensity: 0.1, roughness: 0.6 });
  private moonHits = 0;
  private moonCd = 0;
  private curGlint = 0;
  private lastGlintInt = -1;
  private blip: Blip = { x: CX, z: CZ, color: '#ffe08a', size: 8 };

  constructor(private game: Game) {
    (game as any).moonlitCropCircle = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.load();
    this.group.name = 'moonlit-crop-circle';
    game.gfx.scene.add(this.group);
    this.buildField();
    this.buildProps();
    this.rings = inst.batch('ring', 4, { owner: this.group });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(CX, this.gy + 0.12, CZ);
      _m.scale(new THREE.Vector3(RADII[i], 1, RADII[i]));
      this.rings.setMatrixAt(i, _m);
    }
    this.refreshRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'moonlit-crop-circle', name: 'MOONLIT CROP CIRCLE', glyph: 'M', bg: '#8a6a34',
        rows: () => [
          { t: 'Moonlit Crop Circle', s: this.running ? `Circle ${Math.min(4, this.idx + 1)}/4 - ${Math.ceil(this.timeLeft)}s left` : this.open() ? `Open 20:00-02:00 - entry ${PAY.petty} dollars` : 'Moon work any hour - glints pay double', c: '#ffe08a' },
          { t: 'Moon Work', s: this.moonlit() ? `Glint ${Math.round(this.curGlint * 100)}% - ${PAY.job * 2} dollars when it glints` : 'Daylight work costs 10 s', act: () => this.moonWork() },
          { t: 'Start a circle run', s: `4 rings pays ${PAY.job} dollars, clean pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.running; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  /** Moonlight (not just night): the flattened circle can only glint under it. */
  private moonlit(): boolean {
    const h = this.game.gfx.timeOfDay;
    return (h >= 20 || h < 5) && this.game.gfx.night > 0.3;
  }

  /** 0..1 glint pulse: peaks twice a minute under moonlight, halved in rain/storm. */
  private glint(): number {
    if (!this.moonlit()) return 0;
    const w = (this.game as any).weather?.name;
    const dim = w === 'rain' || w === 'storm' ? 0.5 : 1;
    return (Math.sin(this.game.time * 1.7) * 0.5 + 0.5) * dim;
  }

  private moonWork() {
    if (this.disposed || this.moonCd > 0) return;
    const p = this.game.player.position;
    if ((p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) > 100) return;
    const g = this.glint();
    if (g > 0.25) {
      this.moonHits++;
      this.moonCd = 6;
      this.game.bus.emit('cash', { amount: PAY.job * 2, reason: 'moon work, glinting' });
      this.game.hud.toast('MOON WORK - GLINTING', `+${PAY.job * 2} dollars - double under the moon`);
    } else if (this.moonlit()) {
      this.moonCd = 6;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'moon work' });
      this.game.hud.toast('MOON WORK', `+${PAY.job} dollars - wait for the next glint for double`);
    } else {
      this.moonCd = 10;
      if (this.running) this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'moon work, daylight' });
      this.game.hud.toast('DAYLIGHT WORK', `+${PAY.job} dollars - costs 10 s, the moon pays double`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
  }

  private buildField() {
    const parts: THREE.BufferGeometry[] = [];
    const ground = coloured(new THREE.PlaneGeometry(46, 46).rotateX(-Math.PI / 2), 0x8a6a34);
    ground.translate(CX, this.gy + 0.02, CZ);
    parts.push(ground.toNonIndexed());
    let seed = 1234567;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    // Standing corn only outside the flattened circle (radius 6); inside, stalks lie flat.
    for (let i = 0; i < 340; i++) {
      const a = rnd() * Math.PI * 2, r = 6.8 + rnd() * 15.2;
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      const g = coloured(new THREE.BoxGeometry(0.09, 1.05, 0.09).toNonIndexed(), rnd() < 0.5 ? 0xd9b45a : 0xc49a3e);
      g.translate(x, this.gy + 0.55, z);
      parts.push(g);
      if (rnd() < 0.5) {
        const h = coloured(new THREE.BoxGeometry(0.16, 0.22, 0.16).toNonIndexed(), 0xe8c964);
        h.translate(x, this.gy + 1.12, z);
        parts.push(h);
      }
    }
    for (let i = 0; i < 90; i++) {
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * 5.6;
      const g = coloured(new THREE.BoxGeometry(0.09, 0.07, 1.15).toNonIndexed(), rnd() < 0.5 ? 0xe6c96a : 0xcfa64a);
      g.rotateY(a + (rnd() - 0.5) * 0.6);
      g.translate(CX + Math.cos(a) * r, this.gy + 0.07, CZ + Math.sin(a) * r);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // The flattened circle itself: one disc on the shared glint material.
    const discGeo = new THREE.CircleGeometry(6, 40).rotateX(-Math.PI / 2);
    discGeo.translate(CX, this.gy + 0.05, CZ);
    const disc = new THREE.Mesh(discGeo, this.glintMat);
    disc.castShadow = false; disc.receiveShadow = true;
    disc.matrixAutoUpdate = false; disc.updateMatrix();
    this.group.add(disc);
    this.buildScarecrow();
  }

  /** Scarecrow at the circle's edge, fence posts behind it, lamp bulb on the glint material. */
  private buildScarecrow() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
      parts.push(coloured(g, hex));
    };
    const SX = CX + 6.8, SZ = CZ - 2.5, y = this.gy;
    box(0.2, 2.5, 0.2, SX, y + 1.25, SZ, 0, 0, 0, 0x6b4a2e); // pole
    box(1.9, 0.14, 0.14, SX, y + 1.95, SZ, 0, 0, 0.12, 0x6b4a2e); // arms
    box(0.5, 0.7, 0.35, SX, y + 1.25, SZ, 0, 0, 0, 0x8a5a34); // coat
    box(0.45, 0.45, 0.45, SX, y + 2.65, SZ, 0, 0, 0, 0xd9c39a); // head
    box(0.7, 0.12, 0.7, SX, y + 2.92, SZ, 0, 0, 0, 0x5d4023); // hat brim
    box(0.4, 0.3, 0.4, SX, y + 3.1, SZ, 0, 0, 0, 0x5d4023); // hat crown
    box(0.9, 0.3, 0.9, SX, y + 0.15, SZ, 0, 0, 0, 0x8f8d84); // stone foot
    box(0.5, 0.5, 0.5, SX - 0.55, y + 1.95, SZ, 0, 0, 0.7, 0xc9a24a); // straw hands
    box(0.5, 0.5, 0.5, SX + 0.55, y + 1.95, SZ, 0, 0, -0.7, 0xc9a24a);
    for (const px of [-9, 0, 9]) { // fence posts + stone feet
      box(0.22, 1.3, 0.22, CX + px, y + 0.65, CZ - 13, 0, 0, 0, 0x6b4a2e);
      box(0.7, 0.25, 0.7, CX + px, y + 0.12, CZ - 13, 0, 0, 0, 0x8f8d84);
    }
    for (const ry of [0.95, 0.55]) { // rails between posts
      box(9, 0.12, 0.08, CX - 4.5, y + ry, CZ - 13, 0, 0, 0, 0x7a5a34);
      box(9, 0.12, 0.08, CX + 4.5, y + ry, CZ - 13, 0, 0, 0, 0x7a5a34);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const bulbGeo = new THREE.SphereGeometry(0.18, 10, 8);
    const bulb = new THREE.Mesh(bulbGeo, this.glintMat);
    bulb.position.set(SX + 0.75, y + 2.15, SZ);
    this.group.add(bulb);
  }

  private buildProps() {
    const y = this.gy;
    props.add(this.group, 'stall', { x: STALL_X, y, z: STALL_Z, rotY: 0.6, text: 'CROP CIRCLES\nMOONLIT', color: 0xffe08a });
    props.add(this.group, 'lamp', { x: STALL_X + 2.6, y, z: STALL_Z + 1.5, color: 0xffe08a });
    props.add(this.group, 'floodlight', { x: CX + 20, y, z: CZ - 14, rotY: -0.7, color: 0xffe08a });
    props.add(this.group, 'sign', { x: CX + 12, y, z: CZ + 12, rotY: -0.5, text: 'MOON\nWORK', color: 0xffe08a });
    props.add(this.group, 'neon', { x: CX + 14, y: y + 4.2, z: CZ - 8, rotY: -0.4, text: 'MOON', color: 0xbfe3ff });
    props.add(this.group, 'desk', { x: CX - 14, y, z: CZ + 8, rotY: 0.6, text: 'MOON WORK' });
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-moonlit-crop-circle') ?? '{}');
      if (Array.isArray(s.drawn)) for (let i = 0; i < 4; i++) this.drawn[i] = s.drawn[i] === true;
      if (Array.isArray(s.tainted)) for (let i = 0; i < 4; i++) this.taintedDrawn[i] = s.tainted[i] === true;
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-moonlit-crop-circle', JSON.stringify({ drawn: this.drawn, tainted: this.taintedDrawn })); } catch { /* private mode */ }
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'crop circle entry')) this.game.hud.toast('ENTRY FREE TONIGHT', 'No cash - the field is open');
    this.running = true; this.timeLeft = RUN_S; this.idx = 0; this.progress = 0;
    this.dir = 0; this.lastAngle = null; this.wrongTurns = 0; this.tainted = false; this.moonHits = 0; this.moonCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'moonlit-crop-circle', text: 'Draw 4 crop circles by moonlight' });
    this.game.hud.toast('CROP CIRCLE', `Walk ring 1 - hold E to press the wheat`);
    this.refreshRings();
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.refreshRings();
  }

  private finish() {
    const clean = this.wrongTurns === 0;
    const doubled = this.moonHits >= 2;
    const amount = (clean ? PAY.score : PAY.job) * (doubled ? 2 : 1);
    this.game.bus.emit('cash', { amount, reason: doubled ? 'crop circles, moon work x2' : clean ? 'perfect crop circles' : 'crop circles' });
    this.game.hud.toast(doubled ? 'MOON WORK DOUBLE - CIRCLES DRAWN' : clean ? 'PERFECT CIRCLES' : 'CIRCLES DRAWN', `+${amount} dollars - they stay in the wheat`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'moonlit-crop-circle' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
    this.running = false;
    this.setHud('');
    this.refreshRings();
  }

  private wrongTurn() {
    this.wrongTurns++;
    this.progress = 0; this.dir = 0; this.lastAngle = null; this.tainted = true;
    charge(this.game, PAY.petty, 'wrong turn');
    this.game.hud.toast('WRONG TURN', `Line broken - ${PAY.petty} dollars`);
    this.refreshRings();
  }

  private completeRing() {
    this.drawn[this.idx] = true;
    this.taintedDrawn[this.idx] = this.tainted;
    this.save();
    this.game.hud.toast(`CIRCLE ${this.idx + 1}/4 DRAWN`, this.tainted ? 'It stays, but dawn will judge it' : 'Clean - it stays in the wheat');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
    this.idx++;
    this.progress = 0; this.dir = 0; this.lastAngle = null; this.tainted = false;
    this.refreshRings();
    if (this.idx >= 4) this.finish();
  }

  private refreshRings() {
    const state = `${this.drawn.join('')}|${this.running ? this.idx : -1}`;
    if (state === this.lastRingState) return;
    this.lastRingState = state;
    for (let i = 0; i < 4; i++) {
      const h = this.rings.handles[i];
      if (!h) continue;
      if (this.drawn[i]) { h.setVisible(true); h.setColor(this.taintedDrawn[i] ? 0xff9a3c : 0xffe08a); }
      else if (this.running && i === this.idx) { h.setVisible(true); h.setColor(0xffffff); }
      else if (this.running && i > this.idx) { h.setVisible(true); h.setColor(0x3a7bd8); }
      else h.setVisible(false);
    }
  }

  private offerMoonWork(interact: any) {
    if (!interact || this.moonCd > 0 || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    if ((p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ) > 49) return;
    const label = this.curGlint > 0.25 ? `Moon Work - glinting! ${PAY.job * 2} dollars` : this.moonlit() ? `Moon Work - ${PAY.job} dollars, wait for glint` : `Moon Work - daylight, costs 10 s`;
    interact.offer({ id: 'moonlit-crop-circle-moon-work', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 8, hold: 1.2, label, act: () => this.moonWork() });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private dawnCheck() {
    const h = this.game.gfx.timeOfDay;
    if (h >= 6 && this.prevHour >= 0 && this.prevHour < 6 && this.game.time - this.lastDawn > 300) {
      this.lastDawn = this.game.time;
      let changed = false;
      for (let i = 0; i < 4; i++) if (this.drawn[i] && this.taintedDrawn[i]) { this.drawn[i] = false; this.taintedDrawn[i] = false; changed = true; }
      if (changed) { this.save(); this.refreshRings(); this.game.hud.toast('DAWN', 'The broken circles were trampled'); }
    }
    this.prevHour = h;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.dawnCheck();
    if (this.open() || this.running || this.moonlit()) this.game.frameBlips.push(this.blip);
    this.curGlint = this.glint();
    const glintInt = 0.08 + this.curGlint * 2.4;
    if (Math.abs(glintInt - this.lastGlintInt) > 0.01) { this.lastGlintInt = glintInt; this.glintMat.emissiveIntensity = glintInt; }
    if (this.moonCd > 0) this.moonCd -= Math.min(dt, 0.05);
    const p = this.game.player.position;
    const pd2 = (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ);
    const interact = (this.game as any).interact;
    if (!this.running) {
      if (this.open() && interact && !this.game.player.vehicle && !this.game.dead && pd2 < 1296) {
        const dStall = (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2;
        if (dStall < 36) interact.offer({ id: 'moonlit-crop-circle-start', x: STALL_X, y: this.gy + 1, z: STALL_Z, r: 5, priority: 5, hold: 1, label: `Draw crop circles - ${PAY.petty} dollars entry, 4 minutes`, act: () => this.start() });
      }
      this.offerMoonWork(interact);
      return;
    }
    this.timeLeft -= Math.min(dt, 0.05);
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'moonlit-crop-circle' });
      this.game.hud.toast('TIME UP', `${this.idx}/4 circles drawn - the drawn ones stay`);
      this.running = false; this.setHud(''); this.refreshRings();
      return;
    }
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.offerMoonWork(interact);
    if (onFoot && interact && pd2 < 900) {
      const dStall = (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2;
      if (dStall < 36) interact.offer({ id: 'moonlit-crop-circle-stop', x: STALL_X, y: this.gy + 1, z: STALL_Z, r: 5, priority: 4, hold: 1, label: 'Leave the field', act: () => this.stop() });
    }
    if (onFoot && interact && this.idx < 4) {
      const rDist = Math.hypot(p.x - CX, p.z - CZ);
      if (Math.abs(rDist - RADII[this.idx]) < 1.6) {
        interact.offer({ id: 'moonlit-crop-circle-press', x: p.x, y: this.gy + 1, z: p.z, r: 2, priority: 7, hold: 0.1, label: `Hold - press the wheat, circle ${this.idx + 1}/4, ${Math.min(100, Math.round(this.progress / NEED * 100))}%`, act: () => { /* polled from input.down */ } });
      }
    }
    this.walkAcc += Math.min(dt, 0.05);
    if (this.walkAcc >= 0.1 && onFoot && this.idx < 4) {
      this.walkAcc = 0;
      if (this.game.input.down('KeyE')) {
        const rDist = Math.hypot(p.x - CX, p.z - CZ);
        if (Math.abs(rDist - RADII[this.idx]) < 1.6) {
          const ang = Math.atan2(p.x - CX, p.z - CZ);
          if (this.lastAngle !== null) {
            let delta = ang - this.lastAngle;
            while (delta > Math.PI) delta -= Math.PI * 2;
            while (delta < -Math.PI) delta += Math.PI * 2;
            if (Math.abs(delta) > 0.05) {
              if (this.dir === 0) this.dir = delta > 0 ? 1 : -1;
              else if ((delta > 0 ? 1 : -1) !== this.dir && Math.abs(delta) > 0.06) this.wrongTurn();
              else this.progress += Math.abs(delta);
            }
          }
          this.lastAngle = ang;
          if (this.progress >= NEED) this.completeRing();
        } else this.lastAngle = null;
      } else this.lastAngle = null;
    }
    if (this.running) {
      const pct = Math.min(100, Math.round(this.progress / NEED * 100));
      this.setHud(`CIRCLE ${this.idx + 1}/4 - ${pct}% pressed - ${Math.ceil(this.timeLeft)}s${this.moonHits ? ` - moon x${this.moonHits}` : ''}${this.wrongTurns ? ` - ${this.wrongTurns} wrong turn${this.wrongTurns > 1 ? 's' : ''}` : ''}`);
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open(), moonlit: this.moonlit(), glint: Math.round(this.curGlint * 100), moonHits: this.moonHits, circle: this.idx, progress: Math.round(this.progress / NEED * 100), wrongTurns: this.wrongTurns, drawn: this.drawn.slice(), timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true; this.running = false;
    this.glintMat.dispose();
    try { this.rings?.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).moonlitCropCircle;
  }
}
