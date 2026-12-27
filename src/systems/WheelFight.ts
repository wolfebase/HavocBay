import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 152, CZ = 308; // pavement of street x = 164 (props face west, off the road)
const NEAR = 300;
const RUN_T = 180;
const CONE_N = 25;
const WIN_STRENGTH = 3;

interface Corner { x: number; z: number }

const CORNERS: Corner[] = [
  { x: 82, z: 164 },
  { x: 164, z: 164 },
  { x: 164, z: 328 },
  { x: 82, z: 328 },
  { x: 82, z: 246 },
];

const _m = new THREE.Matrix4();

export class WheelFight implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ring: InstHandle;
  private cones: InstBatch;
  private steam: THREE.Group | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#b8924e', size: 10 };
  private car: Vehicle | null = null;
  private active = false;
  private idx = 0;
  private won = 0;
  private timeLeft = RUN_T;
  private strength = 0;
  private pull = 0.7;
  private pullT = 4;
  private acc = 0;
  private burstT = 0;
  private giveT = 0;
  private spinCd = 0;
  private prevH = -1;

  constructor(private game: Game) {
    (game as any).wheelFight = this;
    this.group.name = 'wheel-fight';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff3b8d, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), CONE_N, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff5a1c });
    this.placeCones();
    this.spawnParked();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'WIPED OUT', 'The passenger takes the wheel back'); });
  }

  // The wheelwright: seven spoked wheels leaning like organ pipes at
  // x 151, z 303..311, a shaving bench, glue pot and spare spokes.
  private build() {
    const tint = (g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry => {
      const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    };
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => parts.push(tint(g.toNonIndexed(), hex));
    for (let i = 0; i < 7; i++) {
      const d = 0.6 + (i * (2.4 - 0.6)) / 6, r = d / 2, z = 303 + i * (8 / 6);
      const rim = new THREE.TorusGeometry(r, 0.06, 8, 22); rim.rotateY(Math.PI / 2); rim.rotateZ(0.18); rim.translate(151, r + 0.15, z); push(rim, 0x6b4a33);
      const tyre = new THREE.TorusGeometry(r + 0.05, 0.035, 6, 22); tyre.rotateY(Math.PI / 2); tyre.rotateZ(0.18); tyre.translate(151, r + 0.15, z); push(tyre, 0x3a3a3e);
      for (let s = 0; s < 8; s++) {
        const sp = new THREE.CylinderGeometry(0.03, 0.03, r - 0.08, 6);
        sp.rotateZ(Math.PI / 2); sp.rotateY(Math.PI / 2);
        // spoke in the YZ plane, angled by s
        const a = (s / 8) * Math.PI * 2;
        sp.rotateX(a);
        const mid = new THREE.Vector3(151, r + 0.15 + Math.sin(a) * (r / 2), z + Math.cos(a) * (r / 2));
        const dir = new THREE.Vector3(0, Math.sin(a), Math.cos(a));
        sp.translate(mid.x, mid.y, mid.z);
        // orient spoke along dir: rotate the pre-rotated cylinder around X axis already; keep simple radial placement
        push(sp, 0x7a5a3a);
        void dir;
      }
      const hub = new THREE.CylinderGeometry(0.13, 0.13, 0.14, 10); hub.rotateZ(Math.PI / 2); hub.rotateZ(0.18); hub.translate(151, r + 0.15, z); push(hub, 0x8a6a40);
      if (i === 6) { // biggest half painted oxblood with cream lines
        const half = new THREE.CircleGeometry(r - 0.06, 16, 0, Math.PI); half.rotateY(Math.PI / 2); half.rotateZ(0.18); half.translate(151.08, r + 0.15, z); push(half, 0x7a2e2e);
        for (let k = -1; k <= 1; k++) {
          const ln = new THREE.BoxGeometry(0.02, r - 0.1, 0.05); ln.rotateX(k * 0.5); ln.translate(151.1, r + 0.15 + (k > 0 ? (r - 0.1) / 2 : 0), z + (k < 0 ? -(r - 0.1) / 2 : 0)); push(ln, 0xefe4cc);
        }
      }
    }
    // Shaving bench with curls, glue pot, barrel of spare spokes, name board.
    const bench = new THREE.BoxGeometry(1.2, 0.08, 2.4).toNonIndexed(); bench.translate(153.5, 0.85, 307); push(bench, 0x6b4a33);
    for (const [lx, lz] of [[153.1, 306.2], [153.9, 306.2], [153.1, 307.8], [153.9, 307.8]] as const) {
      const leg = new THREE.BoxGeometry(0.09, 0.85, 0.09).toNonIndexed(); leg.translate(lx, 0.43, lz); push(leg, 0x543e24);
    }
    const pot = new THREE.CylinderGeometry(0.18, 0.15, 0.35, 10).toNonIndexed(); pot.translate(153.5, 1.06, 306.6); push(pot, 0x8a4a3a);
    for (let i = 0; i < 6; i++) {
      const curl = new THREE.TorusGeometry(0.11, 0.02, 5, 10, Math.PI * 1.5).toNonIndexed();
      curl.rotateX(Math.PI / 2); curl.translate(153.2 + (i % 3) * 0.3, 0.03, 307.9 + (i % 2) * 0.35); push(curl, 0x9a6a3a);
    }
    const barrel = new THREE.CylinderGeometry(0.32, 0.32, 0.8, 12).toNonIndexed(); barrel.translate(153.2, 0.4, 310); push(barrel, 0x7a5a38);
    for (let i = 0; i < 5; i++) {
      const sp = new THREE.CylinderGeometry(0.025, 0.025, 0.9, 6).toNonIndexed();
      sp.rotateX(0.25 + (i % 3) * 0.12); sp.translate(153.2 + (i % 2 ? 0.1 : -0.1), 1.15, 310 + (i % 2 ? 0.08 : -0.08)); push(sp, 0x8a6a40);
    }
    const board = new THREE.BoxGeometry(0.07, 0.5, 1.6).toNonIndexed(); board.translate(152.2, 0.95, 311.9); push(board, 0x4a3524);
    const post = new THREE.BoxGeometry(0.07, 0.9, 0.07).toNonIndexed(); post.translate(152.2, 0.45, 311.3); push(post, 0x4a3524);
    const post2 = new THREE.BoxGeometry(0.07, 0.9, 0.07).toNonIndexed(); post2.translate(152.2, 0.45, 312.5); push(post2, 0x4a3524);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.noBatch = true;
      this.group.add(mesh);
    }
    // Glue-pot steam: three pale blobs in one mesh, rising and shrinking.
    const sg: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const s = new THREE.SphereGeometry(0.09, 8, 6).toNonIndexed();
      s.translate(0, i * 0.22, 0); sg.push(tint(s, 0xdfe8e8));
    }
    const sgeo = mergeGeometries(sg, false);
    sg.forEach((g) => g.dispose());
    if (sgeo) {
      this.steam = new THREE.Group();
      const sm = new THREE.Mesh(sgeo, mats.basic({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false }));
      sm.castShadow = false;
      this.steam.add(sm);
      this.steam.position.set(153.5, 1.3, 306.6);
      this.group.add(this.steam);
    }
  }

  private placeCones() {
    let i = 0;
    for (const c of CORNERS) {
      for (let k = -2; k <= 2 && i < CONE_N; k++) {
        _m.makeTranslation(c.x + 11, 0, c.z + k * 3);
        this.cones.setMatrixAt(i++, _m);
      }
    }
    this.cones.visible = false; // road-edge cones only during a run
  }

  private spawnParked() {
    const sv = (this.game as any).spawnVehicle as typeof Game.prototype.spawnVehicle | undefined;
    if (typeof sv !== 'function') { this.car = null; return; }
    try {
      this.car = sv.call(this.game, 'sedan', new THREE.Vector3(156.25, 0.9, 314), 0, 0x2e5240);
      this.car.input.handbrake = true;
      this.car.input.throttle = 0;
      this.car.input.steer = 0;
    } catch { this.car = null; }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 13 && h < 20; }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.hud.toast('WHEEL FIGHT CLOSED', 'Open 13:00-20:00'); return; }
    const sv = (this.game as any).spawnVehicle as typeof Game.prototype.spawnVehicle | undefined;
    if (!this.game.player.vehicle && (!this.car || this.car.destroyed)) {
      if (typeof sv === 'function') {
        try { this.car = sv.call(this.game, 'sedan', new THREE.Vector3(156.25, 0.9, 314), 0, 0x2e5240); this.car.input.handbrake = true; } catch { this.car = null; }
      }
    }
    this.active = true; this.cones.visible = true; this.idx = 0; this.won = 0; this.timeLeft = RUN_T;
    this.strength = 0; this.pull = 0.7; this.pullT = 4; this.acc = 0;
    this.burstT = 0; this.giveT = 0; this.spinCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'wheel-fight', text: 'Win 5 corners against the passenger' });
    (this.game as any).music?.setMood?.('chase');
    this.game.hud.toast('WHEEL FIGHT', this.game.player.vehicle ? 'Overpower the passenger - steer against them' : 'Get in the deep green car and fight for the wheel');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private overpower() {
    if (!this.active) return;
    this.burstT = 3;
    this.game.hud.toast('OVERPOWERING', 'Your hands win for 3 seconds');
  }

  private give() {
    if (!this.active || !this.game.player.vehicle) return;
    this.giveT = 8; this.burstT = 0;
    this.game.hud.toast('HANDS OFF', 'Passenger steers through the hazard - no strength for this corner');
  }

  private end(win: boolean, big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    this.cones.visible = false;
    if (win && this.won >= 5) this.game.bus.emit('cash', { amount: PAY.gig, reason: 'wheel fight gig' });
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'wheel-fight' });
    this.game.hud.toast(big, small);
    this.setHud('');
    (this.game as any).music?.setMood?.('calm');
  }

  stop() { this.end(false, 'WHEEL FIGHT ENDED', 'The passenger lets go'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const h = this.game.gfx.timeOfDay;
    if (h !== this.prevH) this.prevH = h;
    if (this.steam) { const cyc = (this.game.time * 0.45) % 1; this.steam.position.y = 1.3 + cyc * 0.7; this.steam.scale.setScalar(1 - cyc * 0.35); }

    if (!this.active) {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#b8924e' : '#888888';
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && this.open() && dx * dx + dz * dz < 144) {
        (this.game as any).interact?.offer({
          id: 'wheel-fight-start', x: CX, y: 1, z: CZ, r: 12, priority: 3, vehicleOk: true,
          label: `Start the wheel fight - ${PAY.job} dollars a corner, ${PAY.gig} for all five`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open() && Math.hypot(p.x - CX, p.z - CZ) < 12 ? 'WHEEL FIGHT - tap the prompt to start' : '');
      return;
    }

    this.timeLeft -= dt;
    this.burstT = Math.max(0, this.burstT - dt);
    this.giveT = Math.max(0, this.giveT - dt);
    this.spinCd = Math.max(0, this.spinCd - dt);
    this.pullT -= dt;
    if (this.pullT <= 0) { this.pullT = 4; this.pull = this.pull > 0 ? -0.7 : 0.7; }
    const corner = CORNERS[this.idx] ?? CORNERS[0];
    this.blip.x = corner.x; this.blip.z = corner.z; this.blip.color = this.giveT > 0 ? '#66ff99' : '#ffcc33';
    this.game.frameBlips.push(this.blip);
    this.ring.set(corner.x, 0.06, corner.z, 3 + Math.sin(this.game.time * 4) * 0.3);
    this.ring.setColor(this.giveT > 0 ? 0x66ff99 : 0xffcc33);

    const v = this.game.player.vehicle;
    (this.game as any).interact?.offer({
      id: 'wheel-fight-overpower', x: p.x, y: 1, z: p.z, r: 3, priority: 4, vehicleOk: true,
      label: 'Overpower the wheel', act: () => this.overpower(),
    });
    (this.game as any).interact?.offer({
      id: 'wheel-fight-give', x: p.x, y: 1, z: p.z, r: 3, priority: 4, vehicleOk: true,
      label: 'Give the wheel - passenger steers through the hazard', act: () => this.give(),
    });

    if (this.timeLeft <= 0) { this.end(false, 'TIME UP', `${this.won} of 5 corners won`); return; }
    if (this.game.dead) { this.end(false, 'BUSTED', 'You went down mid-fight'); return; }
    if (!v) { this.setHud(`WHEEL FIGHT ${this.idx}/5 - ${Math.ceil(this.timeLeft)}s - GET BACK IN THE CAR`); return; }

    this.setHud(`WHEEL FIGHT ${this.idx + 1}/5 - ${Math.ceil(this.timeLeft)}s - STRENGTH ${this.strength}/5${this.giveT > 0 ? ' - GIVING' : this.burstT > 0 ? ' - OVERPOWER!' : ''} - passenger pulls ${this.pull > 0 ? 'RIGHT' : 'LEFT'}`);

    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;

    if (this.giveT > 0) { this.strength = Math.max(0, this.strength - 1); }
    else if (this.burstT > 0) { this.strength = Math.min(5, this.strength + 1); }
    else if (Math.abs(v.input.steer) > 0.5 && Math.sign(v.input.steer) !== Math.sign(this.pull)) { this.strength = Math.min(5, this.strength + 1); }
    else { this.strength = Math.max(0, this.strength - 1); }

    if (this.spinCd <= 0 && v.slip > 0.75 && v.speedKmh > 18) {
      this.timeLeft -= 10; this.strength = 0; this.spinCd = 2;
      this.game.hud.toast('SPIN!', '-10 seconds - keep the strength up');
      this.game.wanted?.addHeat?.(5);
    }

    if (Math.hypot(p.x - corner.x, p.z - corner.z) < 12) {
      if (this.giveT > 0) {
        this.game.hud.toast('ESCORTED', 'The passenger threaded the hazard - no corner pay');
      } else if (this.strength >= WIN_STRENGTH) {
        this.won++;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'wheel fight corner' });
        this.game.hud.toast(`CORNER ${this.won}/5 WON`, `+${PAY.job} dollars by strength`);
        (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
      } else {
        this.game.hud.toast('NOT STRONG ENOUGH', `Strength ${this.strength}/5 - counter-steer against the pull`);
      }
      this.idx++; this.strength = 0; this.pullT = 4;
      if (this.idx >= CORNERS.length) this.end(this.won >= 5, this.won >= 5 ? 'ALL FIVE CORNERS' : 'FIGHT DONE', this.won >= 5 ? `Gig paid: ${PAY.gig} dollars` : `${this.won} of 5 won - no gig`);
    }
  }

  fixedUpdate(_dt: number) {
    if (!this.active || this.disposed) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    if (this.giveT > 0) {
      const c = CORNERS[this.idx] ?? CORNERS[0];
      const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
      const dx = c.x - v.position.x, dz = c.z - v.position.z;
      const ang = Math.atan2(fz * dx - fx * dz, fx * dx + fz * dz);
      v.input.steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
      return;
    }
    v.input.steer = THREE.MathUtils.clamp(v.input.steer + this.pull * (this.burstT > 0 ? 0.35 : 0.75), -1, 1);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, won: this.won, strength: this.strength, left: Math.max(0, Math.ceil(this.timeLeft)), hasCar: !!this.car && !this.car.destroyed };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.cones.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).wheelFight;
  }
}
