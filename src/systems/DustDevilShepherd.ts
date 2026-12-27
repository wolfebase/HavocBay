import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// The fun is: a whirl that flees your shadow. The dust devil veers away from
// where you stand, so you cut across its path and drive it into the crate pen -
// and standing in its path (or inside the pen) scatters the pen instead.
// 4 crate loads penned in 5 minutes pays PAY.gig; a scatter or a path stand
// costs 10 seconds. On foot, 11:00-16:00, on a gentle east slope.
const CX = 1176, CZ = -110; // stall, 12 m off the country road
const PEN_X = 1188, PEN_Z = -98; // crate pen, east of the stall
const PEN_R = 3.6;
const NEAR = 300;
const RUN_S = 300;
const NEED = 4;
const PENALTY_S = 10;
const FLEE_R = 22; // inside this, the devil veers away from the player
const OPEN_H = 11, CLOSE_H = 16;
const CHECK_S = 0.1; // devil checks 10 Hz, only during a run

const PEN_SPOTS: { x: number; z: number; ry: number }[] = [
  { x: PEN_X - 1.4, z: PEN_Z - 1.2, ry: 0.3 },
  { x: PEN_X + 1.3, z: PEN_Z - 1.4, ry: -0.4 },
  { x: PEN_X - 1.2, z: PEN_Z + 1.4, ry: 0.9 },
  { x: PEN_X + 1.4, z: PEN_Z + 1.2, ry: -0.7 },
];
// where penned crates land when the pen scatters (small, precomputed)
const SCATTER_OFF: { x: number; z: number }[] = [
  { x: 2.6, z: 0.8 }, { x: -2.4, z: -1.6 }, { x: 0.6, z: 3.0 }, { x: -1.2, z: -2.8 },
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class DustDevilShepherd implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private groundY = 86.4;
  private penY = 87.7;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  private devil!: THREE.Mesh;
  private devilMat!: THREE.MeshBasicMaterial;
  private crates!: InstBatch;
  private penRing!: InstHandle;
  private startRing!: InstHandle;
  private beacon!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffcf5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private running = false;
  private left = RUN_S;
  private done = 0;
  private dx = CX + 12; private dz = CZ; // devil position
  private heading = 0; // radians, sin/cos convention
  private spin = 1;
  private idleAng = 0;
  private checkAcc = 0;
  private pathCd = 0; // path-stand penalty cooldown
  private scatterT = 0; // pen crates scattered for this long
  private windFallback = 0; // eastward wind when game.weather is absent
  private car: unknown = null; // display car at the stall, if spawnVehicle works

  constructor(private game: Game) {
    (game as any).dustDevilShepherd = this;
    this.group.name = 'dust-devil-shepherd';
    this.game.gfx.scene.add(this.group);
    this.groundY = this.heightAt(CX, CZ);
    this.penY = this.heightAt(PEN_X, PEN_Z);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return x === CX && z === CZ ? 86.4 : 87.7;
  }

  private build() {
    const gy = this.groundY;
    props.add(this.group, 'stall', { x: CX, y: gy, z: CZ, rotY: -Math.PI / 2, text: 'DUST DEVILS', color: 0xd8a53a });
    props.add(this.group, 'crates', { x: CX - 3.4, y: gy, z: CZ - 2.4, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'neon', { x: CX + 0.5, y: gy + 3.6, z: CZ + 2.4, text: 'DEVIL', color: 0xffb02e });
    props.add(this.group, 'lamp', { x: CX + 3.6, y: gy, z: CZ + 2.2, color: 0xffd98a });
    props.add(this.group, 'barrels', { x: CX + 4.8, y: gy, z: CZ - 2.0, color: 0xb0502e });
    // tall beacon mast: the shipped spot looks up at the devil's height, so a
    // ground-only stall reads as empty - this pole (top ~32 m up) stays in frame
    const mastParts: THREE.BufferGeometry[] = [];
    const pole = new THREE.CylinderGeometry(0.14, 0.22, 32, 6).toNonIndexed(); pole.translate(CX + 1.2, gy + 16, CZ - 1.6); mastParts.push(pole);
    const lampTop = new THREE.SphereGeometry(0.45, 8, 6).toNonIndexed(); lampTop.translate(CX + 1.2, gy + 32.4, CZ - 1.6); mastParts.push(lampTop);
    const mastGeo = mergeGeometries(mastParts, false); mastParts.forEach((g) => g.dispose());
    if (mastGeo) { this.myGeos.push(mastGeo); const mast = new THREE.Mesh(mastGeo, mats.std({ color: 0x9aa0a8, roughness: 0.5, metalness: 0.6, emissive: 0xffcf5a, emissiveIntensity: 0.35 })); mast.castShadow = false; this.group.add(mast); }
    // pen fence: one merged mesh, 8 posts around the ring
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.2;
      const g = new THREE.CylinderGeometry(0.08, 0.08, 1.2, 5).toNonIndexed();
      g.translate(PEN_X + Math.cos(a) * PEN_R, this.penY + 0.6, PEN_Z + Math.sin(a) * PEN_R);
      parts.push(g);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const fence = new THREE.Mesh(merged, mats.std({ color: 0x7a5a34, roughness: 0.85 }));
      fence.castShadow = false;
      this.group.add(fence);
    }
    // the one devil mesh: an open funnel + cap, spun on its own axis
    const funnel = new THREE.CylinderGeometry(0.5, 1.7, 9, 10, 3, true).toNonIndexed();
    funnel.translate(0, 4.5, 0);
    const cap = new THREE.ConeGeometry(0.55, 1.2, 10).toNonIndexed();
    cap.translate(0, 9.5, 0);
    const devilGeo = mergeGeometries([funnel, cap], false);
    funnel.dispose(); cap.dispose();
    if (devilGeo) {
      this.myGeos.push(devilGeo);
      this.devilMat = mats.uniqueBasic({ color: 0xe6d3a3, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
      this.myMats.push(this.devilMat);
      this.devil = new THREE.Mesh(devilGeo, this.devilMat);
      this.devil.castShadow = false;
      this.devil.renderOrder = 4;
      this.devil.position.set(this.dx, gy, this.dz);
      this.group.add(this.devil);
    }
    // one crate batch: 4 pen loads + 4 supply crates at the stall
    this.crates = inst.batch(prop('crateUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1.15, 1.15), color: 0xa07a44 });
    for (let i = 0; i < NEED; i++) this.setPenCrate(i, false); // hidden until penned
    for (let i = 0; i < 4; i++) {
      _m.makeRotationY(i * 0.35);
      _m.setPosition(CX - 3.4 + (i % 2) * 1.3, gy + 0.6 + Math.floor(i / 2) * 1.15, CZ - 2.4 + Math.floor(i / 2) * 1.2);
      this.crates.setMatrixAt(4 + i, _m);
    }
    this.penRing = inst.add('ring', { x: PEN_X, y: this.penY + 0.06, z: PEN_Z, scale: PEN_R, color: 0xffcf5a, owner: this.group });
    this.startRing = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 1.6, color: 0xffcf5a, owner: this.group });
    // tall beacon at the idle devil's spot: always on camera from the show spot
    this.beacon = inst.add('beam', { x: CX + 12, y: gy, z: CZ, sx: 0.35, sy: 16, sz: 0.35, color: 0xffcf5a, owner: this.group });
    // a real car where a car is meant - only if spawnVehicle is there
    try {
      if (typeof (this.game as any).spawnVehicle === 'function') {
        this.car = this.game.spawnVehicle('van', new THREE.Vector3(CX + 9, gy + 0.9, CZ - 4), -Math.PI / 2, 0xc98a2e);
      }
    } catch { this.car = null; }
  }

  private setPenCrate(i: number, shown: boolean, scattered = false) {
    const s = PEN_SPOTS[i];
    if (!shown) { _m.makeScale(0, 0, 0); this.crates.setMatrixAt(i, _m); return; }
    _m.makeRotationY(s.ry);
    _m.setPosition(s.x + (scattered ? SCATTER_OFF[i].x : 0), this.penY + 0.6, s.z + (scattered ? SCATTER_OFF[i].z : 0));
    this.crates.setMatrixAt(i, _m);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private windDir(): { x: number; z: number } {
    const w = (this.game as any).weather?.wind;
    if (w && typeof w.x === 'number' && typeof w.z === 'number' && (w.x !== 0 || w.z !== 0)) {
      const l = Math.hypot(w.x, w.z) || 1;
      return { x: w.x / l, z: w.z / l };
    }
    return { x: 1, z: 0 }; // dry east wind fallback
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }
  start() { this.begin(); }
  stop() { this.end(false); }

  private begin() {
    if (this.running) return;
    try { (this.game as any).weather?.setWeather?.('overcast', false); } catch { /* weather optional */ }
    this.running = true; this.left = RUN_S; this.done = 0;
    this.checkAcc = 0; this.pathCd = 0; this.scatterT = 0;
    for (let i = 0; i < NEED; i++) this.setPenCrate(i, false);
    this.penRing.setColor(0xffcf5a);
    this.spawnDevil();
    this.game.bus.emit('mission', { kind: 'start', id: 'dust-devil-shepherd', text: 'Pen 4 crate loads in the dust devil pen' });
    this.game.hud.toast('DUST DEVIL SHEPHERD', `Pen ${NEED} loads in ${RUN_S / 60} minutes - pays ${PAY.gig} dollars`);
  }

  private spawnDevil() {
    const w = this.windDir();
    // upwind of the pen, so the wind carries it toward the ring
    this.dx = PEN_X - w.x * 38 + (this.done % 2 === 0 ? 0 : 6);
    this.dz = PEN_Z - w.z * 38 + (this.done % 2 === 0 ? 4 : -4);
    this.heading = Math.atan2(w.x, w.z);
    this.spin = this.done % 2 === 0 ? 1 : -1;
  }

  private end(ok: boolean) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'dust-devil-shepherd', text: `All ${NEED} loads penned - +${PAY.gig} dollars` });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'dust devil shepherd' });
      this.game.hud.toast('ALL FOUR PENNED', `+${PAY.gig} dollars - the wind did the hauling`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'dust-devil-shepherd' });
    }
    this.dx = CX + 12; this.dz = CZ; this.heading = 0;
  }

  private penalize(label: string, detail: string) {
    this.left = Math.max(0, this.left - PENALTY_S);
    this.game.hud.toast(label, detail);
    if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The devils went quiet'); }
  }

  // 10 Hz only in a run: pen entry, scatter, path stand
  private check() {
    const p = this.game.player.position;
    const dPen = Math.hypot(this.dx - PEN_X, this.dz - PEN_Z);
    const playerInPen = Math.hypot(p.x - PEN_X, p.z - PEN_Z) < PEN_R + 0.6;
    if (dPen < PEN_R) {
      if (playerInPen) {
        // standing in the pen when the devil arrives scatters the load
        this.scatterT = 2;
        for (let i = 0; i < this.done; i++) this.setPenCrate(i, true, true);
        this.penRing.setColor(0xff5544);
        this.penalize('PEN SCATTERED!', `You were in the pen - minus ${PENALTY_S} seconds`);
        this.heading = Math.atan2(this.dx - PEN_X, this.dz - PEN_Z);
        this.spawnDevil();
        return;
      }
      this.setPenCrate(this.done, true);
      this.done++;
      this.game.hud.toast(`LOAD PENNED ${this.done} OF ${NEED}`, this.done >= NEED ? 'Pen full' : 'Next devil is coming upwind');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: { x: PEN_X, y: this.penY + 2, z: PEN_Z } });
      if (this.done >= NEED) { this.end(true); return; }
      this.spawnDevil();
      return;
    }
    // standing in the devil's path: too close, and it bursts past
    if (this.pathCd <= 0 && Math.hypot(p.x - this.dx, p.z - this.dz) < 2.4) {
      this.pathCd = 4;
      this.scatterT = Math.max(this.scatterT, 1.5);
      for (let i = 0; i < this.done; i++) this.setPenCrate(i, true, true);
      this.penalize('IN ITS PATH!', `Too close to the whirl - minus ${PENALTY_S} seconds`);
      this.heading = Math.atan2(this.dx - p.x, this.dz - p.z);
      this.spin = -this.spin;
    }
  }

  update(dt: number) {
    this.group.visible = true; // never hidden: props/beacon must read on camera
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    // Far away: skip the per-frame work, but keep the stall, pen and start
    // rings visible - a hidden group read as "nothing here" on camera.
    if (cdx * cdx + cdz * cdz > NEAR * NEAR) { this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    const onFoot = !!p && !this.game.player.vehicle && !this.game.dead;
    if (onFoot && this.open()) this.game.frameBlips.push(this.blip);

    if (this.scatterT > 0) {
      this.scatterT -= d;
      if (this.scatterT <= 0) {
        for (let i = 0; i < this.done; i++) this.setPenCrate(i, true);
        this.penRing.setColor(this.running ? 0xffcf5a : 0x888888);
      }
    }
    this.pathCd = Math.max(0, this.pathCd - d);

    if (onFoot && !this.running && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'dust-devil-shepherd', x: CX, y: this.groundY + 1, z: CZ, r: 4, priority: 3,
        label: `Shepherd dust devils - pen ${NEED} loads, ${PAY.gig} dollars`,
        act: () => this.begin(),
      });
      this.setHud(`DUST DEVILS ${OPEN_H}:00-${CLOSE_H}:00 - pen ${NEED} loads, ${PAY.gig} dollars`);
    } else if (this.running && p) {
      this.left -= d;
      if (this.left <= 0) { this.end(false); this.game.hud.toast('OUT OF TIME', 'The devils went quiet'); }
      else {
        // steer: wind carries it, the player flees it, never far from the pen
        const w = this.windDir();
        let want = Math.atan2(w.x, w.z);
        const dp = Math.hypot(this.dx - p.x, this.dz - p.z);
        if (dp < FLEE_R && !this.game.player.vehicle) {
          const flee = Math.atan2(this.dx - p.x, this.dz - p.z);
          const k = 1 - dp / FLEE_R; // strongest right on top of the player
          want = flee * k + want * (1 - k);
        }
        const ox = this.dx - PEN_X, oz = this.dz - PEN_Z;
        if (ox * ox + oz * oz > 55 * 55) want = Math.atan2(-ox, -oz);
        const off = Math.atan2(Math.sin(want - this.heading), Math.cos(want - this.heading));
        this.heading += off * Math.min(1, d * 2.2);
        const speed = 4.4 + (dp < FLEE_R && !this.game.player.vehicle ? 1.6 * (1 - dp / FLEE_R) : 0);
        this.dx += Math.sin(this.heading) * speed * d;
        this.dz += Math.cos(this.heading) * speed * d;
        this.checkAcc += d;
        if (this.checkAcc >= CHECK_S) { this.checkAcc = 0; this.check(); }
        const mins = Math.floor(this.left / 60), secs = Math.floor(this.left % 60);
        this.setHud(`PENNED ${this.done}/${NEED} - ${Math.round(Math.hypot(PEN_X - this.dx, PEN_Z - this.dz))} m to pen - ${mins}:${secs < 10 ? '0' : ''}${secs}`);
      }
    } else if (!this.running) {
      // idle: a lazy whirl drifting on the slope, so the spot always reads
      this.idleAng += d * 0.4;
      this.dx = CX + 12 + Math.sin(this.idleAng * 0.6) * 4;
      this.dz = CZ + Math.cos(this.idleAng * 0.8) * 3;
      this.setHud('');
    }

    // show the devil mesh (one mesh, matrix only)
    if (this.devil) {
      const gy = this.heightAt(this.dx, this.dz);
      const pulse = this.running ? 1 + Math.sin(this.game.time * 6) * 0.08 : 1;
      this.devil.position.set(this.dx, gy, this.dz);
      this.devil.rotation.y += this.spin * d * 7;
      this.devil.scale.set(pulse, pulse, pulse);
      this.devilMat.opacity = this.running ? 0.6 : 0.45;
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      running: this.running, done: this.done, left: Math.round(this.left),
      open: this.open(), x: this.dx, z: this.dz, penX: PEN_X, penZ: PEN_Z,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.crates?.dispose();
    this.penRing?.remove();
    this.startRing?.remove();
    this.beacon?.remove();
    if (this.car && typeof (this.game as any).removeVehicle === 'function' && (this.car as any).destroyed !== true) {
      try { this.game.removeVehicle(this.car as any); } catch { /* already gone */ }
    }
    this.car = null;
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).dustDevilShepherd;
  }
}
