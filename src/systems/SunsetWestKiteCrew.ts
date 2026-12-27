/**
 * S4299 - Sunset West Kite Crew. The payout is the tug: a kite only tugs the
 * crew while its line is still paying out, so tug on the payout and never on
 * a slack line. A set auto-starts every 6 real minutes at 11:00-18:00 and
 * lasts 60-90 s; 6 clean tugs bank PAY.job. A slack-line tug costs 10 s.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -398, CZ = 540, GY = 0; // rail centre, 12 m east of the x=-410 road line
const NEAR = 300, NEED = 6, CYCLE = 5.2, PAYOUT = 2.8;
const CORAL = 0xff6a5c, TURQ = 0x2fd8c8, DARK = 0x2b3a42, SAND = 0xe8d0a0;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
const _p = new THREE.Vector3(), _s = new THREE.Vector3(1, 1, 1);
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _d = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count, col = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

export class SunsetWestKiteCrew implements System {
  static anchor = { x: -410, z: 540, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private live = false;
  private clean = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private paying = false;
  private tuggedThisPayout = false;
  private checkAcc = 0;
  private nextAuto = 240; // first auto set 4 min after boot, then every 6 real minutes
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private kites: InstBatch | null = null;
  private ring: InstHandle | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private lines: THREE.Mesh[] = [];
  private crew: CharacterModel[] = [];
  private car: Vehicle | null = null;
  private lastRingColor = -1;
  private blip: Blip = { x: CX, z: CZ, color: '#ff6a5c', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).sunsetWestKiteCrew = this;
    this.group.name = 'sunset-west-kite-crew';
    game.gfx.scene.add(this.group);
    this.buildRail();
    this.buildKites();
    this.buildCrew();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 3.5, color: TURQ, owner: this.group });
    props.add(this.group, 'neon', { x: CX - 1, y: GY + 5.2, z: CZ, rotY: -Math.PI / 2, text: 'CREW', color: CORAL });
    props.add(this.group, 'lamp', { x: CX - 6, y: GY, z: CZ + 5 });
    props.add(this.group, 'floodlight', { x: CX + 6, y: GY, z: CZ + 5, rotY: Math.PI });
    props.add(this.group, 'stall', { x: CX + 8, y: GY, z: CZ - 3, rotY: -Math.PI / 2, text: 'KITE CREW', color: TURQ });
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'kitecrew', name: 'KITE CREW', glyph: 'K', bg: '#c0392b',
        rows: () => [
          { t: 'Sunset West Kite Crew', s: this.live ? `${this.clean}/${NEED} clean tugs - ${this.paying ? 'PAYING OUT - tug now' : 'slack - wait'}` : `Sets run 11:00-18:00, 6 clean tugs pay ${PAY.job} dollars`, c: '#ff6a5c' },
          { t: this.live ? 'Set live' : 'Join the crew', s: this.live ? 'Tap to tug while the line pays out' : 'Tug only while the line pays out', act: () => { if (this.live) this.tug(); else this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private spawnCar() {
    if (this.car) return;
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-403.5, GY + 0.9, CZ + 13), 0, TURQ);
    v.input.handbrake = true;
    this.car = v;
  }

  private buildRail() {
    const parts: THREE.BufferGeometry[] = [];
    const part = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = geo.toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(tint(g, hex));
    };
    // payout rail: turquoise beam along z with end posts, spool drum and sand feet
    part(new THREE.BoxGeometry(0.3, 0.24, 16), TURQ, CX, GY + 0.35, CZ);
    part(new THREE.BoxGeometry(0.3, 1.1, 0.3), DARK, CX, GY + 0.55, CZ - 8);
    part(new THREE.BoxGeometry(0.3, 1.1, 0.3), DARK, CX, GY + 0.55, CZ + 8);
    part(new THREE.CylinderGeometry(0.16, 0.16, 0.6, 10), CORAL, CX, GY + 0.75, CZ, Math.PI / 2);
    part(new THREE.BoxGeometry(1.1, 0.9, 1.1), DARK, CX, GY + 0.45, CZ - 8);
    part(new THREE.BoxGeometry(1.1, 0.9, 1.1), DARK, CX, GY + 0.45, CZ + 8);
    for (let i = 0; i < 5; i++) part(new THREE.BoxGeometry(0.14, 0.08, 1.2), CORAL, CX, GY + 0.5, CZ - 6 + i * 3);
    // crew mast: coral tower the two lines run from, with a sand base
    part(new THREE.BoxGeometry(0.34, 9, 0.34), CORAL, CX - 2.4, GY + 4.5, CZ - 2.6);
    part(new THREE.BoxGeometry(0.34, 9, 0.34), CORAL, CX - 2.4, GY + 4.5, CZ + 2.6);
    part(new THREE.BoxGeometry(0.24, 0.24, 5.8), CORAL, CX - 2.4, GY + 8.7, CZ);
    part(new THREE.CylinderGeometry(1.6, 1.9, 0.3, 12), SAND, CX - 2.4, GY + 0.15, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // crew lamp: one unique emissive material, coral while paying out
    const lampGeo = new THREE.SphereGeometry(0.36, 12, 10);
    this.myGeos.push(lampGeo);
    this.lampMat = mats.unique({ color: 0x0c2a30, emissive: TURQ, emissiveIntensity: 1.4, roughness: 0.4 });
    this.myMats.push(this.lampMat);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX - 2.4, GY + 9.1, CZ);
    lamp.castShadow = false;
    this.group.add(lamp);
    // two payout lines, one shared basic material
    const lineGeo = new THREE.CylinderGeometry(0.03, 0.03, 1, 6);
    this.myGeos.push(lineGeo);
    const lineMat = mats.basic({ color: 0xffffff });
    for (let i = 0; i < 2; i++) {
      const line = new THREE.Mesh(lineGeo, lineMat);
      line.visible = false; line.castShadow = false;
      this.group.add(line);
      this.lines.push(line);
    }
  }

  private buildKites() {
    if (!inst.hasKind('sunset-west-kite')) {
      const pos = new Float32Array([0, 1.3, 0, -1.3, 0, 0, 1.3, 0, 0, -1.1, 0, 0, -1.1, 0]);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setIndex([0, 1, 2, 0, 2, 3]);
      geo.computeVertexNormals();
      this.myGeos.push(geo);
      inst.defineKind('sunset-west-kite', geo, mats.std({ color: 0xffffff, roughness: 0.85, side: THREE.DoubleSide }));
    }
    this.kites = inst.batch('sunset-west-kite', 2, { owner: this.group });
    this.kites.setColorAt(0, new THREE.Color(CORAL));
    this.kites.setColorAt(1, new THREE.Color(TURQ));
    this.kites.visible = false;
  }

  private buildCrew() {
    const spots: Array<[number, number, number]> = [[CX - 1.2, CZ - 3.4, 0.6], [CX - 1.2, CZ + 3.4, -0.6]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(i % 2 ? MODELS['woman'] : MODELS['man']);
      m.applyLook(randomLook('beach', i % 2 === 1, () => 0.2 + i * 0.1));
      m.object.position.set(spots[i][0], GY, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.crew.push(m);
    }
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.clean = 0;
    this.elapsed = 0;
    this.paying = false;
    this.tuggedThisPayout = false;
    this.checkAcc = 0;
    this.timeLeft = 60 + Math.random() * 30;
    if (this.kites) this.kites.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-west-kite-crew', text: `Kite crew set: 6 clean tugs pay ${PAY.job} dollars` });
    this.game.hud.toast('KITE CREW SET', 'Tug only while the line pays out');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.paying = false;
    if (this.kites) this.kites.visible = false;
    for (const l of this.lines) l.visible = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-west-kite-crew', text: `Set over - ${this.clean}/${NEED} clean tugs` });
  }

  private tug() {
    if (!this.live || this.disposed) return;
    if (this.paying && !this.tuggedThisPayout) {
      this.tuggedThisPayout = true;
      this.clean++;
      this.game.hud.toast(`CLEAN TUG ${this.clean}/${NEED}`, 'Won while the line paid out');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset west kite crew - 6 clean tugs' });
        this.game.hud.toast('CREW BANKED', `+${PAY.job} dollars - six clean tugs`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-west-kite-crew', text: `6 clean tugs - +${PAY.job} dollars` });
        this.live = false; this.paying = false;
        if (this.kites) this.kites.visible = false;
        for (const l of this.lines) l.visible = false;
        this.setHud('');
      }
    } else if (!this.paying) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('SLACK LINE', '-10 s - tug only while it pays out');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: { x: CX, y: 1, z: CZ } }); } catch { /* optional */ }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dxc = cam.x - CX, dzc = cam.z - CZ;
    this.group.visible = dxc * dxc + dzc * dzc <= NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 6400) this.game.frameBlips.push(this.blip);
    // auto-start every 6 real minutes, daytime only
    if (!this.live && this.game.time >= this.nextAuto) {
      this.nextAuto = this.game.time + 360;
      const h = this.game.gfx.timeOfDay;
      if (h >= 11 && h < 18) this.start();
    }
    if (this.live) {
      this.elapsed += d;
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('SET OVER', `${this.clean}/${NEED} clean tugs`); this.stop(); return; }
      // payout check at 10 Hz only while live
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        const wasPaying = this.paying;
        this.paying = (this.elapsed % CYCLE) < PAYOUT;
        if (this.paying && !wasPaying) this.tuggedThisPayout = false;
      }
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'sunset-west-kite-crew', x: CX, y: 1, z: CZ, r: 8, priority: 6,
          label: this.paying ? (this.tuggedThisPayout ? 'Line paying out - tugged' : 'Tug the payout - clean') : 'Tug slack line -10 s',
          act: () => this.tug(),
        });
        this.setHud(`KITE CREW ${this.clean}/${NEED} - ${this.paying ? 'TUG NOW' : 'SLACK - WAIT'} - ${Math.ceil(this.timeLeft)}s`);
      } else this.setHud('');
      this.poseKites();
    } else {
      if (this.kites && this.kites.visible) this.kites.visible = false;
      for (const l of this.lines) if (l.visible) l.visible = false;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'sunset-west-kite-crew', x: CX, y: 1, z: CZ, r: 7, priority: 5,
          label: `Join the kite crew - 6 clean tugs pay ${PAY.job} dollars`,
          act: () => this.start(),
        });
        this.setHud(`Kite crew - 6 clean tugs pay ${PAY.job} dollars`);
      } else this.setHud('');
    }
    const wantRing = this.live ? (this.paying ? CORAL : DARK) : TURQ;
    if (this.ring && wantRing !== this.lastRingColor) { this.ring.setColor(wantRing); this.lastRingColor = wantRing; }
    if (this.lampMat) {
      const t = this.game.time;
      if (this.lampMat.emissive.getHex() !== (this.paying ? CORAL : TURQ)) this.lampMat.emissive.setHex(this.paying ? CORAL : TURQ);
      this.lampMat.emissiveIntensity = this.paying ? 1.6 + Math.sin(t * 10) * 0.7 : 1.1 + Math.sin(t * 3) * 0.25;
    }
    if (dxc * dxc + dzc * dzc < 120 * 120) for (const c of this.crew) c.update(d);
  }

  private poseKites() {
    if (!this.kites) return;
    this.kites.visible = true;
    const t = this.game.time;
    const phase = this.elapsed % CYCLE;
    const frac = this.paying ? phase / PAYOUT : 1 - (phase - PAYOUT) / (CYCLE - PAYOUT);
    for (let i = 0; i < 2; i++) {
      const fx = CX - 2.4 + (i === 0 ? -3.2 : 3.2) + Math.sin(t * 0.8 + i * 2) * 0.4;
      const fy = GY + 4.2 + frac * 5.2 + Math.sin(t * 1.3 + i) * 0.3;
      const fz = CZ - 2.6 + i * 5.2 + Math.cos(t * 0.6 + i * 1.7) * 0.5;
      _e.set(this.paying ? 0.18 : 0.75, 0.3 + i * 0.4, Math.sin(t * 0.9 + i) * 0.12);
      _q.setFromEuler(_e);
      _p.set(fx, fy, fz);
      _m.compose(_p, _q, _s);
      this.kites.setMatrixAt(i, _m);
      const line = this.lines[i];
      if (line) {
        line.visible = true;
        _a.set(CX - 2.4, GY + 9.1, CZ - 2.6 + i * 5.2);
        _b.set(fx, fy, fz);
        _d.subVectors(_b, _a);
        const len = _d.length();
        if (len > 0.01) {
          _q.setFromUnitVectors(UP, _d.divideScalar(len));
          _p.lerpVectors(_a, _b, 0.5);
          line.position.copy(_p);
          line.quaternion.copy(_q);
          line.scale.set(1, len, 1);
        }
      }
    }
    this.kites.instanceMatrix.needsUpdate = true;
  }

  debug() {
    return { active: this.live, visible: this.group.visible, clean: this.clean, paying: this.paying, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false; this.paying = false;
    this.kites?.dispose(); this.kites = null;
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    for (const m of this.myMats) m.dispose();
    this.myMats.length = 0;
    this.lampMat = null;
    this.crew.length = 0;
    delete (this.game as any).sunsetWestKiteCrew;
  }
}
