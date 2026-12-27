import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { RuralNav } from '../ai/RuralNav';

export { ruralLaneNear } from '../ai/RuralNav';

const REBUILD_S = 0.5;
const ARRIVE_M = 12;
const OFF_ROUTE_M = 15;
const REACH_M = 12;
const WARN_THROTTLE_S = 6;
const FLASH_S = 1;
const SWEEP_S = 0.6;
const SWEEP_BURST_S = 0.5;
const SWEEP_TAIL_M = 18;
const TURN_PULSE_M = 30;
const WALK_ETA_MPS = 3.6; // Player's normal (non-sprint) walk speed; floors the on-foot ETA when stopped.
const RIBBON_GOLD = 0x2fc4ff; // blue: the route runs on the yellow centre line of the road and gold was lost there
const RIBBON_RED = 0xff2d1a;
const RIBBON_W = 1; // a slim line
const RIBBON_A = 0.6; // resting opacity
const RIBBON_Y = 0.16;

/** the car or walker the line starts at: it fades in between 5 and 14 m from there, so it never lies under the car */
const RIBBON_AT = { value: new THREE.Vector3() };
function fadeNear(m: THREE.MeshBasicMaterial) {
  m.onBeforeCompile = (s) => {
    s.uniforms.hbAt = RIBBON_AT;
    s.vertexShader = s.vertexShader.replace('void main() {', 'varying vec2 vHbXZ;\nvoid main() {\n  vHbXZ = (modelMatrix * vec4(position, 1.0)).xz;');
    s.fragmentShader = s.fragmentShader.replace('void main() {', 'uniform vec3 hbAt;\nvarying vec2 vHbXZ;\nvoid main() {')
      .replace('#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.a *= smoothstep(5.0, 14.0, distance(vHbXZ, hbAt.xz));');
  };
  m.customProgramCacheKey = () => 'hb-gps-line';
  return m;
}

type Pt = { x: number; z: number; y?: number };

/** Glowing route from the player to (game as any).waypoint (set by BigMap).
 *  Route: A* over the city grid + outskirts road polylines (RuralNav.route); points carry y (road height + 0.1).
 *  Ribbon is one mesh, rebuilt at most 2x per second. Arrival (<12 m) clears the waypoint. */
export class Gps implements System {
  private mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null = null;
  private sweepMesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | null = null;
  private sweepDist: Float32Array | null = null;
  private sweepStart = -9999;
  private sweepUntil = -9999;
  private sweepStatic = false;
  private sweepOffRoute = false;
  private sweepBurstStart = -9999;
  private sweepBurstFired = false;
  private lineMat = fadeNear(new THREE.MeshBasicMaterial({ transparent: true, opacity: RIBBON_A, side: THREE.DoubleSide, depthWrite: false }));
  private marker: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial> | null = null;
  private rebuildAt = 0;
  private lastWp: Pt | undefined;
  private route: Pt[] = [];
  private routeLength = 0;
  // Stable navigation route (not the 0.5 s display rebuild): navIdx is the
  // next point to reach. Off-route is measured against its current/next segment.
  private nav: Pt[] = [];
  private navIdx = 1;
  private navWp: Pt | undefined;
  private lastWarnAt = -9999;
  private offRouteCount = 0;
  private flashUntil = -9999;
  private flashStart = -9999;
  private hintEl: HTMLDivElement;
  private hintMain: HTMLDivElement;
  private hintArrow: HTMLSpanElement;
  private hintText: HTMLSpanElement;
  private hintSub: HTMLSpanElement;
  private lastHint = '';
  private lastArrowScale = '';
  private lastPulse = '';
  private remSamples: { t: number; v: number }[] = [];
  private remGreenUntil = -9999;
  private remNavWp: Pt | undefined;
  private prevOnFootArrive = false;
  private arrivePulseUntil = -9999;

  constructor(private game: Game) {
    RuralNav.init(game.city);
    this.hintEl = document.createElement('div');
    this.hintEl.id = 'gps-hint';
    this.hintMain = document.createElement('div');
    this.hintMain.id = 'gps-hint-main';
    this.hintArrow = document.createElement('span');
    this.hintArrow.id = 'gps-hint-arrow';
    this.hintText = document.createElement('span');
    this.hintText.id = 'gps-hint-text';
    this.hintSub = document.createElement('span');
    this.hintSub.id = 'gps-hint-sub';
    this.hintMain.append(this.hintArrow, this.hintText);
    this.hintEl.append(this.hintMain, this.hintSub);
    this.hintEl.style.display = 'none';
    (this.game.hud?.region?.('br') ?? document.getElementById('ui'))?.appendChild(this.hintEl);
    const style = document.createElement('style');
    style.textContent = `
      #gps-hint { align-self:flex-end; display:flex; flex-direction:column; align-items:flex-start; gap:1px; padding:6px 14px;
        background:linear-gradient(180deg, rgba(8,13,20,.66), rgba(8,13,20,.46)); border:1px solid rgba(120,200,255,.28);
        border-radius:8px; font-family:'Bebas Neue'; font-size:20px; letter-spacing:2px; color:#ffd45a;
        text-shadow:0 2px 6px rgba(0,0,0,.85); pointer-events:none; }
      #gps-hint.near { color:#7dff8a; border-color:rgba(120,255,140,.45); }
      #gps-hint.off-route { color:#ff6a55; border-color:rgba(255,80,50,.6); }
      #gps-hint.on-foot { color:#7ec8ff; border-color:rgba(126,200,255,.55); }
      #gps-hint.on-foot.close #gps-hint-arrow { filter:drop-shadow(0 0 6px rgba(126,200,255,.9)); }
      #gps-hint-main { display:flex; align-items:center; gap:10px; }
      #gps-hint-sub { font-size:13px; letter-spacing:1.5px; color:rgba(230,240,255,.62); text-shadow:0 1px 3px rgba(0,0,0,.85); }
      #gps-hint-sub.progress { color:#7dff8a; text-shadow:0 0 8px rgba(120,255,140,.55), 0 1px 3px rgba(0,0,0,.85); }
      #gps-hint-arrow { display:inline-block; transform-origin:center; will-change:transform; }
      #gps-hint.close #gps-hint-arrow { filter:drop-shadow(0 0 6px rgba(255,212,90,.9)); }`;
    document.head.appendChild(style);
  }

  private setHint(arrow: string, text: string, near: boolean, sub = '', onFoot = false, offRoute = false) {
    const showCount = offRoute && this.offRouteCount > 0;
    const displayText = showCount ? `${text} · OFF ROUTE ×${this.offRouteCount}` : text;
    const key = `${arrow}|${displayText}|${near}|${sub}|${onFoot}|${showCount}`;
    if (key === this.lastHint) return;
    this.lastHint = key;
    this.hintEl.style.display = 'flex';
    this.hintEl.classList.toggle('near', near);
    this.hintEl.classList.toggle('on-foot', onFoot);
    this.hintEl.classList.toggle('off-route', showCount);
    this.hintArrow.textContent = arrow;
    this.hintText.textContent = displayText;
    this.hintSub.textContent = sub;
  }

  private hideHint() {
    if (!this.lastHint) return;
    this.lastHint = '';
    this.hintEl.style.display = 'none';
    this.hintEl.classList.remove('close');
    this.hintEl.classList.remove('on-foot');
    this.hintEl.classList.remove('off-route');
    if (this.lastArrowScale) { this.lastArrowScale = ''; this.hintArrow.style.transform = ''; }
    this.hintSub.textContent = '';
    this.hintSub.classList.remove('progress');
    this.remSamples = [];
    this.remGreenUntil = -9999;
    this.remNavWp = undefined;
    this.prevOnFootArrive = false;
    this.arrivePulseUntil = -9999;
    this.hintEl.style.borderColor = '';
    this.hintEl.style.boxShadow = '';
  }

  private applyArrivePulse() {
    if (this.game.time < this.arrivePulseUntil) {
      const left = this.arrivePulseUntil - this.game.time;
      const pulse = Gps.reducedMotion() ? 1 : Math.sin((1 - left / 0.6) * Math.PI);
      const key = `${Math.round(129 * pulse)},${Math.round(55 * pulse)},${Math.round(22 * pulse)},${Math.round(pulse * 100)}`;
      if (key !== this.lastPulse) {
        this.lastPulse = key;
        this.hintEl.style.borderColor = `rgba(${126 + Math.round(129 * pulse)}, ${200 + Math.round(55 * pulse)}, 255, ${0.55 + 0.45 * pulse})`;
        this.hintEl.style.boxShadow = `0 0 ${Math.round(10 + 22 * pulse)}px rgba(126,200,255,${0.35 + 0.45 * pulse})`;
      }
    } else if (this.lastPulse) {
      this.lastPulse = '';
      this.hintEl.style.borderColor = '';
      this.hintEl.style.boxShadow = '';
    }
  }

  private trackRemProgress(rem: number) {
    const now = this.game.time;
    if (this.remNavWp !== this.navWp) { this.remNavWp = this.navWp; this.remSamples = []; this.remGreenUntil = -9999; }
    const last = this.remSamples[this.remSamples.length - 1];
    if (last && now - last.t < 0.2) return;
    this.remSamples.push({ t: now, v: rem });
    while (this.remSamples.length > 1 && now - this.remSamples[0].t > 2) this.remSamples.shift();
    for (const s of this.remSamples) {
      if (now - s.t <= 2 && s.v - rem > 50) { this.remGreenUntil = now + 1.6; break; }
    }
    this.hintSub.classList.toggle('progress', now < this.remGreenUntil);
  }

  private static formatDist(m: number): string {
    return m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`;
  }

  private static formatEta(sec: number): string {
    const s = Math.max(0, Math.round(sec));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`;
  }

  private currentSpeed(): number {
    const p = this.game.player;
    return p.vehicle ? Math.abs(p.vehicle.speed) : Math.abs(p.moveSpeed ?? 0);
  }

  /** Remaining route metres along the stable nav route from the player to the waypoint. */
  private remaining(p: Pt): number {
    if (this.nav.length < 2 || this.navIdx < 1 || this.navIdx >= this.nav.length) return this.routeLength;
    let d = Math.hypot(this.nav[this.navIdx].x - p.x, this.nav[this.navIdx].z - p.z);
    for (let i = this.navIdx + 1; i < this.nav.length; i++) {
      d += Math.hypot(this.nav[i].x - this.nav[i - 1].x, this.nav[i].z - this.nav[i - 1].z);
    }
    return d;
  }

  private pulseArrow(isTurn: boolean, dist: number, isUTurn = false) {
    if (!isTurn || dist >= TURN_PULSE_M) {
      this.hintEl.classList.remove('close');
      if (this.lastArrowScale) { this.lastArrowScale = ''; this.hintArrow.style.transform = ''; }
      return;
    }
    const urgency = 1 - dist / TURN_PULSE_M;
    // Reduced motion: steady size growth only, no sinusoidal pulse.
    // U-turns pulse at 2x rate so a reversal reads distinctly from a left/right.
    const freq = isUTurn ? 24 : 12;
    const scale = Gps.reducedMotion() ? 1 + 0.75 * urgency : (1 + 0.75 * urgency) * (1 + 0.18 * Math.sin(this.game.time * freq));
    const s = `scale(${scale.toFixed(3)})`;
    this.hintEl.classList.add('close');
    if (s !== this.lastArrowScale) { this.lastArrowScale = s; this.hintArrow.style.transform = s; }
  }

  private updateHint(p: Pt) {
    if (this.nav.length < 2 || this.navIdx < 1 || this.navIdx >= this.nav.length) { this.hideHint(); return; }
    const target = this.nav[this.navIdx];
    const dist = Math.round(Math.hypot(target.x - p.x, target.z - p.z));
    const near = dist < 25;
    const onFoot = !this.game.player.vehicle;
    const rem = this.remaining(p);
    this.trackRemProgress(rem);
    const speed = this.currentSpeed();
    // On foot: metres only (no KM/H), next-turn distances rounded to 5 m,
    // and the ETA uses walking speed (floored at the normal walk speed so
    // standing still still shows an ETA). Driving keeps the exact-speed ETA.
    const showDist = onFoot && dist > 0 ? Math.max(5, Math.round(dist / 5) * 5) : dist;
    const etaSpeed = onFoot ? Math.max(speed, WALK_ETA_MPS) : speed;
    const sub = `REMAINING ${Gps.formatDist(rem)} · ETA ${onFoot || speed >= 2 ? '~' + Gps.formatEta(rem / etaSpeed) : '—'}${onFoot ? '' : ` · ${Math.round(speed * 3.6)} KM/H`}`;
    const flashing = this.game.time < this.flashUntil;
    if (this.navIdx === this.nav.length - 1) {
      if (onFoot && !this.prevOnFootArrive) this.arrivePulseUntil = this.game.time + 0.6;
      this.prevOnFootArrive = onFoot;
      this.setHint('◎', `ARRIVE · ${dist} m`, near, sub, onFoot, flashing); this.pulseArrow(false, dist); this.applyArrivePulse(); return;
    }
    this.prevOnFootArrive = false;
    const curX = target.x - this.nav[this.navIdx - 1].x, curZ = target.z - this.nav[this.navIdx - 1].z;
    const nextX = this.nav[this.navIdx + 1].x - target.x, nextZ = this.nav[this.navIdx + 1].z - target.z;
    const cl = Math.hypot(curX, curZ) || 1, nl = Math.hypot(nextX, nextZ) || 1;
    const dot = (curX * nextX + curZ * nextZ) / (cl * nl);
    const cross = (curX * nextZ - curZ * nextX) / (cl * nl); // + = right (facing +Z, right is -X)
    const isTurn = dot < -0.7 || Math.abs(cross) > 0.5;
    if (dot < -0.7) this.setHint('↩', onFoot ? `HEAD BACK · ${showDist} m` : `U-TURN · ${dist} m`, near, sub, onFoot, flashing);
    else if (cross > 0.5) this.setHint('→', onFoot ? `HEAD RIGHT · ${showDist} m` : `TURN RIGHT · ${dist} m`, near, sub, onFoot, flashing);
    else if (cross < -0.5) this.setHint('←', onFoot ? `HEAD LEFT · ${showDist} m` : `TURN LEFT · ${dist} m`, near, sub, onFoot, flashing);
    else this.setHint('↑', onFoot ? `HEAD STRAIGHT · ${showDist} m` : `STRAIGHT · ${dist} m`, near, sub, onFoot, flashing);
    this.pulseArrow(isTurn, dist, dot < -0.7);
  }

  private computeRoute(from: Pt, wp: Pt): Pt[] {
    const r = RuralNav.get()?.route(from.x, from.z, wp.x, wp.z);
    if (r && r.length > 1) {
      const l = r[r.length - 1];
      if (Math.hypot(l.x - wp.x, l.z - wp.z) > 0.5) r.push({ x: wp.x, y: l.y, z: wp.z });
      return r;
    }
    return [{ x: from.x, z: from.z }, { x: wp.x, z: wp.z }];
  }

  private distToSegment(p: Pt, a: Pt, b: Pt): number {
    const dx = b.x - a.x, dz = b.z - a.z;
    const len2 = dx * dx + dz * dz || 1;
    let t = ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
  }

  private static reducedMotion(): boolean {
    const rm = localStorage.getItem('havocbay-reduce-motion');
    return !!rm && rm !== '0' && rm !== 'false';
  }

  private ribbonColor(): number {
    if (this.game.time >= this.flashUntil) return RIBBON_GOLD;
    // Reduced motion: hold a solid-red flash instead of the 8 Hz blink.
    if (Gps.reducedMotion()) return RIBBON_RED;
    // Blink red/gold at 8 Hz during the flash, starting on red.
    return Math.floor((this.game.time - this.flashStart) * 8) % 2 === 0 ? RIBBON_RED : RIBBON_GOLD;
  }

  private paintSweepVertex(arr: Float32Array, v: number, distAlong: number, f: number) {
    if (!this.sweepOffRoute || this.routeLength <= 0) {
      arr[v * 3] = f * 0.18; arr[v * 3 + 1] = f * 0.77; arr[v * 3 + 2] = f;
      return;
    }
    const t = Math.min(1, Math.max(0, distAlong / this.routeLength));
    arr[v * 3] = f;
    arr[v * 3 + 1] = f * (0.176 + (0.83 - 0.176) * t);
    arr[v * 3 + 2] = f * (0.102 + (0.35 - 0.102) * t);
  }

  private rebuildDisplay(wp: Pt, from: Pt, sweep = false, offRoute = false) {
    if (sweep) {
      this.sweepStart = this.game.time;
      this.sweepUntil = this.game.time + SWEEP_S;
      this.sweepOffRoute = offRoute;
      this.sweepBurstFired = false;
    }
    this.lastWp = wp;
    this.rebuildAt = this.game.time + REBUILD_S;
    this.route = this.computeRoute(from, wp);
    this.routeLength = 0;
    for (let i = 1; i < this.route.length; i++) this.routeLength += Math.hypot(this.route[i].x - this.route[i - 1].x, this.route[i].z - this.route[i - 1].z);
    (this.game as any).gpsRoute = { points: this.route, length: this.routeLength };
    this.buildRibbon();
  }

  private buildRibbon() {
    const g = this.game;
    if (this.mesh) { this.game.gfx.scene.remove(this.mesh); this.mesh.geometry.dispose(); this.mesh = null; }
    if (this.route.length < 2) { this.disposeSweep(); return; }
    const pos: number[] = [], idx: number[] = [];
    const half = RIBBON_W / 2;
    for (let i = 0; i < this.route.length; i++) {
      const a = this.route[i];
      const prev = this.route[Math.max(0, i - 1)];
      const next = this.route[Math.min(this.route.length - 1, i + 1)];
      let dx = next.x - prev.x, dz = next.z - prev.z;
      const len = Math.hypot(dx, dz) || 1;
      dx /= len; dz /= len;
      // Perpendicular offset, mitered simply by the segment direction.
      const ry = a.y ?? RIBBON_Y;
      pos.push(a.x - dz * half, ry, a.z + dx * half, a.x + dz * half, ry, a.z - dx * half);
      if (i > 0) {
        const b = (i - 1) * 2;
        idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    this.lineMat.color.setHex(this.ribbonColor());
    this.mesh = new THREE.Mesh(geo, this.lineMat); // rebuilt twice a second: one material for all of them
    this.mesh.renderOrder = 2;
    g.gfx.scene.add(this.mesh);
    this.disposeSweep();
    if (this.sweepUntil > g.time && this.routeLength > 0) {
      // Per-vertex cumulative distance from the player end, for the sweep front.
      const cum = new Float32Array(this.route.length);
      for (let i = 1; i < this.route.length; i++) cum[i] = cum[i - 1] + Math.hypot(this.route[i].x - this.route[i - 1].x, this.route[i].z - this.route[i - 1].z);
      this.sweepDist = new Float32Array(this.route.length * 2);
      for (let i = 0; i < this.route.length; i++) { this.sweepDist[i * 2] = cum[i]; this.sweepDist[i * 2 + 1] = cum[i]; }
      this.sweepStatic = Gps.reducedMotion();
      const colors = new Float32Array(this.route.length * 2 * 3);
      // Reduced motion: whole ribbon at peak brightness, no traveling front.
      // Off-route sweeps carry the red→gold gradient along the route; new
      // waypoints stay pure gold.
      const base = this.sweepStatic ? 1 : 0.22;
      for (let v = 0; v < this.route.length * 2; v++) this.paintSweepVertex(colors, v, this.sweepDist ? this.sweepDist[v] : 0, base);
      const sweepGeo = new THREE.BufferGeometry();
      sweepGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      sweepGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      sweepGeo.setIndex(idx);
      this.sweepMesh = new THREE.Mesh(sweepGeo, fadeNear(new THREE.MeshBasicMaterial({
        vertexColors: true, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false,
      })));
      this.sweepMesh.renderOrder = 3;
      g.gfx.scene.add(this.sweepMesh);
    }
    // Pulsing destination ring.
    if (this.marker) { g.gfx.scene.remove(this.marker); this.marker.geometry.dispose(); this.marker.material.dispose(); }
    const wp = this.route[this.route.length - 1];
    this.marker = new THREE.Mesh(
      new THREE.RingGeometry(2.4, 3.4, 32),
      new THREE.MeshBasicMaterial({ color: this.ribbonColor(), transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }),
    );
    this.marker.rotation.x = -Math.PI / 2;
    this.marker.position.set(wp.x, wp.y ?? RIBBON_Y, wp.z);
    this.marker.renderOrder = 2;
    g.gfx.scene.add(this.marker);
  }

  private disposeSweep() {
    if (!this.sweepMesh) return;
    this.game.gfx.scene.remove(this.sweepMesh);
    this.sweepMesh.geometry.dispose();
    this.sweepMesh.material.dispose();
    this.sweepMesh = null;
    this.sweepDist = null;
    this.sweepStatic = false;
  }

  private updateSweep() {
    if (!this.sweepMesh || !this.sweepDist) return;
    if (this.game.time >= this.sweepUntil || this.routeLength <= 0) {
      if (!this.sweepBurstFired && this.routeLength > 0) {
        this.sweepBurstFired = true;
        this.sweepBurstStart = this.game.time;
      }
      this.disposeSweep();
      this.sweepOffRoute = false;
      return;
    }
    if (Gps.reducedMotion() && !this.sweepStatic) {
      this.sweepStatic = true;
      const attrs = this.sweepMesh.geometry.getAttribute('color') as THREE.BufferAttribute;
      const arr = attrs.array as Float32Array;
      for (let v = 0; v < this.sweepDist.length; v++) this.paintSweepVertex(arr, v, this.sweepDist[v], 1);
      attrs.needsUpdate = true;
      return;
    }
    // Static bright ribbon: hold the pre-set peak colours until expiry.
    if (this.sweepStatic) return;
    const front = ((this.game.time - this.sweepStart) / SWEEP_S) * this.routeLength;
    const colors = this.sweepMesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    const arr = colors.array as Float32Array;
    for (let v = 0; v < this.sweepDist.length; v++) {
      const delta = front - this.sweepDist[v];
      let f: number;
      if (delta < 0) f = 0.22;
      else if (delta < 8) f = 1;
      else f = Math.max(0.22, 1 - (delta - 8) / SWEEP_TAIL_M);
      this.paintSweepVertex(arr, v, this.sweepDist[v], f);
    }
    colors.needsUpdate = true;
  }

  update(dt: number) {
    const g = this.game;
    const wp = (g as any).waypoint as Pt | undefined;
    if (!wp) {
      if (this.mesh) { g.gfx.scene.remove(this.mesh); this.mesh.geometry.dispose(); this.mesh = null; }
      if (this.marker) { g.gfx.scene.remove(this.marker); this.marker.geometry.dispose(); this.marker.material.dispose(); this.marker = null; }
      this.lastWp = undefined;
      this.route = [];
      this.nav = [];
      this.navIdx = 1;
      this.navWp = undefined;
      this.flashUntil = -9999;
      this.flashStart = -9999;
      this.offRouteCount = 0;
      this.sweepStart = -9999;
      this.sweepUntil = -9999;
      this.sweepOffRoute = false;
      this.sweepBurstStart = -9999;
      this.sweepBurstFired = false;
      this.disposeSweep();
      this.hideHint();
      return;
    }
    const p = g.player.position;
    if (Math.hypot(wp.x - p.x, wp.z - p.z) < ARRIVE_M) {
      (g as any).waypoint = undefined;
      g.bus.emit('toast', { big: 'ARRIVED', small: `${Math.round(this.routeLength)} m route` });
      return;
    }
    // Off-route: advance along the stable nav route, then measure against the
    // current and next segments (next segment tolerates turning a corner early).
    let forced = false;
    if (this.nav.length >= 2 && this.navWp === wp && this.navIdx < this.nav.length) {
      while (this.navIdx < this.nav.length && Math.hypot(this.nav[this.navIdx].x - p.x, this.nav[this.navIdx].z - p.z) < REACH_M) this.navIdx++;
      if (this.navIdx < this.nav.length) {
        let d = this.distToSegment(p, this.nav[this.navIdx - 1], this.nav[this.navIdx]);
        if (this.navIdx + 1 < this.nav.length) d = Math.min(d, this.distToSegment(p, this.nav[this.navIdx], this.nav[this.navIdx + 1]));
        if (d > OFF_ROUTE_M && g.time - this.lastWarnAt >= WARN_THROTTLE_S) {
          this.offRouteCount++;
          this.lastWarnAt = g.time;
          this.flashStart = g.time;
          this.flashUntil = g.time + FLASH_S;
          g.bus.emit('ping', { kind: 'off-route', threshold: OFF_ROUTE_M, distance: d, position: new THREE.Vector3(wp.x, wp.y ?? 0, wp.z) });
          g.bus.emit('toast', { big: 'OFF ROUTE — RECALCULATING', small: 're-routing to your waypoint' });
          this.nav = this.computeRoute({ x: p.x, z: p.z }, wp);
          this.navIdx = 1;
          forced = true;
        } else if (d <= OFF_ROUTE_M) {
          this.offRouteCount = 0;
        }
      }
    }
    if (forced || this.lastWp !== wp || g.time >= this.rebuildAt) {
      const recalc = forced || this.lastWp !== wp;
      if (this.navWp !== wp || this.nav.length < 2) {
        this.offRouteCount = 0;
        this.nav = this.computeRoute({ x: p.x, z: p.z }, wp);
        this.navIdx = 1;
        this.navWp = wp;
      }
      this.rebuildDisplay(wp, { x: p.x, z: p.z }, recalc, forced);
    }
    if (this.mesh) {
      RIBBON_AT.value.copy(p);
      this.mesh.material.opacity = RIBBON_A + Math.sin(g.time * 2) * 0.06;
      this.mesh.material.color.setHex(this.ribbonColor());
    }
    if (this.marker) {
      const burstAge = g.time - this.sweepBurstStart;
      if (burstAge >= 0 && burstAge < SWEEP_BURST_S) {
        this.marker.material.color.setHex(this.ribbonColor());
        const s = 1 + Math.sin((burstAge / SWEEP_BURST_S) * Math.PI) * 0.55;
        this.marker.scale.set(s, s, 1);
        this.marker.material.opacity = 1;
      } else if (Gps.reducedMotion()) {
        // L439: hold solid red for the 1 s off-route flash instead of blinking
        // in sync with the ribbon; steady gold when idle (no sinusoidal pulse).
        const flashing = g.time < this.flashUntil;
        this.marker.material.color.setHex(flashing ? RIBBON_RED : RIBBON_GOLD);
        const s = flashing ? 1.28 : 1;
        this.marker.scale.set(s, s, 1);
        this.marker.material.opacity = 0.9;
      } else {
        // Same blink phase as the ribbon (ribbonColor reads flashStart/flashUntil),
        // so the destination ring flashes red in sync for the 1 s off-route warning.
        this.marker.material.color.setHex(this.ribbonColor());
        const flashing = g.time < this.flashUntil;
        const s = flashing ? (this.ribbonColor() === RIBBON_RED ? 1.28 : 1.08) : 1 + Math.sin(g.time * 4) * 0.18;
        this.marker.scale.set(s, s, 1);
        this.marker.material.opacity = 0.9;
      }
    }
    this.updateSweep();
    this.updateHint({ x: p.x, z: p.z });
  }
}
