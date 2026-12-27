// clearing: 24
/**
 * Weather Painter - paint a cloud, grow a rain bucket.
 * You are the weather: A/D paints a cloud over a bucket, hold E releases the rain
 * and your own storm fills it. Four filled buckets pays PAY.job, four with no
 * wasted cloud pays PAY.score; a cloud over bare ground (or an already-full
 * bucket) costs PAY.petty. Forest clearing, open 11:00-17:00, 4 minutes a shift.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CloudPuffs } from '../render/CloudPuffs';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -667, CZ = -1230, NEAR = 300;
const RUN_TIME = 240, RAIN_TIME = 2.2, PAINT_TIME = 1.2;
const BUCKETS: readonly (readonly [number, number])[] = [[-12, 3], [-4, 3], [4, 3], [12, 3]];
const GROUND: readonly [number, number] = [0, 13]; // bare-ground paint spot: index 4
const BUCKET_COLORS = [0x2fa8d8, 0x3cb85a, 0xe0a32e, 0xb45fd8];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();
// Module-level cloud pose cache: 4 clouds x (x, y, z, radius, fade). NaN = unwritten.
const _cloudPose = new Float32Array(20).fill(NaN);

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

export class WeatherPainter implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private puffs: CloudPuffs;
  private buckets!: InstBatch;
  private waters!: InstBatch;
  private selRing: InstHandle | null = null;
  private groundRing: InstHandle | null = null;
  private beams: InstHandle[] = [];
  private painters: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 161.9;
  private active = false;
  private timeLeft = RUN_TIME;
  private selected = 0; // 0..3 buckets, 4 = bare ground
  private paintT = 0; // 0..1 how painted the selected cloud is
  private fill = [0, 0, 0, 0];
  private filled = 0;
  private flawed = false;
  private raining = -1; // bucket index raining now, -1 none
  private rainT = 0;
  private groundFlash = 0;
  private prevAxis = 0;
  private axisCool = 0;
  private idleAcc = 1; // pose once on first near frame, then 1 Hz
  private selX = -999; private selY = -999; private selZ = -999; private selScale = -1; private selColor = -1;
  private groundVis = false;
  private blip: Blip = { x: CX, z: CZ, color: '#7fd8ff', size: 8 };

  constructor(private game: Game) {
    (game as any).weatherPainter = this;
    this.group.name = 'weather-painter';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.group.position.set(CX, this.gy, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    this.puffs = new CloudPuffs(this.group, 4, 2492);
    _cloudPose.fill(NaN); // new puff set starts hidden: first poseClouds writes every cloud
    this.buckets = inst.batch('pole', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.7, 0.55) });
    this.waters = inst.batch('disc', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.5, 1, 0.5) });
    for (let i = 0; i < 4; i++) {
      _m.compose(_p.set(BUCKETS[i][0], 0, BUCKETS[i][1]), _q.identity(), _s.set(1, 1, 1));
      this.buckets.setMatrixAt(i, _m);
      this.buckets.setColorAt(i, _col.setHex(BUCKET_COLORS[i]));
      _m.compose(_p.set(BUCKETS[i][0], 0.25, BUCKETS[i][1]), _q.identity(), _s.set(1, 1, 1));
      this.waters.setMatrixAt(i, _m);
      this.waters.setColorAt(i, _col.setHex(0x3aa8e8));
      this.waters.handles[i].setVisible(false);
      this.beams.push(inst.add('beam', { x: CX + BUCKETS[i][0], y: this.gy + 0.3, z: CZ + BUCKETS[i][1], sx: 0.35, sy: 12, sz: 0.35, color: 0x9fd8ff, owner: this.group, visible: false }));
    }
    this.selRing = inst.add('ring', { x: CX - 12, y: this.gy + 0.08, z: CZ + 3, scale: 1.3, color: 0xffd23f, owner: this.group });
    this.groundRing = inst.add('ring', { x: CX + GROUND[0], y: this.gy + 0.08, z: CZ + GROUND[1], scale: 2, color: 0x9a8a70, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'weatherpainter', name: 'WEATHER PAINT', glyph: 'W', bg: '#1f6f8f',
      rows: () => [
        { t: 'Weather Painter', s: this.active ? `${this.filled}/4 buckets - ${Math.ceil(this.timeLeft)}s` : this.open() ? `Open 11:00-17:00 - shift ${PAY.petty} dollars` : 'Closed - opens 11:00', c: '#7fd8ff' },
        { t: 'Paint a shift', s: `${PAY.petty} dollars entry`, act: () => this.tryStart(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 17; }
  busy(): boolean { return this.active; }

  private build() {
    // Dirt clearing, bucket stands and a paint table, merged per material.
    const dirt = merged([
      part(new THREE.CylinderGeometry(17, 18, 0.22, 20), 0, 0.11, 4),
      part(new THREE.BoxGeometry(7, 0.14, 2.2), 0, 0.07, -5.5),
    ], mats.std({ color: 0x9a7f58, roughness: 1 }));
    if (dirt) { this.myGeos.push(dirt.geometry); this.group.add(dirt); }
    const wood: THREE.BufferGeometry[] = [];
    for (const [bx, bz] of BUCKETS) {
      wood.push(part(new THREE.BoxGeometry(1.7, 0.12, 1.7), bx, 0.06, bz));
      wood.push(part(new THREE.BoxGeometry(1.5, 0.1, 0.14), bx, 0.22, bz + 0.62));
    }
    wood.push(part(new THREE.BoxGeometry(2.6, 0.9, 1.1), 0, 0.45, -5.5));
    wood.push(part(new THREE.BoxGeometry(2.7, 0.08, 1.2), 0, 0.95, -5.5));
    const table = merged(wood, mats.look('wood')); if (table) { this.myGeos.push(table.geometry); this.group.add(table); }
    const pots: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) pots.push(part(new THREE.CylinderGeometry(0.22, 0.18, 0.3, 9), -0.8 + i * 0.55, 1.14, -5.5));
    const potMesh = merged(pots, mats.std({ color: 0xd8d4c8, roughness: 0.5, metalness: 0.3 })); if (potMesh) { this.myGeos.push(potMesh.geometry); this.group.add(potMesh); }
    // Paint pots glow strip on the table edge.
    const strip = merged([part(new THREE.BoxGeometry(2.6, 0.06, 0.12), 0, 1.0, -4.9)], mats.basic({ color: 0x7fd8ff }));
    if (strip) { this.myGeos.push(strip.geometry); this.group.add(strip); }
    // Dressing: stall (offer point), lamp, floodlight - kept off the lanes.
    props.add(this.group, 'stall', { x: 10, z: -9.5, rotY: Math.PI, text: 'WEATHER PAINT', color: 0x2f8fd8 });
    props.add(this.group, 'lamp', { x: 10, z: -9.5 });
    props.add(this.group, 'floodlight', { x: -11, z: 9.5, rotY: 0.6 });
    props.add(this.group, 'barrels', { x: 12.5, z: 9.5, rotY: 0.4, color: 0x2f8fd8 });
    props.add(this.group, 'cones', { x: -8, z: -9.5, rotY: 0.3, color: 0xff8a2a });
    // Four painters watching the buckets.
    for (let i = 0; i < 4; i++) {
      try {
        const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.31 + i * 0.11));
        m.object.position.set(-9 + i * 6, 0, i % 2 ? 6.2 : -4.4);
        m.object.rotation.y = i % 2 ? Math.PI : 0;
        m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
        this.group.add(m.object);
        this.painters.push(m);
      } catch { /* place still stands */ }
    }
  }

  start() { this.tryStart(false); } // on-air test calls this with no arguments
  private tryStart(chargeIt: boolean) {
    if (this.active || this.disposed) return;
    if (chargeIt) {
      if (!this.open()) { this.game.hud.toast('WEATHER PAINT CLOSED', 'Opens 11:00 - come back in the day'); return; }
      if (!charge(this.game, PAY.petty, 'weather painter shift')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    }
    this.active = true; this.timeLeft = RUN_TIME; this.selected = 0; this.paintT = 0;
    this.fill = [0, 0, 0, 0]; this.filled = 0; this.flawed = false; this.raining = -1; this.groundFlash = 0;
    this.prevAxis = 0; this.axisCool = 0; this.idleAcc = 0;
    this.poseWaters();
    this.game.bus.emit('mission', { kind: 'start', id: 'weather-painter', text: 'Paint a cloud over a bucket, hold to release the rain' });
    this.game.hud.toast('WEATHER SHIFT', `A/D paints a cloud - hold at the stall to rain - ${RUN_TIME / 60} minutes, 4 buckets to finish`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _p.set(CX, this.gy + 2, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.raining = -1;
    for (const b of this.beams) b.setVisible(false);
    this.setHud('');
  }

  private waste(reason: string) {
    this.flawed = true;
    const lost = takeUpTo(this.game, PAY.petty, 'wasted cloud paint');
    this.game.hud.toast('WASTED CLOUD!', lost > 0 ? `-${lost} dollars - ${reason}` : reason);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.45, position: _p.set(CX, this.gy + 2, CZ) });
  }

  private releaseRain() {
    if (!this.active || this.raining >= 0) return;
    if (this.paintT < 0.6) { this.game.hud.toast('NOT PAINTED YET', 'Wait a beat while the cloud forms'); return; }
    if (this.selected >= 4) { this.groundFlash = 1; this.waste('cloud painted over bare ground'); return; }
    if (this.fill[this.selected] >= 1) { this.waste('that bucket is already full'); return; }
    this.raining = this.selected; this.rainT = 0;
    this.beams[this.raining].setVisible(true);
    this.game.hud.toast('RAIN RELEASED!', `Filling bucket ${this.selected + 1} of 4`);
  }

  private finishBucket(i: number) {
    this.raining = -1;
    this.beams[i].setVisible(false);
    this.filled++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bucket filled by your cloud' });
    this.game.hud.toast(`BUCKET ${this.filled}/4 FULL!`, `+${PAY.petty} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _p.set(CX, this.gy + 2, CZ) });
    if (this.filled >= 4) {
      const bonus = this.flawed ? PAY.job : PAY.score;
      this.game.bus.emit('cash', { amount: bonus, reason: 'weather painter shift complete' });
      this.game.hud.toast(this.flawed ? 'SHIFT DONE!' : 'FLAWLESS STORM!', `4 buckets - +${bonus} dollars${this.flawed ? ' (a wasted cloud cost the bonus)' : ' - no wasted clouds'}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'weather-painter' });
      this.stop();
    }
  }

  private finishShift() {
    this.raining = -1;
    for (const b of this.beams) b.setVisible(false);
    this.active = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'weather-painter' });
    this.game.hud.toast('SHIFT OVER', `${this.filled}/4 buckets - start a new shift at the stall`);
    this.setHud('');
  }

  private poseWaters() {
    for (let i = 0; i < 4; i++) {
      _m.compose(_p.set(BUCKETS[i][0], 0.25 + this.fill[i] * 0.32, BUCKETS[i][1]), _q.identity(), _s.set(1, 1, 1));
      this.waters.setMatrixAt(i, _m);
      this.waters.handles[i].setVisible(this.fill[i] > 0.02);
    }
  }

  private poseClouds() {
    for (let i = 0; i < 4; i++) {
      const isSel = this.active && this.selected === i;
      const r = isSel ? 2.4 + this.paintT * 1.4 : 1.9;
      const fade = this.fill[i] >= 1 ? 0 : isSel ? 0.35 + this.paintT * 0.65 : 0.35;
      const x = CX + BUCKETS[i][0], y = this.gy + 13.5, z = CZ + BUCKETS[i][1], o = i * 5;
      if (_cloudPose[o] === x && _cloudPose[o + 1] === y && _cloudPose[o + 2] === z && _cloudPose[o + 3] === r && _cloudPose[o + 4] === fade) continue;
      _cloudPose[o] = x; _cloudPose[o + 1] = y; _cloudPose[o + 2] = z; _cloudPose[o + 3] = r; _cloudPose[o + 4] = fade;
      this.puffs.set(i, x, y, z, r, fade);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const dist2 = dx * dx + dz * dz;
    // Idle (no run live): painters and clouds get a 1 Hz pose check only.
    let poseDue = this.active;
    if (!this.active) {
      this.idleAcc += d;
      if (this.idleAcc >= 1) { this.idleAcc = 0; poseDue = true; }
    }
    if (poseDue) this.puffs.update(this.game.gfx);
    if (this.active) {
      // A/D (keyboard or stick axis) paints the next cloud: 4 buckets, then bare ground.
      this.axisCool -= d;
      const ax = this.game.input.axis('KeyA', 'KeyD');
      if (ax !== 0 && ax !== this.prevAxis && this.axisCool <= 0) {
        this.selected = (this.selected + (ax > 0 ? 1 : 4)) % 5;
        this.paintT = 0; this.axisCool = 0.3;
      }
      this.prevAxis = ax;
      this.timeLeft -= d;
      if (this.paintT < 1) this.paintT = Math.min(1, this.paintT + d / PAINT_TIME);
      // Bucket fill checks run only while rain is falling.
      if (this.raining >= 0) {
        this.rainT += d;
        const nf = Math.min(1, this.rainT / RAIN_TIME);
        if (nf !== this.fill[this.raining]) { this.fill[this.raining] = nf; this.poseWaters(); }
        if (this.fill[this.raining] >= 1) this.finishBucket(this.raining);
      }
      if (this.active && this.timeLeft <= 0) this.finishShift();
    }
    if (this.groundFlash > 0) this.groundFlash = Math.max(0, this.groundFlash - d * 1.5);
    if (poseDue) this.poseClouds();
    if (this.selRing) {
      const t = this.active ? (this.selected < 4 ? BUCKETS[this.selected] : GROUND) : BUCKETS[0];
      const sx = CX + t[0], sy = this.gy + 0.08, sz = CZ + t[1];
      const sc = this.active && this.selected < 4 ? 1.3 : 2;
      const col = this.active ? (this.selected < 4 ? 0xffd23f : 0xff8a2a) : 0x7fd8ff;
      if (sx !== this.selX || sy !== this.selY || sz !== this.selZ || sc !== this.selScale || col !== this.selColor) {
        this.selX = sx; this.selY = sy; this.selZ = sz; this.selScale = sc; this.selColor = col;
        this.selRing.set(sx, sy, sz, sc);
        this.selRing.setColor(col);
      }
    }
    if (this.groundRing) {
      const gv = this.active && this.selected >= 4;
      if (gv !== this.groundVis) { this.groundVis = gv; this.groundRing.setVisible(gv); }
    }
    if (poseDue && dist2 < 14400) for (const m of this.painters) m.update(this.active ? d : 1);
    if (!this.game.dead && !this.game.player.vehicle) {
      const p = this.game.player.position;
      if ((p.x - (CX + 10)) ** 2 + (p.z - (CZ - 9.5)) ** 2 < 42) {
        const inter = (this.game as any).interact;
        if (!this.active) {
          if (this.open()) inter?.offer({
            id: 'weather-painter-start', x: CX + 10, y: this.gy + 1, z: CZ - 9.5, r: 6.5, priority: 3,
            label: `Paint weather - ${PAY.petty} dollars entry`,
            act: () => this.tryStart(true),
          });
        } else if (this.raining < 0) {
          inter?.offer({
            id: 'weather-painter-rain', x: CX + 10, y: this.gy + 1, z: CZ - 9.5, r: 6.5, priority: 5, hold: 1,
            label: this.selected < 4 ? `Hold to rain on bucket ${this.selected + 1}` : 'Hold to rain on bare ground (waste!)',
            act: () => this.releaseRain(),
          });
        }
      }
    }
    this.game.frameBlips.push(this.blip);
    if (this.active) {
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
      const where = this.raining >= 0 ? `raining bucket ${this.raining + 1}` : this.selected < 4 ? `cloud over bucket ${this.selected + 1}` : 'cloud over bare ground';
      this.setHud(`WEATHER ${this.filled}/4 - ${where} - ${clock} left`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, filled: this.filled, selected: this.selected, fill: [...this.fill], raining: this.raining, flawed: this.flawed, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open() };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    _cloudPose.fill(NaN);
    this.puffs.dispose();
    this.buckets?.dispose(); this.buckets = undefined as unknown as InstBatch;
    this.waters?.dispose(); this.waters = undefined as unknown as InstBatch;
    this.selRing?.remove(); this.selRing = null;
    this.groundRing?.remove(); this.groundRing = null;
    for (const b of this.beams) b.remove();
    this.beams.length = 0;
    for (const p of this.painters) this.group.remove(p.object);
    this.painters.length = 0;
    while (this.group.children.length) this.group.remove(this.group.children[0]);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).weatherPainter;
  }
}
