import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';

const CX = -600, CZ = 483; // south field, ground y 0, flat
const NEAR = 300;
const X0 = -634, X1 = -566, LEN = X1 - X0; // rail run, 68 m
const BINS = 10;
const RUN_TIME = 150;
const PENALTY = 10;
const OPEN_H = 10, CLOSE_H = 19;
const LANE_Z = [-17, -6, 5, 16]; // lane centres rel. CZ
const LINE_COL = [0xb8622a, 0x2a4a7a, 0x8a8f96, 0x8a7a3a];
const PAINT_CAP = 240;
const SHEEN_N = 10;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _f = new THREE.Vector3(), _c = new THREE.Color();

export class SkidPaintSalt implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // cones, crates, lamp, floodlight: run only
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private lineIdx = 0;
  private bins = new Uint8Array(4 * BINS);
  private painted = 0;
  private paint: InstBatch | null = null;
  private sheen: InstBatch | null = null;
  private sheenLine = -1;
  private sheenT = 0;
  private paintIdx = 0;
  private paintUsed = 0;
  private hasLastPaint = false;
  private lx = 0; private lz = 0;
  private lastProj = -1;
  private straightT = 0;
  private penCool = 0;
  private sampleAcc = 0;
  private car: any = null;
  private restRing: InstHandle | null = null;
  private rings: InstHandle[] = [];
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffa028', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).skidPaintSalt = this;
    this.group.name = 'skid-paint-salt';
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'skid-paint-salt-run'; this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.build();
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false); });
  }

  busy() { return this.running; }

  private build() {
    // Salt flat: one slab, one steel mesh (rails + ties + gantry frame). 3 materials total.
    const saltParts: THREE.BufferGeometry[] = [];
    const slab = new THREE.BoxGeometry(82, 0.08, 48).toNonIndexed();
    slab.translate(CX, 0.04, CZ);
    saltParts.push(slab);
    const saltGeo = mergeGeometries(saltParts, false);
    saltParts.forEach((g) => g.dispose());
    if (saltGeo) {
      this.myGeos.push(saltGeo);
      const mesh = new THREE.Mesh(saltGeo, mats.std({ color: 0xd9d2c2, roughness: 0.95 }));
      mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const steelParts: THREE.BufferGeometry[] = [];
    for (let li = 0; li < 4; li++) {
      const z = CZ + LANE_Z[li];
      for (const off of [-1.4, 1.4]) {
        const rail = new THREE.BoxGeometry(LEN, 0.14, 0.18).toNonIndexed();
        rail.translate((X0 + X1) / 2, 0.12, z + off);
        steelParts.push(rail);
      }
      for (let x = X0 + 2; x < X1 - 1; x += 4) {
        const tie = new THREE.BoxGeometry(0.28, 0.07, 3.6).toNonIndexed();
        tie.translate(x, 0.05, z);
        steelParts.push(tie);
      }
    }
    for (const z of [CZ - 29, CZ + 29]) { // sodium gantry posts, beam across all four lanes
      const post = new THREE.BoxGeometry(0.35, 6, 0.35).toNonIndexed();
      post.translate(X0 - 4, 3, z);
      steelParts.push(post);
    }
    const beam = new THREE.BoxGeometry(0.35, 0.4, 58.5).toNonIndexed();
    beam.translate(X0 - 4, 6, CZ);
    steelParts.push(beam);
    const steelGeo = mergeGeometries(steelParts, false);
    steelParts.forEach((g) => g.dispose());
    if (steelGeo) {
      this.myGeos.push(steelGeo);
      const mesh = new THREE.Mesh(steelGeo, mats.std({ color: 0x6a6e74, roughness: 0.4, metalness: 0.8 }));
      mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.lampMat = mats.unique({ color: 0x2a1c08, emissive: 0xffa028, emissiveIntensity: 1.4 });
    const lampGeo = new THREE.BoxGeometry(1.3, 0.3, 2).toNonIndexed();
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(X0 - 4, 5.72, CZ); lamp.castShadow = false;
    this.group.add(lamp);
    // Rest: the PAINT sign and one ring only.
    props.add(this.group, 'sign', { x: X0 - 6, z: CZ, rotY: Math.PI / 2, text: 'PAINT\nSALT', color: 0xffa028 });
    this.restRing = inst.add('ring', { x: X0 + 1, y: 0.12, z: CZ + LANE_Z[0], scale: 2.6, color: 0xffa028, owner: this.group });
    // Run only: 4 end rings per lane, cones, crates, lamp, floodlight.
    for (let i = 0; i < 4; i++) {
      this.rings.push(inst.add('ring', { x: X0 + 1, y: 0.12, z: CZ + LANE_Z[i], scale: 2.2, color: LINE_COL[i], owner: this.runGroup, visible: false }));
      this.rings.push(inst.add('ring', { x: X1 - 1, y: 0.12, z: CZ + LANE_Z[i], scale: 2.2, color: LINE_COL[i], owner: this.runGroup, visible: false }));
    }
    props.add(this.runGroup, 'cones', { x: X0 + 2, z: CZ - 26, rotY: Math.PI / 2, color: 0xff6a2f });
    props.add(this.runGroup, 'cones', { x: X1 - 2, z: CZ + 26, rotY: -Math.PI / 2, color: 0xff6a2f });
    props.add(this.runGroup, 'crates', { x: X1 - 4, z: CZ - 24, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.runGroup, 'lamp', { x: X0 + 2, z: CZ + 24, color: 0xffd98a });
    props.add(this.runGroup, 'floodlight', { x: X1 - 4, z: CZ + 24, rotY: Math.PI, color: 0xffe6a0 });
    this.paint = inst.batch('disc', PAINT_CAP, { owner: this.runGroup, color: 0xffffff });
    this.paint.count = 0;
    this.sheen = inst.batch('orb', SHEEN_N, { owner: this.runGroup, color: 0xffffff });
    this.sheen.count = SHEEN_N;
    this.sheen.visible = false;
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sports', new THREE.Vector3(X0 + 2, 0.9, CZ + LANE_Z[0]), Math.PI / 2, 0x9a5a2a);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  start() {
    if (this.disposed || this.running) return;
    this.running = true;
    this.timeLeft = RUN_TIME;
    this.lineIdx = 0;
    this.bins.fill(0);
    this.painted = 0;
    this.paintIdx = 0; this.paintUsed = 0; this.hasLastPaint = false;
    this.lastProj = -1; this.straightT = 0; this.penCool = 0; this.sampleAcc = 0; this.sheenLine = -1; this.sheenT = 0;
    this.runGroup.visible = true;
    for (const r of this.rings) r.setVisible(true);
    if (this.paint) this.paint.count = 0;
    if (this.sheen) this.sheen.visible = true;
    this.spawnCar();
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'skid-paint-salt', text: 'Paint 4 lines by drifting' });
    this.game.hud.toast('SKID PAINT SALT', 'Drift along each line - straight or backwards smears it');
    this.setHud('Paint line 1 of 4 - drift only');
  }

  stop(win: boolean) {
    if (!this.running) return;
    this.running = false;
    this.runGroup.visible = false;
    for (const r of this.rings) r.setVisible(false);
    if (this.paint) this.paint.count = 0;
    if (this.sheen) this.sheen.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'skid-paint-salt' });
  }

  private refreshRings() {
    for (let i = 0; i < this.rings.length; i++) {
      const line = Math.floor(i / 2);
      const h = this.rings[i];
      if (this.running && line === this.lineIdx) h.setColor(0xffffff);
      else if (this.running && line < this.lineIdx) h.setColor(0x3cdc5a);
      else h.setColor(LINE_COL[line]);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private penalty(reason: string) {
    if (this.penCool > 0) return;
    this.penCool = 5;
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.game.hud.toast(reason, `-${PENALTY} seconds`);
  }

  private sample(v: any) {
    const p = v.position as THREE.Vector3;
    const drift = v.slip > 0.45 && v.speedKmh > 25;
    const speed = v.speedKmh || 0;
    const gz = CZ + LANE_Z[this.lineIdx];
    const onLine = Math.abs(p.z - gz) < 3.2 && p.x > X0 - 3 && p.x < X1 + 3;
    if (onLine) {
      const proj = (p.x - X0) / LEN;
      if (drift) {
        this.straightT = 0;
        if (this.lastProj >= 0 && proj < this.lastProj - 0.03 && this.paintedOnLine() > 0) {
          for (let b = 0; b < BINS; b++) if (this.bins[this.lineIdx * BINS + b]) { this.bins[this.lineIdx * BINS + b] = 0; this.painted--; break; }
          this.penalty('SMEARED - PAINTED BACKWARDS');
        }
        const bin = Math.max(0, Math.min(BINS - 1, Math.floor(proj * BINS)));
        if (!this.bins[this.lineIdx * BINS + bin]) { this.bins[this.lineIdx * BINS + bin] = 1; this.painted++; }
        this.lastProj = proj;
        this.layPaint(v);
        if (this.paintedOnLine() >= BINS) {
          this.game.hud.toast(`LINE ${this.lineIdx + 1} CLEAN`, this.lineIdx < 3 ? 'Next line - drift it' : 'All 4 painted');
          this.lineIdx++;
          this.lastProj = -1;
          if (this.lineIdx >= 4) { this.win(); return; }
          this.refreshRings();
        }
      } else if (speed > 30 && v.slip < 0.25) {
        this.straightT += 0.1;
        if (this.straightT >= 1.2) { this.straightT = 0; this.penalty('STRAIGHT RUN - NO DRIFT'); }
      } else {
        this.straightT = 0;
      }
    } else if (drift) {
      this.layPaint(v);
    }
    if (!onLine) this.lastProj = -1;
  }

  private paintedOnLine(): number {
    let n = 0;
    for (let b = 0; b < BINS; b++) if (this.bins[this.lineIdx * BINS + b]) n++;
    return n;
  }

  private layPaint(v: any) {
    const p = v.position as THREE.Vector3;
    if (this.hasLastPaint && (p.x - this.lx) ** 2 + (p.z - this.lz) ** 2 < 1.44) return;
    this.hasLastPaint = true; this.lx = p.x; this.lz = p.z;
    const paint = this.paint; if (!paint) return;
    _f.set(0, 0, 1).applyQuaternion(v.quaternion as THREE.Quaternion);
    const yaw = Math.atan2(_f.x, _f.z);
    _q.setFromAxisAngle(_p.set(0, 1, 0), yaw);
    _m.compose(_p.set(p.x, 0.1, p.z), _q, _s.set(2.4, 1, 2.8));
    paint.setMatrixAt(this.paintIdx, _m);
    paint.setColorAt(this.paintIdx, _c.setHex(LINE_COL[this.lineIdx % 4]));
    this.paintIdx = (this.paintIdx + 1) % PAINT_CAP;
    if (this.paintUsed < PAINT_CAP) this.paintUsed++;
    paint.count = this.paintUsed;
  }

  private stepSheen(d: number) {
    const sheen = this.sheen; if (!sheen) return;
    this.sheenT += d;
    if (this.sheenLine !== this.lineIdx) {
      this.sheenLine = this.lineIdx;
      for (let i = 0; i < SHEEN_N; i++) sheen.setColorAt(i, _c.setHex(LINE_COL[this.lineIdx % 4]));
    }
    const z = CZ + LANE_Z[this.lineIdx];
    for (let i = 0; i < SHEEN_N; i++) {
      const x = X0 + ((this.sheenT * 16 + i * 7.5) % (LEN + 10)) - 5;
      _m.compose(_p.set(x, 0.35, z + (i % 2 ? 1.4 : -1.4)), _q.identity(), _s.set(0.35, 0.35, 0.35));
      sheen.setMatrixAt(i, _m);
    }
  }

  private win() {
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'skid paint salt' });
    this.game.hud.toast('PAINTED ALL 4', `+${PAY.big} dollars`);
    this.stop(true);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.lampMat) this.lampMat.emissiveIntensity = 1.3 + Math.sin(this.game.time * 3) * 0.45;
    this.spawnCar();
    const h = this.game.gfx.timeOfDay;
    const open = h >= OPEN_H && h < CLOSE_H;
    if (open) this.game.frameBlips.push(this.blip);
    const p = this.game.player?.position;
    if (p && !this.game.dead && !this.running && open) {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25 * 25) {
        (this.game as any).interact?.offer({
          id: 'skid-paint-salt-start', x: CX, y: 1, z: CZ, r: 25, priority: 4, vehicleOk: true,
          label: `Paint 4 lines by drifting - ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
    }
    if (!this.running) { if (this.lastHud) this.setHud(''); return; }
    this.penCool = Math.max(0, this.penCool - d);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', 'The salt dried - try again'); this.stop(false); return; }
    const v: any = this.game.player?.vehicle ?? null;
    this.sampleAcc += d;
    if (this.sampleAcc >= 0.1) {
      this.sampleAcc = 0;
      if (v && !v.destroyed) this.sample(v);
    }
    this.stepSheen(d);
    const left = Math.ceil(this.timeLeft);
    this.setHud(`LINE ${Math.min(4, this.lineIdx + 1)}/4 - ${this.paintedOnLine()}/${BINS} - ${left}s left`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, line: this.lineIdx, painted: this.painted, timeLeft: Math.round(this.timeLeft), open: this.game.gfx.timeOfDay >= OPEN_H && this.game.gfx.timeOfDay < CLOSE_H };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.runGroup.visible = false;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.paint?.dispose();
    this.paint = null;
    this.sheen?.dispose();
    this.sheen = null;
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.restRing?.remove();
    this.restRing = null;
    this.lampMat?.dispose();
    this.lampMat = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).skidPaintSalt;
  }
}
