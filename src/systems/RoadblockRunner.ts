/**
 * S732 - Roadblock Runner: weave, brake, lose the spike strip.
 * At 2+ stars the nearest real roadblock (game.roadblocks, if any) is blipped;
 * otherwise the nearest road line ahead of the player is. Near it, an offer
 * starts a 3-minute run: 4 barricades in order, hold to work 1 s to weave
 * through each (+PAY.petty, -50 heat). 35% of barricades hide a spike strip:
 * driving over it costs 10 s and a PAY.petty tyre fee; hold to work 1 s to
 * lift it first and pay nothing. Finish all 4 for PAY.job.
 * PursuitTiers has no roadblock/spike API (verified), so it is only probed
 * with ?. for its debug() state. One blip, 1 Hz start-point poll.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { City } from '../world/City';

const HOME_X = -41, HOME_Z = -41; // show-spot dressing pad
const RUN_SECONDS = 180;
const COUNT = 4;
const SPACING = 45;
const SPIKE_CHANCE = 0.35;
const NEAR = 320;

interface Gate {
  x: number; z: number; axis: 'x' | 'z';
  spike: boolean; spiked: boolean; done: boolean;
  mesh: THREE.Mesh; strip: THREE.Mesh;
}

export class RoadblockRunner implements System {
  static anchor = { x: -41, z: -82, r: 350 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private startRing!: InstHandle;
  private startBeam!: InstHandle;
  private gateRing!: InstHandle;
  private gateBeam!: InstHandle;
  private blip: Blip = { x: HOME_X, z: HOME_Z, color: '#ff9a1f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private index = 0;
  private timeLeft = 0;
  private runs = 0;
  private gates: Gate[] = [];
  private start: { x: number; z: number } | null = null;
  private poll = 0;
  private barrierGeo: THREE.BufferGeometry | null = null;
  private stripGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).roadblockRunner = this;
    this.group.name = 'roadblock-runner';
    this.game.gfx.scene.add(this.group);
    this.buildHome();
    this.homeRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 1.5, color: 0xff9a1f, owner: this.group }); // 3 m ring on the plaza at (-41, -41)
    this.startRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 3.2, color: 0xff3344, owner: this.group, visible: false });
    this.startBeam = inst.add('beam', { x: HOME_X, y: 0, z: HOME_Z, sx: 0.6, sy: 9, sz: 0.6, color: 0xff3344, owner: this.group, visible: false });
    this.gateRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.gateBeam = inst.add('beam', { x: HOME_X, y: 0, z: HOME_Z, sx: 0.5, sy: 9, sz: 0.5, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'Busted - run over'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'roadblock', name: 'ROADBLOCK RUNNER', glyph: 'R', bg: '#5a1016',
        rows: () => [
          { t: 'Roadblock Runner', s: this.running ? `Barricade ${this.index + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : (this.game.wanted?.level ?? 0) >= 2 ? 'Blipped roadblock ready - go weave' : 'Needs 2 stars', c: '#ff9a1f' },
          { t: 'Start a run', s: this.running ? 'Run live' : `4 barricades - finish pays ${PAY.job} dollars`, act: () => { if (!this.running && this.start) this.startRun(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildHome() {
    // Static dressing at the show pad: striped barricade + cones, one merged mesh per material.
    const orange: THREE.BufferGeometry[] = []; const dark: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    add(orange, HOME_X, 0.75, HOME_Z, 5.4, 0.45, 0.3);
    add(orange, HOME_X, 0.35, HOME_Z, 0.25, 0.7, 0.25); add(orange, HOME_X + 2.5, 0.35, HOME_Z, 0.25, 0.7, 0.25); add(orange, HOME_X - 2.5, 0.35, HOME_Z, 0.25, 0.7, 0.25);
    for (let i = 0; i < 4; i++) add(dark, HOME_X - 2.1 + i * 1.4, 0.75, HOME_Z, 0.6, 0.46, 0.32);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
    };
    mk(orange, mats.std({ color: 0xff6a1a, roughness: 0.7 }));
    mk(dark, mats.std({ color: 0x22242a, roughness: 0.6 }));
  }

  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }

  /** Nearest real roadblock (Roadblocks.blocks: cx/cz), else nearest road line. */
  private findStart(): { x: number; z: number } | null {
    const p = this.game.player.position;
    try {
      const blocks = ((this.game as any).roadblocks?.blocks ?? []) as { cx: number; cz: number }[];
      let best: { cx: number; cz: number } | null = null; let bd = 1e9;
      for (const b of blocks) { const d = (b.cx - p.x) ** 2 + (b.cz - p.z) ** 2; if (d < bd) { bd = d; best = b; } }
      if (best && bd < 900 * 900) return { x: best.cx, z: best.cz };
    } catch { /* roadblocks optional */ }
    // Nearest road line: whichever grid line (x or z) the player is closest to.
    const rx = City.snapRoad(p.x), rz = City.snapRoad(p.z);
    const dx = Math.abs(p.x - rx), dz = Math.abs(p.z - rz);
    let x = dx < dz ? rx : p.x, z = dx < dz ? p.z : rz;
    if (this.game.city?.isWater?.(x, z)) return null;
    return { x, z };
  }

  private startRun() {
    if (this.disposed || this.running || this.game.dead || !this.start) return;
    const p = this.game.player.position;
    const s = this.start;
    // Travel along the dominant axis from player to start; fall back to road axis.
    const axis: 'x' | 'z' = Math.abs(s.x - p.x) >= Math.abs(s.z - p.z) ? 'x' : 'z';
    const dir: 1 | -1 = axis === 'x' ? (s.x - p.x >= 0 ? 1 : -1) : (s.z - p.z >= 0 ? 1 : -1);
    const roadLine = axis === 'x' ? City.snapRoad(s.z) : City.snapRoad(s.x);
    const base = axis === 'x' ? s.x : s.z;
    this.clearGates();
    this.gates = [];
    for (let i = 0; i < COUNT; i++) {
      const along = base + dir * (12 + i * SPACING);
      const x = axis === 'x' ? along : roadLine;
      const z = axis === 'x' ? roadLine : along;
      const mesh = new THREE.Mesh(this.barrierGeo!, mats.std({ color: 0xff6a1a, roughness: 0.7 }));
      mesh.position.set(x, 0, z); mesh.rotation.y = axis === 'x' ? 0 : Math.PI / 2; mesh.castShadow = false;
      const strip = new THREE.Mesh(this.stripGeo!, mats.std({ color: 0x2a2d31, roughness: 0.5, metalness: 0.6 }));
      strip.position.set(x, 0.08, z); strip.rotation.y = axis === 'x' ? 0 : Math.PI / 2;
      strip.visible = Math.random() < SPIKE_CHANCE;
      this.group.add(mesh); this.group.add(strip);
      this.gates.push({ x, z, axis, spike: strip.visible, spiked: false, done: false, mesh, strip });
    }
    this.running = true; this.index = 0; this.timeLeft = RUN_SECONDS;
    this.game.bus.emit('mission', { kind: 'start', id: 'roadblock-runner', text: 'Weave 4 barricades - lose the heat' });
    this.game.hud.toast('ROADBLOCK RUNNER', `4 barricades in 3 minutes - finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private clearGates() {
    for (const g of this.gates) { this.group.remove(g.mesh); this.group.remove(g.strip); }
    this.gates = [];
  }

  private weave() {
    const g = this.gates[this.index]; if (!g || g.done) return;
    g.done = true; g.mesh.visible = false; g.strip.visible = false;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'roadblock weave' });
    this.addHeat(-50);
    this.game.hud.toast(`BARRICADE ${this.index + 1}/${COUNT}`, `+${PAY.petty} dollars - heat -0.5 star`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.index++;
    if (this.index >= COUNT) this.finishRun();
  }

  private liftStrip() {
    const g = this.gates[this.index]; if (!g || !g.spike) return;
    g.spike = false; g.strip.visible = false;
    this.game.hud.toast('STRIP LIFTED', 'No tyre damage - weave through');
  }

  private hitStrip() {
    const g = this.gates[this.index]; if (!g || !g.spike || g.spiked) return;
    g.spiked = true; g.spike = false; g.strip.visible = false;
    this.timeLeft -= 10;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'spike strip tyre fee' });
    this.game.hud.toast('TYRE SHREDDED', `-10 seconds and a ${PAY.petty} dollar tyre fee`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private finishRun() {
    this.runs++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'roadblock run complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'roadblock-runner', text: `All 4 barricades woven - +${PAY.job} dollars` });
    this.game.hud.toast('RUN COMPLETE!', `All 4 barricades - +${PAY.job} dollars`);
    this.endRun(true);
  }

  private endRun(ok = false, why = '') {
    if (!this.running) return;
    this.running = false;
    this.clearGates();
    this.startRing.setVisible(false); this.startBeam.setVisible(false);
    this.gateRing.setVisible(false); this.gateBeam.setVisible(false);
    this.setHud('');
    if (!ok && why) this.game.hud.toast('RUN OVER', why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'roadblock-runner', text: `Time up on barricade ${this.index + 1}/${COUNT}` });
    this.game.hud.toast('TIME UP', `Out of time on barricade ${this.index + 1} of ${COUNT}`);
    this.endRun(false);
  }

  private ensureGeos() {
    if (this.barrierGeo && this.stripGeo) return;
    const parts: THREE.BufferGeometry[] = [];
    const add = (x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    add(0, 0.75, 0, 6, 0.45, 0.3);
    add(-2.8, 0.35, 0, 0.25, 0.7, 0.25); add(2.8, 0.35, 0, 0.25, 0.7, 0.25); add(0, 0.35, 0, 0.25, 0.7, 0.25);
    this.barrierGeo = mergeGeometries(parts, false) ?? null;
    parts.forEach((g) => g.dispose());
    const sp: THREE.BufferGeometry[] = [];
    const sg = new THREE.BoxGeometry(6, 0.08, 0.7).toNonIndexed(); sp.push(sg);
    for (let i = 0; i < 6; i++) { const t = new THREE.BoxGeometry(0.5, 0.1, 0.12).toNonIndexed(); t.translate(-2.5 + i, 0.06, 0); sp.push(t); }
    this.stripGeo = mergeGeometries(sp, false) ?? null;
    sp.forEach((g) => g.dispose());
  }

  update(dt: number) {
    if (this.disposed) return;
    this.ensureGeos();
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - HOME_X, cam.z - HOME_Z) < NEAR || this.running;
    this.group.visible = camNear;
    this.homeRing.setVisible(camNear);
    if (!camNear && !this.running) return;
    this.poll -= dt;
    if (this.poll <= 0) {
      this.poll = 1;
      if (!this.running) {
        this.start = this.wantedLevel() >= 2 && !this.game.dead ? this.findStart() : null;
        // Probe PursuitTiers (no roadblock/spike API) so a missing/streamed-out tier is harmless.
        try { const pt = this.game.feature?.('PursuitTiers') as { debug?: () => unknown } | undefined; if (pt && typeof pt.debug === 'function') pt.debug(); } catch { /* optional */ }
      }
    }
    if (!this.running) {
      if (this.start && this.wantedLevel() >= 2) {
        this.blip.x = this.start.x; this.blip.z = this.start.z; this.blip.color = '#ff3344'; this.blip.size = 9;
        this.game.frameBlips.push(this.blip);
        this.startRing.setVisible(false); this.startBeam.setVisible(false); // idle: no road ring until a run starts
        const p = this.game.player.position;
        if (!this.game.dead && (p.x - this.start.x) ** 2 + (p.z - this.start.z) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'roadblock-runner-start', x: this.start.x, y: 1, z: this.start.z, r: 6, priority: 4, vehicleOk: true,
            label: `Roadblock Runner - 4 barricades, finish pays ${PAY.job} dollars`,
            act: () => this.startRun(),
          });
        }
      } else {
        this.startRing.setVisible(false); this.startBeam.setVisible(false);
      }
      this.setHud(this.wantedLevel() >= 2 && !this.start ? 'ROADBLOCK RUNNER - no clear roadblock nearby' : '');
      return;
    }
    // Live run.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    if (this.start) { // big start ring only while a run is on; endRun() hides it again
      this.startRing.set(this.start.x, 0.06, this.start.z, 4.5);
      this.startBeam.set(this.start.x, 0, this.start.z, 1);
      this.startRing.setVisible(true); this.startBeam.setVisible(true);
    } else { this.startRing.setVisible(false); this.startBeam.setVisible(false); }
    const g = this.gates[this.index];
    if (!g) { this.endRun(false, 'Run over'); return; }
    this.blip.x = g.x; this.blip.z = g.z; this.blip.color = g.spike ? '#ffd23a' : '#ffd23f'; this.blip.size = 9;
    this.game.frameBlips.push(this.blip);
    this.gateRing.set(g.x, 0.06, g.z, 3 + Math.sin(this.game.time * 5) * 0.3);
    this.gateBeam.set(g.x, 0, g.z, 1);
    this.gateRing.setVisible(true); this.gateBeam.setVisible(true);
    const p = this.game.player.position;
    const near = (p.x - g.x) ** 2 + (p.z - g.z) ** 2 < 25;
    // Driving over a live strip pops the tyre; braking / lifting first avoids it.
    const v = this.game.player.vehicle;
    if (v && !v.destroyed && !g.spiked && g.spike && Math.abs(v.speed) > 3 && Math.hypot(p.x - g.x, p.z - g.z) < 2.5) this.hitStrip();
    if (!this.game.dead && near) {
      if (g.spike && !g.spiked) {
        (this.game as any).interact?.offer({
          id: 'roadblock-runner-lift', x: g.x, y: 1, z: g.z, r: 5, priority: 5, hold: 1, vehicleOk: true,
          label: `Lift spike strip - hold to work, barricade ${this.index + 1}/${COUNT}`,
          act: () => this.liftStrip(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'roadblock-runner-weave', x: g.x, y: 1, z: g.z, r: 5, priority: 5, hold: 1, vehicleOk: true,
          label: `Weave barricade ${this.index + 1}/${COUNT} - hold to work, +${PAY.petty} dollars, heat -0.5 star`,
          act: () => this.weave(),
        });
      }
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`BARRICADE ${this.index + 1}/${COUNT}${g.spike ? ' - SPIKE STRIP!' : ''} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - g.x, p.z - g.z))}m - heat ${this.game.wanted?.heat ?? 0}`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      index: this.index, gates: this.gates.length, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      runs: this.runs, wanted: this.wantedLevel(), startX: this.start?.x ?? null, startZ: this.start?.z ?? null,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearGates();
    try { this.homeRing.remove(); this.startRing.remove(); this.startBeam.remove(); this.gateRing.remove(); this.gateBeam.remove(); } catch { /* already gone */ }
    this.barrierGeo?.dispose(); this.stripGeo?.dispose(); this.barrierGeo = null; this.stripGeo = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).roadblockRunner;
  }
}
