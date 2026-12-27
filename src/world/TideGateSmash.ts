/**
 * S1100 - Tide Gate Smash. Beach at (205, 560), 10:00-18:00. Board a boat
 * for a 4-minute run: ram 4 tide gates in order at over 10 m/s (PAY.petty
 * each, double over 15 m/s, +25% in rising water and +25% while wanted).
 * Slow hits cost 10 s; the tide rises 1 m every minute. Finish: PAY.big.
 * Uses a real Boats boat when one is active, else one merged fallback boat.
 * Perf: one boat mesh, one InstBatch of gate boxes, one ring, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = 205, CZ = 560, FAR = 400, RUN_TIME = 240;
const OPEN_H = 10, CLOSE_H = 18, SMASH_MIN = 10, DOUBLE_MIN = 15;
const GATE_R = 7.5, SLOW_PENALTY = 10;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.getAttribute('position').count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  p.push(tint(flat(g), hex));
}
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _s = new THREE.Vector3();

interface Gate { x: number; z: number; smashed: boolean; }

export class TideGateSmash implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private boatMesh: THREE.Mesh | null = null;
  private gatesBatch: InstBatch | null = null;
  private ring: InstHandle | null = null;
  private flood: InstHandle | null = null;
  private dock: InstHandle | null = null;
  private blip: Blip = { x: CX, z: 630, color: '#2fb8e6', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private gates: Gate[] = [];
  private nextGate = 0;
  private timeLeft = RUN_TIME;
  private elapsed = 0;
  private hitCd = 0;
  private boatX = CX; private boatZ = 595; private boatYaw = 0; private boatSpeed = 0;
  private fallback = false; // true while driving our own merged boat
  private realBoat: any = null;
  private smashed = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).tideGateSmash = this;
    this.group.name = 'tide-gate-smash';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-tide-gate') ?? '{}').best) || 0; } catch { /* first run */ }
    this.findGates();
    this.buildDock();
    this.buildBoat();
    this.buildGates();
    this.ring = inst.add('ring', { x: CX, y: 0.2, z: 630, scale: 8, color: 0x2fb8e6, owner: this.group, visible: false });
    this.flood = inst.add('disc', { x: CX, y: 0.15, z: 630, scale: 1, color: 0x2fb8e6, owner: this.group, visible: false });
    this.dock = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  /** First open-water spot scanning south from z0 at x; fallback fixed list. */
  private findGates() {
    const dx = [0, -26, 26, -14];
    for (let i = 0; i < 4; i++) {
      let found = false;
      try {
        for (let z = 618 + i * 8; z < 940; z += 6) {
          if (this.game.city.isWater(CX + dx[i], z)) { this.gates.push({ x: CX + dx[i], z, smashed: false }); found = true; break; }
        }
      } catch { /* fall through */ }
      if (!found) this.gates.push({ x: CX + dx[i], z: 630 + i * 60, smashed: false });
    }
    if (this.gates.length) this.blip.x = this.gates[0].x, this.blip.z = this.gates[0].z;
  }

  private buildDock() {
    const p: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) part(p, new THREE.BoxGeometry(0.6, 1.6, 0.6), 0x6a4a2a, CX - 4 + i * 2, 0.4, CZ + 3);
    part(p, new THREE.BoxGeometry(10, 0.3, 2.4), 0x8a6a40, CX, 1.2, CZ + 3);
    part(p, new THREE.BoxGeometry(0.5, 3.4, 0.5), 0x3a3f46, CX - 4.5, 1.7, CZ + 4);
    part(p, new THREE.BoxGeometry(0.5, 3.4, 0.5), 0x3a3f46, CX + 4.5, 1.7, CZ + 4);
    part(p, new THREE.BoxGeometry(10, 0.4, 0.5), 0xffd23f, CX, 3.5, CZ + 4);
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildBoat() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(3.2, 1.0, 8), 0xf2f4f6, 0, 0, 0);
    part(p, new THREE.BoxGeometry(3.4, 0.5, 1.2), 0xd8262c, 0, 0.2, 4.3);
    part(p, new THREE.BoxGeometry(2.9, 0.25, 7.4), 0xc9ced3, 0, 0.62, 0);
    part(p, new THREE.BoxGeometry(2.2, 0.9, 2.4), 0x1d2b3d, 0, 1.1, 0.8);
    part(p, new THREE.BoxGeometry(2.0, 0.5, 2.0), 0x2fb8e6, 0, 1.75, 0.8);
    part(p, new THREE.BoxGeometry(1.4, 0.9, 1.0), 0x20252c, 0, 1.0, -3.6);
    part(p, new THREE.BoxGeometry(0.5, 0.9, 0.5), 0x8a8f96, 0, 1.35, -2.6);
    part(p, new THREE.CylinderGeometry(0.16, 0.16, 1.2, 8), 0x15181c, 0, 1.6, 1.6);
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose());
    if (!geo) return;
    this.boatMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.15 }));
    this.boatMesh.castShadow = false;
    this.boatMesh.position.set(this.boatX, -0.6, this.boatZ);
    this.group.add(this.boatMesh);
  }

  private buildGates() {
    this.gatesBatch = inst.batch('box', this.gates.length * 3, { owner: this.group, color: new THREE.Color(0xffd23f) });
    this.gatesBatch.visible = false; // gates are run only; the dock stays
    this.layoutGates();
  }

  private layoutGates() {
    const b = this.gatesBatch; if (!b) return;
    let i = 0;
    for (const g of this.gates) {
      const hide = g.smashed ? 0.001 : 1;
      for (const s of [-1, 1]) {
        _m.compose(_v.set(g.x + s * 5, 2.4, g.z), _q.identity(), _s.set(0.9 * hide, 5.4 * hide, 0.9 * hide));
        b.setMatrixAt(i++, _m);
        b.setColorAt(i - 1, g.smashed ? new THREE.Color(0x555555) : new THREE.Color(0xffd23f));
      }
      _m.compose(_v.set(g.x, 5.2, g.z), _q.identity(), _s.set(10.8 * hide, 0.8 * hide, 0.8 * hide));
      b.setMatrixAt(i++, _m);
      b.setColorAt(i - 1, g.smashed ? new THREE.Color(0x555555) : new THREE.Color(0x2fb8e6));
    }
  }

  private startRun() {
    if (this.active || this.disposed) return;
    const boats: any = this.game.feature?.('Boats');
    this.realBoat = boats?.active ?? null;
    this.fallback = !this.realBoat;
    if (this.fallback) {
      this.boatX = CX; this.boatZ = 595; this.boatYaw = 0; this.boatSpeed = 0;
      try { this.game.player.body.setEnabled(false); } catch { /* body optional */ }
    }
    this.active = true; this.nextGate = 0; this.smashed = 0;
    this.timeLeft = RUN_TIME; this.elapsed = 0; this.hitCd = 0;
    for (const g of this.gates) g.smashed = false;
    if (this.gatesBatch) this.gatesBatch.visible = true;
    this.layoutGates();
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-gate-smash', text: 'Ram 4 tide gates at speed' });
    this.game.hud.toast('TIDE GATE SMASH', 'Ram each gate over 10 m/s - faster pays more');
  }

  private endRun(won: boolean) {
    if (!this.active) return;
    this.active = false;
    if (this.gatesBatch) this.gatesBatch.visible = false;
    if (this.fallback) { try { this.game.player.body.setEnabled(true); } catch { /* body optional */ } }
    this.fallback = false; this.realBoat = null;
    if (won) {
      const pay = PAY.big;
      this.game.bus.emit('cash', { amount: pay, reason: 'tide gate smash' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tide-gate-smash' });
      this.game.hud.toast('STREET FLOODED', `+${pay} dollars - all 4 gates smashed`);
      if (this.smashed > this.best) {
        this.best = this.smashed;
        try { localStorage.setItem('havocbay-tide-gate', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tide-gate-smash' });
    }
    this.setHud('');
  }

  busy() { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private boatState(): { x: number; z: number; yaw: number; speed: number } {
    const rb = this.game.feature?.('Boats') as any;
    const b = rb?.active ?? this.realBoat;
    if (b?.position) return { x: b.position.x, z: b.position.z, yaw: b.yaw ?? 0, speed: Math.abs(b.speed ?? 0) };
    return { x: this.boatX, z: this.boatZ, yaw: this.boatYaw, speed: this.boatSpeed };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < FAR * FAR;
    this.group.visible = near;
    this.visible = near;
    if (!near) { if (this.active) this.endRun(false); this.setHud(''); return; }
    const open = this.isOpen();
    if (!this.active) {
      if (this.boatMesh) this.boatMesh.visible = false;
      if (this.gatesBatch) this.gatesBatch.visible = false;
      this.ring?.setVisible(false); this.flood?.setVisible(false);
      if (this.dock) this.dock.setColor(open ? 0xffd23f : 0x777777);
      this.setHud('');
      if (open) {
        const p = this.game.player.position;
        if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
          (this.game as any).interact?.offer({
            id: 'tide-gate-smash', x: CX, y: 1, z: CZ, r: 8, priority: 3,
            label: 'Tide Gate Smash - 4 gates, 4 minutes',
            act: () => this.startRun(),
          });
        }
      }
      return;
    }
    // ---- active run ----
    if (this.gatesBatch && !this.gatesBatch.visible) this.gatesBatch.visible = true;
    this.elapsed += dt; this.timeLeft -= dt; this.hitCd -= dt;
    const tide = Math.floor(this.elapsed / 60);
    if (this.fallback) {
      const inp = this.game.input;
      const thr = inp.axis('KeyS', 'KeyW');
      const steer = inp.axis('KeyA', 'KeyD');
      const boost = inp.down('ShiftLeft');
      this.boatSpeed += (thr * (boost ? 20 : 14) - this.boatSpeed * 0.45) * dt;
      if (inp.down('Space')) this.boatSpeed *= Math.max(0, 1 - 3 * dt);
      this.boatSpeed = THREE.MathUtils.clamp(this.boatSpeed, -6, boost ? 22 : 19);
      if (Math.abs(this.boatSpeed) > 0.3) this.boatYaw += steer * dt * (this.boatSpeed > 0 ? 1 : -1) * Math.min(1.2, Math.abs(this.boatSpeed) / 8) * 1.4;
      this.boatX += Math.sin(this.boatYaw) * this.boatSpeed * dt;
      this.boatZ += Math.cos(this.boatYaw) * this.boatSpeed * dt;
      if (this.boatMesh) {
        this.boatMesh.visible = true;
        this.boatMesh.position.set(this.boatX, -0.6 + Math.sin(this.game.time * 1.7) * 0.08, this.boatZ);
        this.boatMesh.rotation.set(Math.sin(this.game.time * 1.3) * 0.03, this.boatYaw, 0);
      }
      const p = this.game.player;
      p.position.set(this.boatX, 1.1, this.boatZ);
      p.velocity.set(0, 0, 0); p.facing = this.boatYaw;
    } else if (this.boatMesh) this.boatMesh.visible = false;
    const st = this.boatState();
    const gate = this.gates[this.nextGate];
    if (gate) {
      this.blip.x = gate.x; this.blip.z = gate.z;
      this.game.frameBlips.push(this.blip);
      this.ring?.set(gate.x, 0.2, gate.z, 8 + Math.sin(this.game.time * 4) * 0.6);
      this.ring?.setVisible(true);
      const d = Math.hypot(st.x - gate.x, st.z - gate.z);
      if (d < GATE_R && this.hitCd <= 0) {
        this.hitCd = 2;
        if (st.speed >= SMASH_MIN) this.smashGate(st.speed, tide);
        else {
          this.timeLeft -= SLOW_PENALTY;
          this.game.hud.toast('TOO SLOW', `Under 10 m/s - minus ${SLOW_PENALTY} seconds`);
          this.game.shake = Math.max(this.game.shake, 0.04);
        }
      }
    }
    if (this.flood) {
      this.flood.setVisible(this.smashed > 0);
      if (this.smashed > 0) {
        const last = this.gates[this.smashed - 1];
        this.flood.set(last.x, 0.15, last.z, 4 + tide * 3 + Math.sin(this.game.time * 2) * 0.5);
      }
    }
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`TIDE GATE ${this.nextGate + 1}/4  ${mm}:${String(ss).padStart(2, '0')}  SPD ${st.speed.toFixed(0)} m/s  TIDE +${tide} m`);
    if (this.timeLeft <= 0) this.endRun(false);
  }

  private smashGate(speed: number, tide: number) {
    const gate = this.gates[this.nextGate];
    if (!gate) return;
    gate.smashed = true;
    this.smashed++; this.nextGate++;
    let pay: number = PAY.petty;
    let label = 'GATE SMASHED';
    if (speed > DOUBLE_MIN) { pay *= 2; label = 'DOUBLE SMASH'; }
    const rising = tide >= 1;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    if (rising) { pay = Math.round(pay * 1.25); label += ' +TIDE'; }
    if (wanted) { pay = Math.round(pay * 1.25); label += ' +WANTED'; }
    this.game.bus.emit('cash', { amount: pay, reason: 'tide gate smash' });
    this.game.hud.toast(label, `+${pay} dollars at ${speed.toFixed(0)} m/s`);
    this.game.shake = Math.max(this.game.shake, 0.08);
    try { this.game.wanted?.addHeat(15); } catch { /* wanted optional */ }
    this.layoutGates();
    if (this.nextGate >= this.gates.length) this.endRun(true);
  }

  debug() {
    return { active: this.active, visible: this.visible, gates: this.gates.length, nextGate: this.nextGate, smashed: this.smashed, timeLeft: +this.timeLeft.toFixed(1), open: this.isOpen() };
  }

  dispose() {
    this.disposed = true;
    this.endRun(false);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.gatesBatch?.dispose();
    this.ring?.remove(); this.flood?.remove(); this.dock?.remove();
    this.hud?.remove();
    delete (this.game as any).tideGateSmash;
  }
}
