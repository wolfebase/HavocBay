/**
 * S1316 - Lighthouse Lens Heist (night). At (-410, 1760), 22:00-04:00, on foot:
 * start a 4-minute climb and hold 2 s at each of 4 lens cells in order
 * (PAY.petty each, +25% while wanted). The beam sweeps every 25 s - a loosen
 * mid-sweep costs 10 s and 50 heat. A keeper ped patrols the tower - caught
 * within 3 m costs 10 s. Finishing banks PAY.heist.
 * LighthouseKeeperPro exposes only debug() (no lens/beam methods), so this
 * builds its own merged tower kit and falls back to (-410, 1760).
 * Perf: one merged kit, 4 cell meshes, one beam cone, one ped, one ring, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { softGlow } from '../fx/SoftGlow';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -410, CZ = 1760;
const HEIST_TIME = 240, HOLD = 2, FAR = 300, SWEEP_EVERY = 25, SWEEP_LEN = 6;
const CELL_R = 7.5;
const CELLS: { angle: number; label: string }[] = [
  { angle: 0.5, label: 'South Gallery' },
  { angle: 2.1, label: 'East Gallery' },
  { angle: 3.7, label: 'North Gallery' },
  { angle: 5.3, label: 'Lantern Gallery' },
];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}
/** mats with a plain-THREE fallback, so construction never depends on the registry being usable. */
function stdMat(opts: Record<string, unknown>): THREE.Material {
  try { const m = (mats as any)?.std?.(opts); if (m) return m as THREE.Material; } catch { /* fall through */ }
  return new THREE.MeshStandardMaterial(opts as ConstructorParameters<typeof THREE.MeshStandardMaterial>[0]);
}
function uniqueMat(opts: Record<string, unknown>): THREE.MeshStandardMaterial {
  try { const m = (mats as any)?.unique?.(opts); if (m) return m as THREE.MeshStandardMaterial; } catch { /* fall through */ }
  return new THREE.MeshStandardMaterial(opts as ConstructorParameters<typeof THREE.MeshStandardMaterial>[0]);
}
function uniqueBasicMat(opts: Record<string, unknown>): THREE.MeshBasicMaterial {
  try { const m = (mats as any)?.uniqueBasic?.(opts); if (m) return m as THREE.MeshBasicMaterial; } catch { /* fall through */ }
  return new THREE.MeshBasicMaterial(opts as ConstructorParameters<typeof THREE.MeshBasicMaterial>[0]);
}

export class LighthouseLensHeistNight implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private beamPivot = new THREE.Group();
  private cone!: THREE.Mesh;
  private coneMat!: THREE.MeshBasicMaterial;
  private lampMat!: THREE.MeshStandardMaterial;
  private lens!: THREE.Mesh;
  private cells: THREE.Mesh[] = [];
  private ped: CharacterModel | null = null;
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private visible = true;
  private gy = 2;
  private active = false;
  private stage = 0;
  private timeLeft = HEIST_TIME;
  private beamAngle = 0;
  private sweepCd = SWEEP_EVERY;
  private sweepLeft = 0;
  private sweeping = false;
  private sweepAcc = 0;
  private pedAngle = 0;
  private pedX = CX + 6;
  private pedZ = CZ + 4;
  private catchCd = 0;
  private wins = 0;
  private darkUntil = -1e9;

  constructor(private game: Game) {
    // Register FIRST, before any work that can throw, so a census / streamer
    // that finds game.lighthouseLensHeistNight always sees a live instance.
    (game as any).lighthouseLensHeistNight = this;
    this.group.name = 'lighthouse-lens-heist-night';
    try { this.build(); } catch { /* build() is guarded internally; never let construction throw */ }
    try { game.bus?.on?.('playerDied', () => { if (!this.disposed && this.active) this.finish(false); }); } catch { /* bus optional */ }
  }

  /** Build the kit in guarded steps; a failure in one step never stops the rest. */
  private build() {
    try { this.game.gfx?.scene?.add(this.group); } catch { /* scene optional in census rigs */ }
    try { const y = this.game.city?.heightAt?.(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.gy = Math.max(0.4, y); } catch { /* deck fallback */ }
    try { this.buildTower(); } catch { this.buildFallbackTower(); }
    if (!this.lampMat || this.cells.length !== CELLS.length) { try { this.buildFallbackTower(); } catch { /* lamp/cells stay as built */ } }
    try { this.buildBeam(); } catch { /* beam optional */ }
    try { this.buildPed(); } catch { /* keeper optional */ }
    try {
      this.ring = inst.add('ring', { x: CX + CELL_R, y: this.gy + 0.1, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
      this.ring.setVisible(false);
    } catch { this.ring = null; }
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      const region = this.game.hud?.region?.('bc'); if (region) region.appendChild(this.hud);
    } catch { this.hud = null; }
  }

  /** Merge-free tower: same cells, lamp, lens and beam pivot, no mergeGeometries. */
  private buildFallbackTower() {
    const gy = this.gy;
    const hasLamp = this.beamPivot.children.some((o) => o.name === 'lighthouse-night-lamp');
    if (!this.lampMat || !hasLamp) {
      try {
        if (!this.lampMat) this.lampMat = uniqueMat({ color: 0xfff2b0, emissive: 0xffd98a, emissiveIntensity: 2.2, roughness: 0.4 });
        if (!hasLamp) {
          const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.75, 14, 10), this.lampMat);
          lamp.name = 'lighthouse-night-lamp'; lamp.castShadow = false;
          this.beamPivot.add(lamp);
        }
      } catch { /* lamp optional */ }
    }
    if (!this.lens || !this.beamPivot.children.includes(this.lens)) {
      try {
        if (!this.lens) this.lens = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.95, 0.5, 14), stdMat({ color: 0xbfe8ff, roughness: 0.15, metalness: 0.6, emissive: 0x88ccff, emissiveIntensity: 0.6 }));
        this.lens.rotation.z = Math.PI / 2; this.lens.position.set(CX + 1.1, gy + 25.6, CZ);
        this.lens.castShadow = false;
        if (!this.beamPivot.children.includes(this.lens)) this.beamPivot.add(this.lens);
      } catch { /* lens optional */ }
    }
    this.beamPivot.position.set(CX, gy + 25.6, CZ);
    if (!this.group.children.includes(this.beamPivot)) this.group.add(this.beamPivot);
    if (!this.group.children.some((o) => o.name.startsWith('lighthouse-night-tower'))) {
      try {
        const tower = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 3.4, 24, 14), stdMat({ color: 0xe8e2d2, roughness: 0.8 }));
        tower.position.set(CX, gy + 13, CZ); tower.castShadow = false; tower.receiveShadow = true;
        tower.name = 'lighthouse-night-tower-fallback';
        this.group.add(tower);
        const cap = new THREE.Mesh(new THREE.ConeGeometry(3.1, 2.2, 14), stdMat({ color: 0xc23b2a, roughness: 0.8 }));
        cap.position.set(CX, gy + 27.2, CZ); cap.castShadow = false;
        this.group.add(cap);
      } catch { /* tower body optional: cells still mark the site */ }
    }
    if (this.cells.length !== CELLS.length) {
      for (const m of this.cells) { try { m.parent?.remove(m); } catch { /* already gone */ } }
      this.cells = [];
      for (const c of CELLS) {
        try {
          const m = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.5), stdMat({ color: 0xffd23f, roughness: 0.3, metalness: 0.6, emissive: 0xcc8800, emissiveIntensity: 0.7 }));
          m.position.set(CX + Math.cos(c.angle) * CELL_R, gy + 1.1 + this.cells.length * 2.2, CZ + Math.sin(c.angle) * CELL_R);
          m.rotation.y = -c.angle; m.castShadow = false;
          m.name = 'lens-cell-' + this.cells.length;
          this.group.add(m);
          this.cells.push(m);
        } catch { /* cell optional */ }
      }
    }
  }

  busy(): boolean { return this.active; }

  stop() { if (this.active) this.finish(false); }

  debug() {
    try {
      return {
        active: this.active, visible: this.visible, stage: this.stage,
        timeLeft: Math.max(0, Math.round(this.timeLeft)), sweeping: this.sweeping,
        cellsDone: this.stage, wins: this.wins, hours: this.open() ? 'open' : 'closed',
        keeperBusy: this.keeperProBusy(), x: CX, z: CZ,
      };
    } catch {
      return { active: this.active, visible: this.visible, x: CX, z: CZ };
    }
  }

  private open(): boolean {
    const h = this.game.gfx?.timeOfDay;
    return typeof h === 'number' && (h >= 22 || h < 4);
  }
  private dark(): boolean { return (this.game?.time ?? 0) < this.darkUntil; }
  /** LighthouseKeeperPro has no lens/beam methods; only its debug() round state is usable. */
  private keeperProBusy(): boolean {
    try { return (this.game.feature?.<{ debug(): { active?: boolean } }>('LighthouseKeeperPro')?.debug() as { active?: boolean } | undefined)?.active === true; }
    catch { return false; }
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private play(path: string, vol = 0.5) {
    (this.game as any).audio?.play(path, { volume: vol, position: new THREE.Vector3(CX, this.gy + 3, CZ) });
  }

  private buildTower() {
    // Retry-safe: drop any partial kit from a previous failed attempt first.
    for (const m of this.cells) { try { m.parent?.remove(m); } catch { /* already gone */ } }
    this.cells = [];
    if (this.lens?.parent) this.lens.parent.remove(this.lens);
    this.lens = undefined as unknown as THREE.Mesh;
    if (this.beamPivot.parent) this.beamPivot.parent.remove(this.beamPivot);
    const gy = this.gy, p: THREE.BufferGeometry[] = [];
    part(p, new THREE.CylinderGeometry(9, 10.5, 1.2, 20), 0x6a6f76, CX, gy + 0.6, CZ);
    part(p, new THREE.CylinderGeometry(4.6, 5.4, 1, 20), 0x8a9098, CX, gy + 1.5, CZ);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      part(p, new THREE.BoxGeometry(0.3, 1, 0.3), 0x39424a, CX + Math.cos(a) * 8.6, gy + 1.4, CZ + Math.sin(a) * 8.6);
    }
    const tower = new THREE.CylinderGeometry(2.1, 3.4, 24, 14); tower.translate(CX, gy + 13, CZ);
    p.push(tint(flat(tower), 0xe8e2d2));
    for (const y of [6, 12, 18]) {
      const b = new THREE.CylinderGeometry(2.75, 2.85, 1.1, 14); b.translate(CX, gy + y, CZ);
      p.push(tint(flat(b), 0xc23b2a));
    }
    for (let ci = 0; ci < CELLS.length; ci++) {
      const c = CELLS[ci];
      const x = CX + Math.cos(c.angle) * 3.4, z = CZ + Math.sin(c.angle) * 3.4, y = gy + 3 + ci * 5;
      const deck = new THREE.CylinderGeometry(4.1, 4.1, 0.35, 16); deck.translate(x, y, z);
      p.push(tint(flat(deck), 0x39424a));
      const rail = new THREE.TorusGeometry(3.9, 0.09, 6, 22); rail.rotateX(Math.PI / 2); rail.translate(x, y + 1, z);
      p.push(tint(flat(rail), 0xd8641e));
      for (let k = 0; k < 8; k++) {
        const a = c.angle + (k / 8) * Math.PI * 2;
        part(p, new THREE.BoxGeometry(0.16, 1, 0.16), 0x39424a, x + Math.cos(a) * 3.9, y + 0.5, z + Math.sin(a) * 3.9);
      }
      const st = new THREE.BoxGeometry(1.4, 0.18, 3.4); st.rotateY(c.angle);
      st.translate(x, y - 2.6, z);
      p.push(tint(flat(st), 0x8a6a42));
    }
    part(p, new THREE.CylinderGeometry(2.6, 2.6, 1.2, 14), 0x2a4a72, CX, gy + 25.6, CZ);
    part(p, new THREE.ConeGeometry(3.1, 2.2, 14), 0xc23b2a, CX, gy + 27.2, CZ);
    part(p, new THREE.BoxGeometry(1.6, 2.6, 0.4), 0x5a4632, CX, gy + 2.6, CZ + 3.2);
    for (const a of [1.2, 3.8]) {
      part(p, new THREE.BoxGeometry(0.7, 1.1, 0.2), 0xffe9a0, CX + Math.cos(a) * 2.6, gy + 10, CZ + Math.sin(a) * 2.6, a);
    }
    let geo: THREE.BufferGeometry | null = null;
    try { geo = mergeGeometries(p, false); } catch { geo = null; }
    p.forEach((g) => { try { g.dispose(); } catch { /* already gone */ } });
    if (geo) {
      const mesh = new THREE.Mesh(geo, stdMat({ vertexColors: true, roughness: 0.8, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.name = 'lighthouse-night-tower';
      this.group.add(mesh);
    }
    this.lampMat = uniqueMat({ color: 0xfff2b0, emissive: 0xffd98a, emissiveIntensity: 2.2, roughness: 0.4 });
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.75, 14, 10), this.lampMat);
    lamp.name = 'lighthouse-night-lamp'; lamp.castShadow = false;
    this.beamPivot.position.set(CX, gy + 25.6, CZ);
    this.beamPivot.add(lamp);
    this.lens = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.95, 0.5, 14), stdMat({ color: 0xbfe8ff, roughness: 0.15, metalness: 0.6, emissive: 0x88ccff, emissiveIntensity: 0.6 }));
    this.lens.rotation.z = Math.PI / 2; this.lens.position.set(CX + 1.1, gy + 25.6, CZ);
    this.lens.castShadow = false;
    this.beamPivot.add(this.lens);
    this.group.add(this.beamPivot);
    for (const c of CELLS) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.5), stdMat({ color: 0xffd23f, roughness: 0.3, metalness: 0.6, emissive: 0xcc8800, emissiveIntensity: 0.7 }));
      m.position.set(CX + Math.cos(c.angle) * CELL_R, gy + 1.1 + this.cells.length * 2.2, CZ + Math.sin(c.angle) * CELL_R);
      m.rotation.y = -c.angle;
      m.castShadow = false;
      m.name = 'lens-cell-' + this.cells.length;
      this.group.add(m);
      this.cells.push(m);
    }
  }

  private buildBeam() {
    const geo = new THREE.ConeGeometry(5, 80, 14, 1, true);
    geo.translate(0, -40, 0); geo.rotateX(-Math.PI / 2);
    this.coneMat = softGlow(uniqueBasicMat({ color: 0xffe9a0, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }), { rim: 1, along: true });
    this.cone = new THREE.Mesh(geo, this.coneMat);
    this.cone.name = 'lighthouse-night-beam'; this.cone.castShadow = false; this.cone.frustumCulled = false;
    this.beamPivot.add(this.cone);
  }

  private buildPed() {
    try {
      const def = MODELS?.man ?? MODELS?.woman ?? Object.values(MODELS ?? {})[0];
      if (!def) return;
      const ped = new CharacterModel(def);
      ped.applyLook?.(randomLook('worker', false, () => 0.4));
      ped.object.position.set(this.pedX, this.gy, this.pedZ);
      ped.whenReady.then(() => ped.play('walk', 0)).catch(() => {});
      this.group.add(ped.object);
      this.ped = ped;
    } catch { /* keeper optional */ }
  }

  private cellPos(i: number) {
    const c = CELLS[i];
    return { x: CX + Math.cos(c.angle) * CELL_R, z: CZ + Math.sin(c.angle) * CELL_R };
  }

  start() {
    const g = this.game;
    if (this.active || g.player?.vehicle || g.dead) return;
    if (!this.open()) { g.hud?.toast?.('LIGHTHOUSE CLOSED', 'The lens heist runs 22:00-04:00'); return; }
    if (this.keeperProBusy()) { g.hud?.toast?.('KEEPER ROUND LIVE', 'Wait for the keeper round to finish'); return; }
    this.active = true; this.visible = true; try { this.group.visible = true; } catch { /* group optional */ }
    this.stage = 0; this.timeLeft = HEIST_TIME;
    this.sweepCd = SWEEP_EVERY; this.sweepLeft = 0; this.sweeping = false; this.sweepAcc = 0;
    this.catchCd = 0;
    this.cells.forEach((m) => { m.visible = true; });
    g.bus?.emit?.('mission', { kind: 'start', id: 'lighthouse-lens-heist-night', text: 'Loosen 4 lens cells before the beam catches you' });
    g.bus?.emit?.('toast', { big: 'HEIST STARTED!', small: `4 lens cells, 4 minutes - hold 2 s at each` });
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private workCell() {
    const g = this.game;
    if (!this.active || this.stage >= CELLS.length) return;
    const i = this.stage;
    const pay = (g.wanted?.level ?? 0) > 0 ? Math.round(PAY.petty * 1.25) : PAY.petty;
    g.bus?.emit?.('cash', { amount: pay, reason: 'lens cell loosened' });
    if (this.cells[i]) this.cells[i].visible = false;
    this.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', 0.45);
    this.stage++;
    if (this.sweeping) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      g.wanted?.addHeat?.(50);
      g.bus?.emit?.('toast', { big: 'CAUGHT IN THE BEAM!', small: '-10 s and 50 heat for loosening under the sweep' });
      g.shake += 0.05;
    } else {
      g.bus?.emit?.('toast', { big: `CELL ${i + 1} LOOSED!`, small: `+${pay} dollars${(g.wanted?.level ?? 0) > 0 ? ' (wanted bonus)' : ''} - next: ${CELLS[this.stage]?.label ?? 'bank it'}` });
    }
    if (this.stage >= CELLS.length) { this.finish(true); return; }
  }

  private finish(ok: boolean) {
    const g = this.game;
    if (!this.active && !ok) return;
    this.active = false; this.sweeping = false; this.sweepLeft = 0;
    this.ring?.setVisible(false);
    this.setHud('');
    if (ok) {
      this.wins++;
      this.darkUntil = g.time + 120;
      g.bus?.emit?.('cash', { amount: PAY.heist, reason: 'lighthouse lens heist' });
      g.wanted?.addHeat?.(150);
      g.bus?.emit?.('mission', { kind: 'pass', id: 'lighthouse-lens-heist-night', text: 'All 4 lens cells banked' });
      g.bus?.emit?.('toast', { big: 'LENS BANKED!', small: `All 4 cells + ${PAY.heist} dollars - the tower goes dark` });
      g.shake += 0.04;
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      this.cells.forEach((m) => { m.visible = true; });
      g.bus?.emit?.('mission', { kind: 'fail', id: 'lighthouse-lens-heist-night' });
      g.bus?.emit?.('toast', { big: 'HEIST FAILED', small: 'The lens stays lit - try again after 22:00' });
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const camPos = this.game.gfx?.camera?.position;
    if (!camPos) return;
    const cam = camPos;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > FAR;
    if (camFar && !this.active) {
      this.visible = false; this.group.visible = false; this.setHud('');
      return;
    }
    this.visible = true; this.group.visible = true;
    // 1 Hz sweep schedule: beam lights the gallery for 6 s every 25 s.
    this.sweepAcc += dt;
    if (this.sweepAcc >= 1) {
      this.sweepAcc -= 1;
      if (this.sweeping) {
        this.sweepLeft--;
        if (this.sweepLeft <= 0) this.sweeping = false;
      } else if (this.active) {
        this.sweepCd--;
        if (this.sweepCd <= 0) { this.sweeping = true; this.sweepLeft = SWEEP_LEN; this.sweepCd = SWEEP_EVERY; }
      }
    }
    // Idle beam sweep (so the tower reads as a lighthouse all night).
    this.beamAngle += dt * 0.35;
    this.beamPivot.rotation.y = this.beamAngle;
    const isDark = this.dark();
    if (!isDark && !this.active) this.cells.forEach((m) => { m.visible = true; });
    const night = this.game.gfx?.night ?? 0;
    if (this.lampMat) this.lampMat.emissiveIntensity = isDark ? 0.05 : 1.6 + night * 1.2;
    if (this.coneMat) this.coneMat.opacity = isDark ? 0 : this.sweeping ? 0.34 : 0.08 + night * 0.12;
    // Keeper patrol: slow circle around the tower, walk cycle when near.
    this.pedAngle += dt * 0.28;
    this.pedX = CX + Math.cos(this.pedAngle) * 9;
    this.pedZ = CZ + Math.sin(this.pedAngle) * 9;
    if (this.ped) {
      this.ped.object.position.set(this.pedX, this.gy, this.pedZ);
      this.ped.object.rotation.y = Math.atan2(Math.cos(this.pedAngle), Math.sin(this.pedAngle)) + Math.PI / 2;
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) this.ped.update(dt);
    }
    if (!this.active) {
      this.ring?.setVisible(false);
      if (isDark) { this.setHud(`LENS BANKED - beam dark for ${Math.max(0, Math.ceil(this.darkUntil - this.game.time))} s`); return; }
      if (!this.open()) {
        this.setHud('LIGHTHOUSE LENS HEIST - runs 22:00-04:00, on foot');
        if (Math.hypot(cam.x - CX, cam.z - CZ) < 260) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.game.frameBlips?.push(this.blip); }
        return;
      }
      const p = this.game.player;
      if (!p || !p.position) { this.setHud(''); return; }
      if (!p.vehicle && !this.game.dead && Math.hypot(p.position.x - CX, p.position.z - CZ) < 6) {
        (this.game as any).interact?.offer({
          id: 'lighthouse-lens-heist-night-start', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
          label: `Take the light - 4 lens cells, finish +${PAY.heist} dollars`,
          act: () => this.start(),
        });
        this.setHud(`LENS HEIST - 4 cells, ${PAY.petty} each (+25% wanted), finish +${PAY.heist} dollars`);
      } else {
        this.setHud('');
        if (Math.hypot(cam.x - CX, cam.z - CZ) < 260) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.game.frameBlips?.push(this.blip); }
      }
      return;
    }
    const g = this.game, p = g.player;
    if (!p || !p.position || g.dead || p.vehicle) { this.finish(false); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false); return; }
    const s = this.cellPos(this.stage);
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = this.sweeping ? '#ff4444' : '#ff8c1a';
    g.frameBlips?.push(this.blip);
    if (this.ring) {
      this.ring.set(s.x, this.gy + 0.15, s.z, 3 + Math.sin(g.time * 4) * 0.3);
      this.ring.setColor(this.sweeping ? 0xff4444 : 0xff8c1a);
      this.ring.setVisible(true);
    }
    if (!p.vehicle && Math.hypot(p.position.x - s.x, p.position.z - s.z) < 5) {
      (g as any).interact?.offer({
        id: 'lighthouse-lens-heist-night-work', x: s.x, y: this.gy + 1, z: s.z, r: 5, priority: 5, hold: HOLD,
        label: `Loosen ${CELLS[this.stage].label} ${this.stage + 1}/4 - hold, +${PAY.petty} dollars${this.sweeping ? ' - BEAM SWEEP!' : ''}`,
        act: () => this.workCell(),
      });
    }
    this.catchCd = Math.max(0, this.catchCd - dt);
    if (this.catchCd <= 0 && Math.hypot(p.position.x - this.pedX, p.position.z - this.pedZ) < 3) {
      this.catchCd = 8; this.timeLeft = Math.max(0, this.timeLeft - 10);
      g.wanted?.addHeat?.(30);
      g.bus?.emit?.('toast', { big: 'KEEPER SPOTTED YOU!', small: 'Caught on the tower - 10 seconds lost' });
      g.shake += 0.05;
      this.play('/assets/audio/kenney-impact-sounds/impactGeneric_light_001.ogg', 0.5);
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
    this.setHud(`LENS HEIST ${mins}:${String(secs).padStart(2, '0')} - CELL ${this.stage + 1}/4 ${CELLS[this.stage].label} - ${Math.round(Math.hypot(p.position.x - s.x, p.position.z - s.z))} m away${this.sweeping ? ' - BEAM SWEEPING THE GALLERY!' : ` - next sweep in ${Math.max(0, this.sweepCd)} s`}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.ped?.object.parent) this.ped.object.parent.remove(this.ped.object);
    this.ped = null;
    this.ring?.remove();
    this.hud?.remove();
    try { this.game.gfx?.scene?.remove(this.group); } catch { /* scene optional */ }
    try { this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    }); } catch { /* group may be partially built */ }
    this.lampMat?.dispose();
    this.coneMat?.dispose();
    delete (this.game as any).lighthouseLensHeistNight;
  }
}

