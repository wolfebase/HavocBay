/**
 * S1375 - Zip Line Rooftop Race. Brake late, land soft: three roof-to-roof
 * lines near (369, -41). The zip speeds up downhill and gusts shove the rider
 * sideways, so a late brake overshoots the landing pad and an early one
 * strands the rider mid-span. Hands-free ride, hold-to-brake offer (R4).
 * Clean pad landing pays PAY.petty, gold centre pays double, a miss costs
 * 10 s. All three lines in 4 minutes pays PAY.gig. One line mesh (LineSegments),
 * SharedInst pad rings, one rider mesh, one blip, 1 Hz gust/weather check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 369, CZ = -41, NEAR = 300;
const RACE_S = 240, MISS_PENALTY = 10;
const PAD_R = 4.2, GOLD_R = 1.3;
const BRAKE_DECEL = 22, GRAV_ACCEL = 5.5, MAX_SPEED = 26, STALL_SPEED = 1.4;
const OPEN_H = 8, CLOSE_H = 20;

interface ZipLine { ax: number; ay: number; az: number; bx: number; by: number; bz: number; len: number; dx: number; dz: number; px: number; pz: number; }

const LINES: ZipLine[] = [
  { ax: 358, ay: 18, az: -56, bx: 396, by: 13.5, bz: -28, len: 0, dx: 0, dz: 0, px: 0, pz: 0 },
  { ax: 354, ay: 17, az: -34, bx: 386, by: 13, bz: -60, len: 0, dx: 0, dz: 0, px: 0, pz: 0 },
  { ax: 372, ay: 20, az: -62, bx: 392, by: 15, bz: -20, len: 0, dx: 0, dz: 0, px: 0, pz: 0 },
];
for (const l of LINES) {
  l.len = Math.hypot(l.bx - l.ax, l.by - l.ay, l.bz - l.az);
  l.dx = (l.bx - l.ax) / l.len; l.dz = (l.bz - l.az) / l.len;
  const horiz = Math.hypot(l.bx - l.ax, l.bz - l.az) || 1;
  l.px = -(l.bz - l.az) / horiz; l.pz = (l.bx - l.ax) / horiz;
}

export class ZipLineRooftopRace implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private rider!: THREE.Mesh;
  private lineMesh!: THREE.LineSegments;
  private lineMat = mats.uniqueBasic({ color: 0xffe27a, transparent: true, opacity: 0.9, depthWrite: false });
  private pads: InstHandle[] = [];
  private golds: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private racing = false;
  private idx = 0;
  private phase: 'ride' | 'pause' = 'ride';
  private phaseT = 0;
  private timeLeft = RACE_S;
  private t = 0;            // 0..1 along current line
  private speed = 0;         // m/s along line
  private lateral = 0;       // m sideways from the line
  private lateralV = 0;
  private braking = false;
  private stallT = 0;
  private gust = 0;          // -1..1 sideways push, refreshed at 1 Hz
  private gustAcc = 0;
  private landings = 0;
  private goldsHit = 0;
  private misses = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).zipLineRooftopRace = this;
    this.group.name = 'zip-line-rooftop-race';
    this.game.gfx.scene.add(this.group);
    this.build();
    try { this.best = Number(localStorage.getItem('havocbay-zipline-best') || 0) || 0; } catch { /* first run */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({ key: 'zipline', name: 'ZIP LINE', glyph: 'Z', bg: '#8a6d1f', rows: () => [
        { t: 'Zip Line Rooftop Race', s: this.racing ? `Line ${this.idx + 1}/3 - ${Math.ceil(this.timeLeft)}s left` : '08:00-20:00 at 369, -41', c: '#ffd23f' },
        { t: 'Start a race', s: `3 lines, finish pays ${PAY.gig} dollars`, act: () => this.start() },
      ] });
    }
  }

  private build() {
    // One merged mesh: hub tower, endpoint towers and pad platforms.
    const parts: THREE.BufferGeometry[] = [];
    const addBox = (x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y + h / 2, z); parts.push(g);
    };
    addBox(CX, 0, CZ, 3.2, 2.2, 3.2); // hub hut
    addBox(CX - 2, 0, CZ, 0.5, 18, 0.5); addBox(CX + 2, 0, CZ, 0.5, 18, 0.5);
    for (const l of LINES) {
      addBox(l.ax, 0, l.az, 1.6, l.ay, 1.6);
      addBox(l.bx, 0, l.bz, 1.6, l.by, 1.6);
      addBox(l.bx, l.by - 0.6, l.bz, 6.4, 0.6, 6.4); // landing platform
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x6b7280, roughness: 0.75, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // One line mesh for all three spans.
    const pts: number[] = [];
    for (const l of LINES) pts.push(l.ax, l.ay, l.az, l.bx, l.by, l.bz);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pts), 3));
    this.geos.push(lg);
    this.lineMesh = new THREE.LineSegments(lg, this.lineMat);
    this.lineMesh.frustumCulled = false;
    this.group.add(this.lineMesh);
    // Pads via SharedInst: ring + gold disc per line.
    for (const l of LINES) {
      this.pads.push(inst.add('ring', { x: l.bx, y: l.by + 0.15, z: l.bz, scale: PAD_R, color: 0x3cdc5a, owner: this.group }));
      this.golds.push(inst.add('disc', { x: l.bx, y: l.by + 0.18, z: l.bz, scale: GOLD_R, color: 0xffd23f, owner: this.group }));
    }
    const rg = new THREE.CapsuleGeometry(0.42, 1.0, 3, 8); this.geos.push(rg);
    this.rider = new THREE.Mesh(rg, mats.std({ color: 0xff8c2a, roughness: 0.6 }));
    this.rider.castShadow = false;
    this.rider.position.set(CX, 2.4, CZ);
    this.group.add(this.rider);
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private start() {
    if (this.racing || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!this.inHours()) { this.game.hud.toast('ZIP LINE CLOSED', 'Open 08:00-20:00'); return; }
    this.racing = true; this.idx = 0; this.timeLeft = RACE_S;
    this.landings = 0; this.goldsHit = 0; this.misses = 0;
    this.beginLine();
    this.game.bus.emit('mission', { kind: 'start', id: 'zipline-rooftop-race', text: 'Ride 3 zip lines - brake late, land soft' });
    this.game.hud.toast('ZIP LINE RACE', `3 lines in ${RACE_S / 60}:00 - brake late, land soft`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private beginLine() {
    const l = LINES[this.idx];
    this.phase = 'ride'; this.phaseT = 0;
    this.t = 0; this.speed = 4; this.lateral = 0; this.lateralV = 0;
    this.braking = false; this.stallT = 0; this.gust = 0;
    this.rider.visible = true;
    this.game.player.position.set(l.ax, l.ay - 1.2, l.az);
    this.game.player.facing = Math.atan2(l.dx, l.dz);
  }

  private end(win: boolean, why: string) {
    if (!this.racing) return;
    this.racing = false;
    this.rider.visible = true;
    this.rider.position.set(CX, 2.4, CZ);
    this.game.player.position.set(CX, 1.2, CZ + 4);
    this.game.player.facing = 0;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'zipline-rooftop-race' });
    this.game.hud.toast(win ? 'ZIP GIG BANKED' : 'RACE OVER', why);
    if (this.landings > this.best) { this.best = this.landings; try { localStorage.setItem('havocbay-zipline-best', String(this.best)); } catch { /* private mode */ } }
    this.setHud('');
  }

  private finishLine() {
    this.idx++;
    if (this.idx >= LINES.length) {
      if (this.landings < 2) { this.end(false, `${this.landings} of 3 landings on the pad - 2 are needed`); return; }
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'zip line rooftop race' });
      this.end(true, `${this.landings} of 3 lines landed - +${PAY.gig} dollars, ${this.goldsHit} gold centre${this.goldsHit === 1 ? '' : 's'}`);
    } else {
      this.phase = 'pause'; this.phaseT = 2.5;
      this.rider.visible = false;
    }
  }

  private resolveLanding() {
    const l = LINES[this.idx];
    const overshoot = this.t > 1.22; // flew past the pad
    const distPad = Math.hypot(this.lateral, (this.t - 1) * l.len);
    if (!overshoot && distPad <= PAD_R && this.speed <= 13) {
      const gold = Math.abs(this.lateral) <= GOLD_R && Math.abs(this.t - 1) * l.len <= GOLD_R && this.speed <= 9;
      const pay = gold ? PAY.petty * 2 : PAY.petty;
      this.landings++; if (gold) this.goldsHit++;
      this.game.bus.emit('cash', { amount: pay, reason: gold ? 'zip line gold centre' : 'zip line clean landing' });
      this.game.hud.toast(gold ? 'GOLD CENTRE!' : 'CLEAN LANDING', `Line ${this.idx + 1}/3 - +${pay} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
    } else {
      this.misses++;
      this.timeLeft = Math.max(0, this.timeLeft - MISS_PENALTY);
      this.game.hud.toast(overshoot ? 'OVERSHOT THE PAD' : 'MISSED THE PAD', `Line ${this.idx + 1}/3 - -${MISS_PENALTY}s`);
    }
    this.finishLine();
  }

  /** 1 Hz: gust from real weather when present, else a scripted wind flag from timeOfDay. */
  private refreshGust() {
    const w: any = (this.game as any).weather;
    const windVec: any = w?.wind;
    const windMag = windVec && typeof windVec.x === 'number' ? Math.hypot(windVec.x, windVec.z) : undefined;
    const curWind = typeof w?.cur?.wind === 'number' ? w.cur.wind : undefined;
    const h = this.game.gfx.timeOfDay;
    const scripted = (h >= 11 && h < 15) || (h >= 17 && h < 19.5);
    const strength = windMag !== undefined ? Math.min(1, windMag / 12)
      : curWind !== undefined ? curWind
      : scripted ? 0.65 : 0.25;
    const name = typeof w?.name === 'string' ? w.name : '';
    this.gust = (Math.random() * 2 - 1) * (0.25 + strength * 0.75) * (name === 'storm' ? 1.3 : 1);
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.racing; }
  stop() { if (this.racing) this.end(false, 'Race stopped'); }
  debug() {
    return { active: this.racing, visible: this.group.visible, line: this.idx + 1, landings: this.landings, golds: this.goldsHit, misses: this.misses, timeLeft: Math.ceil(this.timeLeft), speed: Number(this.speed.toFixed(1)), braking: this.braking, open: this.inHours() };
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.racing) this.setHud(''); return; }

    const player = this.game.player;
    if (!this.racing) {
      this.setHud('');
      if (!player.vehicle && !this.game.dead && (player.position.x - CX) ** 2 + (player.position.z - CZ) ** 2 < 49) {
        if (this.inHours()) {
          (this.game as any).interact?.offer({ id: 'zipline-start', x: CX, y: 1, z: CZ, r: 7, priority: 6, label: `Start zip race - 3 lines, finish pays ${PAY.gig} dollars`, act: () => this.start() });
          this.setHud(`ZIP LINE RACE - 08:00-20:00, 3 lines, finish pays ${PAY.gig} dollars - best ${this.best}/3`);
        } else this.setHud('Zip Line Race - open 08:00-20:00');
      }
      this.blip.x = CX; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
      return;
    }

    // --- Live race ---
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.end(false, `Time up - ${this.landings}/3 lines landed`); return; }

    if (this.phase === 'pause') {
      this.phaseT -= d;
      this.setHud(`LINE ${this.idx + 1}/3 - next launch in ${Math.max(0, Math.ceil(this.phaseT))}s  ${Math.ceil(this.timeLeft)}s left`);
      if (this.phaseT <= 0) this.beginLine();
      return;
    }

    const l = LINES[this.idx];
    // Brake: keyboard S/C holds, or the hold offer toggles braking on/off.
    const keyBrake = !!(this.game.input?.down?.('KeyS') || this.game.input?.down?.('KeyC'));
    const braking = this.braking || keyBrake;

    // Physics: downhill pull vs brake drag; gusts shove sideways, brake steadies.
    this.speed += (GRAV_ACCEL - (braking ? BRAKE_DECEL : 0)) * d;
    this.speed = Math.max(0, Math.min(MAX_SPEED, this.speed));
    this.lateralV += (this.gust * 5.5 - (braking ? this.lateralV * 1.4 : this.lateralV * 0.25) - this.lateral * 0.12) * d;
    this.lateral += this.lateralV * d;
    this.t += (this.speed / l.len) * d;

    const along = this.t * l.len;
    const rx = l.ax + l.dx * along + l.px * this.lateral;
    const ry = l.ay + (l.by - l.ay) * this.t - 1.2;
    const rz = l.az + l.dz * along + l.pz * this.lateral;
    this.rider.position.set(rx, Math.max(1.2, ry), rz);
    this.rider.rotation.y = Math.atan2(l.dx, l.dz);
    player.position.set(rx, Math.max(1.2, ry), rz);
    player.facing = Math.atan2(l.dx, l.dz);

    // Brake offer: hold to engage, tap to release.
    const offerPos = { x: rx, y: ry + 1, z: rz };
    if (this.braking) {
      (this.game as any).interact?.offer({ id: 'zipline-brake-off', ...offerPos, r: 8, priority: 9, label: 'Release brake', act: () => { this.braking = false; } });
    } else {
      (this.game as any).interact?.offer({ id: 'zipline-brake', ...offerPos, r: 8, priority: 9, hold: 0.3, label: 'Hold to brake - land soft on the pad', act: () => { this.braking = true; } });
    }

    this.blip.x = l.bx; this.blip.z = l.bz;
    this.game.frameBlips.push(this.blip);

    // 1 Hz gust/weather refresh.
    this.gustAcc += d;
    if (this.gustAcc >= 1) { this.gustAcc = 0; this.refreshGust(); }

    // Stranded mid-span: too slow, too far from the pad.
    if (this.speed < STALL_SPEED && this.t < 0.8) {
      this.stallT += d;
      if (this.stallT > 2) { this.stallT = 0; this.misses++; this.timeLeft = Math.max(0, this.timeLeft - MISS_PENALTY); this.game.hud.toast('STRANDED MID-SPAN', `Line ${this.idx + 1}/3 - -${MISS_PENALTY}s`); this.finishLine(); return; }
    } else this.stallT = 0;

    if ((this.t >= 1 && this.speed <= 13) || this.t >= 1.22) this.resolveLanding();

    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`ZIP ${this.idx + 1}/3  ${Math.floor(this.t * 100)}%  ${Math.round(this.speed)} m/s  ${braking ? 'BRAKING' : 'FREE'}  ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  dispose() {
    this.disposed = true;
    if (this.racing) { this.racing = false; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lineMat.dispose();
    for (const h of this.pads) h.remove();
    for (const h of this.golds) h.remove();
    this.hud?.remove();
    delete (this.game as any).zipLineRooftopRace;
  }
}
