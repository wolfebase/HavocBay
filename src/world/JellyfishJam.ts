/**
 * S1143 - Jellyfish Jam. Night drift on the wet sand at (-20, 545), 19:00-23:00.
 * A hold offer at the beach rescue post starts a 4-minute jam: collect 4 blipped jellyfish drifts in order
 * (hold 1.5 s each, PAY.petty each, +25% while wanted), finishing pays PAY.big.
 * A tide surge every 30 s washes the current drift seaward (costing 10 s if you
 * are on it), and a lifeguard ped patrols the sand - caught within 3 m costs 10 s.
 * BeachLife (src/world/BeachLife.ts) is a static builder with no live tide, so the
 * surge clock is internal (30 s), with a `?.` probe first for any future tide API.
 * Glow Catch: each drift glows for 6 s then goes dark for 4 s, staggered by drift.
 * Collecting while lit pays double and shows a blip; collecting dark costs 10 s.
 * The tank glow and drift lights share one unique emissive material, pulsing at night.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { terrainHeight } from './Layout';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = -20, CZ = 545;
const NEAR = 350;
const OPEN_H = 19, CLOSE_H = 23;
const JAM_SECS = 240, HOLD_SECS = 1.5, SURGE_SECS = 30, SURGE_WINDOW = 4;
const CATCH_DIST = 3, PENALTY = 10;
const GLOW_CYCLE = 10, GLOW_UP = 6, GLOW_STAGGER = 1.7;
const TANK_X = CX + 2.4, TANK_Z = CZ - 6.5;
const DRIFT_OFFSETS: Array<[number, number]> = [[-22, 12], [18, 26], [-12, 38], [24, 6]];
const COLOURS = [0xff6ad8, 0x37e6ff, 0xffe14d, 0xb07bff];
const CSS = ['#ff6ad8', '#37e6ff', '#ffe14d', '#b07bff'];
const GUARD_WAYPOINTS: Array<[number, number]> = [[-50, 535], [10, 535], [10, 577], [-50, 577]];

interface Drift { x: number; z: number; y: number; }
interface Jam { t: number; idx: number; surgeT: number; surgeActive: number; caughtCd: number; surgeCostGiven: boolean; glowT: number; }

function tintFlat(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry { const n = g.getAttribute('position').count; const c = new THREE.Color(hex); const a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i*3]=c.r; a[i*3+1]=c.g; a[i*3+2]=c.b; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; }

export class JellyfishJam implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private drifts: Drift[] = DRIFT_OFFSETS.map(([dx, dz]) => this.makeDrift(CX + dx, CZ + dz));
  private jam: Jam | null = null;
  private elapsed = 0;
  private jellies: InstBatch | null = null;
  private jellyCols: THREE.Color[] = COLOURS.flatMap((c) => [new THREE.Color(c), new THREE.Color(c), new THREE.Color(c)]);
  private jellyColsDim: THREE.Color[] = COLOURS.flatMap((c) => [new THREE.Color(c).multiplyScalar(0.16), new THREE.Color(c).multiplyScalar(0.16), new THREE.Color(c).multiplyScalar(0.16)]);
  private lastGlow: boolean[] = [true, true, true, true];
  private glowMat = mats.unique({ color: 0xffffff, roughness: 0.35, emissive: 0x7ff5e8, emissiveIntensity: 0.5 });
  private startRing!: InstHandle;
  private targetRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: CSS[0], size: 10 };
  private guard: CharacterModel | null = null;
  private guardX = GUARD_WAYPOINTS[0][0];
  private guardZ = GUARD_WAYPOINTS[0][1];
  private guardWp = 1;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private wins = 0;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3();
  private _e = new THREE.Euler();

  constructor(private game: Game) {
    (game as any).jellyfishJam = this;
    this.group.name = 'jellyfish-jam';
    this.game.gfx.scene.add(this.group);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-jellyfish-jam') ?? '{}').wins) || 0; } catch { /* first run */ }
    this.build();
    if (!inst.hasKind('jellyfish-glow')) inst.defineKind('jellyfish-glow', new THREE.SphereGeometry(1, 12, 10), this.glowMat);
    this.jellies = inst.batch('jellyfish-glow', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.42, 0.55) });
    for (let i = 0; i < 12; i++) this.jellies.setColorAt(i, this.jellyCols[i]);
    this.startRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3.2, color: 0xff6ad8, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 2.6, color: 0xff6ad8, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ff9be8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endJam(false, 'caught by the night'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'jellyfish-jam', name: 'JELLYFISH JAM', glyph: 'J', bg: '#7a2b7a', rows: () => [
          { t: 'Jellyfish Jam', s: this.jam ? `Drift ${this.jam.idx + 1}/4 - ${Math.max(0, Math.ceil(this.jam.t))}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - ${PAY.petty} dollars a drift, ${PAY.big} dollars to finish`, c: CSS[0] },
          { t: 'Start the jam', s: '4 drifts - lit drifts pay double, dark cost 10s', act: () => this.startJam() },
        ]});
      } catch { /* phone not ready */ }
    }
  }

  private makeDrift(x: number, z: number): Drift {
    const y = terrainHeight(x, z);
    return { x, z, y: Number.isFinite(y) ? y : 0.1 };
  }

  private tankJellies: THREE.Mesh[] = [];
  private build() {
    // Rescue post: 2.4 x 2 m hut on four legs, sea-green boards, white rail,
    // round glass tank with two softly glowing jellyfish in front.
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, c: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(tintFlat(g, c));
    };
    const cyl = (x: number, y: number, z: number, rt: number, rb: number, h: number, c: number, seg = 10) => {
      const g = new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed(); g.translate(x, y, z); parts.push(tintFlat(g, c));
    };
    for (const dx of [-1.05, 1.05]) for (const dz of [-0.85, 0.85]) cyl(CX + dx, 0.55, CZ - 4 + dz, 0.09, 0.11, 1.1, 0x9a7b58, 8);
    box(CX, 1.12, CZ - 4, 2.4, 0.12, 2.0, 0xf2ece0);
    for (let i = 0; i < 5; i++) box(CX, 1.25 + i * 0.26, CZ - 4.95, 2.4, 0.22, 0.06, i % 2 ? 0x5f9a94 : 0x4d8a82);
    for (let i = 0; i < 4; i++) box(CX - 1.16, 1.25 + i * 0.3, CZ - 4, 0.06, 0.22, 2.0, i % 2 ? 0x5f9a94 : 0x4d8a82);
    for (let i = 0; i < 4; i++) box(CX + 1.16, 1.25 + i * 0.3, CZ - 4, 0.06, 0.22, 2.0, i % 2 ? 0x4d8a82 : 0x5f9a94);
    box(CX, 2.45, CZ - 4, 2.7, 0.12, 2.3, 0x9a7b58); // roof
    box(CX, 1.9, CZ - 3.02, 0.7, 0.9, 0.05, 0xf2ece0); // door face
    // white rail round the deck front
    for (let i = -1; i <= 1; i++) cyl(CX + i * 1.05, 1.45, CZ - 2.95, 0.05, 0.05, 0.7, 0xf2ece0, 8);
    box(CX, 1.78, CZ - 2.95, 2.3, 0.08, 0.08, 0xf2ece0);
    // tank: stone base, glass cylinder, white rim, in front of the post
    cyl(TANK_X, 0.35, TANK_Z, 0.85, 0.95, 0.7, 0x9a7b58, 16);
    cyl(TANK_X, 1.15, TANK_Z, 0.78, 0.78, 0.9, 0xbfe6e2, 16);
    cyl(TANK_X, 1.62, TANK_Z, 0.84, 0.84, 0.1, 0xf2ece0, 16);
    // cream-on-navy sign board
    box(CX - 2.6, 1.8, CZ - 2.6, 1.9, 0.7, 0.08, 0x24384e);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (let i = 0; i < 2; i++) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 10), this.glowMat);
      m.position.set(TANK_X + (i ? 0.3 : -0.3), 1.15, TANK_Z); m.castShadow = false;
      this.group.add(m); this.tankJellies.push(m);
    }
    // PropKit dressing: exactly six props, kept on the sand beside the post.
    props.add(this.group, 'stall', { x: CX - 6, z: CZ - 3, rotY: 0.3, text: 'RESCUE', color: 0x2f8f8a });
    props.add(this.group, 'sign', { x: CX - 3.4, z: CZ - 1.2, rotY: 0.2, text: 'JELLY', color: 0x2f8f8a });
    props.add(this.group, 'lamp', { x: CX + 5.6, z: CZ - 1.4, color: 0x24332f });
    props.add(this.group, 'desk', { x: CX - 5, z: CZ + 1.6, rotY: -0.4, text: 'JAM', color: 0x2f8f8a });
    props.add(this.group, 'barrels', { x: CX + 6.2, z: CZ + 1.2, color: 0x2f8f8a });
    props.add(this.group, 'cones', { x: CX - 2, z: CZ + 3.6, color: 0xff6a2a });
  }

  private glowUp(idx: number, t: number): boolean { return ((t + idx * GLOW_STAGGER) % GLOW_CYCLE) < GLOW_UP; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  /** BeachLife exposes no live tide (static builder); probe defensively, else internal 30 s clock. */
  private tideNote(): string {
    const t = (this.game as any).beachLife?.tide ?? (this.game as any).tide;
    if (typeof t === 'number' && Number.isFinite(t)) return `tide ${Math.round(t)}m`;
    return 'tide clock running';
  }

  private startJam() {
    if (this.jam || this.disposed || !this.open()) return;
    this.drifts = DRIFT_OFFSETS.map(([dx, dz]) => this.makeDrift(CX + dx, CZ + dz));
    this.jam = { t: JAM_SECS, idx: 0, surgeT: SURGE_SECS, surgeActive: 0, caughtCd: 0, surgeCostGiven: false, glowT: 0 };
    this.lastGlow = [true, true, true, true];
    this.spawnGuard();
    this.game.bus.emit('mission', { kind: 'start', id: 'jellyfish-jam', text: 'Collect 4 jellyfish drifts before the tide takes them' });
    this.game.hud.toast('JELLYFISH JAM', `4 drifts in ${JAM_SECS}s - catch lit drifts for double - ${this.tideNote()} - lifeguard on the sand`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private spawnGuard() {
    this.clearGuard();
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('beach', false, () => 0.45));
    this.guardX = GUARD_WAYPOINTS[0][0]; this.guardZ = GUARD_WAYPOINTS[0][1]; this.guardWp = 1;
    m.object.position.set(this.guardX, 0, this.guardZ);
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.group.add(m.object);
    this.guard = m;
  }

  private clearGuard() {
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
  }

  private collect() {
    if (!this.jam) return;
    const d = this.drifts[this.jam.idx];
    if (!d) return;
    const lit = this.glowUp(this.jam.idx, this.jam.glowT);
    const wanted = this.game.wanted?.level ?? 0;
    let pay = PAY.petty * (lit ? 2 : 1);
    if (wanted > 0) pay = Math.round(pay * 1.25);
    this.game.bus.emit('cash', { amount: pay, reason: lit ? 'jellyfish glow catch (lit, double)' : 'jellyfish glow catch (dark)' });
    if (lit) this.game.hud.toast('GLOW CATCH', `+${pay} dollars - lit drift ${this.jam.idx + 1}/4, double pay`);
    else {
      this.jam.t = Math.max(0, this.jam.t - PENALTY);
      this.game.hud.toast('DARK DRIFT', `+${pay} dollars - caught dark - -${PENALTY}s`);
    }
    if (this.jam.surgeActive > 0 && !this.jam.surgeCostGiven) {
      this.jam.surgeCostGiven = true;
      this.jam.t = Math.max(0, this.jam.t - PENALTY);
      this.game.hud.toast('SURGE STING', `Collected mid-surge - -${PENALTY}s`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.45, position: new THREE.Vector3(d.x, 1.5, d.z) });
    this.jam.idx++;
    if (this.jam.idx >= this.drifts.length) this.finishJam();
  }

  private finishJam() {
    if (!this.jam) return;
    this.jam = null; this.wins++;
    try { localStorage.setItem('havocbay-jellyfish-jam', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'jellyfish jam complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'jellyfish-jam', text: 'All 4 drifts collected' });
    this.game.hud.toast('JELLYFISH JAM COMPLETE', `+${PAY.big} dollars - all 4 drifts banked`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: new THREE.Vector3(CX, 1.5, CZ) });
    this.clearGuard(); this.setHud('');
  }

  private endJam(ok: boolean, why: string) {
    if (!this.jam) return;
    this.jam = null; this.clearGuard();
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'jellyfish-jam', text: why });
      this.game.hud.toast('JAM OVER', why);
    }
    this.setHud('');
  }

  private surge() {
    if (!this.jam) return;
    const d = this.drifts[this.jam.idx];
    this.jam.surgeActive = SURGE_WINDOW;
    this.jam.surgeCostGiven = false;
    if (!d) return;
    const p = this.game.player.position;
    const nearOld = (p.x - d.x) ** 2 + (p.z - d.z) ** 2 < 16;
    d.x = Math.min(CX + 60, d.x + 10); d.z = Math.min(CZ + 40, d.z + 9);
    const nd = this.makeDrift(d.x, d.z);
    d.x = nd.x; d.z = nd.z; d.y = nd.y;
    if (nearOld) {
      this.jam.t = Math.max(0, this.jam.t - PENALTY);
      this.jam.surgeCostGiven = true;
      this.game.hud.toast('TIDE SURGE', `The drift washed away - -${PENALTY}s, it blipped to a new spot`);
    } else {
      this.game.hud.toast('TIDE SURGE', 'A surge washed the current drift seaward - follow the blip');
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4, position: new THREE.Vector3(d.x, 1.5, d.z) });
  }

  private updateGuard(dt: number) {
    if (!this.guard || !this.jam) return;
    const [tx, tz] = GUARD_WAYPOINTS[this.guardWp];
    const dx = tx - this.guardX, dz = tz - this.guardZ, dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.guardWp = (this.guardWp + 1) % GUARD_WAYPOINTS.length;
    } else {
      const sp = 2.4 * dt;
      this.guardX += (dx / dist) * sp; this.guardZ += (dz / dist) * sp;
      this.guard.object.position.set(this.guardX, 0, this.guardZ);
      this.guard.object.rotation.y = Math.atan2(dx, dz);
      this.guard.play('walk', 0.12);
    }
    this.guard.update(dt);
    this.jam.caughtCd -= dt;
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.guardX, p.z - this.guardZ) <= CATCH_DIST && this.jam.caughtCd <= 0) {
      this.jam.caughtCd = 3;
      this.jam.t = Math.max(0, this.jam.t - PENALTY);
      try { this.game.wanted.addHeat(15); } catch { /* heat optional */ }
      this.guardX = GUARD_WAYPOINTS[0][0]; this.guardZ = GUARD_WAYPOINTS[0][1]; this.guardWp = 1;
      this.guard.object.position.set(this.guardX, 0, this.guardZ);
      this.game.hud.toast('LIFEGUARD CAUGHT YOU', `Stung in front of the guard - -${PENALTY}s`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.guardX, 1.5, this.guardZ) });
    }
  }

  private refreshJellies() {
    if (!this.jellies) return;
    this.jellies.visible = this.open();
  }

  private animateJellies() {
    if (!this.jellies) return;
    const t = this.jam ? this.jam.glowT : this.elapsed;
    for (let k = 0; k < this.drifts.length; k++) {
      const d = this.drifts[k];
      const show = !this.jam ? this.open() : k >= this.jam.idx;
      const lit = this.glowUp(k, t);
      if (lit !== this.lastGlow[k]) {
        this.lastGlow[k] = lit;
        for (let j = 0; j < 3; j++) this.jellies.setColorAt(k * 3 + j, lit ? this.jellyCols[k * 3 + j] : this.jellyColsDim[k * 3 + j]);
      }
      for (let j = 0; j < 3; j++) {
        const i = k * 3 + j;
        if (!show) {
          this._m.makeScale(0.001, 0.001, 0.001);
          this.jellies.setMatrixAt(i, this._m);
          continue;
        }
        const a = (j / 3) * Math.PI * 2 + this.elapsed * 0.4;
        const pulse = (0.85 + Math.sin(this.elapsed * 3 + j * 2.1 + k) * 0.18) * (lit ? 1 : 0.35);
        this._p.set(d.x + Math.cos(a) * 1.1, d.y + 0.45 + Math.sin(this.elapsed * 2 + j * 1.7) * 0.12, d.z + Math.sin(a) * 1.1);
        this._e.set(0, a, 0); this._q.setFromEuler(this._e);
        this._s.setScalar(pulse);
        this._m.compose(this._p, this._q, this._s);
        this.jellies.setMatrixAt(i, this._m);
      }
    }
  }

  private pulseGlow() {
    const night = this.game.gfx.night ?? 0;
    const rain = ((this.game as any).weather?.cur?.rain ?? 0) as number;
    const fog = ((this.game as any).weather?.cur?.fog ?? 0) as number;
    const dim = 1 - Math.min(0.45, rain * 0.4 + fog * 0.2);
    this.glowMat.emissiveIntensity = (0.3 + night * (1.05 + Math.sin(this.elapsed * 2.4) * 0.55)) * dim;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    this.elapsed += dt;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const open = this.open();
    this.startRing.setVisible(!this.jam && open && onFoot);
    this.refreshJellies();
    this.animateJellies();
    this.pulseGlow();
    const wind = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    const sway = wind ? Math.min(0.08, Math.hypot(wind.x, wind.z) * 0.02) : 0;
    for (let i = 0; i < this.tankJellies.length; i++) { const mj = this.tankJellies[i]; if (!mj) continue; mj.position.set(TANK_X + (i ? 0.3 : -0.3) + Math.sin(this.elapsed * 1.1 + i) * sway, 1.15 + Math.sin(this.elapsed * 1.6 + i * 2.2) * 0.12, TANK_Z); const s = 0.9 + Math.sin(this.elapsed * 2.4 + i * 1.7) * 0.15; mj.scale.set(s, 0.85 + Math.sin(this.elapsed * 2.4 + i) * 0.12, s); }

    if (!this.jam) {
      this.targetRing.setVisible(false);
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        if (open) {
          (this.game as any).interact?.offer({
            id: 'jellyfish-jam-start', x: CX, y: 1, z: CZ, r: 5, priority: 5,
            label: `Jellyfish Jam - 4 drifts, ${JAM_SECS}s - ${PAY.petty} dollars a drift, ${PAY.big} dollars finish${this.wins ? ` (won ${this.wins}x)` : ''}`,
            act: () => this.startJam(),
          });
          this.setHud('');
        } else {
          this.setHud(`JELLYFISH JAM ${OPEN_H}:00-${CLOSE_H}:00 - the glow comes at night`);
        }
      } else this.setHud('');
      return;
    }

    const j = this.jam;
    j.glowT += dt;
    j.t -= dt;
    if (j.t <= 0) { this.endJam(false, 'The tide took the last glow'); return; }
    j.surgeT -= dt;
    if (j.surgeT <= 0) { j.surgeT = SURGE_SECS; this.surge(); if (!this.jam) return; }
    j.surgeActive = Math.max(0, j.surgeActive - dt);

    const d = this.drifts[j.idx];
    if (d) {
      const lit = this.glowUp(j.idx, j.glowT);
      if (lit) { this.blip.x = d.x; this.blip.z = d.z; this.blip.color = CSS[j.idx]; this.game.frameBlips.push(this.blip); }
      this.targetRing.set(d.x, d.y + 0.08, d.z, (lit ? 2.6 : 1.6) + Math.sin(this.elapsed * 4) * 0.25);
      this.targetRing.setColor(lit ? COLOURS[j.idx] : 0x334455);
      this.targetRing.setVisible(true);
      if (onFoot && (p.x - d.x) ** 2 + (p.z - d.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'jellyfish-jam-collect', x: d.x, y: 1, z: d.z, r: 4, priority: 6, hold: HOLD_SECS,
          label: lit ? `GLOW CATCH drift ${j.idx + 1}/4 - hold - +${PAY.petty * 2} dollars double` : `Dark drift ${j.idx + 1}/4 - hold - +${PAY.petty} dollars, -${PENALTY}s`,
          act: () => this.collect(),
        });
      }
      this.setHud(`JELLYFISH JAM ${j.idx + 1}/4 - ${Math.ceil(j.t)}s left - ${lit ? 'GLOW UP, double pay' : 'dark, -10s'}${j.surgeActive > 0 ? ' - SURGE!' : ''}`);
    } else {
      this.targetRing.setVisible(false);
      this.setHud(`JELLYFISH JAM ${j.idx + 1}/4 - ${Math.ceil(j.t)}s left`);
    }
    this.updateGuard(dt);
  }

  busy(): boolean { return this.jam !== null; }

  debug() {
    return {
      active: this.jam !== null, visible: this.group.visible,
      collected: this.jam ? this.jam.idx : 0, timeLeft: this.jam ? Math.ceil(this.jam.t) : 0,
      surgeLeft: this.jam ? Math.ceil(this.jam.surgeT) : 0, guard: this.guard !== null, wins: this.wins, open: this.open(),
      glowUp: this.jam ? this.glowUp(this.jam.idx, this.jam.glowT) : this.glowUp(0, this.elapsed), glowIntensity: +this.glowMat.emissiveIntensity.toFixed(2),
    };
  }

  dispose() {
    this.disposed = true;
    this.clearGuard();
    this.jam = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.jellies?.dispose();
    this.startRing.remove(); this.targetRing.remove();
    this.hud?.remove();
    delete (this.game as any).jellyfishJam;
  }
}
