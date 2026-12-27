import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -123, CZ = -328;
const NEAR = 300;
const RUN_S = 240;
const OPEN_H = 14, CLOSE_H = 20;
const MATCH_TOL = 2;
const MISS_TOL = 5;
const MISS_PENALTY = 10;
const SAVE_KEY = 'havocbay-ghost-driver';

interface Sample { t: number; x: number; z: number; yaw: number; kmh: number }
interface Saved { samples: Sample[]; targets: number[]; }

const BANDS = [-190, -150, -110, -70, -30];

export class GhostDriver implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ghost = new THREE.Group();
  private ghostMat = mats.unique({ color: 0x33e0ff, roughness: 0.3, metalness: 0.4, emissive: 0x33e0ff, emissiveIntensity: 0.6, transparent: true, opacity: 0.55, depthWrite: false });
  private ghostWheelMat = mats.unique({ color: 0x0a2a33, roughness: 0.9, transparent: true, opacity: 0.65, depthWrite: false });
  private rings: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#33e0ff', size: 9 };
  private disposed = false;
  private active = false;
  private recording = false;
  private elapsed = 0;
  private timeLeft = RUN_S;
  private sampleAcc = 0;
  private rec: Sample[] = [];
  private saved: Saved | null = null;
  private scored: boolean[] = [false, false, false, false, false];
  private matched = 0;
  private gigPaid = false;
  private prevX = CX;
  private ghostIdx = 0;
  private cooldownUntil = 0;

  constructor(private game: Game) {
    (game as any).ghostDriver = this;
    this.group.name = 'ghost-driver';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildGhost();
    for (const bx of BANDS) this.rings.push(inst.add('ring', { x: bx, y: 0.06, z: CZ, scale: 4, color: 0x33e0ff, owner: this.group }));
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#9be9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      d.style.display = 'none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.load();
    // road course (rings, ghost car) is run-only
    for (const r of this.rings) r.setVisible(false);
    this.ghost.visible = false;
    this.ghost.position.set(CX, 0, CZ);
    this.ghost.rotation.y = Math.PI / 2;
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ghostdriver', name: 'GHOST DRIVER', glyph: 'G', bg: '#0e5a73',
        rows: () => [
          { t: 'Ghost Driver', s: this.active ? `${this.recording ? 'Recording' : 'Chasing'} - ${Math.ceil(this.timeLeft)} s left` : this.saved ? `Open ${OPEN_H}:00-${CLOSE_H}:00 - chase your ghost, ${PAY.gig} dollars` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - first run sets the bar` },
          { t: 'Start run', s: this.active ? 'Run live' : `Drive to ${CX}, ${CZ + 12} in a car`, act: () => this.start() },
        ],
      });
    } catch { /* phone not ready */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build(): void {
    props.add(this.group, 'stall', { x: CX - 9, z: CZ + 14, rotY: 0.15, text: 'GHOST DRIVER', color: 0x4a7a8a, scale: 0.8 });
    props.add(this.group, 'lamp', { x: CX + 9, z: CZ + 14 });
    props.add(this.group, 'crates', { x: CX + 14, z: CZ + 14.5, rotY: -0.2 });
  }

  private buildGhost(): void {
    const bodyParts: THREE.BufferGeometry[] = [];
    const b = new THREE.BoxGeometry(1.8, 0.55, 4.4).toNonIndexed(); b.translate(0, 0.55, 0); bodyParts.push(b);
    const c = new THREE.BoxGeometry(1.6, 0.55, 2.1).toNonIndexed(); c.translate(0, 1.05, -0.3); bodyParts.push(c);
    const geo = mergeGeometries(bodyParts, false);
    bodyParts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, this.ghostMat);
      mesh.castShadow = false; mesh.matrixAutoUpdate = false;
      this.ghost.add(mesh);
    }
    const wParts: THREE.BufferGeometry[] = [];
    for (const [x, z] of [[-0.9, 1.45], [0.9, 1.45], [-0.9, -1.45], [0.9, -1.45]] as const) {
      const w = new THREE.CylinderGeometry(0.38, 0.38, 0.3, 12).rotateZ(Math.PI / 2).toNonIndexed();
      w.translate(x, 0.38, z);
      wParts.push(w);
    }
    const wgeo = mergeGeometries(wParts, false);
    wParts.forEach((g) => g.dispose());
    if (wgeo) {
      const wheels = new THREE.Mesh(wgeo, this.ghostWheelMat);
      wheels.castShadow = false; wheels.matrixAutoUpdate = false;
      this.ghost.add(wheels);
    }
    this.ghost.userData.noBatch = true;
    this.group.add(this.ghost);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, pos: THREE.Vector3): void {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: pos }); } catch { /* audio optional */ }
  }

  private load(): void {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) ?? 'null') as Saved | null;
      if (s && Array.isArray(s.samples) && Array.isArray(s.targets) && s.targets.length === BANDS.length) this.saved = s;
    } catch { this.saved = null; }
  }

  private save(): void {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ samples: this.rec, targets: this.savedTargets() })); } catch { /* private mode */ }
  }

  private savedTargets(): number[] {
    const t: number[] = [];
    for (let i = 0; i < BANDS.length; i++) {
      const s = this.rec.find((r) => Math.abs(r.x - BANDS[i]) < 6 && Math.abs(r.z - CZ) < 9);
      t.push(s ? Math.round(s.kmh) : 0);
    }
    return t;
  }

  private start(): void {
    if (this.active || this.game.dead || this.game.time < this.cooldownUntil || !this.open()) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player') return;
    const dx = v.position.x - CX, dz = v.position.z - (CZ + 12);
    if (dx * dx + dz * dz > 16 * 16) return;
    this.active = true;
    this.recording = !this.saved;
    this.elapsed = 0; this.timeLeft = RUN_S; this.sampleAcc = 0;
    this.rec.length = 0; this.scored = [false, false, false, false, false];
    this.matched = 0; this.gigPaid = false; this.ghostIdx = 0;
    this.prevX = v.position.x;
    this.ghost.visible = !this.recording;
    for (let i = 0; i < this.rings.length; i++) { this.rings[i].setColor(0x33e0ff); this.rings[i].setVisible(true); }
    try { (this.game as any).music?.setMood?.('drive'); } catch { /* music optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'ghost-driver', text: this.recording ? 'Set the bar - record a run' : 'Match your ghost in 5 speed bands' });
    this.game.hud.toast('GHOST DRIVER', this.recording ? 'First run: set the bar' : `Match the ghost within ${MATCH_TOL} km/h - ${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', v.position);
  }

  stop(): void { this.end(false); }

  private end(finished: boolean): void {
    if (!this.active) return;
    this.active = false;
    if (this.recording && finished && this.scored.every(Boolean) && this.rec.length > 10) {
      this.saved = { samples: this.rec.slice(), targets: this.savedTargets() };
      this.save();
      this.game.hud.toast('BAR SET', 'Your ghost is recorded - chase it next run');
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ghost driver bar set' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ghost-driver' });
    } else if (!this.recording && finished) {
      if (this.matched === BANDS.length && !this.gigPaid) {
        this.gigPaid = true;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ghost driver perfect' });
        this.game.hud.toast('PERFECT GHOST', `+${PAY.gig} dollars`);
      }
      this.game.bus.emit('mission', { kind: this.matched >= 3 ? 'pass' : 'fail', id: 'ghost-driver' });
    } else {
      this.game.bus.emit('mission', { kind: 'abandon', id: 'ghost-driver' });
    }
    this.cooldownUntil = this.game.time + 3;
    this.setHud('');
    for (const r of this.rings) r.setVisible(false);
    this.ghost.visible = false;
    this.ghost.position.set(CX, 0, CZ);
    this.ghost.rotation.y = Math.PI / 2;
  }

  private checkBands(v: { position: THREE.Vector3; speedKmh: number }): void {
    const x = v.position.x, z = v.position.z;
    if (Math.abs(z - CZ) > 9) return;
    for (let i = 0; i < BANDS.length; i++) {
      if (this.scored[i]) continue;
      const bx = BANDS[i];
      if ((this.prevX - bx) * (x - bx) <= 0 && this.prevX !== x) {
        this.scored[i] = true;
        const kmh = Math.round(v.speedKmh);
        if (this.recording) {
          this.rec.push({ t: this.elapsed, x, z, yaw: this.game.player.facing, kmh });
          this.game.hud.toast(`BAND ${i + 1} RECORDED`, `${kmh} km/h`);
          this.rings[i].setColor(0xffd23f);
        } else if (this.saved) {
          const target = this.saved.targets[i] || 0;
          const diff = Math.abs(kmh - target);
          if (diff <= MATCH_TOL) {
            this.matched++;
            this.game.bus.emit('cash', { amount: PAY.job, reason: 'ghost band matched' });
            this.game.hud.toast(`BAND ${i + 1} MATCHED`, `${kmh} vs ${target} km/h +${PAY.job} dollars`);
            this.rings[i].setColor(0x3cdc5a);
            this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', v.position);
          } else if (diff >= MISS_TOL) {
            this.timeLeft = Math.max(0, this.timeLeft - MISS_PENALTY);
            this.game.hud.toast(`BAND ${i + 1} MISSED`, `${kmh} vs ${target} km/h - ${MISS_PENALTY} s`);
            this.rings[i].setColor(0xff4433);
          } else {
            this.game.hud.toast(`BAND ${i + 1} CLOSE`, `${kmh} vs ${target} km/h`);
            this.rings[i].setColor(0xffc833);
          }
        }
      }
    }
  }

  private updateGhost(): void {
    if (!this.saved || this.saved.samples.length < 2) return;
    const s = this.saved.samples;
    while (this.ghostIdx < s.length - 2 && s[this.ghostIdx + 1].t <= this.elapsed) this.ghostIdx++;
    const a = s[this.ghostIdx], b = s[this.ghostIdx + 1];
    const span = Math.max(0.001, b.t - a.t);
    const f = Math.max(0, Math.min(1, (this.elapsed - a.t) / span));
    this.ghost.position.set(a.x + (b.x - a.x) * f, 0, a.z + (b.z - a.z) * f);
    let dy = b.yaw - a.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    this.ghost.rotation.y = a.yaw + dy * f;
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (!this.active && this.open() && !this.game.dead) {
      const p = this.game.player.position;
      const v = this.game.player.vehicle;
      if (v && !v.destroyed && v.driver === 'player' && (p.x - CX) ** 2 + (p.z - (CZ + 12)) ** 2 < 16 * 16) {
        (this.game as any).interact?.offer({
          id: 'ghost-driver', x: CX, y: 1, z: CZ + 12, r: 16, priority: 3, vehicleOk: true,
          label: this.saved ? `Chase your ghost - ${PAY.gig} dollars` : `Set the ghost bar - ${PAY.gig} dollars for a perfect chase`,
          act: () => this.start(),
        });
      }
    }
    if (!this.active) {
      if (this.saved && this.open()) this.blip.x = CX, this.blip.z = CZ + 12, this.game.frameBlips.push(this.blip);
      return;
    }
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player') { this.end(false); return; }
    this.elapsed += dt;
    this.timeLeft -= dt;
    if (this.recording) {
      this.sampleAcc += dt;
      if (this.sampleAcc >= 0.1) {
        this.sampleAcc = 0;
        if (this.rec.length < 2400) this.rec.push({ t: this.elapsed, x: v.position.x, z: v.position.z, yaw: v.yaw, kmh: v.speedKmh });
      }
    } else this.updateGhost();
    this.checkBands(v);
    this.prevX = v.position.x;
    const nextBand = BANDS.findIndex((bx, i) => !this.scored[i]);
    if (nextBand >= 0) { this.blip.x = BANDS[nextBand]; this.blip.z = CZ; }
    this.game.frameBlips.push(this.blip);
    const mode = this.recording ? 'RECORDING' : `MATCHED ${this.matched}/5`;
    this.setHud(`${mode} - ${Math.ceil(this.timeLeft)} s left${this.recording ? '' : ` - next ring at ${this.saved?.targets[Math.max(0, nextBand)] ?? 0} km/h, you ${Math.round(v.speedKmh)}`}`);
    if (this.timeLeft <= 0 || this.scored.every(Boolean)) this.end(this.scored.every(Boolean));
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, recording: this.recording, matched: this.matched, hasGhost: !!this.saved, timeLeft: Math.ceil(this.timeLeft), bands: BANDS.length };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.ghostMat.dispose();
    this.ghostWheelMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    delete (this.game as any).ghostDriver;
  }
}
