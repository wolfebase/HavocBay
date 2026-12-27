/**
 * S2156 - Windmill Shadow Race: run the shadow, not the road.
 * The windmill shadow is the only fast ground on the south-east flat: on it
 * there is no dust and no drag, off it dust drags you to a crawl. The shadow
 * line sweeps with the sun (game.gfx.timeOfDay) and the turning blades, so
 * the gate - parked at a fraction of the shadow's current length - drifts
 * slowly across the flat on its own clock and you chase it, leg by leg.
 * 4 shadow legs in 5 minutes pays PAY.gig; a dust crawl or a blade miss
 * costs 10 s. Hours 10:00-18:00.
 * One car, one shadow batch (R3), one blip, shadow check 1 Hz in a race.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 604, CZ = -290;
const PAD_X = 616, PAD_Z = -290;
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 18;
const TOTAL_S = 300, LEGS = 4, PENALTY = 10;
const SHADOW_W = 9, SHADOW_MIN = 2, GATE_R = 8;
const GATE_FRAC = [0.35, 0.53, 0.71, 0.89]; // gate along the shadow, as a fraction of its current length

const _m = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _pt = { x: 0, z: 0 };

export class WindmillShadowRace implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private field: THREE.InstancedMesh[] = [];
  private blades = new THREE.Group();
  private spinner = new THREE.Group();
  private shadow!: InstBatch;
  private gate!: InstHandle;
  private blip: Blip = { x: PAD_X, z: PAD_Z, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private leg = 0;
  private left = 0;
  private bladeAngle = 0;
  private tickAcc = 0;
  private raceAcc = 0;
  private offT = 0;
  private dustCd = 0;
  private bladeCd = 0;
  private onShadow = false;
  private gateX = PAD_X;
  private gateZ = PAD_Z;
  private gateDist = 0;
  private prevPx = 0;
  private prevPz = 0;
  private prevOnShadow = false;
  private havePrev = false;
  private car: Vehicle | null = null;
  private carSpawned = false;
  private groundY = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).windmillShadowRace = this;
    this.group.name = 'windmill-shadow-race';
    this.runGroup.name = 'windmill-shadow-race-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    try { this.groundY = game.city.heightAt(CX, CZ); } catch { this.groundY = 0; }
    try { const s = JSON.parse(localStorage.getItem('havocbay-windmill-shadow') ?? '{}'); this.best = Number(s.best) || 0; } catch { /* first run */ }
    this.build();
    this.shadow = inst.batch('shadow', 10, { owner: this.group, base: new THREE.Matrix4().makeScale(6, 1, 6), color: 0x000000 });
    this.gate = inst.add('ring', { x: PAD_X, y: this.groundY + 0.15, z: PAD_Z, scale: 3, color: 0x7dff5a, owner: this.group });
    this.gate.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.updateShadow(true);
  }

  private build() {
    const g = this.groundY;
    const parts: THREE.BufferGeometry[] = [];
    const tint = (geo: THREE.BufferGeometry, hex: number) => {
      const n = geo.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(a, 3)); return geo.toNonIndexed();
    };
    const put = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) => {
      geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz); geo.translate(x, y, z); parts.push(tint(geo, hex));
    };
    // Brick foot, tapered white tower, gallery with rail, dark cap, warm windows.
    put(new THREE.CylinderGeometry(2.6, 2.9, 1.6, 10), CX, g + 0.8, CZ, 0, 0, 0, 0x8d4f3f);
    put(new THREE.CylinderGeometry(1.15, 2.45, 15, 10), CX, g + 9.1, CZ, 0, 0, 0, 0xefe4cc);
    put(new THREE.CylinderGeometry(2.35, 2.35, 0.28, 12), CX, g + 12.3, CZ, 0, 0, 0, 0x6b4a33);
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      put(new THREE.BoxGeometry(0.07, 0.85, 0.07), CX + Math.sin(a) * 2.32, g + 12.85, CZ + Math.cos(a) * 2.32, 0, a, 0, 0x4a525c);
    }
    put(new THREE.TorusGeometry(2.32, 0.05, 6, 20), CX, g + 13.3, CZ, Math.PI / 2, 0, 0, 0x4a525c);
    put(new THREE.ConeGeometry(1.7, 3.2, 10), CX, g + 17.6, CZ, 0, 0, 0, 0x4a525c);
    put(new THREE.BoxGeometry(1.1, 2.1, 0.12), CX, g + 1.05, CZ + 2.42, 0, 0, 0, 0x6b4a33); // door
    for (const [wy, wyaw] of [[5.5, 0], [9.5, Math.PI / 2], [13.5, Math.PI], [7.5, -Math.PI / 2]] as const) {
      put(new THREE.BoxGeometry(0.62, 0.8, 0.08), CX + Math.sin(wyaw) * (1.55 - wy * 0.045), g + wy, CZ + Math.cos(wyaw) * (1.55 - wy * 0.045), 0, wyaw, 0, 0xffd98a);
    }
    put(new THREE.BoxGeometry(2.2, 1.2, 2.2), CX, g + 16.9, CZ, 0, 0, 0, 0xefe4cc);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Four lattice sails, cloth on two; same hub height and blade length as before.
    const wood = mats.std({ color: 0x8a6a42, roughness: 0.75 });
    const cloth = mats.std({ color: 0xefe4cc, roughness: 0.9, side: THREE.DoubleSide });
    const sailParts: THREE.BufferGeometry[] = [];
    const sp = (gg: THREE.BufferGeometry, x: number, y: number, z: number) => { gg.translate(x, y, z); sailParts.push(gg.toNonIndexed()); };
    sp(new THREE.BoxGeometry(0.22, 7.6, 0.22), 0, 4.0, 0);
    sp(new THREE.BoxGeometry(2.8, 0.16, 0.12), 0, 1.1, 0); sp(new THREE.BoxGeometry(2.8, 0.16, 0.12), 0, 3.4, 0);
    sp(new THREE.BoxGeometry(2.8, 0.16, 0.12), 0, 5.7, 0); sp(new THREE.BoxGeometry(2.8, 0.16, 0.12), 0, 7.2, 0);
    sp(new THREE.BoxGeometry(0.16, 7.6, 0.12), -1.35, 4.0, 0); sp(new THREE.BoxGeometry(0.16, 7.6, 0.12), 1.35, 4.0, 0);
    const sailGeo = mergeGeometries(sailParts, false); sailParts.forEach((p) => p.dispose());
    for (let i = 0; i < 4; i++) {
      const holder = new THREE.Group();
      holder.rotation.z = (i * Math.PI * 2) / 4;
      if (sailGeo) {
        const frame = new THREE.Mesh(sailGeo, wood); frame.castShadow = false; holder.add(frame);
      }
      if (i % 2 === 0) {
        const clothMesh = new THREE.Mesh(new THREE.BoxGeometry(2.6, 4.6, 0.05), cloth);
        clothMesh.position.set(0, 3.2, 0.08); clothMesh.castShadow = false; holder.add(clothMesh);
      }
      this.spinner.add(holder);
    }
    const hub = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.4, 1.4), mats.std({ color: 0x8a4a2a, roughness: 0.6, metalness: 0.4 }));
    hub.castShadow = false;
    this.spinner.add(hub);
    this.blades.add(this.spinner);
    this.blades.position.set(CX, g + 17.2, CZ);
    this.blades.rotation.y = Math.PI;
    this.group.add(this.blades);
    // Run-only dressing: invisible until a race starts.
    props.add(this.runGroup, 'gantry', { x: PAD_X, z: PAD_Z - 8, text: 'SHADOW RACE', color: 0xffd23f });
    props.add(this.runGroup, 'crates', { x: PAD_X + 6, z: PAD_Z - 6, rotY: 0.3, color: 0xd8a040 });
    props.add(this.runGroup, 'neon', { x: PAD_X, y: g + 4.2, z: PAD_Z + 6, text: 'SHADOW', color: 0x35e0ff });
    props.add(this.runGroup, 'lamp', { x: PAD_X - 6, z: PAD_Z + 6, color: 0xffd23f });
    props.add(this.runGroup, 'tyres', { x: PAD_X + 5, z: PAD_Z + 5, color: 0xd8322a });
    props.add(this.runGroup, 'cones', { x: PAD_X - 5, z: PAD_Z - 5, color: 0xff7722 });
    // Poppies and corn: two instanced batches, only drawn near the camera.
    const rng = (seed: number) => { let s = seed; return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; };
    const makeField = (geo: THREE.BufferGeometry, mat: THREE.Material, n: number, seed: number, r0: number, r1: number) => {
      const mesh = new THREE.InstancedMesh(geo, mat, n);
      const rnd = rng(seed), m = new THREE.Matrix4();
      for (let i = 0; i < n; i++) {
        let x = CX + (rnd() * 2 - 1) * r1, z = CZ + (rnd() * 2 - 1) * r1;
        if (Math.hypot(x - CX, z - CZ) < r0) { x = CX + r0 * 1.4; z = CZ; }
        const s = 0.7 + rnd() * 0.7;
        m.makeScale(s, s * (0.8 + rnd() * 0.5), s); m.setPosition(x, g + 0.25 * s, z);
        mesh.setMatrixAt(i, m);
      }
      mesh.instanceMatrix.needsUpdate = true; mesh.castShadow = false; mesh.visible = false;
      this.group.add(mesh); this.field.push(mesh);
    };
    makeField(new THREE.SphereGeometry(0.14, 7, 6), mats.std({ color: 0xd94f3a, roughness: 0.6 }), 180, 12345, 8, 46);
    makeField(new THREE.ConeGeometry(0.22, 1.1, 6), mats.std({ color: 0x5a8a3a, roughness: 0.8 }), 120, 6789, 8, 46);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private shadowDir(): { dx: number; dz: number } {
    const a = (this.game.gfx.timeOfDay - 12) * (Math.PI / 6);
    return { dx: Math.sin(a), dz: Math.cos(a) };
  }

  private shadowLen(): number {
    return 42 + Math.max(0, Math.min(1, (this.game.gfx.timeOfDay - OPEN_H) / (CLOSE_H - OPEN_H))) * 22;
  }

  // Slow blade sway: half blade speed, so the band - and the gate on it -
  // drifts sideways instead of flicking back and forth every revolution.
  private shadowOffset(): number {
    return Math.sin(this.bladeAngle * 0.5) * 7;
  }

  private shadowPoint(dist: number, out: { x: number; z: number }) {
    const d = this.shadowDir();
    const off = this.shadowOffset();
    out.x = CX + d.dx * dist - d.dz * off;
    out.z = CZ + d.dz * dist + d.dx * off;
    return out;
  }

  private inShadow(x: number, z: number): boolean {
    const d = this.shadowDir();
    const dx = x - CX, dz = z - CZ;
    const along = dx * d.dx + dz * d.dz;
    if (along < SHADOW_MIN || along > this.shadowLen()) return false;
    const perp = dx * d.dz - dz * d.dx - this.shadowOffset();
    return Math.abs(perp) < SHADOW_W;
  }

  private updateShadow(force = false) {
    const d = this.shadowDir();
    const len = this.shadowLen();
    const step = len / 9;
    for (let i = 0; i < 10; i++) {
      this.shadowPoint((i + 0.5) * step, _pt);
      _m.makeTranslation(_pt.x, this.groundY + 0.08, _pt.z);
      this.shadow.setMatrixAt(i, _m);
    }
    this.shadow.visible = this.group.visible;
    if (this.active) {
      // Gate rides a fixed fraction of the live shadow length: as the sun
      // turns the ray and stretches it, the gate drifts on its own clock.
      this.gateDist = len * GATE_FRAC[Math.min(this.leg, LEGS - 1)];
      this.shadowPoint(this.gateDist, _pt);
      this.gateX = _pt.x; this.gateZ = _pt.z;
      this.gate.set(this.gateX, this.groundY + 0.15, this.gateZ, 3);
      const phase = ((this.bladeAngle / (Math.PI * 2)) % 1 + 1) % 1;
      this.gate.setColor(phase < 0.65 ? 0x7dff5a : 0xffb13f);
      this.gate.setVisible(true);
    } else if (force) this.gate.setVisible(false);
    this.blades.rotation.y = Math.atan2(d.dx, d.dz);
  }

  private spawnCar() {
    if (this.carSpawned || this.car) return;
    this.carSpawned = true;
    try {
      const kind = 'sports' in ({} as object) ? 'sports' : 'sedan';
      const v = this.game.spawnVehicle(kind, _v.set(PAD_X + 3, this.groundY + 0.9, PAD_Z + 3), Math.PI / 2, 0xffd23f);
      if (v) { v.input.handbrake = true; this.car = v; }
    } catch { /* player drives their own car */ }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null; this.carSpawned = false;
  }

  start() {
    if (this.active || !this.open()) return;
    this.active = true;
    this.runGroup.visible = true;
    this.leg = 0; this.left = TOTAL_S;
    this.offT = 0; this.dustCd = 0; this.bladeCd = 0;
    this.tickAcc = 0; this.raceAcc = 0; this.havePrev = false; this.onShadow = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'windmill-shadow-race', text: 'Ride the shadow - 4 legs' });
    this.game.hud.toast('SHADOW RACE', 'Stay on the dark shadow line - 4 legs');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(PAD_X, this.groundY + 1, PAD_Z) });
  }

  stop() { this.end(false); }

  private penalty(kind: 'dust' | 'blade') {
    if (!this.active) return;
    this.left = Math.max(0, this.left - PENALTY);
    this.game.hud.toast(kind === 'dust' ? 'DUST CRAWL' : 'BLADE MISS', `-${PENALTY} seconds`);
    if (kind === 'dust') this.offT = 0;
    this.game.bus.emit('mission', { kind: 'objective', id: 'windmill-shadow-race', text: kind === 'dust' ? 'Dust crawl -10s' : 'Blade miss -10s' });
  }

  private end(won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.gate.setVisible(false);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'windmill shadow race' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'windmill-shadow-race', text: `Shadow race +${PAY.gig}` });
      this.game.hud.toast('SHADOW RACE', `Finished - +${PAY.gig} dollars`);
      const t = TOTAL_S - Math.ceil(this.left);
      if (t < this.best || this.best === 0) { this.best = t; try { localStorage.setItem('havocbay-windmill-shadow', JSON.stringify({ best: t })); } catch { /* private */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'windmill-shadow-race', text: 'Out of time' });
      this.game.hud.toast('SHADOW RACE', 'Out of time - ride the shadow');
    }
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
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    const fieldNear = dx * dx + dz * dz < 90 * 90;
    for (const f of this.field) f.visible = fieldNear;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.bladeAngle += d * 0.9;
    this.spinner.rotation.z = this.bladeAngle;
    if (this.open()) this.spawnCar(); else this.removeCar();
    // Shadow batch refreshes at 10 Hz (visual drift); the race / shadow
    // check itself runs at 1 Hz.
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.updateShadow();
      this.raceAcc += 0.1;
      if (this.active && this.raceAcc >= 1) { this.raceAcc = 0; this.tickRace(); }
    }
    // offer at the pad
    const p = this.game.player.position;
    if (!this.active && this.open() && !this.game.dead && (p.x - PAD_X) ** 2 + (p.z - PAD_Z) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'windmill-shadow-race', x: PAD_X, y: this.groundY + 1, z: PAD_Z, r: 7, priority: 3, vehicleOk: true,
        label: `Shadow race - 4 legs in 5 minutes - ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (this.active) {
      const mins = Math.floor(this.left / 60), secs = Math.floor(this.left % 60);
      const phase = ((this.bladeAngle / (Math.PI * 2)) % 1 + 1) % 1;
      this.setHud(`SHADOW ${this.leg}/${LEGS} - ${mins}:${String(secs).padStart(2, '0')} left${this.onShadow ? ' - ON THE SHADOW' : ' - IN THE DUST'}${phase < 0.65 ? ' - GATE OPEN' : ' - WAIT FOR BLADES'}`);
      this.blip.x = this.gateX; this.blip.z = this.gateZ;
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud(this.open() && (p.x - PAD_X) ** 2 + (p.z - PAD_Z) ** 2 < 900
        ? 'Shadow race: ride the dark line - 4 legs, 5 minutes' : '');
    }
  }

  // 1 Hz: timer, dust / blade penalties and gate capture. The gate drifts
  // with the sun between checks, so capture tests the 1 s path segment
  // against the gate instead of a single point - a fast pass still counts.
  private tickRace() {
    this.left -= 1;
    this.dustCd -= 1; this.bladeCd -= 1;
    if (this.left <= 0) { this.end(false); return; }
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) { this.onShadow = false; this.havePrev = false; return; }
    const px = v.position.x, pz = v.position.z;
    const wasOn = this.prevOnShadow;
    this.onShadow = this.inShadow(px, pz);
    const speed = Math.abs(v.speed);
    if (!this.onShadow) {
      if (speed > 3) {
        this.offT += 1;
        if (this.offT >= 2 && this.dustCd <= 0) { this.dustCd = 4; this.penalty('dust'); }
      } else this.offT = 0;
    } else this.offT = 0;
    if (this.havePrev && (this.onShadow || wasOn)) {
      // closest point on the prev -> now segment to the gate
      const sx = px - this.prevPx, sz = pz - this.prevPz;
      const len2 = sx * sx + sz * sz;
      let t = len2 > 0 ? ((this.gateX - this.prevPx) * sx + (this.gateZ - this.prevPz) * sz) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = this.prevPx + sx * t - this.gateX, qz = this.prevPz + sz * t - this.gateZ;
      if (qx * qx + qz * qz < GATE_R * GATE_R) {
        const phase = ((this.bladeAngle / (Math.PI * 2)) % 1 + 1) % 1;
        if (phase < 0.65) {
          this.leg++;
          this.game.hud.toast(`LEG ${this.leg}/${LEGS}`, this.leg >= LEGS ? 'Shadow held!' : 'Next gate - it has drifted');
          if (this.leg >= LEGS) this.end(true);
        } else if (this.bladeCd <= 0) {
          this.bladeCd = 4; this.penalty('blade');
        }
      }
    }
    this.prevPx = px; this.prevPz = pz; this.prevOnShadow = this.onShadow; this.havePrev = true;
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || this.onShadow) return;
    // dust drag only while racing: bleed horizontal speed on dust
    const lv = v.body.linvel();
    const f = Math.pow(0.985, Math.max(1, dt * 60));
    v.body.setLinvel({ x: lv.x * f, y: lv.y, z: lv.z * f }, true);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, leg: this.leg, left: Math.ceil(this.left),
      onShadow: this.onShadow, open: this.open(), best: this.best,
      gate: { x: +this.gateX.toFixed(1), z: +this.gateZ.toFixed(1), dist: +this.gateDist.toFixed(1), frac: GATE_FRAC[Math.min(this.leg, LEGS - 1)] },
      tod: +this.game.gfx.timeOfDay.toFixed(2), shadowLen: +this.shadowLen().toFixed(1), offset: +this.shadowOffset().toFixed(1),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    try { this.shadow.dispose(); } catch { /* already gone */ }
    try { this.gate.remove(); } catch { /* already gone */ }
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).windmillShadowRace;
  }
}
