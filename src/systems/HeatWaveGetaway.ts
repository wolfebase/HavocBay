/**
 * S1140 Heat Wave Getaway - 3 stars, 3 minutes, no scanner.
 * At (41, -205), 22:00-04:00, in your own car: start a getaway with 300 heat
 * pre-loaded (about 3 stars), then drive to 4 scanner towers in order and hold
 * 1 s at each to jam it. Each jam pays PAY.petty and, while wanted, bleeds
 * 0.5 star (-50 heat). Jamming all 4 pays PAY.big. A scanner ping every 20 s
 * costs 10 s and re-lights +25 heat; a jam more than 20 s past its 40 s
 * budget pays half.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 41, CZ = -205; // run places (towers) stay here
const CART_X = 69, CART_Z = -205; // lemonade corner on the pavement of street x 82
const NEAR = 300;
const DURATION = 180;
const HOLD_S = 1;
const JAM_R = 6;
const START_R = 7;
const PING_EVERY = 20;
const PING_COST = 10;
const BUDGET = 40;
const LATE_GRACE = 20;
const OPEN_H = 22, CLOSE_H = 4;
const COOLDOWN = 30;

const TOWERS: readonly (readonly [number, number])[] = [
  [CX - 38, CZ - 48],
  [CX + 52, CZ - 42],
  [CX - 48, CZ + 52],
  [CX + 44, CZ + 56],
];

export class HeatWaveGetaway implements System {
  static anchor = { x: CART_X, z: CART_Z, r: 110 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CART_X, z: CART_Z, color: '#ff5544', size: 9 };
  private lemons: InstBatch | null = null;
  private poles: InstBatch;
  private orbs: InstBatch;
  private ring: ReturnType<typeof inst.add>;
  private geos: THREE.BufferGeometry[] = [];
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private towerT = 0;
  private pingT = PING_EVERY;
  private cooldown = 0;
  private jammed = 0;
  private disposed = false;
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).heatWaveGetaway = this;
    this.group.name = 'heat-wave-getaway';
    this.dynGroup.name = 'heat-wave-getaway-dyn';
    this.buildStatic();
    this.buildCart();
    this.dynGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.poles = inst.batch('pole', TOWERS.length, { owner: this.dynGroup });
    this.orbs = inst.batch('orb', TOWERS.length, { owner: this.dynGroup });
    for (let i = 0; i < TOWERS.length; i++) {
      this.tmpM.makeScale(0.35, 12, 0.35).setPosition(TOWERS[i][0], 0, TOWERS[i][1]);
      this.poles.setMatrixAt(i, this.tmpM);
      this.tmpM.makeScale(0.7, 0.7, 0.7).setPosition(TOWERS[i][0], 12.6, TOWERS[i][1]);
      this.orbs.setMatrixAt(i, this.tmpM);
      this.orbs.setColorAt(i, this.tmpC.set(0x5577aa));
    }
    this.poles.visible = false;
    this.orbs.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff5544, owner: this.dynGroup, visible: false });
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      jammed: this.jammed,
      target: this.state === 'active' ? this.idx : -1,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      wantedLevel: (this.game.wanted as any)?.level ?? -1,
      inVehicle: !!this.game.player?.vehicle,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private addHeat(h: number) {
    const w = (this.game as any).wanted;
    if (w && typeof w.addHeat === 'function') { try { w.addHeat(h); } catch { /* wanted not ready */ } }
  }

  private wantedLevel(): number {
    const lv = (this.game as any).wanted?.level;
    return typeof lv === 'number' ? lv : 0;
  }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ }
  }

  private buildStatic() {
    const body: THREE.BufferGeometry[] = [];
    const accent: THREE.BufferGeometry[] = [];
    const box = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      arr.push(g);
    };
    const cyl = (arr: THREE.BufferGeometry[], r: number, h: number, x: number, y: number, z: number, seg = 12) => {
      const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
      g.translate(x, y, z);
      arr.push(g);
    };
    box(body, 12, 0.3, 12, CX, 0.15, CZ); // jammer-van pad
    box(body, 4.4, 2.4, 2, CX - 3.4, 1.2, CZ - 2.6, 0.15); // hut
    box(body, 4.6, 0.15, 2.2, CX - 3.4, 2.5, CZ - 2.6); // hut roof
    box(body, 1.4, 1.1, 1.1, CX + 3, 0.55, CZ + 3.2);
    box(body, 1.1, 1.1, 1.1, CX + 4.2, 0.55, CZ + 2.2, 0.4);
    box(body, 0.9, 0.9, 0.9, CX + 3.6, 1.55, CZ + 2.7, 0.2);
    cyl(body, 0.12, 7, CX - 3.4, 3.5, CZ - 3.6, 8); // hut antenna
    cyl(body, 0.5, 0.5, CX - 3.4, 7.2, CZ - 3.6, 10);
    cyl(accent, 0.22, 7, CX + 4.6, 3.5, CZ - 4, 8); // orange beacon mast
    box(accent, 1.2, 0.3, 1.2, CX + 4.6, 7.15, CZ - 4);
    box(accent, 3, 0.5, 0.3, CX, 0.55, CZ - 5.4);
    const mergedBody = mergeGeometries(body, false);
    body.forEach((g) => g.dispose());
    if (mergedBody) {
      this.geos.push(mergedBody);
      const mesh = new THREE.Mesh(mergedBody, mats.std({ color: 0x6b7078, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.dynGroup.add(mesh);
    }
    const mergedAccent = mergeGeometries(accent, false);
    accent.forEach((g) => g.dispose());
    if (mergedAccent) {
      this.geos.push(mergedAccent);
      const mesh = new THREE.Mesh(mergedAccent, mats.std({ color: 0xff7722, roughness: 0.55, emissive: 0x662200, emissiveIntensity: 0.6 }));
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.dynGroup.add(mesh);
    }
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [];
    const col = (g: THREE.BufferGeometry, c: number) => {
      const cc = new THREE.Color(c); const n = g.attributes.position.count; const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = cc.r; a[i * 3 + 1] = cc.g; a[i * 3 + 2] = cc.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
    };
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, c: number, ry = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz); g.translate(x, y, z); parts.push(col(g, c));
    };
    const cyl = (x: number, y: number, z: number, rt: number, rb: number, h: number, c: number, seg = 12, rx = 0, rz = 0) => {
      const g = new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed(); if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); g.translate(x, y, z); parts.push(col(g, c));
    };
    // White cart with wheels, facing the street.
    box(CART_X, 0.55, CART_Z, 1.7, 0.5, 0.9, 0xefe4cc); box(CART_X, 0.88, CART_Z, 1.8, 0.07, 1.0, 0xefe4cc);
    box(CART_X, 0.4, CART_Z - 0.48, 1.6, 0.5, 0.06, 0xefe4cc); box(CART_X, 1.3, CART_Z - 0.45, 1.6, 0.9, 0.05, 0xefe4cc);
    cyl(CART_X - 0.55, 0.32, CART_Z + 0.5, 0.32, 0.32, 0.08, 0x2e3136, 14, Math.PI / 2);
    cyl(CART_X + 0.55, 0.32, CART_Z + 0.5, 0.32, 0.32, 0.08, 0x2e3136, 14, Math.PI / 2);
    cyl(CART_X, 1.4, CART_Z - 0.3, 0.03, 0.03, 1.6, 0x4a525c, 8); // parasol pole
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; box(CART_X + Math.sin(a) * 0.48, 2.25, CART_Z - 0.3 + Math.cos(a) * 0.48, 0.28, 0.05, 0.55, i % 2 ? 0xd94f3d : 0xefe4cc, a); } // striped parasol
    // Glass jugs with ice on the counter.
    cyl(CART_X - 0.55, 1.08, CART_Z + 0.15, 0.13, 0.13, 0.35, 0xbfe0e8, 10);
    cyl(CART_X + 0.55, 1.08, CART_Z + 0.15, 0.13, 0.13, 0.35, 0xbfe0e8, 10);
    box(CART_X - 0.55, 1.28, CART_Z + 0.15, 0.16, 0.06, 0.16, 0xefe4cc); box(CART_X + 0.55, 1.28, CART_Z + 0.15, 0.16, 0.06, 0.16, 0xefe4cc);
    // Two crooked stools.
    box(CART_X - 1.5, 0.45, CART_Z + 0.3, 0.45, 0.06, 0.45, 0x6b4a33, 0, 0.08);
    box(CART_X + 1.5, 0.45, CART_Z + 0.4, 0.45, 0.06, 0.45, 0x6b4a33, 0.2, -0.08);
    for (const [sx, sz, lean] of [[-1.65, 0.15, 0.06], [-1.35, 0.45, -0.05], [1.35, 0.25, -0.06], [1.65, 0.55, 0.05]] as const) box(CART_X + sx, 0.22, CART_Z + sz, 0.05, 0.44, 0.05, 0x4a3a28, 0, lean);
    // Thermometer, 1.6 m high, red column.
    cyl(CART_X + 1.15, 0.8, CART_Z - 0.7, 0.04, 0.04, 1.6, 0x4a525c, 8);
    cyl(CART_X + 1.15, 0.85, CART_Z - 0.7, 0.07, 0.07, 1.3, 0xefe4cc, 10);
    cyl(CART_X + 1.15, 0.45, CART_Z - 0.7, 0.045, 0.045, 0.7, 0xd8322a, 8);
    cyl(CART_X + 1.15, 0.25, CART_Z - 0.7, 0.09, 0.09, 0.12, 0xd8322a, 10);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Pyramid of lemons on the counter (instanced spheres).
    this.lemons = inst.batch('sphere', 10, { owner: this.group, color: 0xf2c230 });
    const pos: [number, number, number][] = [[-0.25, 1.0, 0.3], [0.0, 1.0, 0.3], [0.25, 1.0, 0.3], [-0.13, 1.0, -0.05], [0.13, 1.0, -0.05], [-0.25, 1.14, 0.12], [0.0, 1.14, 0.12], [0.25, 1.14, 0.12], [-0.12, 1.14, -0.18], [0.0, 1.28, 0.05]];
    pos.forEach(([dx, y, dz], i) => { this.tmpM.makeScale(0.13, 0.12, 0.13).setPosition(CART_X + dx, y, CART_Z + dz); this.lemons!.setMatrixAt(i, this.tmpM); this.lemons!.setColorAt(i, this.tmpC.set(i % 3 ? 0xf2c230 : 0xe8a81c)); });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private paintTowers(pulse: number) {
    for (let i = 0; i < TOWERS.length; i++) {
      if (i < this.idx) {
        this.orbs.setColorAt(i, this.tmpC.set(0x3cdc5a));
        this.tmpM.makeScale(0.7, 0.7, 0.7).setPosition(TOWERS[i][0], 12.6, TOWERS[i][1]);
      } else if (i === this.idx) {
        const late = this.towerT > BUDGET + LATE_GRACE;
        this.orbs.setColorAt(i, this.tmpC.set(late ? 0xff2222 : 0xffaa33));
        const s = 0.7 + Math.sin(pulse * 6) * 0.15;
        this.tmpM.makeScale(s, s, s).setPosition(TOWERS[i][0], 12.6, TOWERS[i][1]);
      } else {
        this.orbs.setColorAt(i, this.tmpC.set(0x5577aa));
        this.tmpM.makeScale(0.7, 0.7, 0.7).setPosition(TOWERS[i][0], 12.6, TOWERS[i][1]);
      }
      this.orbs.setMatrixAt(i, this.tmpM);
    }
    const [tx, tz] = TOWERS[this.idx];
    this.ring.set(tx, 0.06, tz, 5 + Math.sin(pulse * 4) * 0.4);
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('TOO EARLY', `Getaways run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.game.player?.vehicle) { this.game.hud.toast('NEED A CAR', 'Get in your car to start the getaway'); return; }
    this.state = 'active';
    this.idx = 0;
    this.jammed = 0;
    this.timeLeft = DURATION;
    this.towerT = 0;
    this.pingT = PING_EVERY;
    this.dynGroup.visible = true;
    this.poles.visible = true;
    this.orbs.visible = true;
    this.ring.setVisible(true);
    this.addHeat(300);
    this.game.bus.emit('mission', { kind: 'start', id: 'heat-wave-getaway', text: 'Jam 4 scanner towers in 3 minutes' });
    this.game.hud.toast('GETAWAY LIVE', `3 stars on you - jam 4 towers in ${DURATION} seconds`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private jamTower() {
    if (this.state !== 'active') return;
    const late = this.towerT > BUDGET + LATE_GRACE;
    const wasWanted = this.wantedLevel() > 0;
    const pay = late ? Math.floor(PAY.petty / 2) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'scanner tower jammed' });
    if (wasWanted) this.addHeat(-50);
    this.jammed++;
    this.sound(late ? '/assets/audio/kenney-interface-sounds/error_001.ogg' : '/assets/audio/kenney-interface-sounds/success_001.ogg');
    if (this.idx + 1 >= TOWERS.length) {
      this.game.hud.toast('ALL TOWERS JAMMED', wasWanted ? `Heat bled - +${pay} dollars` : `+${pay} dollars`);
      this.finish(true);
      return;
    }
    this.idx++;
    this.towerT = 0;
    this.game.hud.toast(`TOWER ${this.jammed}/4 JAMMED`, late ? `Late - half pay +${pay} dollars` : `+${pay} dollars${wasWanted ? ' - heat down 0.5 star' : ''}`);
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'heat wave getaway complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'heat-wave-getaway' });
      this.game.hud.toast('GETAWAY CLEAN', `All 4 towers jammed - bonus +${PAY.big} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'heat-wave-getaway' });
      this.game.hud.toast('GETAWAY FAILED', why || 'Out of time');
    }
    this.dynGroup.visible = false;
    this.poles.visible = false;
    this.orbs.visible = false;
    this.ring.setVisible(false);
    this.setHud('');
    this.cooldown = COOLDOWN;
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      this.group.visible = false;
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      this.towerT += dt;
      this.pingT -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - scanners caught you'); return; }
      if (this.pingT <= 0) {
        this.pingT = PING_EVERY;
        this.timeLeft = Math.max(0, this.timeLeft - PING_COST);
        this.addHeat(25);
        this.game.hud.toast('SCANNER PING', `-${PING_COST} seconds - heat re-lit`);
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
        if (this.timeLeft <= 0) { this.finish(false, 'Out of time - scanners caught you'); return; }
      }
      const [tx, tz] = TOWERS[this.idx];
      this.blip.x = tx; this.blip.z = tz;
      this.game.frameBlips.push(this.blip);
      const mins = Math.floor(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
      const late = this.towerT > BUDGET + LATE_GRACE;
      this.setHud(`GETAWAY ${this.jammed}/4 JAMMED - ${mins}:${String(secs).padStart(2, '0')} left${late ? ' - LATE, HALF PAY' : this.towerT > BUDGET ? ` - ${Math.ceil(BUDGET + LATE_GRACE - this.towerT)}s to full pay` : ''}`);
      if (!camFar) {
        this.dynGroup.visible = true;
        this.paintTowers(this.game.time);
        const inter = (this.game as any).interact;
        if (inter && Math.hypot(p.x - tx, p.z - tz) < JAM_R) {
          const pay = late ? Math.floor(PAY.petty / 2) : PAY.petty;
          inter.offer({
            id: 'heat-wave-jam', x: tx, y: 1, z: tz, r: JAM_R, priority: 8, vehicleOk: true, hold: HOLD_S,
            label: `Hold to jam tower ${this.idx + 1}/4 - ${pay} dollars${late ? ' (late, half pay)' : ''}`,
            act: () => this.jamTower(),
          });
        }
      } else {
        this.dynGroup.visible = false;
      }
      return;
    }

    // Idle
    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const inCar = !!this.game.player?.vehicle;
    if (!this.hoursOpen()) {
      this.setHud(`HEAT WAVE GETAWAY ${OPEN_H}:00-${CLOSE_H}:00 - drive in, jam 4 towers, bank ${PAY.big} dollars`);
      return;
    }
    if (this.cooldown > 0) {
      this.setHud(`GETAWAY - next run in ${Math.ceil(this.cooldown)}s`);
      return;
    }
    if (!inCar) {
      this.setHud(`HEAT WAVE GETAWAY - get in a car to start - 4 towers, ${PAY.big} dollars`);
      return;
    }
    this.setHud(`HEAT WAVE GETAWAY - jam 4 towers in ${DURATION}s - finish pays ${PAY.big} dollars`);
    const dist = Math.hypot(p.x - CART_X, p.z - CART_Z);
    if (dist < START_R) {
      const inter = (this.game as any).interact;
      if (inter) {
        inter.offer({
          id: 'heat-wave-start', x: CART_X, y: 1, z: CART_Z, r: START_R, priority: 5, vehicleOk: true,
          label: `Start getaway - 3 stars, 4 towers, ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') { this.state = 'idle'; this.dynGroup.visible = false; }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.lemons?.dispose();
    this.poles.dispose();
    this.orbs.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).heatWaveGetaway;
  }
}
