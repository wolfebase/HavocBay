/**
 * S2087 - Lighthouse Lens Guide. A beam sweeps the night; turn the lens so it
 * catches each boat as it rounds the point. A lit boat makes the channel; an
 * unlit one drifts onto the rocks. Chase the sweep, not the boat.
 * Guide 4 boats in 5 minutes for PAY.gig. Hours 18:00-23:00, on foot at the
 * headland stall 12 m off the sea. A/D steers the lens, tap offers nudge it.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 25, CZ = -1090;
const OPEN = 18, CLOSE = 23, ROUND_T = 300, NEED = 4, RADIUS = 60;
const GATE = -Math.PI / 2, START_A = 3.4, END_A = -1.0;
const NEAR2 = 300 * 300;
const TOWER_H = 13, LENS_Y = 14.2;

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _c = new THREE.Color();
const UP = new THREE.Vector3(0, 1, 0);

interface Boat { slot: number; active: boolean; a: number; r: number; lit: number; penalised: boolean; rocking: number; y: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const col = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry: number, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  n.rotateY(ry); n.translate(x, y, z);
  return tint(n, hex);
}
function angDiff(a: number, b: number): number {
  const d = a - b;
  return Math.atan2(Math.sin(d), Math.cos(d));
}

export class LighthouseLensGuide implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private lens!: THREE.Group;
  private beamMat = mats.uniqueBasic({ color: 0xffe9a0, transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
  private glassMat = mats.unique({ color: 0xffe9a0, emissive: 0xffd76a, emissiveIntensity: 1.4, roughness: 0.15 });
  private boats!: InstBatch;
  private rings!: InstBatch;
  private gy = 2;
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private guided = 0;
  private beam = Math.PI * 0.75;
  private checkAcc = 0;
  private spawnDelay = 0;
  private boatsArr: Boat[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX + 12, z: CZ, color: '#ffe9a0', size: 9 };
  private best = 0;

  constructor(private game: Game) {
    (game as any).lighthouseLensGuide = this;
    this.gy = this.ground(CX, CZ);
    this.group.name = 'lighthouse-lens-guide';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-lighthouse-lens') ?? '{}').best) || 0; } catch { /* first run */ }
    this.build();
    this.boats = inst.batch('box', 4, { owner: this.group });
    this.rings = inst.batch('ring', 2, { owner: this.group });
    this.rings.setMatrixAt(0, _m.makeTranslation(CX + 12, this.gy + 0.15, CZ));
    this.rings.setColorAt(0, _c.setHex(0xffe9a0));
    const gx = CX + Math.cos(GATE) * RADIUS, gz = CZ + Math.sin(GATE) * RADIUS;
    this.rings.setMatrixAt(1, _m.makeTranslation(gx, this.waterY(gx, gz) + 0.3, gz).scale(_s.set(7, 1, 7)));
    this.rings.setColorAt(1, _c.setHex(0x3cdc5a));
    this.rings.handles[1].setVisible(false);
    for (let i = 0; i < 4; i++) this.boats.handles[i].setVisible(false);
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 2;
  }
  private waterY(x: number, z: number): number {
    try { const y = (this.game as any).city?.waterLevel?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }
  private raining(): boolean {
    try {
      const w = (this.game as any).weather;
      if (!w) return false;
      if (w.raining === true) return true;
      if (w.name === 'rain' || w.name === 'storm') return true;
      return typeof w.cur?.rain === 'number' && w.cur.rain > 0.3;
    } catch { return false; }
  }
  private windSpeed(): number {
    try {
      const w = (this.game as any).weather;
      if (w?.wind && typeof w.wind.x === 'number') return Math.hypot(w.wind.x, w.wind.z);
      if (typeof w?.wind === 'number') return w.wind;
    } catch { /* calm */ }
    return 0;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  busy(): boolean { return this.running; }

  private build() {
    const gy = this.gy, sx = CX + 12, sz = CZ;
    props.add(this.group, 'stall', { x: sx, y: gy, z: sz - 2, rotY: -Math.PI / 2, text: 'LENS GUIDE', color: 0xffd76a });
    props.add(this.group, 'lamp', { x: CX + 16, y: gy, z: CZ + 8 });
    props.add(this.group, 'neon', { x: sx, y: gy + 4.2, z: sz - 6, rotY: -Math.PI / 2, text: 'LENS', color: 0xffd76a });
    props.add(this.group, 'crates', { x: CX + 18, y: gy, z: CZ - 9, rotY: 0.3 });
    props.add(this.group, 'barrier', { x: CX - 8, y: gy, z: CZ + 10, rotY: 0.4, color: 0xffd76a });
    props.add(this.group, 'cones', { x: CX + 6, y: gy, z: CZ + 12, rotY: Math.PI / 2 });

    const parts: THREE.BufferGeometry[] = [];
    const bands = 6;
    for (let i = 0; i < bands; i++) {
      const rTop = 2.6 - i * 0.22, rBot = 2.6 - (i - 1) * 0.22 - 0.22;
      const h = TOWER_H / bands;
      parts.push(part(new THREE.CylinderGeometry(Math.max(1.4, rTop), Math.max(1.6, rBot), h, 14), CX, gy + h / 2 + i * h, CZ, 0, i % 2 ? 0xd8382e : 0xf2ede2));
    }
    parts.push(part(new THREE.CylinderGeometry(3.4, 3.4, 0.6, 14), CX, gy + TOWER_H + 0.3, CZ, 0, 0x8a5a3a));
    parts.push(part(new THREE.CylinderGeometry(3.0, 3.0, 2.2, 14), CX, gy + TOWER_H + 1.7, CZ, 0, 0x3a3d42));
    parts.push(part(new THREE.ConeGeometry(3.6, 2.4, 14), CX, gy + TOWER_H + 4.0, CZ, 0, 0xd8382e));
    const base = new THREE.CylinderGeometry(5.2, 5.8, 0.8, 14);
    parts.push(part(base, CX, gy + 0.4, CZ, 0, 0x7d7a72));
    // Rocks just inside the channel gate, where unlit boats drift.
    for (let i = 0; i < 5; i++) {
      const a = GATE - 0.28 + i * 0.14;
      const rx = CX + Math.cos(a) * (RADIUS - 12), rz = CZ + Math.sin(a) * (RADIUS - 12);
      parts.push(part(new THREE.DodecahedronGeometry(1.6 + (i % 2) * 0.7, 0), rx, this.waterY(rx, rz) + 0.6, rz, i * 1.3, i % 2 ? 0x4a4f55 : 0x6b7076));
    }
    // A few headland pines behind the tower.
    for (let i = 0; i < 4; i++) {
      const px = CX - 12 - i * 6, pz = CZ + 14 + (i % 2) * 5;
      parts.push(part(new THREE.CylinderGeometry(0.22, 0.32, 2.4, 6), px, gy + 1.2, pz, 0, 0x5a4030));
      parts.push(part(new THREE.ConeGeometry(1.7, 4.4, 8), px, gy + 4.4, pz, 0, 0x2e6b35));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Rotating lens + beam (its own group; the tower above stays frozen).
    this.lens = new THREE.Group();
    this.lens.position.set(CX, gy + LENS_Y, CZ);
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 2.2, 12), mats.std({ color: 0x8c9096, roughness: 0.35, metalness: 0.8 }));
    drum.rotation.z = Math.PI / 2; drum.castShadow = false;
    this.lens.add(drum);
    const glass = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 0.5, 12), this.glassMat);
    glass.rotation.z = Math.PI / 2; glass.position.x = 1.2; glass.castShadow = false;
    this.lens.add(glass);
    const beamGeo = new THREE.ConeGeometry(3.2, 56, 12, 1, true);
    beamGeo.rotateZ(-Math.PI / 2); // tip toward +x
    const beam = new THREE.Mesh(beamGeo, this.beamMat);
    beam.position.x = 1.2 + 28; beam.castShadow = false;
    beam.userData.noBatch = true;
    this.lens.add(beam);
    this.group.add(this.lens);
  }

  start() { if (!this.running) this.startRound(); }
  stop() { this.endRound(false); }
  private startRound() {
    if (!this.open()) { this.game.hud.toast('LENS GUIDE', `Opens ${OPEN}:00 - ${CLOSE}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.running = true; this.timeLeft = ROUND_T; this.guided = 0;
    this.beam = Math.PI * 0.75; this.checkAcc = 0; this.spawnDelay = 0.6;
    this.boatsArr = [];
    for (let i = 0; i < 4; i++) this.boats.handles[i].setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'lighthouse-lens-guide', text: 'Guide 4 boats through the beam' });
    this.game.hud.toast('LENS GUIDE', `Catch ${NEED} boats with the beam - ${PAY.gig} dollars`);
    this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }
  private endRound(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    for (const b of this.boatsArr) b.active = false;
    this.boatsArr = [];
    for (let i = 0; i < 4; i++) this.boats.handles[i].setVisible(false);
    this.rings.handles[1].setVisible(false);
    this.beamMat.opacity = 0.14;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'lighthouse-lens-guide' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'lighthouse lens guide' });
      this.game.hud.toast('ALL BOATS HOME', `+${PAY.gig} dollars - the point stayed clear`);
      if (this.guided > this.best) { this.best = this.guided; try { localStorage.setItem('havocbay-lighthouse-lens', JSON.stringify({ best: this.best })); } catch { /* private */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lighthouse-lens-guide' });
    }
  }
  private say(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* no audio */ } }

  private nudge(dir: number) {
    if (!this.running) return;
    this.beam += dir * 0.3;
    this.say('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }
  private spawnBoat() {
    if (this.boatsArr.some((b) => b.active)) return;
    const b: Boat = { slot: this.boatsArr.length % 4, active: true, a: START_A, r: RADIUS, lit: 0, penalised: false, rocking: 0, y: this.waterY(CX + Math.cos(START_A) * RADIUS, CZ + Math.sin(START_A) * RADIUS) };
    this.boatsArr.push(b);
    this.boats.handles[b.slot].setVisible(true);
    this.rings.handles[1].setVisible(true);
  }
  private effectiveBeam(): number {
    const wobble = this.windSpeed() > 7 ? Math.sin(this.game.time * 2.1) * 0.12 : 0;
    return this.beam + wobble;
  }
  private placeBoat(i: number, b: Boat) {
    const x = CX + Math.cos(b.a) * b.r, z = CZ + Math.sin(b.a) * b.r;
    if (b.rocking > 0) b.y = Math.max(this.waterY(x, z), 0.2) + 0.35;
    _q.setFromAxisAngle(UP, -b.a - Math.PI / 2);
    _m.compose(_p.set(x, b.y, z), _q, _s.set(6, 1.6, 2.6));
    this.boats.setMatrixAt(i, _m);
    this.boats.setColorAt(i, _c.setHex(b.rocking > 0 ? 0xd8382e : b.lit > 0 ? 0x3cdc5a : 0xffd23f));
  }
  private penalty(label: string) {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast(label, '10 s lost');
    this.say('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR2;
    if (!this.group.visible) return;

    const p = this.game.player.position;
    const sx = CX + 12, sz = CZ;
    const nearStall = !this.game.player.vehicle && !this.game.dead && (p.x - sx) ** 2 + (p.z - sz) ** 2 < 49;

    // The beam always sweeps, dim outside hours, bright in a round.
    this.lens.rotation.y = -this.effectiveBeam();
    if (this.running) {
      const ax = typeof (this.game as any).input?.axis === 'function' ? (this.game as any).input.axis('KeyA', 'KeyD') : 0;
      this.beam += (0.28 + ax * 1.35) * d;
      this.beamMat.opacity = this.raining() ? 0.24 : 0.32;
      this.glassMat.emissiveIntensity = 1.4;
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('THE LIGHT GOES OUT', `${this.guided}/${NEED} boats home`); this.endRound(false); }
      if (this.running) {
        const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
        this.setHud(`LENS ${this.guided}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} left - chase the sweep${this.raining() ? ' - rain narrows the beam' : ''}`);
        if (this.spawnDelay > 0) { this.spawnDelay -= d; if (this.spawnDelay <= 0) this.spawnBoat(); }
        const speed = this.raining() ? 0.052 : 0.045;
        for (const b of this.boatsArr) {
          if (!b.active) continue;
          if (b.rocking > 0) {
            b.rocking -= d; b.r = Math.max(36, b.r - 5 * d); b.a += 0.05 * d;
            if (b.rocking <= 0) { b.active = false; this.boats.handles[b.slot].setVisible(false); this.spawnDelay = 2; }
          } else {
            b.a -= speed * d;
            if (b.a < END_A) { b.active = false; this.boats.handles[b.slot].setVisible(false); this.spawnDelay = 2; }
          }
          if (b.active) this.placeBoat(b.slot, b);
        }
        // Beam check 1 Hz, only while a boat rounds the point.
        this.checkAcc += d;
        if (this.checkAcc >= 1) {
          this.checkAcc = 0;
          const tol = this.raining() ? 0.17 : 0.22;
          for (const b of this.boatsArr) {
            if (!b.active || b.rocking > 0) continue;
            if (Math.abs(angDiff(b.a, GATE)) > 0.38) continue;
            if (Math.abs(angDiff(this.effectiveBeam(), b.a)) < tol) {
              b.lit++;
              if (b.lit === 1) this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg');
              if (b.lit >= 2) {
                this.guided++;
                this.game.hud.toast('BOAT GUIDED', `${this.guided}/${NEED} home - the channel holds`);
                this.say('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
                if (this.guided >= NEED) { this.endRound(true); return; }
              }
            } else if (!b.penalised) {
              b.penalised = true;
              this.penalty('MISSED BEAM');
            }
          }
          // Passed the gate still dark: onto the rocks.
          for (const b of this.boatsArr) {
            if (b.active && b.rocking <= 0 && b.lit < 2 && b.a < GATE - 0.38) {
              b.rocking = 3;
              this.penalty('ROCK DRIFT');
            }
          }
        }
        this.game.frameBlips.push(this.blip);
      }
    } else {
      this.beam += 0.18 * d;
      this.beamMat.opacity = this.open() ? 0.22 : 0.14;
      this.glassMat.emissiveIntensity = this.open() ? 1.0 : 0.6;
      this.setHud(nearStall ? (this.open() ? `LENS GUIDE - ${NEED} boats, ${PAY.gig} dollars` : `LENS GUIDE opens ${OPEN}:00`) : '');
      if (nearStall && this.open()) this.game.frameBlips.push(this.blip);
    }

    const it = (this.game as any).interact;
    if (!it || typeof it.offer !== 'function') return;
    if (nearStall) {
      if (!this.running) {
        if (this.open()) it.offer({ id: 'lighthouse-lens-start', x: sx, y: this.gy + 1, z: sz, r: 7, priority: 3, label: `Guide ${NEED} boats - ${PAY.gig} dollars`, act: () => this.startRound() });
        else it.offer({ id: 'lighthouse-lens-closed', x: sx, y: this.gy + 1, z: sz, r: 7, priority: 3, label: `Lens Guide opens ${OPEN}:00`, act: () => this.game.hud.toast('LENS GUIDE', `Opens ${OPEN}:00 - ${CLOSE}:00`) });
      } else {
        it.offer({ id: 'lighthouse-lens-left', x: sx - 3, y: this.gy + 1, z: sz, r: 7, priority: 3, label: 'Nudge lens left', act: () => this.nudge(1) });
        it.offer({ id: 'lighthouse-lens-right', x: sx + 3, y: this.gy + 1, z: sz, r: 7, priority: 3, label: 'Nudge lens right', act: () => this.nudge(-1) });
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  debug() {
    return { active: this.running, visible: this.group.visible, guided: this.guided, need: NEED, timeLeft: Math.round(this.timeLeft), beam: +this.beam.toFixed(2), boats: this.boatsArr.filter((b) => b.active).length, open: this.open(), raining: this.raining(), gy: this.gy, best: this.best };
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    try { this.boats?.dispose(); } catch { /* already gone */ }
    try { this.rings?.dispose(); } catch { /* already gone */ }
    this.beamMat.dispose(); this.glassMat.dispose();
    this.hud?.remove();
    delete (this.game as any).lighthouseLensGuide;
  }
}
