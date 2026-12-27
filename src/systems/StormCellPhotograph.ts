// clearing: 24
/**
 * S2643 - Storm Cell Photograph: the lightning picks the moment.
 * A storm cell drifts with the real weather wind, so there is no marker to
 * run to: you chase the cell itself. Strikes fire on a 1 Hz schedule at one
 * of 4 orbiting rings; only a photograph taken within 2 s of a strike
 * scores. 4 strike shots pays PAY.job, 4 with no blank frame also pays
 * PAY.score; every blank frame costs PAY.petty. 5 minutes, open 12:00-20:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 980, CZ = -1810;
const GY = 89.8;                    // level plot height (tools/near.mjs)
const NEAR = 300;                   // skip all work beyond this camera distance
const RUN_SECONDS = 300;
const NEED = 4;
const PHOTO_RANGE = 50;             // metres from the cell to photograph
const STRIKE_WINDOW = 2;            // seconds after a strike that still scores
const CELL_BOUND = 150;             // cell stays within this radius of home
const RING_RADIUS = 14;             // strike rings orbit the cell at this radius

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class StormCellPhotograph implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private homeRing!: InstHandle;
  private cellBeam!: InstHandle;
  private cloud: THREE.Mesh | null = null;
  private cloudMat: THREE.MeshBasicMaterial | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#7fc4ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private shots = 0;
  private blanks = 0;
  private cellX = CX + 40;
  private cellZ = CZ - 28;
  private dirX = 0.8;
  private dirZ = -0.6;
  private strikeT = -99;
  private strikeIdx = -1;
  private strikeUsed = true;
  private nextStrike = 0;
  private tickAcc = 0;
  private prevWeather: string | null = null;
  private wins = 0;
  private runs = 0;

  constructor(private game: Game) {
    (game as any).stormCellPhotograph = this;
    this.group.name = 'storm-cell-photograph';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.buildTripod();
    props.add(this.group, 'stall', { x: CX - 7, z: CZ + 4, rotY: 0.3, text: 'STORM WATCH', color: 0x35a0ff });
    props.add(this.group, 'lamp', { x: CX + 6, z: CZ + 5, rotY: -0.4 });
    props.add(this.group, 'floodlight', { x: CX - 6, z: CZ - 6, rotY: Math.PI * 0.85 });
    props.add(this.group, 'neon', { x: CX, y: GY + 4.2, z: CZ - 6.5, text: 'STORM', color: 0x7fc4ff });
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2), color: 0x7fc4ff });
    this.homeRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.cellBeam = inst.add('beam', { x: this.cellX, y: GY, z: this.cellZ, sx: 1.2, sy: 22, sz: 1.2, color: 0x7fc4ff, owner: this.group });
    this.cloudMat = mats.uniqueBasic({ color: 0x2a4a66, transparent: true, opacity: 0.45, depthWrite: false, fog: false });
    this.cloud = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12), this.cloudMat);
    this.cloud.castShadow = false;
    this.cloud.scale.set(18, 5, 18);
    this.cloud.position.set(this.cellX, GY + 15, this.cellZ);
    this.cloud.userData.noBatch = true;
    this.group.add(this.cloud);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'You went down - chase over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'storm-cell', name: 'STORM CELL', glyph: 'S', bg: '#14304a',
        rows: () => [
          { t: 'Storm Cell', s: this.active ? `${this.shots}/${NEED} shots - ${Math.ceil(this.timeLeft)}s left` : this.isOpen() ? `Open 12:00-20:00 - entry ${PAY.petty} dollars` : 'Closed - opens 12:00', c: '#7fc4ff' },
          { t: 'Start a chase', s: this.active ? 'Chase live' : `5 minutes - 4 strike shots pay ${PAY.job} dollars`, act: () => this.tryStart() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 20;
  }

  busy(): boolean { return this.active; }

  private buildTripod() {
    const steel: THREE.BufferGeometry[] = [];
    const addBox = (x: number, y: number, z: number, w: number, h: number, d: number, rx = 0, ry = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); steel.push(g);
    };
    const addCyl = (x: number, y: number, z: number, r: number, h: number, rx = 0, ry = 0, rz = 0) => {
      const g = new THREE.CylinderGeometry(r, r, h, 10).toNonIndexed();
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); steel.push(g);
    };
    // Three splayed legs, head, body and lens barrel on the tripod head.
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.5;
      addCyl(CX + Math.cos(a) * 0.55, GY + 0.75, CZ + Math.sin(a) * 0.55, 0.06, 1.6, Math.cos(a) * 0.42, 0, -Math.sin(a) * 0.42);
    }
    addCyl(CX, GY + 1.62, CZ, 0.14, 0.3);
    addBox(CX, GY + 1.95, CZ, 0.55, 0.4, 0.85);
    addCyl(CX, GY + 1.95, CZ + 0.6, 0.13, 0.45, Math.PI / 2);
    addCyl(CX, GY + 1.95, CZ + 0.85, 0.09, 0.2, Math.PI / 2);
    addBox(CX + 0.4, GY + 2.15, CZ, 0.08, 0.28, 0.08);
    addBox(CX, GY + 0.06, CZ, 1.5, 0.08, 1.5);
    const geo = mergeGeometries(steel, false);
    steel.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x39424e, roughness: 0.45, metalness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  /** Entry point from the tripod offer / phone: hours + entry fee, then start(). */
  tryStart() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.isOpen()) { this.game.hud.toast('CLOSED', 'Storm Cell opens 12:00-20:00'); return; }
    if (!charge(this.game, PAY.petty, 'storm cell entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.start();
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    const w = (this.game as any).weather;
    if (w) {
      this.prevWeather = typeof w.name === 'string' ? w.name : null;
      try { if (typeof w.setWeather === 'function') w.setWeather('storm', true); } catch { /* cell drifts anyway */ }
    }
    this.active = true;
    this.timeLeft = RUN_SECONDS;
    this.shots = 0; this.blanks = 0;
    this.tickAcc = 0;
    this.strikeUsed = true; this.strikeT = -99;
    this.nextStrike = this.game.time + 4;
    // Cell starts downwind-ish, then steers by the real wind on the 1 Hz tick.
    this.dirX = 0.8; this.dirZ = -0.6;
    this.cellX = CX + 45; this.cellZ = CZ - 32;
    this.game.bus.emit('mission', { kind: 'start', id: 'storm-cell-photograph', text: `Chase the cell - 4 strike shots in 5 minutes` });
    this.game.hud.toast('STORM CELL', `Follow the cell - photograph within 2 s of a flash. 4 shots pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() { this.endRun(false, '', true); }

  private finish() {
    const clean = this.blanks === 0;
    this.wins++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'storm cell photograph set' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'storm-cell-photograph', text: `4 strike shots - +${PAY.job} dollars` });
    this.game.hud.toast('STORM SET!', `4 strike shots - +${PAY.job} dollars${clean ? ` and +${PAY.score} dollars clean` : ''}`);
    if (clean) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'storm cell clean set, no blank frames' });
      this.game.hud.toast('NO BLANK FRAMES', `Clean bonus - +${PAY.score} dollars`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    this.endRun(true, '', true);
  }

  private endRun(ok: boolean, why: string, silent = false) {
    if (!this.active) return;
    this.active = false;
    this.runs++;
    const w = (this.game as any).weather;
    if (this.prevWeather && w && typeof w.setWeather === 'function' && w.name === 'storm') {
      try { w.setWeather(this.prevWeather, true); } catch { /* leave weather alone */ }
    }
    this.prevWeather = null;
    if (!silent && !ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'storm-cell-photograph', text: why });
      this.game.hud.toast('CHASE OVER', why);
    }
    this.setHud('');
  }

  private takePhoto() {
    if (!this.active) return;
    const fresh = !this.strikeUsed && this.game.time - this.strikeT <= STRIKE_WINDOW;
    if (fresh) {
      this.strikeUsed = true;
      this.shots++;
      this.game.hud.toast(`STRIKE SHOT ${this.shots}/${NEED}`, `Flash caught - ${NEED - this.shots} to go`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
      if (this.shots >= NEED) this.finish();
      return;
    }
    this.blanks++;
    takeUpTo(this.game, PAY.petty, 'blank storm frame');
    this.game.hud.toast('BLANK FRAME', `No flash in time - -${PAY.petty} dollars (${this.blanks} blank${this.blanks === 1 ? '' : 's'})`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  /** 1 Hz: steer the cell by the weather wind, keep it bounded, schedule strikes. */
  private tick() {
    const w = (this.game as any).weather;
    if (w && w.wind && typeof w.wind.x === 'number' && typeof w.wind.z === 'number') {
      const len = Math.hypot(w.wind.x, w.wind.z);
      if (len > 0.5) { this.dirX = w.wind.x / len; this.dirZ = w.wind.z / len; }
    }
    const ox = this.cellX - CX, oz = this.cellZ - CZ;
    if (ox * ox + oz * oz > CELL_BOUND * CELL_BOUND) {
      const len = Math.hypot(ox, oz) || 1;
      this.cellX = CX + (ox / len) * CELL_BOUND;
      this.cellZ = CZ + (oz / len) * CELL_BOUND;
      this.dirX = -ox / len; this.dirZ = -oz / len;
    }
    if (this.active && this.game.time >= this.nextStrike) {
      this.strikeIdx = Math.floor(Math.random() * 4);
      this.strikeT = this.game.time;
      this.strikeUsed = false;
      this.nextStrike = this.game.time + 3.5 + Math.random() * 3.5;
    }
  }

  private showCell(d: number) {
    const speed = this.active ? 6 : 2.2;
    if (this.active) {
      this.cellX += this.dirX * speed * d;
      this.cellZ += this.dirZ * speed * d;
    } else {
      this.cellX += -Math.sin(this.game.time * 0.05) * speed * d;
      this.cellZ += Math.cos(this.game.time * 0.05) * speed * d;
    }
    if (this.cloud) this.cloud.position.set(this.cellX, GY + 15, this.cellZ);
    this.cellBeam.set(this.cellX, GY, this.cellZ, 1);
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI * 0.5 + this.game.time * 0.15;
      const x = this.cellX + Math.cos(a) * RING_RADIUS;
      const z = this.cellZ + Math.sin(a) * RING_RADIUS;
      const fresh = this.active && i === this.strikeIdx && this.game.time - this.strikeT < 1.2;
      _m.makeTranslation(x, GY + 0.06, z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, fresh ? _c.setHex(0xffffff) : this.active && i === this.strikeIdx && !this.strikeUsed ? _c.setHex(0xffd23f) : _c.setHex(0x7fc4ff));
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!this.group.visible) return;
    this.tickAcc += d;
    if (this.tickAcc >= 1) { this.tickAcc -= 1; this.tick(); }
    this.showCell(d);
    const p = this.game.player.position;
    if (!this.active) {
      this.homeRing.setVisible(camNear);
      if (camNear && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        if (this.isOpen()) {
          (this.game as any).interact?.offer({
            id: 'storm-cell-entry', x: CX, y: 1, z: CZ, r: 6, priority: 4, vehicleOk: true,
            label: `Storm Cell chase - ${PAY.petty} dollars entry, 4 strike shots in 5 minutes`,
            act: () => this.tryStart(),
          });
          this.setHud(`STORM CELL - 12:00-20:00 - entry ${PAY.petty} dollars, 4 shots pays ${PAY.job} dollars`);
        } else this.setHud('STORM CELL opens 12:00-20:00');
      } else this.setHud('');
      return;
    }
    // ---- live chase ----
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false, 'The cell passed - out of time'); return; }
    this.homeRing.setVisible(false);
    const dCell = Math.hypot(p.x - this.cellX, p.z - this.cellZ);
    if (camNear) {
      this.blip.x = this.cellX; this.blip.z = this.cellZ; this.blip.color = '#7fc4ff'; this.blip.size = 9;
      this.game.frameBlips.push(this.blip);
    }
    const fresh = !this.strikeUsed && this.game.time - this.strikeT <= STRIKE_WINDOW;
    if (!this.game.dead && dCell <= PHOTO_RANGE) {
      (this.game as any).interact?.offer({
        id: 'storm-cell-photo', x: this.cellX, y: 1, z: this.cellZ, r: PHOTO_RANGE, priority: 5, vehicleOk: true, hold: 0.4,
        label: fresh ? 'PHOTOGRAPH THE STRIKE!' : 'Photograph - wait for a flash',
        act: () => this.takePhoto(),
      });
    }
    this.setHud(fresh
      ? `STRIKE! ${this.shots}/${NEED} - photograph now - ${Math.ceil(this.timeLeft)}s left`
      : `STORM CELL ${this.shots}/${NEED} - ${Math.ceil(this.timeLeft)}s left - cell ${Math.round(dCell)} m${dCell <= PHOTO_RANGE ? ' - wait for flash' : ''}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      shots: this.shots, blanks: this.blanks, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      cell: { x: Math.round(this.cellX), z: Math.round(this.cellZ) },
      strikeAge: Math.round((this.game.time - this.strikeT) * 10) / 10, open: this.isOpen(),
      runs: this.runs, wins: this.wins,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.active) this.endRun(false, '', true);
    try { this.rings.dispose(); this.homeRing.remove(); this.cellBeam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m !== this.cloud) m.geometry.dispose();
    });
    this.cloud?.geometry.dispose();
    this.cloudMat?.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).stormCellPhotograph;
  }
}
