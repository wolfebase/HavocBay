import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Windmill Brake Room on the quarry flat west of the city: the wind turns the
// sails, but only braking the sails stores that spin in the flywheel. Wait
// for a gust, brake to charge, then release once to grind a sack before the
// spin leaks away. 4 sacks in 5 minutes pays PAY.job.
const CX = -451, CZ = -631;          // windmill tower
const PX = -439, PZ = -631;          // work flat, 12 m east of the tower (interact point)
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 19;
const ROUND_T = 300, NEED = 4;
const MAX_SPIN = 120, RELEASE_MIN = 55;
const LEAK = 2.5, CHARGE = 1.15;     // spin/s lost unbraked, spin per m/s of wind while braking
const OVER_WIND = 8.5, OVER_SPIN = 95;
const PENALTY = 10;                  // seconds taken off the clock for a leak / over-spin

const _m = new THREE.Matrix4();
const _col = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const c = new Float32Array(n * 3); _col.setHex(hex);
  for (let i = 0; i < n; i++) { c[i * 3] = _col.r; c[i * 3 + 1] = _col.g; c[i * 3 + 2] = _col.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}

export class WindmillBrakeRoom implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 2;                     // ground height at the flat
  private sails!: THREE.Group;        // rotating sail group on the tower hub
  private flywheel!: THREE.Mesh;      // big wheel at the base, spins with stored spin
  private flywheelMat: THREE.MeshStandardMaterial;
  private sacks!: InstBatch;
  private ring: InstHandle;
  private blip: Blip = { x: PX, z: PZ, color: '#ffd23f', size: 1.2 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  // run state
  private running = false;
  private braking = false;
  private sacksDone = 0;
  private spin = 0;                   // 0..MAX_SPIN
  private left = ROUND_T;
  private sailAng = 0;
  private spinT = 0;                  // 10 Hz spin-check accumulator
  private overCd = 0;
  private leakArmed = false;   // braking built spin that was never released on purpose

  constructor(private game: Game) {
    (game as any).windmillBrakeRoom = this;
    this.group.name = 'windmill-brake-room';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.flywheelMat = mats.unique({ color: 0x2a2d33, roughness: 0.45, metalness: 0.8, emissive: 0xff9a3d, emissiveIntensity: 0 });
    this.build();
    this.sacks = inst.batch('box', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(0.75, 0.9, 0.75) });
    for (let i = 0; i < NEED; i++) {
      _m.makeTranslation(PX - 1.6 + i * 1.15, this.gy + 0.45, PZ + 3.2);
      this.sacks.setMatrixAt(i, _m);
      this.sacks.setColorAt(i, _col.setHex(i % 2 ? 0xc9a96a : 0xb28f52));
    }
    this.sacks.visible = false;
    this.ring = inst.add('ring', { x: PX, y: this.gy + 0.05, z: PZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud unavailable */ }
    game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(false); });
  }

  private build() {
    const gy = this.gy, parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.rotateY(ry); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    const cyl = (x: number, y: number, z: number, rTop: number, rBot: number, h: number, hex: number, seg = 10) => {
      const g = new THREE.CylinderGeometry(rTop, rBot, h, seg).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    // tower: tapered stone shaft, cap, brake-room hut and millstone house
    cyl(CX, gy + 4.2, CZ, 1.7, 2.6, 8.4, 0x9a948a);
    cyl(CX, gy + 8.7, CZ, 2.05, 1.7, 0.7, 0x6e6a62);
    box(CX, gy + 1.1, CZ, 4.6, 2.2, 4.6, 0x7a5a36);                    // brake-room base
    box(CX + 0.4, gy + 1.6, CZ + 2.5, 1.2, 1.5, 0.15, 0x2c2118);       // door
    box(CX + 4.3, gy + 0.8, CZ, 3.2, 1.6, 2.6, 0x8a6a42, 0.12);        // grind shed
    cyl(CX + 4.3, gy + 1.7, CZ, 1.8, 1.8, 0.18, 0x4a4238, 12);        // shed roof disc
    box(CX - 2.6, gy + 0.5, CZ + 3.4, 1.1, 1.0, 1.1, 0x9a6b3d, 0.3);   // spare crate
    cyl(CX - 3.4, gy + 0.55, CZ - 2.6, 0.55, 0.55, 1.1, 0x8a4a2c, 10); // barrel
    cyl(CX + 2.8, gy + 0.55, CZ - 3.2, 0.55, 0.55, 1.1, 0x3a5a8a, 10);
    // hub arms on the tower face (+x, towards the work flat)
    box(CX + 1.9, gy + 8.4, CZ, 1.2, 1.2, 1.2, 0x4a3d2c);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // sails: one merged, vertex-coloured mesh in a group the player can spin
    const sp: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const g = new THREE.BoxGeometry(0.22, 4.6, 1.05).toNonIndexed();
      g.rotateX(a); g.translate(0, Math.cos(a) * 2.5, Math.sin(a) * 2.5);  // radial in the y/z plane, hub axis is x
      sp.push(tint(g, i % 2 ? 0xd8cfb8 : 0x8a6a42));
      const tip = new THREE.BoxGeometry(0.24, 0.9, 1.1).toNonIndexed();
      tip.rotateX(a); tip.translate(0, Math.cos(a) * 4.6, Math.sin(a) * 4.6);
      sp.push(tint(tip, 0xff9a3d));
    }
    const hub = new THREE.CylinderGeometry(0.42, 0.42, 1.4, 10).toNonIndexed();
    hub.rotateZ(Math.PI / 2); sp.push(tint(hub, 0x3a3f45));
    const sgeo = mergeGeometries(sp, false);
    sp.forEach((g) => g.dispose());
    this.sails = new THREE.Group();
    this.sails.position.set(CX + 2.6, gy + 8.4, CZ);
    if (sgeo) {
      const sm = new THREE.Mesh(sgeo, mats.std({ vertexColors: true, roughness: 0.8 }));
      sm.castShadow = false; this.sails.add(sm);
    }
    this.group.add(this.sails);
    // flywheel at the base: rim + spokes, glow grows with stored spin
    const fp: THREE.BufferGeometry[] = [];
    const rim = new THREE.TorusGeometry(1.35, 0.14, 8, 20).toNonIndexed(); rim.rotateY(Math.PI / 2); fp.push(tint(rim, 0x555b64));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      const s = new THREE.BoxGeometry(0.14, 1.3, 0.14).toNonIndexed();
      s.rotateX(a); s.translate(0, Math.cos(a) * 0.65, Math.sin(a) * 0.65);  // spoke in the y/z plane
      fp.push(tint(s, 0x6e767f));
    }
    const fgeo = mergeGeometries(fp, false);
    fp.forEach((g) => g.dispose());
    this.flywheel = new THREE.Mesh(fgeo ?? new THREE.TorusGeometry(1.35, 0.14, 8, 20), this.flywheelMat);
    this.flywheel.position.set(CX + 2.4, gy + 1.45, CZ + 1.2);
    this.flywheel.rotation.y = Math.PI / 2;
    this.flywheel.castShadow = false;
    this.group.add(this.flywheel);
    // dressing on the flat, 12 m off the tower
    props.add(this.group, 'stall', { x: PX, y: gy, z: PZ, rotY: -Math.PI / 2, text: 'MILL GRIND', color: 0xffd23f });
    props.add(this.group, 'neon', { x: PX, y: gy + 3.6, z: PZ - 1.6, rotY: -Math.PI / 2, text: 'MILL', color: 0xff9a3d });
    props.add(this.group, 'crates', { x: PX + 3.4, y: gy, z: PZ + 2.2, rotY: 0.25 });
    props.add(this.group, 'lamp', { x: PX - 2.6, y: gy, z: PZ - 3.2 });
    props.add(this.group, 'barrels', { x: PX + 4.2, y: gy, z: PZ - 2.4, rotY: -0.2 });
  }

  private windSpeed(): number {
    const w: any = (this.game as any).weather;
    if (w?.wind) return Math.hypot(w.wind.x, w.wind.z);
    return 3 + Math.sin(this.game.time * 0.4) * 1.5;   // local fallback breeze
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private start() {
    if (this.running || !this.open()) return;
    this.running = true; this.braking = false; this.sacksDone = 0;
    this.spin = 0; this.left = ROUND_T; this.overCd = 0; this.leakArmed = false; this.spinT = 0;
    this.sacks.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'windmill-brake-room', text: 'Grind 4 sacks - brake to store the wind' });
    this.game.hud.toast('MILL RUN', `Grind ${NEED} sacks in ${ROUND_T / 60} minutes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(PX, this.gy + 1, PZ) });
  }

  private brake() {
    if (!this.running || this.braking) return;
    this.braking = true; this.leakArmed = true;
    this.game.hud.toast('BRAKES ON', 'Sails feeding the flywheel - watch the wind');
  }

  private release() {
    if (!this.running || !this.braking) return;
    this.braking = false; this.leakArmed = false;
    if (this.spin >= RELEASE_MIN) {
      this.spin -= RELEASE_MIN;
      this.sacksDone++;
      this.game.hud.toast('SACK GROUND', `${this.sacksDone} of ${NEED} - release again on the next gust`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(PX, this.gy + 1, PZ) });
      if (this.sacksDone >= NEED) this.stop(true);
    } else {
      // let go too early: the stored spin leaks away
      this.spin = 0;
      this.left = Math.max(0, this.left - PENALTY);
      this.game.hud.toast('TOO EARLY', `Spin leaked - ${PENALTY} seconds lost`);
      if (this.left <= 0) this.stop(false);
    }
  }

  private stop(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.braking = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'windmill-brake-room' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'windmill grind' });
      this.game.hud.toast('MILL DONE', `4 sacks ground - ${PAY.job} dollars`);
    } else {
      this.game.hud.toast('MILL CLOSED', `${this.sacksDone} of ${NEED} sacks ground`);
    }
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const wind = this.windSpeed();
    // sails always turn with the wind; braking just captures the spin
    this.sailAng += d * (0.6 + wind * 0.55) * (this.braking ? 0.45 : 1);
    this.sails.rotation.x = this.sailAng;
    if (this.running) {
      this.left -= d;
      this.overCd -= d;
      // spin bookkeeping at 10 Hz only while a run is live
      this.spinT += d;
      if (this.spinT >= 0.1) {
        this.spinT = 0;
        if (this.braking) {
          this.spin = Math.min(MAX_SPIN, this.spin + wind * CHARGE * 0.1);
          if (wind > OVER_WIND && this.spin >= OVER_SPIN && this.overCd <= 0) {
            this.overCd = 5; this.spin = OVER_SPIN;
            this.left = Math.max(0, this.left - PENALTY);
            this.game.hud.toast('OVER-SPIN!', `Gust too hard - ${PENALTY} seconds lost`);
          }
        } else {
          const before = this.spin;
          this.spin = Math.max(0, this.spin - LEAK * 0.1);
          if (before > 0 && this.spin <= 0 && this.leakArmed) {   // stored spin leaked away unspent
            this.leakArmed = false;
            this.left = Math.max(0, this.left - PENALTY);
            this.game.hud.toast('SPIN LOST', `Let it leak - ${PENALTY} seconds lost`);
          }
        }
        if (this.left <= 0) this.stop(false);
      }
      this.flywheel.rotation.x -= d * (0.4 + this.spin * 0.09);
      this.flywheelMat.emissiveIntensity = this.spin / MAX_SPIN * 1.4;
      const windTxt = wind > OVER_WIND ? 'GUST!' : wind > 5.5 ? 'good wind' : 'light wind';
      this.setHud(this.braking
        ? `BRAKING spin ${Math.round(this.spin)}% - ${this.sacksDone}/${NEED} sacks - ${Math.ceil(this.left)}s - ${windTxt}`
        : `SPIN ${Math.round(this.spin)}% - ${this.sacksDone}/${NEED} sacks - ${Math.ceil(this.left)}s - ${windTxt}`);
    } else {
      this.flywheel.rotation.x -= d * 0.15;
      this.flywheelMat.emissiveIntensity *= 0.95;
      this.setHud(this.open() ? '' : '');
    }
    // one offer at the flat, on foot only
    const p = this.game.player?.position;
    if (p && !this.game.player.vehicle && !this.game.dead && (p.x - PX) ** 2 + (p.z - PZ) ** 2 < 36) {
      const label = !this.running
        ? (this.open() ? `Start mill run - ${PAY.job} dollars` : 'Mill closed - opens 09:00')
        : this.braking ? (this.spin >= RELEASE_MIN ? 'Release flywheel - grind a sack' : `Release early - spin ${Math.round(this.spin)}%`)
        : 'Brake the sails - store the wind';
      (this.game as any).interact?.offer({
        id: 'windmill-brake-room', x: PX, y: this.gy + 1, z: PZ, r: 4, priority: 3,
        label, act: () => { if (!this.running) this.start(); else if (this.braking) this.release(); else this.brake(); },
      });
    }
    this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      sacks: this.sacksDone, spin: Math.round(this.spin), braking: this.braking,
      left: Math.ceil(this.left), wind: Math.round(this.windSpeed() * 10) / 10, open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.flywheelMat.dispose();
    this.ring.remove();
    this.sacks.visible = false;
    this.hud?.remove();
    delete (this.game as any).windmillBrakeRoom;
  }
}
