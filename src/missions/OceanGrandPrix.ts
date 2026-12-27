/**
 * S210 - The Fortuna Ocean Grand Prix. A 3-lap motorboat race around Isla
 * Fortuna from the quay of Puerto Fortuna: 8 marked buoys on open water
 * only (validated against city.isWater / depth, nudged outward from the
 * island until deep), a start gantry, 6 AI boats on rolling loops and 2
 * spectator boats. Press E at the jetty for a 25 dollar rental (10 min),
 * board the race boat with F and use the existing boat controls (W/S
 * throttle, A/D rudder). Hit all 8 buoys in order per lap: 1st pays 250-500
 * dollars scaled by best lap, 2nd 120, 3rd 75; a lap under 90 s pays a 25
 * dollar bonus. Crashing into a non-next buoy costs 10 dollars and resets
 * to the last buoy. Open 08:00-19:00. One merged gantry, one instanced
 * buoy batch and one instanced AI-boat batch; no per-frame allocations.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Boat, BOAT_DEFS } from '../entities/Boat';
import { QUAY_RACE } from '../world/FerryStops';

const JETTY: [number, number] = [QUAY_RACE.x, QUAY_RACE.z]; // start gate on the quay
const RENTAL: [number, number] = [JETTY[0] + 32, JETTY[1] - 58]; // the race boat waits at the head of the east jetty
const ISLE: [number, number] = [-430, 1858];
const ENTRY = 25;
const LAPS = 3;
const RENTAL_SECS = 600;
const BUOY_R = 14;
const START_H = 8, END_H = 19;
const BASE_BUOYS: [number, number][] = [
  [-520, 1680], [-680, 1760], [-760, 1950], [-620, 2120],
  [-430, 2180], [-240, 2120], [-140, 1950], [-200, 1780],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) {
  g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class OceanGrandPrix implements System {
  private group = new THREE.Group();
  private hint!: HTMLDivElement;
  private hud!: HTMLDivElement;
  private buoys!: THREE.InstancedMesh;
  private aiMesh!: THREE.InstancedMesh;
  private buoysPts: [number, number][] = [];
  private segLen: number[] = [];
  private totalLen = 0;
  private aiS: number[] = [];
  private aiSpeed: number[] = [];
  private aiLap: number[] = [];
  private aiBaseLap: number[] = [];
  private phase: 'idle' | 'arming' | 'racing' = 'idle';
  private next = 0;
  private lap = 1;
  private lapStart = 0;
  private raceStart = 0;
  private bestLap = 0;
  private armDeadline = 0;
  private rentalUntil = 0;
  private crashCool = 0;
  private rental: Boat | null = null;
  private hudT = 0;
  private lastHud = '';
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3(1, 1, 1);
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).oceanGrandPrix = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:34px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:22px;font-weight:800;letter-spacing:2px;color:#fff;text-shadow:0 0 12px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;display:none;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buoysPts = BASE_BUOYS.map(([x, z]) => this.openWater(x, z));
    for (let i = 0; i < this.buoysPts.length; i++) {
      const a = this.buoysPts[i], b = this.buoysPts[(i + 1) % this.buoysPts.length];
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      this.segLen.push(l); this.totalLen += l;
    }
    for (let i = 0; i < 6; i++) {
      this.aiS.push((i / 6) * this.totalLen);
      this.aiSpeed.push(9.5 + i * 0.7);
      this.aiLap.push(0); this.aiBaseLap.push(0);
    }
    this.group.name = 'ocean-grand-prix';
    this.game.gfx.scene.add(this.group);
    this.buildGantry();
    this.buildBuoys();
    this.buildAiBoats();
    this.updateAi(0);
    this.updateBuoys(0);
    this.game.bus.on('playerDied', () => { if (this.phase === 'racing') this.abort('WRECKED'); });
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase,
      boats: this.aiMesh ? this.aiMesh.count : 0, laps: this.lap, next: this.next,
      bestLap: +this.bestLap.toFixed(1), open: this.open(),
    };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pay(n: number, reason: string) { this.game.bus.emit('cash', { amount: n, reason }); }
  private toast(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }
  private waterAt(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* sea fallback */ }
    return -0.6;
  }
  private deep(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z) && this.waterAt(x, z) - this.game.city.heightAt(x, z) >= 3; } catch { return false; }
  }
  /** Nudge a buoy outward from the island centre until it sits in deep open water. */
  private openWater(x: number, z: number): [number, number] {
    if (this.deep(x, z)) return [x, z];
    const dx = x - ISLE[0], dz = z - ISLE[1], d = Math.hypot(dx, dz) || 1;
    for (let r = 20; r <= 160; r += 20) {
      const nx = x + (dx / d) * r, nz = z + (dz / d) * r;
      if (this.deep(nx, nz)) return [Math.round(nx), Math.round(nz)];
    }
    return [x, z];
  }

  private buildGantry() {
    const parts: THREE.BufferGeometry[] = [];
    let ground = -0.6;
    try { ground = this.game.city.heightAt(JETTY[0], JETTY[1]); } catch { /* sea fallback */ }
    const deck = ground - 0.13; // a mat on the quay: nothing to climb
    const platform = new THREE.BoxGeometry(16, 0.5, 6); parts.push(part(platform, JETTY[0], deck, JETTY[1], 0x7a5a38));
    for (const dx of [-7, 7]) {
      const post = new THREE.CylinderGeometry(0.28, 0.34, 7.5, 8); parts.push(part(post, JETTY[0] + dx, deck + 3.75, JETTY[1], 0xd8262c));
      const lamp = new THREE.SphereGeometry(0.34, 8, 6); parts.push(part(lamp, JETTY[0] + dx, deck + 7.6, JETTY[1], 0xfff2a0));
    }
    const beam = new THREE.BoxGeometry(16.6, 0.6, 0.6); parts.push(part(beam, JETTY[0], deck + 7.4, JETTY[1], 0x1d2b3d));
    const banner = new THREE.BoxGeometry(11, 1.5, 0.15); parts.push(part(banner, JETTY[0], deck + 6.4, JETTY[1], 0xffe08a));
    for (const dx of [-5, 0, 5]) {
      const flag = new THREE.BoxGeometry(0.9, 0.7, 0.05); parts.push(part(flag, JETTY[0] + dx, deck + 8.3, JETTY[1], 0x2fb8e6));
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'ocean-gp-gantry'; mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private buildBuoys() {
    const parts: THREE.BufferGeometry[] = [];
    const base = new THREE.CylinderGeometry(1.15, 1.35, 0.9, 10); parts.push(tint(flat(base), 0xf2f4f6));
    const pole = new THREE.CylinderGeometry(0.12, 0.12, 1.6, 6); pole.translate(0, 1.2, 0); parts.push(tint(flat(pole), 0x1d2b3d));
    const tip = new THREE.SphereGeometry(0.32, 8, 6); tip.translate(0, 2.15, 0); parts.push(tint(flat(tip), 0xffd23f));
    const ring = new THREE.TorusGeometry(1.45, 0.08, 6, 18); ring.rotateX(Math.PI / 2); ring.translate(0, 0.55, 0); parts.push(tint(flat(ring), 0xff5a4a));
    this.buoys = new THREE.InstancedMesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }), this.buoysPts.length);
    this.buoys.name = 'ocean-gp-buoys'; this.buoys.frustumCulled = false;
    this.buoys.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.buoys);
  }

  private buildAiBoats() {
    const parts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(3, 0.7, 8); parts.push(tint(flat(hull), 0xffffff));
    const bow = new THREE.BoxGeometry(3, 0.7, 1.2); bow.rotateY(0.35); bow.translate(0, 0, 4.3); parts.push(tint(flat(bow), 0xffffff));
    const cabin = new THREE.BoxGeometry(2, 0.9, 2.6); cabin.translate(0, 0.8, -0.4); parts.push(tint(flat(cabin), 0x1d4f8a));
    const fin = new THREE.BoxGeometry(0.12, 1.1, 1.2); fin.translate(0, 0.9, 3.6); parts.push(tint(flat(fin), 0xd8262c));
    const cols = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xe8a03a, 0xb45ae8, 0x2fb8e6, 0xf2f4f6, 0xff8a4a];
    this.aiMesh = new THREE.InstancedMesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55 }), 8);
    this.aiMesh.name = 'ocean-gp-ai'; this.aiMesh.frustumCulled = false;
    this.aiMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 8; i++) this.aiMesh.setColorAt(i, this.col.setHex(cols[i]));
    if (this.aiMesh.instanceColor) this.aiMesh.instanceColor.needsUpdate = true;
    this.group.add(this.aiMesh);
  }

  private rentalSpot(): THREE.Vector3 | null {
    for (let z = RENTAL[1]; z > RENTAL[1] - 200; z -= 3) {
      if (this.deep(RENTAL[0], z)) return new THREE.Vector3(RENTAL[0], this.waterAt(RENTAL[0], z), z);
    }
    return null;
  }

  private enter() {
    if (this.game.player.cash < ENTRY) { this.toast('NOT ENOUGH CASH', `The Grand Prix entry is ${ENTRY} dollars`); return; }
    if (this.rental && this.game.time < this.rentalUntil) {
      this.toast('RACE BOAT READY', `Press F beside your boat - ${Math.ceil(this.rentalUntil - this.game.time)} s left`);
      this.phase = 'arming'; this.armDeadline = this.game.time + 20;
      return;
    }
    const spot = this.rentalSpot();
    if (!spot) { this.toast('NO OPEN WATER', 'The jetty water is too shallow to launch'); return; }
    try {
      const def = BOAT_DEFS.find((d) => d.id === 'speed-h') ?? BOAT_DEFS[0];
      const boat = new Boat(this.game, def, spot, Math.PI);
      const boats = (this.game as any).boats;
      if (boats && Array.isArray(boats.boats) && !boats.boats.includes(boat)) boats.boats.push(boat);
      this.rental = boat;
    } catch (e) { console.warn('ocean grand prix rental failed', e); return; }
    this.pay(-ENTRY, 'ocean grand prix entry');
    this.rentalUntil = this.game.time + RENTAL_SECS;
    this.phase = 'arming'; this.armDeadline = this.game.time + 20;
    this.next = 0; this.lap = 1; this.bestLap = 0;
    this.toast('GRAND PRIX ENTRY', 'Press F beside your race boat - hit the gold buoys in order, 3 laps');
  }

  private abort(reason: string) {
    if (this.phase === 'idle') return;
    this.phase = 'idle'; this.hud.style.display = 'none';
    this.toast('RACE ABANDONED', reason);
  }

  private finish() {
    const totalTime = this.game.time - this.raceStart;
    let rank = 1;
    for (let i = 0; i < 6; i++) {
      const rel = (this.aiLap[i] - this.aiBaseLap[i]) * 8 + Math.min(7, Math.floor((this.aiS[i] / this.totalLen) * 8));
      if (rel >= LAPS * 8) rank++;
    }
    this.phase = 'idle'; this.hud.style.display = 'none';
    let amount = 0, label = 'NO PRIZE';
    if (rank === 1) {
      const t = this.bestLap > 0 ? this.bestLap : 999;
      amount = Math.round(THREE.MathUtils.clamp(500 - t * 1.5, 250, 500));
      label = 'GRAND PRIX WINNER';
    } else if (rank === 2) { amount = 120; label = '2ND PLACE'; }
    else if (rank === 3) { amount = 75; label = '3RD PLACE'; }
    if (amount > 0) this.pay(amount, 'ocean grand prix');
    this.toast(label, `${rank === 1 ? '+' : ''}${amount ? amount + ' dollars' : ''} - finished in ${totalTime.toFixed(0)} s, best lap ${this.bestLap ? this.bestLap.toFixed(1) : '-'} s`);
  }

  private updateAi(dt: number) {
    for (let i = 0; i < 6; i++) {
      let s = this.aiS[i] + this.aiSpeed[i] * dt;
      if (s >= this.totalLen) { s -= this.totalLen; this.aiLap[i]++; }
      this.aiS[i] = s;
      let acc = 0, seg = 0;
      while (seg < 7 && s > acc + this.segLen[seg]) { acc += this.segLen[seg]; seg++; }
      const a = this.buoysPts[seg], b = this.buoysPts[(seg + 1) % this.buoysPts.length];
      const f = this.segLen[seg] > 0 ? (s - acc) / this.segLen[seg] : 0;
      const x = a[0] + (b[0] - a[0]) * f, z = a[1] + (b[1] - a[1]) * f;
      const yaw = Math.atan2(b[0] - a[0], b[1] - a[1]);
      this.euler.set(0, yaw, Math.sin(this.game.time * 1.3 + i * 1.7) * 0.04);
      this.quat.setFromEuler(this.euler);
      this.pos.set(x, this.waterAt(x, z) + 0.25 + Math.sin(this.game.time * 1.1 + i) * 0.06, z);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.aiMesh.setMatrixAt(i, this.mat);
    }
    // two spectator boats, bobbing on their anchors west of the course
    for (let k = 0; k < 2; k++) {
      const x = -560 - k * 30, z = 1860 + k * 24;
      this.euler.set(0, 0.6 + k * 0.4 + Math.sin(this.game.time * 0.4 + k) * 0.05, Math.sin(this.game.time * 1.2 + k * 2) * 0.03);
      this.quat.setFromEuler(this.euler);
      this.pos.set(x, this.waterAt(x, z) + 0.22 + Math.sin(this.game.time + k * 1.9) * 0.05, z);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.aiMesh.setMatrixAt(6 + k, this.mat);
    }
    this.aiMesh.instanceMatrix.needsUpdate = true;
  }

  private updateBuoys(t: number) {
    for (let i = 0; i < this.buoysPts.length; i++) {
      const [x, z] = this.buoysPts[i];
      this.euler.set(0, t * 0.4 + i, Math.sin(t * 1.2 + i * 1.3) * 0.05);
      this.quat.setFromEuler(this.euler);
      this.pos.set(x, this.waterAt(x, z) + 0.15 + Math.sin(t * 1.2 + i * 1.7) * 0.08, z);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.buoys.setMatrixAt(i, this.mat);
      if (this.phase === 'racing' && i === this.next) {
        const pulse = 0.75 + 0.25 * Math.sin(t * 6);
        this.col.setRGB(1, 0.85 * pulse + 0.15, 0.15 * pulse);
      } else if (this.phase === 'racing' && i < this.next) this.col.setHex(0x3a6a8a);
      else this.col.setHex(i % 2 ? 0x2fb8e6 : 0xff5a4a);
      this.buoys.setColorAt(i, this.col);
    }
    this.buoys.instanceMatrix.needsUpdate = true;
    if (this.buoys.instanceColor) this.buoys.instanceColor.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    const near = Math.hypot(g.player.position.x - ISLE[0], g.player.position.z - ISLE[1]) < 600;
    this.group.visible = near || this.phase !== 'idle';
    if (!this.group.visible) { this.hint.style.opacity = '0'; return; }
    this.crashCool = Math.max(0, this.crashCool - dt);
    if (this.phase === 'racing') {
      const boats = (g as any).boats;
      if (boats?.active !== this.rental) this.abort('You left the race boat');
      else if (g.time > this.rentalUntil) this.abort('The rental expired');
      else if (!this.open()) this.abort('The race window closed');
    }
    if (this.phase === 'arming' && g.time > this.armDeadline) { this.phase = 'idle'; this.hint.style.opacity = '0'; }
    if (this.phase === 'arming') {
      const boats = (g as any).boats;
      if (boats?.active === this.rental) {
        this.phase = 'racing'; this.raceStart = g.time; this.lapStart = g.time;
        this.aiBaseLap = this.aiLap.slice();
        this.toast('GO!', `Lap 1 of ${LAPS} - hit buoy 1`);
      }
    }
    if (this.phase === 'racing' && this.rental) {
      const bp = this.rental.position;
      const [nx, nz] = this.buoysPts[this.next];
      if (Math.hypot(bp.x - nx, bp.z - nz) < BUOY_R) {
        if (this.next < 7) {
          this.next++;
          this.toast(`BUOY ${this.next}/8`, this.next < 8 ? `Next: buoy ${this.next + 1}` : 'Last buoy - home straight');
        } else {
          const lt = g.time - this.lapStart;
          if (!this.bestLap || lt < this.bestLap) this.bestLap = lt;
          if (lt < 90) { this.pay(25, 'ocean gp fast lap'); this.toast(`LAP ${this.lap} - ${lt.toFixed(1)} s`, '+25 dollars fast-lap bonus'); }
          else this.toast(`LAP ${this.lap} - ${lt.toFixed(1)} s`, `Best lap ${this.bestLap.toFixed(1)} s`);
          if (this.lap >= LAPS) this.finish();
          else { this.lap++; this.next = 0; this.lapStart = g.time; }
        }
      }
      for (let i = 0; i < this.buoysPts.length; i++) {
        if (i === this.next) continue;
        if (this.crashCool <= 0 && Math.abs(this.rental.speed) > 6 && Math.hypot(bp.x - this.buoysPts[i][0], bp.z - this.buoysPts[i][1]) < 6) {
          this.crashCool = 3;
          this.pay(-10, 'ocean gp buoy crash');
          this.next = (this.next + 7) % 8;
          g.shake += 0.08;
          this.toast('BUOY CRASH', '-10 dollars - reset to the last buoy');
          break;
        }
      }
      g.frameBlips.push({ x: this.buoysPts[this.next][0], z: this.buoysPts[this.next][1], color: '#ffd23f', size: 3 });
      this.hudT -= dt;
      if (this.hudT <= 0) {
        this.hudT = 0.1;
        const lapT = (g.time - this.lapStart).toFixed(1);
        const txt = `LAP ${this.lap}/${LAPS} - BUOY ${this.next + 1}/8 - LAP ${lapT} s${this.bestLap ? ` - BEST ${this.bestLap.toFixed(1)}` : ''}`;
        if (txt !== this.lastHud) { this.lastHud = txt; this.hud.textContent = txt; }
        this.hud.style.display = 'block';
      }
    } else if (this.hud.style.display !== 'none') this.hud.style.display = 'none';
    this.updateBuoys(g.time);
    if (this.open() && near) this.updateAi(dt); else this.updateAi(0);
    const jettyD = this.dist(JETTY[0], JETTY[1]);
    this.hint.textContent = this.phase === 'racing' ? '' :
      this.phase === 'arming' ? 'BOARD YOUR RACE BOAT - press F beside it' :
      this.open() && jettyD < 7 && !g.player.vehicle && !(g as any).boats?.active
        ? `E - Fortuna Ocean Grand Prix (${ENTRY} dollars, 3 laps)` :
      this.open() ? '' : 'FORTUNA OCEAN GRAND PRIX - CLOSED (08:00-19:00)';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (this.phase === 'idle' && this.open() && jettyD < 7 && !g.player.vehicle && !(g as any).boats?.active && g.input.pressed('KeyE')) this.enter();
  }
}
