import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 41, CZ = -205; // storm-cell wander centre (run places stay)
const SX = 30, SZ = -176; // weather station, pavement south of street z -164
const HUB_X = SX, HUB_Z = SZ;
const NEAR = 300, RUN_S = 240, CELL_R = 38, CELL_SPEED = 9;
const VAN_X = 24, VAN_Z = -171;
const DROPS = [
  { x: 0, z: -164 }, { x: 82, z: -205 }, { x: 0, z: -246 }, { x: 82, z: -164 },
];

export class StormCellCourier implements System {
  static anchor = { x: SX, z: SZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // gantry, floodlight, crates, barrels, cones: run only
  private wheel: THREE.Group | null = null;
  private vane: THREE.Group | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private stormRing!: InstHandle;
  private dropRing!: InstHandle;
  private dropBeam!: InstHandle;
  private cloudMat = mats.uniqueBasic({ color: 0x2a3a5e, transparent: true, opacity: 0.42, depthWrite: false });
  private cloud!: THREE.Mesh;
  private blip: Blip = { x: DROPS[0].x, z: DROPS[0].z, color: '#7be8ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private clean = 0;
  private earned = 0;
  private best = 0;
  private loan: Vehicle | null = null;
  private cellX = CX; private cellZ = CZ - 60; private heading = 0.6;
  private targetX = CX; private targetZ = CZ - 60;
  private checkAcc = 0;
  private inCell = false;
  private dragCar: Vehicle | null = null;
  private prevWeather: string | null = null;
  private prevAuto = true;

  constructor(private game: Game) {
    (game as any).stormCellCourier = this;
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-storm-cell') ?? '{}').best) || 0; } catch { /* first run */ }
    this.group.name = 'storm-cell-courier';
    this.runGroup.name = 'storm-cell-run';
    this.runGroup.visible = false;
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.runGroup);
    this.build();
    this.stormRing = inst.add('ring', { x: this.cellX, y: 0.06, z: this.cellZ, scale: CELL_R, color: 0x9a5bff, owner: this.group });
    this.dropRing = inst.add('ring', { x: DROPS[0].x, y: 0.05, z: DROPS[0].z, scale: 3.2, color: 0x7be8ff, owner: this.group, visible: false });
    this.dropBeam = inst.add('beam', { x: DROPS[0].x, y: 0, z: DROPS[0].z, sx: 2.2, sy: 26, sz: 2.2, color: 0x7be8ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'You went down in the storm'); });
  }

  private build() {
    // Run only: gantry over street z -164, floodlight, crates, barrels, cones.
    props.add(this.runGroup, 'gantrywide', { x: SX, z: -164, rotY: Math.PI / 2, text: 'STORM CELL', color: 0x9a5bff });
    props.add(this.runGroup, 'floodlight', { x: 24, z: -178, rotY: Math.PI, color: 0x7be8ff });
    props.add(this.runGroup, 'crates', { x: 36, z: -178, rotY: 0.3, color: 0x2a6fd8 });
    props.add(this.runGroup, 'barrels', { x: 22, z: -180, rotY: 0.15, color: 0xd8322a });
    props.add(this.runGroup, 'cones', { x: 28, z: -180, rotY: Math.PI / 2, color: 0xf0621c });
    // Weather station (always): white slatted box on legs, mast, barometer.
    const parts: THREE.BufferGeometry[] = [];
    const col = (g: THREE.BufferGeometry, c: number) => {
      const cc = new THREE.Color(c); const n = g.attributes.position.count; const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = cc.r; a[i * 3 + 1] = cc.g; a[i * 3 + 2] = cc.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
    };
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, c: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(col(g, c));
    };
    const cyl = (x: number, y: number, z: number, rt: number, rb: number, h: number, c: number, seg = 10, rx = 0, rz = 0) => {
      const g = new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed(); if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); g.translate(x, y, z); parts.push(col(g, c));
    };
    for (const dx of [-0.8, 0.8]) for (const dz of [-0.25, 0.25]) box(SX + dx, 0.35, SZ + dz, 0.09, 0.7, 0.09, 0x4a525c);
    for (let i = 0; i < 5; i++) box(SX, 0.85 + i * 0.28, SZ, 1.8, 0.11, 0.7, 0xefe4cc); // white slats
    box(SX, 2.35, SZ, 2.0, 0.1, 0.9, 0x3f5a47); box(SX, 1.5, SZ + 0.37, 0.55, 1.0, 0.04, 0x6b4a33); // roof + door
    cyl(SX + 1.35, 2.5, SZ - 0.7, 0.05, 0.05, 5, 0x8c9096, 8); // slim mast, 5 m high
    box(SX - 1.5, 0.45, SZ + 0.7, 0.1, 0.9, 0.1, 0x4a525c); box(SX - 1.5, 1.3, SZ + 0.7, 1.35, 1.7, 0.09, 0x3f5a47); // barometer board
    cyl(SX - 1.5, 1.45, SZ + 0.78, 0.45, 0.45, 0.06, 0xb8924e, 20, Math.PI / 2); // brass dial
    box(SX - 1.5, 1.5, SZ + 0.83, 0.04, 0.34, 0.02, 0xd8322a); // needle
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const mkWheel = () => {
      const w = new THREE.Group();
      const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.1, 8), mats.std({ color: 0x8c9096, roughness: 0.4, metalness: 0.8 }));
      hub.rotation.x = Math.PI / 2; w.add(hub);
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2;
        const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.07, 0.16, 8), mats.std({ color: 0xb8924e, roughness: 0.35, metalness: 0.85 }));
        cup.position.set(Math.cos(a) * 0.28, Math.sin(a) * 0.28, 0); cup.rotation.z = a; w.add(cup);
      }
      return w;
    };
    this.wheel = mkWheel(); this.wheel.position.set(SX + 1.35, 5.15, SZ - 0.7); this.group.add(this.wheel);
    this.vane = new THREE.Group();
    const arrow = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.05, 0.04), mats.std({ color: 0xd8322a, roughness: 0.5 }));
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.2, 0.03), mats.std({ color: 0xefe4cc, roughness: 0.6 }));
    tail.position.x = -0.42; this.vane.add(arrow, tail);
    this.vane.position.set(SX + 1.35, 4.6, SZ - 0.7); this.group.add(this.vane);
    props.add(this.group, 'lamp', { x: SX - 2.6, z: SZ, color: 0xffd23f });
    this.cloud = new THREE.Mesh(new THREE.CylinderGeometry(CELL_R * 0.92, CELL_R, 7, 24), this.cloudMat);
    this.cloud.position.set(this.cellX, 22, this.cellZ);
    this.cloud.castShadow = false;
    this.cloud.userData.hero = true;
    this.group.add(this.cloud);
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 15 && h < 21; }

  private weather() { return (this.game as any).weather as { setWeather?: (n: string, i?: boolean) => void; name?: string; auto?: boolean } | undefined; }

  private inCellAt(x: number, z: number) { const dx = x - this.cellX, dz = z - this.cellZ; return dx * dx + dz * dz < CELL_R * CELL_R; }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('STORM CELL CLOSED', '15:00-21:00'); return; }
    if (!this.game.player.vehicle) {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'delivery' in VEHICLE_SPECS ? 'delivery' : 'sedan';
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(VAN_X, 0.9, VAN_Z), 0, 0x9a5bff);
        v.input.handbrake = true; this.loan = v;
        this.game.hud.toast('COURIER VAN', 'Purple van waiting by the weather station');
      } catch { this.game.hud.toast('NO VAN', 'Get in any car to run the storm'); return; }
    }
    const wx = this.weather();
    this.prevWeather = wx?.name ?? 'clear'; this.prevAuto = wx?.auto !== false;
    if (wx) { wx.auto = false; wx.setWeather?.('storm', false); }
    this.active = true; this.idx = 0; this.clean = 0; this.earned = 0; this.timeLeft = RUN_S;
    this.dropRing.setVisible(true); this.dropBeam.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'storm-cell-courier', text: 'Deliver 4 sensors outside the storm cell' });
    this.game.hud.toast('STORM CELL', `4 drops, ${RUN_S / 60} minutes - stay outside the purple cell`);
  }

  private drop() {
    if (!this.active) return;
    const d = DROPS[this.idx];
    const inside = this.inCellAt(d.x, d.z);
    if (inside) {
      this.timeLeft -= 10; this.earned += PAY.job * 2;
      this.game.bus.emit('cash', { amount: PAY.job * 2, reason: 'storm drop' });
      this.game.wanted?.addHeat(15);
      this.game.hud.toast('STORM DROP', `+${PAY.job * 2} dollars double pay - but -10s and heat`);
    } else {
      this.clean++; this.earned += PAY.job;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'clean sensor drop' });
      this.game.hud.toast('CLEAN DROP', `+${PAY.job} dollars - ${this.clean}/4 clean`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(d.x, 1, d.z) });
    this.idx++;
    if (this.idx >= DROPS.length) { this.finish(true, `Run done - ${this.earned} dollars earned`); return; }
    this.dropRing.set(DROPS[this.idx].x, 0.05, DROPS[this.idx].z, 3.2);
    this.dropBeam.setTRS(DROPS[this.idx].x, 0, DROPS[this.idx].z, 2.2, 26, 2.2);
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.dropRing.setVisible(false); this.dropBeam.setVisible(false);
    this.restoreDrag();
    const wx = this.weather();
    if (wx) { wx.auto = this.prevAuto; if (this.prevWeather) wx.setWeather?.(this.prevWeather, false); }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'storm-cell-courier' });
    if (ok && this.clean === 4) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all-clean storm gig' });
      this.game.wanted?.addHeat(-50);
      if (this.earned + PAY.gig > this.best) { this.best = this.earned + PAY.gig; try { localStorage.setItem('havocbay-storm-cell', JSON.stringify({ best: this.best })); } catch { /* private */ } }
      this.game.hud.toast('ALL CLEAN GIG', `+${PAY.gig} dollars gig bonus - weather outrun`);
    } else if (ok) {
      this.game.hud.toast('RUN DONE', `${why} - no gig bonus: a storm drop cost it`);
    } else {
      this.game.hud.toast('RUN FAILED', why);
    }
    this.setHud('');
    if (this.loan && this.game.player.vehicle !== this.loan && !this.loan.destroyed) { try { this.game.removeVehicle(this.loan); } catch { /* gone */ } }
    this.loan = null;
  }

  private restoreDrag() {
    if (this.dragCar && !this.dragCar.destroyed) (this.dragCar as any).powerScale = 1;
    this.dragCar = null; this.inCell = false;
  }

  private stepCell(d: number) {
    this.cellX += Math.sin(this.heading) * CELL_SPEED * d;
    this.cellZ += Math.cos(this.heading) * CELL_SPEED * d;
    if (this.cellX < -380 || this.cellX > 380 || this.cellZ < -380 || this.cellZ > 380) this.heading += Math.PI * 0.7;
    const pulse = 1 + Math.sin(this.game.time * 2.2) * 0.03;
    this.stormRing.set(this.cellX, 0.06, this.cellZ, CELL_R * pulse);
    this.cloud.position.set(this.cellX, 22 + Math.sin(this.game.time * 0.9) * 1.2, this.cellZ);
  }

  private checkCell() {
    const p = this.game.player.position;
    const d2 = (p.x - this.cellX) ** 2 + (p.z - this.cellZ) ** 2;
    if (this.active && d2 < 130 * 130) { this.targetX = p.x; this.targetZ = p.z; }
    else { this.targetX = 41 + Math.sin(this.game.time * 0.05) * 120; this.targetZ = -205 + Math.cos(this.game.time * 0.07) * 95; }
    const want = Math.atan2(this.targetX - this.cellX, this.targetZ - this.cellZ);
    let off = want - this.heading;
    off = Math.atan2(Math.sin(off), Math.cos(off));
    this.heading += Math.max(-0.35, Math.min(0.35, off));
    this.inCell = this.active && d2 < CELL_R * CELL_R;
    const v = this.game.player.vehicle;
    if (this.inCell && v) { (v as any).powerScale = 0.45; this.dragCar = v; }
    else if (this.dragCar && this.dragCar !== v) this.restoreDrag();
    else if (!this.inCell && this.dragCar) this.restoreDrag();
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const far = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !far || this.active;
    this.runGroup.visible = this.active && !far;
    if (!far) { if (this.wheel) this.wheel.rotation.y += dt * 1.4; if (this.vane) this.vane.rotation.y += dt * 0.25; }
    if (far && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;
    this.checkAcc += dt;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.checkCell(); }
    if (!this.active) {
      if (this.dragCar) this.restoreDrag();
      this.stormRing.set(this.cellX, 0.06, this.cellZ, CELL_R);
      this.cloud.position.set(this.cellX, 22, this.cellZ);
      this.stepCell(Math.min(dt, 0.05));
      if (this.hoursOpen() && Math.hypot(p.x - HUB_X, p.z - HUB_Z) < 14 && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'storm-cell-start', x: HUB_X, y: 1, z: HUB_Z, r: 14, priority: 5, vehicleOk: true,
          label: `Start Storm Cell Courier - 4 drops - bank ${PAY.gig} dollars clean`,
          act: () => this.start(),
        });
        this.setHud(`STORM CELL - 4 drops - clean all 4 for ${PAY.gig} dollars - best ${this.best}`);
      } else this.setHud(this.hoursOpen() ? '' : `STORM CELL - 15:00-21:00 - best ${this.best}`);
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the cell swallowed the route'); return; }
    const d = DROPS[this.idx];
    this.blip.x = d.x; this.blip.z = d.z;
    this.game.frameBlips.push(this.blip);
    this.dropRing.set(d.x, 0.05, d.z, 3.2 + Math.sin(this.game.time * 3) * 0.3);
    this.dropRing.setColor(this.inCellAt(d.x, d.z) ? 0xff5544 : 0x7be8ff);
    this.dropBeam.setTRS(d.x, 0, d.z, 2.2, 26, 2.2);
    this.stepCell(Math.min(dt, 0.05));
    (this.game as any).interact?.offer({
      id: `storm-cell-drop-${this.idx}`, x: d.x, y: 1, z: d.z, r: 9, priority: 8, vehicleOk: true, hold: 1.2,
      label: this.inCellAt(d.x, d.z) ? `Hold to drop sensor ${this.idx + 1}/4 in storm - double pay, -10s` : `Hold to drop sensor ${this.idx + 1}/4 - clean, +${PAY.job} dollars`,
      act: () => this.drop(),
    });
    this.setHud(`STORM CELL ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s - ${this.clean} clean - ${this.inCell ? 'IN THE CELL - SLOW' : 'outside the cell'}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() { return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.round(this.timeLeft), clean: this.clean, cellX: Math.round(this.cellX), cellZ: Math.round(this.cellZ), inCell: this.inCell }; }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; const wx = this.weather(); if (wx) { wx.auto = this.prevAuto; if (this.prevWeather) wx.setWeather?.(this.prevWeather, false); } }
    this.restoreDrag();
    if (this.loan && this.game.player.vehicle !== this.loan && !this.loan.destroyed) { try { this.game.removeVehicle(this.loan); } catch { /* gone */ } }
    this.loan = null;
    this.stormRing.remove(); this.dropRing.remove(); this.dropBeam.remove();
    this.cloud.geometry.dispose(); this.cloudMat.dispose();
    for (const g of this.geos) g.dispose();
    for (const grp of [this.wheel, this.vane]) grp?.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.runGroup);
    this.hud?.remove();
    delete (this.game as any).stormCellCourier;
  }
}
