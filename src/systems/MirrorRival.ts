import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -246, CZ = -328;
const SIDE_X = CX + 14;
const START = { x: CX, z: CZ - 52 };
const NEAR = 300;
const RUN_S = 240, OPEN_H = 14, CLOSE_H = 20, DELAY = 0.4, GATE_R = 4.6;
const GATES = [-40, -20, 0, 20, 40].map((dz) => ({ x: CX, z: CZ + dz }));
const OK_URL = '/assets/audio/kenney-interface-sounds/success_001.ogg';
const BAD_URL = '/assets/audio/kenney-interface-sounds/error_001.ogg';
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _pos = new THREE.Vector3();
const _rp = new THREE.Vector3();

interface Sample { t: number; steer: number; throttle: number }

export class MirrorRival implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private gates!: InstBatch;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private blip: Blip = { x: CX, z: GATES[0].z, color: '#ff2fd6', size: 10 };
  private gate = 0; // player's next gate
  private rivalGate = 0; // rival's own next gate, independent of the player's
  private claims: number[] = [0, 0, 0, 0, 0]; // 0 unclaimed, 1 player, 2 rival
  private playerClaims = 0;
  private rivalClaims = 0;
  private left = 0;
  private active = false;
  private rival: Vehicle | null = null;
  private spawnedPlayer: Vehicle | null = null;
  private samples: Sample[] = [];
  private synced = false;
  private wasSynced = false;
  private breaks = 0;
  private paidGates = 0;
  private hitCool = 0;
  private syncAcc = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastGateState = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private fallback: THREE.Group | null = null;
  private fx = START.x;
  private fz = START.z;
  private fHead = 0;
  private fSpeed = 0;

  constructor(private game: Game) {
    (game as any).mirrorRival = this;
    this.group.name = 'mirror-rival';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'gantry', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'MIRROR DUEL', color: 0xff2fd6 });
    props.add(this.group, 'neon', { x: SIDE_X, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'MIRROR', color: 0xff2fd6 });
    props.add(this.group, 'cones', { x: SIDE_X, z: CZ - 32, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'cones', { x: SIDE_X, z: CZ + 32, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'crates', { x: SIDE_X, z: CZ + 41, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'lamp', { x: SIDE_X, z: CZ + 41 });
    this.startRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 3, color: 0xff2fd6, owner: this.group });
    this.gates = inst.batch('hoop', GATES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 3.4, 3.4) });
    this.refreshGates(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffb3e8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'mirror-rival', name: 'MIRROR RIVAL', glyph: 'M', bg: '#7a0e54',
        rows: () => [{ t: 'Mirror Rival', s: this.active ? `You ${this.playerClaims} - Mirror ${this.rivalClaims} - ${Math.ceil(this.left)}s left` : 'First car through a gate banks it; the rival copies your steering 0.4 s late', c: '#ffb3e8' },
          { t: 'Start the duel', s: `${PAY.job} per gate won, ${PAY.gig} for 3 gates`, act: () => this.start() }],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private refreshGates(force = false) {
    const sig = `${this.gate}|${this.rivalGate}|${this.claims.join('')}`;
    if (!force && this.lastGateState === sig) return;
    this.lastGateState = sig;
    for (let i = 0; i < GATES.length; i++) {
      _m.makeTranslation(GATES[i].x, 2.1, GATES[i].z);
      this.gates.setMatrixAt(i, _m);
      const hex = this.claims[i] === 1 ? 0x3cdc5a : this.claims[i] === 2 ? 0xff7722
        : i === this.gate ? (this.active ? 0x35e0ff : 0x35e0ff) : i === this.rivalGate ? 0xff2fd6 : 0x5a6a72;
      this.gates.setColorAt(i, _col.setHex(hex));
    }
  }

  private sound(url: string, vol: number, at?: THREE.Vector3) {
    try { (this.game as any).audio?.play(url, { volume: vol, position: at ?? _pos.set(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private spawnCar(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      const spawn = (this.game as any).spawnVehicle?.bind(this.game);
      if (typeof spawn !== 'function') return null;
      const v = spawn(kind, new THREE.Vector3(x, 0.9, z), yaw, color);
      return v ?? null;
    } catch { return null; }
  }

  private ensurePlayerCar() {
    const cur = this.game.player.vehicle;
    if (cur && !cur.destroyed) return;
    if (this.spawnedPlayer && !this.spawnedPlayer.destroyed) return;
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    this.spawnedPlayer = this.spawnCar(kind, START.x, START.z, 0, 0x2fd8ff);
    if (this.spawnedPlayer) { try { this.game.player.enter(this.spawnedPlayer); } catch { /* on foot is fine */ } }
  }

  private buildFallback() {
    if (this.fallback) return;
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.8, 0.55, 4.2).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cabin = new THREE.BoxGeometry(1.6, 0.5, 2.1).toNonIndexed(); cabin.translate(0, 1.05, -0.3); parts.push(cabin);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return; this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xff2fd6, roughness: 0.35, metalness: 0.4 }));
    mesh.castShadow = false;
    this.fallback = new THREE.Group();
    this.fallback.name = 'mirror-rival-fallback';
    this.fallback.add(mesh);
    this.group.add(this.fallback);
    this.fx = CX + 2.2; this.fz = START.z - 6; this.fHead = 0; this.fSpeed = 0;
  }

  start() {
    if (this.disposed || this.active) return;
    this.ensurePlayerCar();
    this.removeRival();
    const kind = 'muscle' in VEHICLE_SPECS ? 'muscle' : 'sedan';
    this.rival = this.spawnCar(kind, CX + 2.2, START.z - 6, 0, 0xff2fd6);
    if (this.rival) { this.rival.input.handbrake = false; }
    else this.buildFallback();
    this.active = true; this.gate = 0; this.rivalGate = 0; this.left = RUN_S;
    this.claims.fill(0); this.playerClaims = 0; this.rivalClaims = 0;
    this.samples.length = 0; this.synced = false; this.wasSynced = false;
    this.breaks = 0; this.paidGates = 0; this.hitCool = 0; this.syncAcc = 0;
    this.refreshGates(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'mirror-rival', text: 'Beat the mirror to 3 gates: first car through a gate banks it' });
    this.game.hud.toast('MIRROR RIVAL', `First car through a gate banks ${PAY.job} dollars. Beat the mirror to 3 gates.`);
    this.sound(OK_URL, 0.5);
  }

  private removeRival() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.rival = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
  }

  stop() {
    if (!this.active && !this.rival && !this.fallback) return;
    this.active = false;
    this.removeRival();
    this.gate = 0; this.rivalGate = 0; this.claims.fill(0); this.playerClaims = 0; this.rivalClaims = 0;
    this.setHud(''); this.refreshGates(true);
    if (this.spawnedPlayer && !this.spawnedPlayer.destroyed && this.game.player.vehicle !== this.spawnedPlayer) {
      try { this.game.removeVehicle(this.spawnedPlayer); } catch { /* gone */ }
      this.spawnedPlayer = null;
    }
  }

  private finishAll() {
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mirror rival gig' });
    this.game.hud.toast('BANKED', `+${PAY.gig} dollars - you beat the mirror to ${this.playerClaims} gates`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'mirror-rival' });
    this.sound(OK_URL, 0.7);
    this.stop();
  }

  private fail() {
    this.game.hud.toast('TIME UP', 'The rival was watching every move - try again');
    this.game.bus.emit('mission', { kind: 'fail', id: 'mirror-rival' });
    this.stop();
  }

  private failMirror() {
    this.game.hud.toast('MIRROR BANKED 3', 'The mirror took three gates first - bait it out of order next time');
    this.game.bus.emit('mission', { kind: 'fail', id: 'mirror-rival' });
    this.sound(BAD_URL, 0.7);
    this.stop();
  }

  private checkEnd(): boolean {
    if (!this.active) return true;
    if (this.playerClaims >= 3) { this.finishAll(); return true; }
    if (this.rivalClaims >= 3) { this.failMirror(); return true; }
    return false;
  }

  private claimGate(idx: number, byPlayer: boolean): boolean {
    if (this.claims[idx] !== 0) return false;
    this.claims[idx] = byPlayer ? 1 : 2;
    if (byPlayer) {
      this.playerClaims++; this.paidGates++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'mirror rival gate' });
      this.game.hud.toast(`GATE ${idx + 1} YOURS`, `+${PAY.job} dollars - first through`);
      this.sound(OK_URL, 0.6);
    } else {
      this.rivalClaims++;
      this.game.hud.toast(`GATE ${idx + 1} MIRROR'S`, 'First through - no pay, it loses nothing');
      this.sound(BAD_URL, 0.5);
    }
    this.refreshGates(true);
    return true;
  }

  private tryPlayerGate(pv: Vehicle): boolean {
    if (this.gate >= GATES.length) return false;
    const g = GATES[this.gate];
    if ((pv.position.x - g.x) ** 2 + (pv.position.z - g.z) ** 2 >= GATE_R * GATE_R) return false;
    if (!this.claimGate(this.gate, true)) this.game.hud.toast(`GATE ${this.gate + 1} TOO LATE`, 'The mirror was through first');
    this.gate++;
    this.blip.x = this.gate < GATES.length ? GATES[this.gate].x : g.x;
    this.blip.z = this.gate < GATES.length ? GATES[this.gate].z : g.z;
    this.refreshGates(true);
    return this.checkEnd();
  }

  private tryRivalGate(): boolean {
    if (this.rivalGate >= GATES.length || !this.rivalPos(_rp)) return false;
    const g = GATES[this.rivalGate];
    if ((_rp.x - g.x) ** 2 + (_rp.z - g.z) ** 2 >= GATE_R * GATE_R) return false;
    this.claimGate(this.rivalGate, false);
    this.rivalGate++;
    this.refreshGates(true);
    return this.checkEnd();
  }

  private delayed(): Sample | null {
    const now = this.game.time - DELAY;
    let best: Sample | null = null;
    for (let i = this.samples.length - 1; i >= 0; i--) {
      if (this.samples[i].t <= now) { best = this.samples[i]; break; }
      if (this.samples[i].t < now - 1) break;
    }
    return best;
  }

  private rivalPos(out: THREE.Vector3): boolean {
    if (this.rival && !this.rival.destroyed) { out.copy(this.rival.position); return true; }
    if (this.fallback) { out.set(this.fx, 0, this.fz); return true; }
    return false;
  }

  private isSynced(): boolean {
    const pv = this.game.player.vehicle;
    const d = this.delayed();
    if (!pv || pv.destroyed || !d) return false;
    const rp = _pos;
    if (!this.rivalPos(rp)) return false;
    const speed = this.rival ? Math.abs(this.rival.speed) : Math.abs(this.fSpeed);
    return Math.abs(pv.input.steer - d.steer) < 0.18 && Math.abs(pv.speed - speed) < 5
      && (pv.position.x - rp.x) ** 2 + (pv.position.z - rp.z) ** 2 < 64;
  }

  private stepRival(d: number) {
    const pv = this.game.player.vehicle;
    const sample = this.delayed();
    if (!pv || pv.destroyed) {
      if (this.rival && !this.rival.destroyed) this.rival.input.throttle = 0;
      return;
    }
    if (this.samples.length > 40) this.samples.shift();
    const steer = sample?.steer ?? 0;
    let throttle = sample?.throttle ?? 0;
    if (!this.rivalPos(_rp)) return;
    const rp = _rp;
    const dz = pv.position.z - rp.z;
    if (dz > 3) throttle = Math.min(1, throttle + 0.35);
    else if (dz < -3) throttle *= 0.35;
    if (this.rival && !this.rival.destroyed) {
      let s = steer;
      if (Math.abs(rp.x - CX) > 7) s = THREE.MathUtils.clamp((CX - rp.x) * 0.15, -1, 1);
      const seek = this.gateSeekSteer(rp, this.rival.yaw);
      if (seek !== null) s = s * 0.55 + seek * 0.45;
      this.rival.input.steer = s;
      this.rival.input.throttle = throttle;
      this.rival.input.handbrake = throttle < -0.1;
    } else if (this.fallback) {
      const seek = this.gateSeekSteer(rp, this.fHead);
      const s = seek !== null ? steer * 0.55 + seek * 0.45 : steer;
      this.fHead -= s * d * (1.2 + Math.abs(this.fSpeed) * 0.06);
      this.fSpeed += (throttle * 22 - this.fSpeed * 0.6) * Math.min(1, d * 2.2);
      this.fx += Math.sin(this.fHead) * this.fSpeed * d;
      this.fz += Math.cos(this.fHead) * this.fSpeed * d;
      if (Math.abs(this.fx - CX) > 9) { this.fHead += (this.fx > CX ? -0.02 : 0.02); }
      this.fallback.position.set(this.fx, 0, this.fz);
      this.fallback.rotation.y = this.fHead;
    }
  }

  private gateSeekSteer(rp: THREE.Vector3, heading: number): number | null {
    if (this.rivalGate >= GATES.length) return null;
    const g = GATES[this.rivalGate];
    const dx = g.x - rp.x, dz = g.z - rp.z;
    if (dx * dx + dz * dz > 28 * 28) return null;
    const want = Math.atan2(dx, dz);
    return THREE.MathUtils.clamp(-Math.atan2(Math.sin(want - heading), Math.cos(want - heading)) * 1.8, -1, 1);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { if (this.group.visible) this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    const inHours = hour >= OPEN_H && hour < CLOSE_H;
    if ((p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 49 && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'mirror-rival-start', x: START.x, y: 1, z: START.z, r: 7, priority: 4, vehicleOk: true,
        label: this.active ? 'Stop the duel' : inHours ? `Mirror Rival - first to a gate banks ${PAY.job}, 3 gates wins ${PAY.gig}` : 'Mirror Rival opens 14:00-20:00',
        act: () => { if (this.active) this.stop(); else if (inHours) this.start(); else this.game.hud.toast('CLOSED', 'Mirror Rival runs 14:00-20:00'); },
      });
    }
    if (!this.active) { if (this.lastHud) this.setHud(''); return; }
    this.left -= d;
    if (this.left <= 0) { this.fail(); return; }
    if (this.hitCool > 0) this.hitCool -= d;
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed) this.samples.push({ t: this.game.time, steer: pv.input.steer, throttle: pv.input.throttle });
    this.stepRival(d);
    this.syncAcc += d;
    if (this.syncAcc >= 1) {
      this.syncAcc = 0;
      this.synced = this.isSynced();
      if (this.wasSynced && !this.synced && pv && Math.abs(pv.speed) > 3) this.breaks++;
      this.wasSynced = this.synced;
    }
    if (this.synced && pv && !pv.destroyed && this.hitCool <= 0) {
      const rp = _pos;
      if (this.rivalPos(rp) && (pv.position.x - rp.x) ** 2 + (pv.position.z - rp.z) ** 2 < 11.6) {
        this.hitCool = 3; this.left = Math.max(0, this.left - 10);
        this.game.hud.toast('SYNC COLLISION!', '-10 seconds - both cars hit the kerb line');
        this.sound(BAD_URL, 0.7);
      }
    }
    let pDist = Infinity, rDist = Infinity;
    if (pv && !pv.destroyed && this.gate < GATES.length) {
      const g = GATES[this.gate];
      pDist = (pv.position.x - g.x) ** 2 + (pv.position.z - g.z) ** 2;
    }
    if (this.rivalGate < GATES.length && this.rivalPos(_rp)) {
      const g = GATES[this.rivalGate];
      rDist = (_rp.x - g.x) ** 2 + (_rp.z - g.z) ** 2;
    }
    const pHit = pDist < GATE_R * GATE_R, rHit = rDist < GATE_R * GATE_R;
    if (pHit && rHit) { // same frame: nearer car is first through
      if (pDist <= rDist) { if (this.tryPlayerGate(pv!)) return; this.tryRivalGate(); }
      else { if (this.tryRivalGate()) return; this.tryPlayerGate(pv!); }
    } else if (pHit) { if (this.tryPlayerGate(pv!)) return; }
    else if (rHit) { if (this.tryRivalGate()) return; }
    if (!this.active) return;
    this.blip.x = GATES[Math.min(this.gate, GATES.length - 1)].x; this.blip.z = GATES[Math.min(this.gate, GATES.length - 1)].z;
    this.game.frameBlips.push(this.blip);
    this.setHud(`YOU ${this.playerClaims} - MIRROR ${this.rivalClaims}  gate ${Math.min(this.gate + 1, 5)}/5  ${Math.ceil(this.left)}s${this.synced ? ' SYNCED' : ''}`);
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, gate: this.gate, rivalGate: this.rivalGate,
      playerClaims: this.playerClaims, rivalClaims: this.rivalClaims, claims: [...this.claims], paid: this.paidGates,
      breaks: this.breaks, synced: this.synced, timeLeft: this.active ? Math.ceil(this.left) : 0,
      hasRival: !!(this.rival && !this.rival.destroyed) || !!this.fallback, hasCar: !!this.game.player.vehicle,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.gates?.dispose();
    this.startRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).mirrorRival;
  }
}
