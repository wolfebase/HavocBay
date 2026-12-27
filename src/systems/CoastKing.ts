import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 164, CZ = 31, NEAR = 300; // run bays along the x=164 road
const SX = 152, SZ = 31; // COAST sign + rest ring on the west pavement, 12 m off the road
const RSX = 175, RSZ = 51; // run-only COAST CREW stall and soapbox racer, 11 m off the road
const RUN_S = 240, BAY_R = 5.5, STOP_SPEED = 1.2, DWELL_S = 0.6, COAST_MIN = 9;
const BAYS = [36, 68, 100, 132, 164].map((z, i) => ({ x: CX + (i % 2 ? 6.4 : -6.4), z }));
const _m = new THREE.Matrix4(), _s = new THREE.Matrix4();

export class CoastKing implements System {
  static anchor = { x: SX, z: SZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private restRing!: InstHandle;
  private rings: InstHandle[] = [];
  private cones!: InstBatch;
  private blip: Blip = { x: BAYS[0].x, z: BAYS[0].z, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private bay = 0;
  private timeLeft = 0;
  private phase: 'launch' | 'coast' = 'launch'; // launch: pedal allowed; coast: hands off
  private coastDist = 0; // metres coasted since coast began / last bay
  private clean = true;
  private dwell = 0;
  private checkAcc = 0;
  private noCarT = 0;
  private spawned: Vehicle[] = [];
  private fallback: THREE.Mesh | null = null;
  private best = 0;

  constructor(private game: Game) {
    (game as any).coastKing = this;
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-coastking') ?? '{}').best) || 0; } catch { /* first run */ }
    this.group.name = 'coast-king';
    this.group.userData.hero = true;
    this.runGroup.name = 'coast-king-run';
    this.runGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.build();
    this.restRing = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 3, color: 0xffc81a, owner: this.group });
    this.restRing.setVisible(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false, 'Wiped out'); });
  }

  private build() {
    props.add(this.runGroup, 'stall', { x: RSX, z: RSZ, rotY: -Math.PI / 2, text: 'COAST CREW', color: 0xd9705a });
    // At rest: only the COAST sign on the west pavement. Stall / soapbox / pennants are run-only.
    props.add(this.group, 'sign', { x: SX, z: SZ, rotY: Math.PI / 2, text: 'COAST', color: 0xd9705a });
    // Winner's block (three steps) and a home-made soapbox racer, behind the stall at x 176.5.
    const parts: THREE.BufferGeometry[] = [];
    const col = new THREE.Color();
    const paint = (geo: THREE.BufferGeometry, hex: number) => {
      const g = geo.toNonIndexed(); const n = g.attributes.position.count;
      const arr = new Float32Array(n * 3); col.setHex(hex);
      for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); parts.push(g);
    };
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d); if (ry) g.rotateY(ry); g.translate(x, y, z); paint(g, hex);
    };
    const cyl = (r: number, h: number, x: number, y: number, z: number, hex: number, seg = 12, rx = 0, rz = 0) => {
      const g = new THREE.CylinderGeometry(r, r, h, seg); if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); g.translate(x, y, z); paint(g, hex);
    };
    const RX = 176.6, RZ = RSZ; // racer centre, on the top step
    for (let i = 0; i < 3; i++) box(2.4, 0.3, 0.75, RX, 0.15 + i * 0.3, RZ - 0.9 + i * 0.75, i === 2 ? 0xefe4cc : 0x6b4a33);
    const topY = 0.9;
    // Cigar body: cream capsule along z, coral nose.
    const body = new THREE.CapsuleGeometry(0.32, 1.2, 6, 12); body.rotateX(Math.PI / 2);
    body.translate(RX, topY + 0.42, RZ); paint(body, 0xefe4cc);
    const nose = new THREE.ConeGeometry(0.32, 0.4, 12); nose.rotateX(Math.PI / 2); nose.translate(RX, topY + 0.42, RZ - 1.15); paint(nose, 0xd9705a);
    cyl(0.3, 0.28, RX, topY + 0.4, RZ + 0.55, 0x8d4f3f); // rear axle drum, cream/coral body tone
    box(0.5, 0.14, 0.4, RX, topY + 0.78, RZ + 0.35, 0xd9705a); // cushion seat
    // Pram wheels: four, with hubs.
    for (const [dx, dz] of [[-0.48, -0.7], [0.48, -0.7], [-0.48, 0.7], [0.48, 0.7]] as const) {
      cyl(0.28, 0.09, RX + dx, topY + 0.28, RZ + dz, 0x2a2320, 14, 0, Math.PI / 2);
      cyl(0.09, 0.12, RX + dx, topY + 0.28, RZ + dz, 0xb8924e, 8, 0, Math.PI / 2);
    }
    // Rope to steer: thin line from the seat to a front peg.
    box(0.03, 0.03, 0.7, RX, topY + 0.72, RZ - 0.35, 0x8a6a40, 0.15);
    cyl(0.05, 0.18, RX, topY + 0.6, RZ - 0.68, 0x6b4a33, 8);
    // Crown of gold paper on the nose.
    cyl(0.16, 0.16, RX, topY + 0.42, RZ - 1.32, 0xffd23f, 8, Math.PI / 2);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const spike = new THREE.ConeGeometry(0.045, 0.14, 6);
      spike.translate(0, 0.13, 0); spike.rotateX(a); spike.translate(RX, topY + 0.42, RZ - 1.32); paint(spike, 0xffd23f);
    }
    // Fan of five wooden pennants behind the block, at z 52.6.
    const pennantCols = [0xefe4cc, 0xd9705a, 0x8d4f3f, 0xffd23f, 0x3f5a47];
    for (let i = 0; i < 5; i++) {
      const x = RX - 1.1 + i * 0.55;
      cyl(0.035, 1.7, x, 0.85, RZ + 1.7, 0x6b4a33, 6);
      const flag = new THREE.BoxGeometry(0.55, 0.32, 0.04); flag.translate(x + 0.3, 1.5, RZ + 1.7); paint(flag, pennantCols[i]);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.userData.ownGeo = true; this.runGroup.add(mesh);
    }
    for (const b of BAYS) {
      this.rings.push(inst.add('ring', { x: b.x, y: 0.06, z: b.z, scale: BAY_R, color: 0xffc81a, owner: this.group, visible: false }));
      this.rings.push(inst.add('disc', { x: b.x, y: 0.04, z: b.z, scale: BAY_R * 0.55, color: 0xffc81a, owner: this.group, visible: false }));
    }
    // Chicane cones: pairs offset 3.2 m from each bay's lane centre, alternating sides, never across a lane.
    // Cones and bay rings stand in the x=164 lanes: run-only, hidden before start.
    this.cones = inst.batch(prop('coneUnit'), 20, { owner: this.group, color: 0xff7a1a });
    this.cones.visible = false;
    let i = 0;
    for (let k = 0; k < BAYS.length - 1; k++) {
      const midZ = (BAYS[k].z + BAYS[k + 1].z) / 2;
      const side = k % 2 ? -1 : 1;
      for (const dz of [-5, 0, 5]) {
        if (i >= 20) break;
        _m.makeTranslation(CX + side * 3.2, 0, midZ + dz);
        _m.multiply(_s.makeScale(0.45, 1.1, 0.45));
        this.cones.setMatrixAt(i, _m); i++;
      }
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 19; }

  private start() {
    if (this.active || !this.open()) return;
    const gv: any = this.game as any;
    if (!this.game.player.vehicle && typeof gv.spawnVehicle === 'function' && 'sports' in VEHICLE_SPECS) {
      const v = gv.spawnVehicle('sports', new THREE.Vector3(CX - 6.4, 0.9, CZ - 19), 0, 0xffc81a);
      if (v) { v.input.handbrake = false; this.spawned.push(v); }
    } else if (!this.game.player.vehicle && typeof gv.spawnVehicle !== 'function') {
      this.buildFallback();
    }
    this.cones.visible = true;
    this.runGroup.visible = true;
    this.restRing.setVisible(false);
    for (const r of this.rings) r.setVisible(true);
    this.active = true; this.bay = 0; this.timeLeft = RUN_S;
    this.phase = 'launch'; this.coastDist = 0; this.clean = true; this.dwell = 0; this.checkAcc = 0; this.noCarT = 0;
    this.blip.x = BAYS[0].x; this.blip.z = BAYS[0].z;
    this.game.bus.emit('mission', { kind: 'start', id: 'coast-king', text: 'Coast into 5 bays, hands off' });
    this.game.hud.toast('COAST KING', 'Launch, lift off, then coast into each bay - no pedals');
  }

  private buildFallback() {
    if (this.fallback) return;
    const body = new THREE.BoxGeometry(1.8, 0.6, 4.4).toNonIndexed(); body.translate(0, 0.6, 0);
    const cab = new THREE.BoxGeometry(1.6, 0.55, 2).toNonIndexed(); cab.translate(0, 1.15, -0.3);
    const geo = mergeGeometries([body, cab], false); body.dispose(); cab.dispose();
    if (!geo) return;
    this.fallback = new THREE.Mesh(geo, mats.std({ color: 0xffc81a, roughness: 0.4, metalness: 0.5 }));
    this.fallback.position.set(CX - 6.4, 0, CZ - 19); this.fallback.castShadow = false;
    this.group.add(this.fallback);
  }

  private stop(ok: boolean, reason = '') {
    if (!this.active) return;
    this.active = false;
    this.cones.visible = false;
    this.runGroup.visible = false;
    this.restRing.setVisible(true);
    for (const r of this.rings) r.setVisible(false);
    for (const c of this.spawned) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.spawned.length = 0;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback.geometry.dispose(); this.fallback = null; }
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'coast-king', text: reason || 'Coast run ended' });
  }

  private advance() {
    this.bay++; this.dwell = 0; this.coastDist = 0; this.clean = true;
    if (this.bay >= BAYS.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'coast king gig' });
      this.best = Math.max(this.best, 5);
      try { localStorage.setItem('havocbay-coastking', JSON.stringify({ best: this.best })); } catch { /* private */ }
      this.stop(true, 'All 5 bays coasted - gig banked');
      return;
    }
    this.blip.x = BAYS[this.bay].x; this.blip.z = BAYS[this.bay].z;
  }

  private scoreBay() {
    const b = BAYS[this.bay];
    if (this.clean && this.phase === 'coast') {
      const pay = PAY.job + Math.floor(this.coastDist);
      this.game.bus.emit('cash', { amount: pay, reason: 'coast bay' });
      this.game.hud.toast(`BAY ${this.bay + 1} COASTED`, `+${pay} dollars - ${Math.floor(this.coastDist)} m hands-off`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    } else {
      this.game.hud.toast(`BAY ${this.bay + 1} STOPPED`, 'Pedal touched - no pay for this bay');
    }
    this.advance();
  }

  private missBay() {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast(`BAY ${this.bay + 1} MISSED`, 'Coasted past - 10 seconds lost');
    this.phase = 'launch'; // re-launch from where you are
    this.advance();
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    for (let i = 0; i < this.rings.length; i += 2) {
      const done = i / 2 < this.bay;
      const col = this.active && i / 2 === this.bay ? 0xff5a3c : done ? 0x3cdc5a : 0xffc81a;
      this.rings[i].setColor(col); this.rings[i + 1].setColor(col);
    }
    if (!this.active) {
      this.setHud('');
      if (this.open() && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - SX) ** 2 + (p.z - SZ) ** 2 < 100) {
          (this.game as any).interact?.offer({
            id: 'coast-king-start', x: SX, y: 1, z: SZ, r: 10, priority: 3, vehicleOk: true,
            label: `Start coast run - 5 bays, ${PAY.job} dollars plus coast metres`,
            act: () => this.start(),
          });
        }
      }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false, 'Time up'); return; }
    const pv = this.game.player.vehicle ?? null;
    if (!pv && !this.fallback) {
      this.noCarT += d;
      if (this.noCarT > 2) { this.stop(false, 'No car'); return; }
    } else this.noCarT = 0;
    const p = this.game.player.position;
    const speed = pv ? Math.abs(pv.speed) : 0;
    const inp = pv?.input;
    // 10 Hz input / coast checks, only while coasting or launching.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.phase === 'launch') {
        if (speed > COAST_MIN && inp && Math.abs(inp.throttle) < 0.05 && !inp.handbrake) {
          this.phase = 'coast'; this.coastDist = 0; this.clean = true; this.dwell = 0;
          this.game.hud.toast('COASTING', 'Hands off - momentum only');
        }
      } else if (inp && (Math.abs(inp.throttle) > 0.05 || inp.handbrake)) {
        this.clean = false; this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('PEDAL TOUCHED', 'Coast broken - 10 seconds lost');
      }
    }
    if (this.phase === 'coast') {
      this.coastDist += speed * d;
      // Coming to rest outside a bay: coast over, re-launch allowed.
      if (speed < STOP_SPEED && !this.inBay(p)) { this.phase = 'launch'; this.dwell = 0; }
    }
    const b = BAYS[this.bay];
    if (b) {
      if (this.inBay(p)) {
        if (speed < STOP_SPEED) {
          this.dwell += d;
          if (this.dwell >= DWELL_S) this.scoreBay();
        } else this.dwell = 0;
      } else {
        this.dwell = 0;
        if (p.z > b.z + BAY_R + 1.5 && speed >= STOP_SPEED) this.missBay();
      }
    }
    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    const spd = pv ? Math.round(speed * 3.6) : 0;
    this.setHud(this.phase === 'coast'
      ? `COASTING ${Math.floor(this.coastDist)} m - bay ${this.bay + 1}/5 - ${spd} km/h - ${mm}:${String(ss).padStart(2, '0')}`
      : `COAST KING launch ${spd} km/h - bay ${this.bay + 1}/5 - ${mm}:${String(ss).padStart(2, '0')}`);
    this.game.frameBlips.push(this.blip);
  }

  private inBay(p: { x: number; z: number }): boolean {
    const b = BAYS[this.bay]; if (!b) return false;
    return (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < BAY_R * BAY_R;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, bay: this.bay, phase: this.phase, clean: this.clean, coastDist: Math.floor(this.coastDist), timeLeft: Math.round(this.timeLeft), open: this.open(), spawned: this.spawned.length };
  }

  dispose() {
    this.disposed = true;
    for (const c of this.spawned) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.spawned.length = 0;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback.geometry.dispose(); this.fallback = null; }
    this.restRing?.remove();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.cones?.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !m.userData.prop) m.geometry.dispose(); });
    delete (this.game as any).coastKing;
  }
}
