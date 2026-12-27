/**
 * S955 - Prison Van Escape. 19:00-23:00 a cage van sits at the depot by
 * (-123, 451). Stealing it starts a 4-minute escape: 4 blipped checkpoints
 * in order, hold 1.5 s at each to cut free one cage section (+PAY.petty,
 * half if a cop unit is within 25 m). After the second checkpoint a police
 * car converges on the player. Free all 4: PAY.heist and -100 heat (1 star).
 * No prison van kind exists in VEHICLE_SPECS, so the closest 'van' kind is
 * dressed with cage bars; the pursuer is the 'police' kind.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -123, CZ = 451;
const OPEN_H = 19, CLOSE_H = 23;
const RUN_S = 240;
const HOLD_S = 1.5;
const NEAR = 400;
const CHECKPOINTS: readonly (readonly [number, number])[] = [
  [-164, 407.8], [-161.8, 328], [0, 330.2], [161.8, 410],
];
const NAMES = ['North Gate', 'Harbour Wall', 'Depot Turn', 'Open Road'];

export class PrisonVanEscape implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private vanRing: InstHandle;
  private cpRing: InstHandle;
  private cpBeam: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private phase: 'idle' | 'running' = 'idle';
  private van: Vehicle | null = null;
  private vanDriver: Driver | null = null;
  private cop: Vehicle | null = null;
  private copDriver: Driver | null = null;
  private cages: THREE.Mesh[] = [];
  private idx = 0;
  private freed = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private respawnCd = 0;
  private copSpawned = false;
  private copGoalT = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ff4444', size: 10 };
  private disposed = false;

  constructor(private game: Game) {
    (game as any).prisonVanEscape = this;
    this.group.name = 'prison-van-escape';
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.vanRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.cpRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xff4444, owner: this.group });
    this.cpBeam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 26, sz: 1.6, color: 0xff4444, owner: this.group });
    this.cpRing.setVisible(false);
    this.cpBeam.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3b3;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  debug() {
    return {
      active: this.phase === 'running', visible: this.group.visible,
      phase: this.phase, checkpoint: this.idx, freed: this.freed,
      van: !!this.van, cop: !!this.cop, copSpawned: this.copSpawned,
      timeLeft: Math.round(this.timeLeft),
      vanDist: this.van ? Math.round(Math.hypot(this.van.position.x - CX, this.van.position.z - CZ)) : -1,
    };
  }

  busy() { return this.phase === 'running'; }

  private open() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private vanKind(): string {
    if ('prison' in VEHICLE_SPECS) return 'prison';
    if ('police-van' in VEHICLE_SPECS) return 'police-van';
    return 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
  }

  private buildDressing() {
    // Monument to the escape: a broken-down prison van, 8 m inside the
    // park from the working van bay, cage door open, half overgrown with
    // ivy, flowers in the bonnet and a brass plate. The fence and barrier
    // around the old bay are gone; rings and beam stay run-only.
    const VX = CX + 8, VZ = CZ + 2;
    const tint = (g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry => {
      const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return g;
    };
    const flat = (g: THREE.BufferGeometry): THREE.BufferGeometry => {
      if (g.index) { const n = g.toNonIndexed(); g.dispose(); if (n.hasAttribute('uv')) n.deleteAttribute('uv'); return n; }
      if (g.hasAttribute('uv')) g.deleteAttribute('uv');
      return g;
    };
    const parts: THREE.BufferGeometry[] = [];
    const put = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => {
      parts.push(tint(flat(g), hex).translate(x, y, z));
    };
    const box = (w: number, h: number, d: number, hex: number, x: number, y: number, z: number) => put(new THREE.BoxGeometry(w, h, d), hex, x, y, z);
    // Low stone plinth, then the van: body, roof, cab and bonnet.
    box(2.6, 0.15, 5.8, 0x9a9a96, VX, 0.08, VZ);
    box(1.9, 1.4, 4.4, 0x8a97a3, VX, 1.08, VZ);
    box(1.84, 0.12, 4.2, 0x77848f, VX, 1.82, VZ);
    box(1.85, 1.0, 1.1, 0x8a97a3, VX, 0.92, VZ + 2.6);
    box(1.7, 0.45, 0.9, 0x77848f, VX, 0.82, VZ + 3.3);
    box(1.7, 0.5, 0.06, 0x2e3a44, VX, 1.38, VZ + 3.1);
    // Rust patches and a faded stripe.
    box(1.92, 0.3, 1.2, 0x8a5a34, VX, 0.85, VZ - 1.4);
    box(1.92, 0.18, 4.42, 0x24384e, VX, 1.45, VZ);
    // Wheels (one flat), cage bars on the -x side, cage door swung open.
    for (const [wx, wz, r] of [[-0.85, 1.5, 0.38], [0.85, 1.5, 0.38], [-0.85, -1.5, 0.38], [0.85, -1.5, 0.28]] as const) {
      const wheel = flat(new THREE.CylinderGeometry(r, r, 0.25, 10));
      wheel.rotateX(Math.PI / 2);
      parts.push(tint(wheel, 0x1a1a1a).translate(VX + wx, r, VZ + wz));
    }
    for (let i = 0; i < 7; i++) box(0.05, 1.0, 0.05, 0x9aa3ad, VX - 0.98, 1.1, VZ - 1.6 + i * 0.53);
    box(0.05, 0.05, 3.4, 0x9aa3ad, VX - 0.98, 1.62, VZ);
    box(0.05, 0.05, 3.4, 0x9aa3ad, VX - 0.98, 0.62, VZ);
    const door = flat(new THREE.BoxGeometry(0.06, 1.1, 1.0));
    door.rotateY(0.9);
    parts.push(tint(door, 0x5a6b7a).translate(VX - 1.5, 1.1, VZ - 1.35));
    // Ivy clumps like the city's hedges, over roof, rear and sides.
    for (const [ox, oy, oz, r, hex] of [[-0.7, 2.05, -1.6, 0.5, 0x4a7a34], [0.6, 2.05, -1.2, 0.42, 0x5f9a94], [-0.8, 1.6, 1.8, 0.45, 0x4a7a34], [0.85, 1.5, -0.4, 0.4, 0x6a9a44], [-0.95, 1.2, 0.9, 0.38, 0x5f9a94], [0.2, 2.1, 1.8, 0.48, 0x4a7a34], [-0.5, 0.9, -2.3, 0.4, 0x6a9a44]] as const) {
      parts.push(tint(flat(new THREE.IcosahedronGeometry(r, 1)), hex).translate(VX + ox, oy, VZ + oz));
    }
    // Flowers in the bonnet and a small brass plate.
    for (const [ox, oz, hex] of [[-0.45, 0.1, 0xd9705a], [0, -0.2, 0xf2ece0], [0.45, 0.15, 0xdcb878], [-0.2, 0.3, 0xd9705a]] as const) {
      parts.push(tint(flat(new THREE.IcosahedronGeometry(0.12, 0)), hex).translate(VX + ox, 1.12, VZ + 3.3 + oz));
    }
    box(0.04, 0.3, 0.55, 0xc9a227, VX - 0.99, 0.72, VZ + 0.3);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private spawnVan() {
    if (this.van && !this.van.destroyed && this.game.vehicles.includes(this.van)) return;
    this.clearVanOnly();
    try {
      const v = this.game.spawnVehicle(this.vanKind(), new THREE.Vector3(CX, 0.9, CZ), Math.PI / 2, 0x1c2733);
      v.input.handbrake = true;
      this.cages = [];
      for (let i = 0; i < 4; i++) {
        const cage = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.15, 0.9), mats.std({ color: 0x9aa3ad, roughness: 0.35, metalness: 0.85 }));
        cage.position.set(0, 2.2, -1.6 + i * 1.05);
        cage.castShadow = false;
        v.mesh.add(cage);
        this.cages.push(cage);
      }
      this.van = v;
    } catch { this.van = null; }
  }

  private clearVanOnly() {
    if (this.vanDriver) { try { this.game.traffic.release(this.van!); } catch { /* gone */ } }
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van && this.game.vehicles.includes(this.van)) {
      try { this.game.removeVehicle(this.van); } catch { /* gone */ }
    }
    this.van = null; this.vanDriver = null; this.cages = [];
  }

  private startRun() {
    if (this.phase !== 'idle' || !this.van || this.van.destroyed) return;
    this.van.input.handbrake = false;
    this.phase = 'running'; this.idx = 0; this.freed = 0; this.timeLeft = RUN_S;
    this.copSpawned = false; this.cop = null; this.copDriver = null; this.copGoalT = 0;
    try { this.game.wanted?.addHeat(100); } catch { /* wanted not ready */ }
    this.game.hud.toast('VAN STOLEN', 'Free 4 cage sections at the red blips - finish pays 5000 dollars');
    this.game.bus.emit('mission', { kind: 'start', id: 'prison-van-escape', text: 'Free 4 cage sections in 4 minutes' });
    this.game.bus.emit('mission', { kind: 'objective', id: 'prison-van-escape', text: `Head to ${NAMES[0]} - hold to cut the first cage` });
  }

  private spawnCop() {
    if (this.copSpawned) return;
    this.copSpawned = true;
    const p = this.game.player.position;
    try {
      this.cop = this.game.spawnVehicle('police' in VEHICLE_SPECS ? 'police' : 'sedan', new THREE.Vector3(p.x + 18, 0.9, p.z + 14), Math.PI / 4);
      const d = this.game.traffic.adopt(this.cop, 0.7);
      d.civilian = false; d.obeySignals = false; d.cruise = 26; d.goal = new THREE.Vector3(p.x, 0, p.z);
      this.copDriver = d;
    } catch { this.cop = null; this.copDriver = null; }
    this.game.hud.toast('COP CAR CONVERGING', 'It is coming for you - outrun it to keep full pay');
  }

  private freeSection() {
    if (this.phase !== 'running' || this.idx >= CHECKPOINTS.length) return;
    const [x, z] = CHECKPOINTS[this.idx];
    const p = this.game.player.position;
    if (Math.hypot(p.x - x, p.z - z) > 8) return;
    const hot = !!this.cop && !this.cop.destroyed && Math.hypot(this.cop.position.x - x, this.cop.position.z - z) < 25;
    const pay = hot ? Math.floor(PAY.petty / 2) : PAY.petty;
    const cage = this.cages[this.freed];
    if (cage) { cage.visible = false; cage.scale.setScalar(0.01); }
    this.freed++; this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'prison-van-cage' });
    this.game.hud.toast(`CAGE SECTION ${this.freed}/4 FREE`, hot ? `Cop close - half pay, +${pay} dollars` : `+${pay} dollars - inmate freed`);
    if (this.freed === 2) this.spawnCop();
    if (this.freed >= 4) { this.endRun(true); return; }
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'prison-van-escape', text: `Cage ${this.freed}/4 free - next: ${NAMES[this.idx]}` });
  }

  private endRun(win: boolean) {
    if (this.phase === 'idle') return;
    this.phase = 'idle'; this.cooldown = 20; this.idx = 0;
    this.cpRing.setVisible(false); this.cpBeam.setVisible(false);
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'prison-van-escape' });
      try { this.game.wanted?.addHeat(-100); } catch { /* wanted not ready */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'prison-van-escape', text: `All 4 cages free - +${PAY.heist} dollars, one star down` });
      this.game.hud.toast('ESCAPE COMPLETE', `+${PAY.heist} dollars - one star wiped, cages empty`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'prison-van-escape', text: `Escape failed - ${this.freed}/4 cages free` });
      this.game.hud.toast('ESCAPE FAILED', `${this.freed}/4 cages freed - the van is lost`);
    }
    if (this.copDriver && this.cop) { try { this.game.traffic.release(this.cop); } catch { /* gone */ } }
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop && this.game.vehicles.includes(this.cop)) {
      try { this.game.removeVehicle(this.cop); } catch { /* gone */ }
    }
    this.cop = null; this.copDriver = null;
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van && this.game.vehicles.includes(this.van)) {
      try { this.game.removeVehicle(this.van); } catch { /* gone */ }
    }
    this.van = null; this.vanDriver = null; this.cages = [];
    this.respawnCd = 5;
    this.setHud('');
  }

  private cleanupVehicles() {
    if (this.phase === 'running') this.endRun(false);
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van && this.game.vehicles.includes(this.van)) {
      try { this.game.removeVehicle(this.van); } catch { /* gone */ }
    }
    this.van = null; this.vanDriver = null; this.cages = [];
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const far = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (this.phase === 'idle' && far) {
      this.group.visible = false; this.vanRing.setVisible(false); this.cpRing.setVisible(false); this.cpBeam.setVisible(false);
      this.setHud(''); return;
    }
    this.group.visible = true;
    const isOpen = this.open();
    const p = this.game.player?.position;
    const interact = (this.game as any).interact;

    if (this.phase === 'idle') {
      if (this.cooldown > 0) this.cooldown -= dt;
      if (this.respawnCd > 0) this.respawnCd -= dt;
      if (isOpen && this.cooldown <= 0 && this.respawnCd <= 0) this.spawnVan();
      const vanAlive = !!this.van && !this.van.destroyed && this.game.vehicles.includes(this.van);
      if (!vanAlive && isOpen && this.respawnCd <= 0 && this.cooldown <= 0) this.respawnCd = 8;
      this.vanRing.setVisible(isOpen && vanAlive && !!p && Math.hypot(p.x - CX, p.z - CZ) < 40);
      if (this.van && this.vanRing.visible) this.vanRing.set(this.van.position.x, 0.06, this.van.position.z, 4 + Math.sin(this.game.time * 3) * 0.4);
      if (p && isOpen && vanAlive && !this.game.dead && Math.hypot(p.x - this.van!.position.x, p.z - this.van!.position.z) < 8) {
        interact?.offer({
          id: 'prison-van-escape-steal', x: this.van!.position.x, y: 1, z: this.van!.position.z, r: 8, priority: 5, vehicleOk: true,
          label: 'Steal the prison van - 4 cage sections, 4 minutes',
          act: () => this.startRun(),
        });
      }
      this.setHud(isOpen
        ? (vanAlive ? 'PRISON VAN - steal it at the depot bay' : 'PRISON VAN - cage van rolling in')
        : `PRISON VAN 19:00-23:00 - now ${Math.floor(this.game.gfx.timeOfDay)}:00`);
      return;
    }

    // running: one blip, one ring, one beam - all on the current checkpoint
    this.timeLeft -= dt;
    const van = this.van;
    if (!van || van.destroyed || !this.game.vehicles.includes(van)) { this.endRun(false); return; }
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    if (this.idx >= CHECKPOINTS.length) { this.endRun(true); return; }
    const [x, z] = CHECKPOINTS[this.idx];
    this.blip.x = x; this.blip.z = z;
    this.game.frameBlips.push(this.blip);
    this.cpRing.set(x, 0.06, z, 4 + Math.sin(this.game.time * 4) * 0.5);
    this.cpRing.setVisible(true);
    this.cpBeam.setTRS(x, 0, z, 1.6, 26, 1.6);
    this.cpBeam.setVisible(true);
    if (p && !this.game.dead && Math.hypot(p.x - x, p.z - z) < 7) {
      const hot = !!this.cop && !this.cop.destroyed && Math.hypot(this.cop.position.x - x, this.cop.position.z - z) < 25;
      interact?.offer({
        id: `prison-van-escape-cage-${this.idx}`, x, y: 1, z, r: 7, priority: 7, hold: HOLD_S, vehicleOk: true,
        label: `Cut cage section ${this.idx + 1}/4 at ${NAMES[this.idx]} - hold 1.5s${hot ? ' (cop close: half pay)' : ` - +${PAY.petty} dollars`}`,
        act: () => this.freeSection(),
      });
    }
    if (this.cop && this.copDriver && !this.cop.destroyed) {
      this.copGoalT -= dt;
      if (this.copGoalT <= 0) {
        this.copGoalT = 0.5;
        this.copDriver.goal = new THREE.Vector3(p?.x ?? x, 0, p?.z ?? z);
      }
    }
    const copTxt = this.cop ? ` - cop ${Math.round(Math.hypot(this.cop.position.x - (p?.x ?? 0), this.cop.position.z - (p?.z ?? 0)))}m` : '';
    this.setHud(`PRISON VAN ESCAPE ${Math.ceil(this.timeLeft)}s - cage ${this.freed}/4 - next: ${NAMES[this.idx]} (${Math.round(Math.hypot((p?.x ?? 0) - x, (p?.z ?? 0) - z))}m)${copTxt}`);
  }

  dispose() {
    this.disposed = true;
    this.cleanupVehicles();
    this.phase = 'idle';
    this.vanRing.remove();
    this.cpRing.remove();
    this.cpBeam.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).prisonVanEscape;
  }
}
