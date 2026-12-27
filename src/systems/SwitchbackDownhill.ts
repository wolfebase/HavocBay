// clearing: 60
// Switchback Downhill - the road decides, not the engine. Brake inside a ring to bank it;
// braking early makes the next corner free, braking late slides you wide (fine + heat).
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1276, CZ = -1462, NEAR = 300, RUN_T = 240;
const OPEN_H = 9, CLOSE_H = 17, RING_R = 7;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface RingState { x: number; z: number; y: number; state: 0 | 1 | 2; } // 0 waiting, 1 banked, 2 wide

export class SwitchbackDownhill implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private disposed = false;
  private rings: InstBatch;
  private coneBatch: InstBatch;
  private stoneBatch: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffcf3f', size: 8 };
  private pts: RingState[] = [];
  private racer: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private carsSpawned = false;
  private wasOpen = false;
  private running = false;
  private driving = false;
  private left = 0;
  private banked = 0;
  private wideCount = 0;
  private nextFree = false;
  private rivalWp = 0;
  private slideT = 0;

  constructor(private game: Game) {
    (game as any).switchbackDownhill = this;
    this.group.name = 'switchback-downhill';
    this.game.gfx.scene.add(this.group);
    this.pts = [
      { x: CX - 24, z: CZ - 20, y: 0, state: 0 },
      { x: CX + 24, z: CZ - 10, y: 0, state: 0 },
      { x: CX - 24, z: CZ + 6, y: 0, state: 0 },
      { x: CX + 24, z: CZ + 18, y: 0, state: 0 },
    ];
    for (const p of this.pts) p.y = this.gy(p.x, p.z);
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(RING_R, RING_R, RING_R), color: 0xffcf3f });
    this.coneBatch = inst.batch(prop('coneUnit'), 16, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.9, 0.45), color: 0xff6a1f });
    this.stoneBatch = inst.batch('sphere', 16, { owner: this.group, base: new THREE.Matrix4().makeScale(0.18, 0.13, 0.18), color: 0x8f8a80 });
    this.build();
    this.refreshRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fall through */ }
    return 0;
  }

  private build() {
    // Dirt switchback ribbon: one Catmull-Rom curve through the ring points, sampled
    // every <= 1.6 m. Each cross-section vertex takes the ground height at its own
    // x,z, so the 5.2 m strip hugs the hill instead of floating over dips.
    const ctrl = [{ x: CX, z: CZ - 26 }, ...this.pts].map((p) => new THREE.Vector3(p.x, 0, p.z));
    const curve = new THREE.CatmullRomCurve3(ctrl, false, 'catmullrom', 0.5);
    const rows = Math.max(8, Math.ceil(curve.getLength() / 1.6));
    const samples = curve.getPoints(rows);
    const cols = [-2.6, -1.55, 0, 1.55, 2.6];
    const colCol = [new THREE.Color(0x8a6a45), new THREE.Color(0x6e5334), new THREE.Color(0x97795a), new THREE.Color(0x6e5334), new THREE.Color(0x8a6a45)];
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    for (let i = 0; i < samples.length; i++) {
      const prev = samples[Math.max(0, i - 1)], next = samples[Math.min(samples.length - 1, i + 1)];
      let tx = next.x - prev.x, tz = next.z - prev.z;
      const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      const px = -tz, pz = tx; // sideways unit vector
      for (let j = 0; j < cols.length; j++) {
        const ex = samples[i].x + px * cols[j], ez = samples[i].z + pz * cols[j];
        pos.push(ex, this.gy(ex, ez) + 0.05, ez);
        const shade = 0.96 + 0.04 * Math.sin(i * 1.7 + j * 2.1);
        const c = colCol[j];
        col.push(c.r * shade, c.g * shade, c.b * shade);
      }
    }
    for (let i = 0; i < samples.length - 1; i++) {
      for (let j = 0; j < cols.length - 1; j++) {
        const a = i * cols.length + j, b = (i + 1) * cols.length + j, c = a + 1, e = b + 1;
        idx.push(a, c, b, c, e, b);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 1 }));
    mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // Small stones just off each edge, alternating sides along the curve.
    let stone = 0;
    for (let i = 3; i < samples.length - 2 && stone < 16; i += 7) {
      const side = stone % 2 === 0 ? 1 : -1;
      const prev = samples[i - 1], next = samples[i + 1];
      let tx = next.x - prev.x, tz = next.z - prev.z;
      const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      const sx = samples[i].x + (-tz) * side * 2.85, sz = samples[i].z + tx * side * 2.85;
      _m.makeTranslation(sx, this.gy(sx, sz) + 0.04, sz);
      this.stoneBatch.setMatrixAt(stone++, _m);
    }
    for (; stone < 16; stone++) this.stoneBatch.handles[stone]?.setVisible(false);
    const gy0 = this.gy(CX, CZ - 26);
    props.add(this.group, 'gantry', { x: CX, y: gy0, z: CZ - 26, rotY: Math.PI / 2, text: 'SWITCHBACK', color: 0xffcf3f });
    props.add(this.group, 'stall', { x: CX + 9, y: this.gy(CX + 9, CZ - 27), z: CZ - 27, rotY: -0.4, text: 'BRAKE CLUB', color: 0xff8a2a });
    props.add(this.group, 'neon', { x: CX - 9, y: this.gy(CX - 9, CZ - 27) + 3.4, z: CZ - 27, rotY: 0, text: 'SLOW IN\nFAST OUT', color: 0xffcf3f });
    props.add(this.group, 'floodlight', { x: CX - 12, y: this.gy(CX - 12, CZ - 26), z: CZ - 26, rotY: 0.5, color: 0xffe6a0 });
    props.add(this.group, 'lamp', { x: CX + 12, y: this.gy(CX + 12, CZ - 26), z: CZ - 26, rotY: -0.4 });
    // Cones guarding each ring mouth (two per ring, offset sideways from the course).
    const coneSpots: Array<[number, number]> = [];
    for (const p of this.pts) { coneSpots.push([p.x - 5.5, p.z], [p.x + 5.5, p.z]); coneSpots.push([p.x - 4, p.z - 4.5], [p.x + 4, p.z + 4.5]); }
    for (let i = 0; i < 16; i++) {
      const [x, z] = coneSpots[i];
      _m.makeTranslation(x, this.gy(x, z) + 0.05, z);
      this.coneBatch.setMatrixAt(i, _m);
    }
  }

  private refreshRings() {
    for (let i = 0; i < this.pts.length; i++) {
      const p = this.pts[i];
      _m.makeTranslation(p.x, p.y + 0.08, p.z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(p.state === 1 ? 0x3cdc5a : p.state === 2 ? 0xff4444 : 0xffcf3f));
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private spawnCars() {
    if (this.carsSpawned) return;
    this.carsSpawned = true;
    this.racer = this.game.spawnVehicle('race', new THREE.Vector3(CX - 2.5, this.gy(CX - 2.5, CZ - 21) + 0.9, CZ - 21), 0, 0xd8322a);
    this.rival = this.game.spawnVehicle('race', new THREE.Vector3(CX + 2.5, this.gy(CX + 2.5, CZ - 21) + 0.9, CZ - 21), 0, 0x2fd8ff);
    this.racer.input.handbrake = true;
    this.rival.input.handbrake = true;
    this.rivalWp = 0;
  }

  private despawnCars() {
    if (!this.carsSpawned) return;
    this.carsSpawned = false;
    for (const v of [this.racer, this.rival]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v);
    }
    this.racer = null; this.rival = null;
  }

  busy(): boolean { return this.running; }

  start() { this.startRun(false); }
  stop() { this.endRun(false); }

  private startRun(chargeEntry: boolean) {
    if (this.disposed || this.running) return;
    if (!this.open()) { this.game.hud.toast('SWITCHBACK CLOSED', 'Opens 09:00 - 17:00'); return; }
    if (chargeEntry && !charge(this.game, PAY.petty, 'switchback entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.spawnCars();
    if (this.racer) { this.racer.input.handbrake = true; }
    this.pts.forEach((p) => (p.state = 0));
    this.banked = 0; this.wideCount = 0; this.nextFree = false;
    this.running = true; this.driving = false; this.left = RUN_T; this.slideT = 0;
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'switchback-downhill', text: 'Brake in every ring' });
    this.game.hud.toast('SWITCHBACK', 'Get in the red racer, brake in each ring');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private endRun(ok: boolean) {
    if (!this.running) { this.setHud(''); return; }
    this.running = false; this.driving = false;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'switchback-downhill' });
      this.game.hud.toast('SWITCHBACK DONE', `${this.banked}/4 rings banked`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'switchback-downhill' });
      this.game.hud.toast('SWITCHBACK OVER', `${this.banked}/4 rings banked`);
    }
  }

  private resolveRing(i: number, v: Vehicle) {
    const p = this.pts[i];
    if (p.state !== 0) return;
    const braking = v.braking;
    const slow = v.speedKmh < 25;
    if (braking || slow || (this.nextFree && v.speedKmh < 50)) {
      p.state = 1; this.banked++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'switchback ring' });
      this.game.hud.toast(`RING ${this.banked}/4 BANKED`, this.nextFree ? 'Free corner - next one too' : `+${PAY.petty} dollars`);
      if (this.nextFree) this.nextFree = false;
      else this.nextFree = true; // braking early makes the next corner free
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 });
      if (this.banked >= 4) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'switchback clean run' });
        if (this.wideCount === 0) {
          this.game.bus.emit('cash', { amount: PAY.score, reason: 'switchback no wide slide' });
          this.game.hud.toast('PERFECT LINE', `+${PAY.gig} +${PAY.score} dollars`);
        } else {
          this.game.hud.toast('ALL FOUR RINGS', `+${PAY.gig} dollars`);
        }
        this.endRun(true);
      }
    } else {
      p.state = 2; this.wideCount++;
      const lost = takeUpTo(this.game, PAY.petty, 'wide slide fine');
      this.game.wanted.addHeat(20);
      this.nextFree = false;
      this.game.hud.toast('WIDE SLIDE', lost > 0 ? `-${lost} dollars, +20 heat` : '+20 heat');
      this.refreshRings();
    }
    if (p.state === 1) this.refreshRings();
  }

  private stepRival(dt: number) {
    const r = this.rival;
    if (!r || r.destroyed) return;
    const wps = [{ x: CX - 24, z: CZ - 20 }, { x: CX + 24, z: CZ - 10 }, { x: CX - 24, z: CZ + 6 }, { x: CX + 24, z: CZ + 18 }, { x: CX, z: CZ - 21 }];
    const wp = wps[this.rivalWp % wps.length];
    const pos = r.position;
    const dx = wp.x - pos.x, dz = wp.z - pos.z;
    if (dx * dx + dz * dz < 9) { this.rivalWp++; return; }
    const want = Math.atan2(dx, dz);
    let diff = Math.atan2(Math.sin(want - r.yaw), Math.cos(want - r.yaw));
    if (r.speed < -1) diff = -diff;
    r.input.steer = Math.max(-1, Math.min(1, -diff * 1.6));
    r.input.throttle = Math.abs(diff) > 1.1 ? 0.2 : 0.55;
    r.input.handbrake = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const open = this.open();
    if (open && !this.wasOpen) this.spawnCars();
    if (!open && this.wasOpen && !this.running) this.despawnCars();
    this.wasOpen = open;
    if (open && !this.running) this.game.frameBlips.push(this.blip);

    if (open && !this.running && this.carsSpawned) {
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ - 26)) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'switchback-downhill', x: CX, y: this.gy(CX, CZ - 26) + 1, z: CZ - 26, r: 9, priority: 3,
          label: `Switchback Downhill - ${PAY.petty} dollars entry`,
          vehicleOk: true,
          act: () => this.startRun(true),
        });
        this.setHud('Switchback Downhill - brake in each ring');
      } else this.setHud('');
    } else if (!open && !this.running) this.setHud('');

    if (this.carsSpawned) this.stepRival(d);
    if (!this.running) return;

    const v = this.game.player.vehicle;
    this.driving = v !== null && v === this.racer && !v.destroyed;
    if (!this.driving || !v) {
      this.setHud('Get in the red racer - brake in each ring');
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.endRun(false); return; }
    // Sustained sliding near a live ring is a wide slide even if the ring entry itself was slow.
    if (v.slip > 0.65 && v.speedKmh > 40) {
      this.slideT += d;
      if (this.slideT > 0.7) {
        this.slideT = 0;
        for (let i = 0; i < this.pts.length; i++) {
          const p = this.pts[i];
          if (p.state === 0 && (v.position.x - p.x) ** 2 + (v.position.z - p.z) ** 2 < 30 * 30) {
            // only punish a slide that arrives too hot; the entry check below stays the main judge
            if (v.speedKmh > 55) { this.resolveRing(i, v); break; }
          }
        }
      }
    } else this.slideT = 0;
    for (let i = 0; i < this.pts.length; i++) {
      const p = this.pts[i];
      if (p.state !== 0) continue;
      if ((v.position.x - p.x) ** 2 + (v.position.z - p.z) ** 2 < RING_R * RING_R) this.resolveRing(i, v);
    }
    this.setHud(`SWITCHBACK ${this.banked}/4 rings - ${Math.ceil(this.left)}s left`);
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      banked: this.banked,
      wide: this.wideCount,
      open: this.open(),
      racer: !!this.racer && !this.racer.destroyed,
      rival: !!this.rival && !this.rival.destroyed,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.despawnCars();
    this.rings.dispose();
    this.coneBatch.dispose();
    this.stoneBatch.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).switchbackDownhill;
  }
}
