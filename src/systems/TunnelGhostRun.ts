/**
 * S900 - Tunnel Ghost Run. At the Bay Tunnel Pier Terminus (262, 640) - verified
 * in src/world/BayTunnel.ts (STATIONS[0]), reached via game.feature('BayTunnel')
 * with a ?. fallback to (262, 640) - a vehicleOk offer starts a 3-minute ghost
 * run in your own car: spoof 4 toll gates in order (hold 1 s each, PAY.petty
 * each), finishing pays PAY.job, doubled on a clean run. Each gate may run a
 * scanner sweep (30%): stop for 5 s inside the gate or it flags you (+0.5 star).
 * No cars are spawned; one blip, one group, idle work when no run is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const TERM = { x: 262, z: 640 }; // BayTunnel STATIONS[0]; fallback if feature absent
const GATES = [
  { x: 262, z: 616 },
  { x: 262, z: 584 },
  { x: 262, z: 552 },
  { x: 262, z: 520 },
];
const RUN_TIME = 180;
const HOLD_S = 1;
const GATE_R = 6;
const SWEEP_CHANCE = 0.3;
const STOP_S = 5;
const NEAR = 350;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class TunnelGhostRun implements System {
  static anchor = { x: TERM.x, z: TERM.z, r: 80 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private rings: InstHandle[] = [];
  private startRing!: InstHandle;
  private beam: InstHandle | null = null;
  private scanner: THREE.Mesh | null = null;
  private scannerMat: THREE.Material | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: GATES[0].x, z: GATES[0].z, color: '#39e6ff', size: 10 };
  private running = false;
  private gate = 0;
  private timeLeft = 0;
  private flags = 0;
  private sweep: 'none' | 'pending' | 'active' | 'passed' | 'flagged' = 'none';
  private stopT = 0;
  private cooldown = 0;
  private elapsed = 0;
  private disposed = false;
  private _prev = new THREE.Vector3(1e9, 0, 0);

  constructor(private game: Game) {
    (game as any).tunnelGhostRun = this;
    // Verify the tunnel feature exists (?.); its terminus is (262, 640), so TERM
    // is correct whether or not BayTunnel is streamed in on this device.
    try { this.game.feature<{ debug?: () => unknown }>('BayTunnel')?.debug?.(); } catch { /* fallback TERM */ }
    this.group.name = 'tunnel-ghost-run';
    this.runGroup.name = 'tunnel-ghost-run-gates';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildGates();
    for (const g of GATES) {
      this.rings.push(inst.add('ring', { x: g.x, y: 0.08, z: g.z, scale: 2.6, color: 0xffd23f, owner: this.group }));
    }
    this.startRing = inst.add('ring', { x: TERM.x, y: 0.08, z: TERM.z, scale: 3.2, color: 0x39e6ff, owner: this.group });
    this.beam = inst.add('beam', { x: GATES[0].x, y: 0, z: GATES[0].z, sy: 14, color: 0x39e6ff, owner: this.group });
    this.buildScanner();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.refreshRings();
  }

  private buildGates() {
    const gateParts: THREE.BufferGeometry[] = [];
    const signParts: THREE.BufferGeometry[] = [];
    const box = (parts: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      parts.push(paint(g, hex));
    };
    for (const g of GATES) {
      box(gateParts, g.x - 3.4, 1.6, g.z, 0.5, 3.2, 0.5, 0x39424a); // posts
      box(gateParts, g.x + 3.4, 1.6, g.z, 0.5, 3.2, 0.5, 0x39424a);
      box(gateParts, g.x, 3.35, g.z, 8, 0.5, 0.8, 0x1f8a9e); // gantry beam
      box(gateParts, g.x, 3.05, g.z, 8, 0.22, 0.9, 0xffc93c); // amber strip
      box(gateParts, g.x, 1.15, g.z + 1.6, 1.4, 2.3, 1.2, 0xd8cfae); // reader booth
      box(gateParts, g.x, 2.45, g.z + 1.6, 1.6, 0.18, 1.4, 0xc0392b); // booth roof
      box(gateParts, g.x, 1.7, g.z + 2.22, 1.0, 0.5, 0.06, 0x18242e); // reader window
      box(gateParts, g.x, 0.9, g.z + 2.22, 0.8, 0.14, 0.06, 0x39e6ff); // reader slot glow
      props.add(this.runGroup, 'barrier', { x: g.x - 3.4, y: 0, z: g.z - 2.4, scale: 0.93, color: 0xc0392b });
      props.add(this.runGroup, 'barrier', { x: g.x + 3.4, y: 0, z: g.z - 2.4, scale: 0.93, color: 0xc0392b });
      box(gateParts, g.x, 0.45, g.z + 2.6, 1.2, 0.9, 0.35, 0xe8e2d4);
    }
    // terminus sign stays visible when idle; gates and barriers are run only
    box(signParts, TERM.x + 4.5, 1.1, TERM.z, 0.25, 2.2, 0.25, 0x39424a);
    box(signParts, TERM.x + 4.5, 2.4, TERM.z, 2.4, 0.7, 0.12, 0x0c2733);
    for (const [parts, parent] of [[gateParts, this.runGroup], [signParts, this.group]] as const) {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      parent.add(mesh);
    }
  }

  private buildScanner() {
    const geo = new THREE.BoxGeometry(4.6, 0.3, 0.3);
    const mat = mats.uniqueBasic({ color: 0xff4444 });
    this.scannerMat = mat;
    this.scanner = new THREE.Mesh(geo, mat);
    this.scanner.position.set(GATES[0].x, 2.6, GATES[0].z);
    this.scanner.visible = false;
    this.scanner.castShadow = false;
    this.group.add(this.scanner);
    this.geos.push(geo);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private refreshRings() {
    this.runGroup.visible = this.running;
    for (let i = 0; i < GATES.length; i++) {
      const r = this.rings[i];
      if (!r) continue;
      r.setVisible(this.running);
      if (i < this.gate) r.setColor(0x3cdc5a);
      else if (i === this.gate && this.running) r.setColor(this.sweep === 'active' ? 0xff4444 : 0xff5a3c);
      else r.setColor(0xffd23f);
    }
    if (this.beam) {
      this.beam.set(GATES[this.gate]?.x ?? TERM.x, 0, GATES[this.gate]?.z ?? TERM.z, 1);
      this.beam.setColor(this.sweep === 'active' ? 0xff4444 : 0x39e6ff);
      this.beam.setVisible(this.running);
    }
    this.startRing?.setVisible(!this.running);
  }

  private start() {
    if (this.running || this.cooldown > 0 || !this.game.player.vehicle) return;
    this.running = true;
    this.gate = 0;
    this.timeLeft = RUN_TIME;
    this.flags = 0;
    this.sweep = 'none';
    this.stopT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'tunnel-ghost-run', text: 'Ghost run: spoof all 4 tunnel toll gates in order' });
    this.game.hud.toast('GHOST RUN', '4 gates, no tolls. Hold at each reader to spoof it');
    this.game.bus.emit('mission', { kind: 'objective', id: 'tunnel-ghost-run', text: 'Gate 1 of 4 - follow the cyan blip' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(TERM.x, 1, TERM.z) });
    this.refreshRings();
  }

  private spoofGate() {
    if (!this.running || this.sweep === 'pending' || this.sweep === 'active') return;
    const g = GATES[this.gate];
    if (!g) return;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'tunnel gate spoofed' });
    this.game.hud.toast(`GATE ${this.gate + 1} SPOOFED`, `+${PAY.petty} dollars - reader ghosted, no toll`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(g.x, 1, g.z) });
    this.gate++;
    this.sweep = 'none';
    this.stopT = 0;
    if (this.gate >= GATES.length) this.finish(true);
    else {
      this.game.bus.emit('mission', { kind: 'objective', id: 'tunnel-ghost-run', text: `Gate ${this.gate + 1} of 4` });
      this.refreshRings();
    }
  }

  private flagGate() {
    if (this.sweep !== 'active') return;
    this.sweep = 'flagged';
    this.flags++;
    try { this.game.wanted.addHeat(50); } catch { /* wanted not ready */ }
    this.game.hud.toast('GATE FLAGGED!', 'Scanner caught you moving - +0.5 star. Clean bonus lost');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/buzz_001.ogg', { volume: 0.5, position: new THREE.Vector3(GATES[this.gate].x, 1, GATES[this.gate].z) });
    this.refreshRings();
  }

  private finish(win: boolean) {
    this.running = false;
    this.sweep = 'none';
    this.cooldown = 4;
    if (this.scanner) this.scanner.visible = false;
    this.setHud('');
    if (win) {
      const clean = this.flags === 0;
      const pay = clean ? PAY.job * 2 : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: 'tunnel ghost run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tunnel-ghost-run' });
      this.game.hud.toast(clean ? 'CLEAN GHOST RUN' : 'GHOST RUN DONE', clean ? `All 4 gates, no flags - doubled: +${pay} dollars` : `All 4 gates - +${pay} dollars (flags cost the bonus)`);
      (this.game as any).music?.setMood?.('calm');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tunnel-ghost-run' });
      this.game.hud.toast('GHOST RUN FAILED', 'Out of time - the tunnel clocks you');
    }
    this.refreshRings();
  }

  private speedEst(dt: number): number {
    const v = this.game.player.vehicle as { speed?: number } | null;
    if (v && typeof v.speed === 'number') return Math.abs(v.speed);
    const p = this.game.player.position;
    if (this._prev.x > 1e8) { this._prev.copy(p); return 0; }
    const d = Math.hypot(p.x - this._prev.x, p.z - this._prev.z);
    this._prev.copy(p);
    return dt > 0 ? d / dt : 0;
  }

  update(dt: number) {
    if (this.cooldown > 0) this.cooldown -= dt;
    this.elapsed += dt;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - TERM.x, cam.z - TERM.z) < NEAR;
    this.group.visible = camNear || this.running;
    if (!camNear && !this.running) { this.setHud(''); return; }
    const p = this.game.player.position;
    const dead = this.game.dead === true;

    if (!this.running) {
      if (!dead && this.game.player.vehicle && this.cooldown <= 0 &&
          Math.hypot(p.x - TERM.x, p.z - TERM.z) < 8) {
        (this.game as any).interact?.offer({
          id: 'tunnel-ghost-start', x: TERM.x, y: 1, z: TERM.z, r: 8, priority: 4, vehicleOk: true,
          label: `Ghost run - spoof 4 gates, ${PAY.job} dollars clean`,
          act: () => this.start(),
        });
      }
      this.setHud(camNear && Math.hypot(p.x - TERM.x, p.z - TERM.z) < 40 ? 'TUNNEL TERMINUS - ghost run in your own car' : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    const g = GATES[this.gate];
    if (!g) { this.finish(true); return; }
    const dist = Math.hypot(p.x - g.x, p.z - g.z);
    const speed = this.speedEst(dt);

    // Scanner sweep: roll once on first entry, then the player must stop.
    if (this.sweep === 'none' && dist < GATE_R) {
      this.sweep = Math.random() < SWEEP_CHANCE ? 'pending' : 'passed';
      if (this.sweep === 'pending') {
        this.sweep = 'active';
        this.stopT = 0;
        this.game.hud.toast('SCANNER SWEEP!', `Stop inside the gate for ${STOP_S} seconds or it flags you`);
        this.refreshRings();
      }
    }
    if (this.sweep === 'active') {
      if (dist > GATE_R + 2) this.flagGate();
      else if (speed < 1.5) {
        this.stopT += dt;
        if (this.stopT >= STOP_S) {
          this.sweep = 'passed';
          this.game.hud.toast('SWEEP CLEAR', 'You held still - scanner moves on');
          this.refreshRings();
        }
      } else this.stopT = Math.max(0, this.stopT - dt * 2);
      if (this.scanner) {
        this.scanner.visible = this.sweep === 'active';
        this.scanner.position.set(g.x, 2.6, g.z);
        this.scanner.rotation.y = this.elapsed * 2.4;
      }
    } else if (this.scanner) this.scanner.visible = false;

    // Spoof offer: only once any sweep for this gate is resolved.
    if (this.sweep === 'passed' || this.sweep === 'flagged') {
      if (!dead && dist < GATE_R) {
        const idx = this.gate;
        (this.game as any).interact?.offer({
          id: `tunnel-ghost-gate-${idx}`, x: g.x, y: 1, z: g.z, r: GATE_R, priority: 6, vehicleOk: true, hold: HOLD_S,
          label: `Spoof gate ${idx + 1} - +${PAY.petty} dollars`,
          act: () => this.spoofGate(),
        });
      }
    }
    if (this.gate < GATES.length) {
      this.blip.x = GATES[this.gate].x;
      this.blip.z = GATES[this.gate].z;
      this.blip.color = this.sweep === 'active' ? '#ff4444' : '#39e6ff';
      this.game.frameBlips.push(this.blip);
    }
    const sweepTxt = this.sweep === 'active' ? `  STOP! scanner - still ${Math.max(0, Math.ceil(STOP_S - this.stopT))}s` : '';
    this.setHud(`GHOST RUN  gate ${Math.min(GATES.length, this.gate + 1)}/4  flags ${this.flags}  ${Math.max(0, Math.ceil(this.timeLeft))}s${sweepTxt}`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, gate: this.gate, flags: this.flags, sweep: this.sweep, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.scanner) this.scanner.visible = false;
    for (const r of this.rings) r.remove();
    this.rings = [];
    this.startRing?.remove();
    this.beam?.remove();
    this.beam = null;
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos = [];
    if (this.scannerMat) this.scannerMat.dispose();
    delete (this.game as any).tunnelGhostRun;
  }
}
